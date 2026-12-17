import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Key } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { isCurrent } from "@/domain/semester";
import { Button, Card, Label, Tag, TagGroup, TextArea } from "@heroui/react";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { ArrowRight, CaretDown, SlidersHorizontal } from "@phosphor-icons/react";
import { useFacets, useFeatures, useRecommendationSources, useWeeklyPassages, type FacetMap } from "@/data/queries";
import type { WeeklyMatches, WeeklyPassage } from "@/domain/weeklyScores";
import { preloadRecommendationAssets } from "@/data/api";
import { putRecord } from "@/data/db";
import { track } from "@/analytics/client";
import { changedFilters } from "@/analytics/filters";
import {
  RecommendationSurface,
  useRecommendationImpression,
  useRecommendationRun,
} from "@/analytics/recommendation";
import { nextSearchStep, type SearchFlowState } from "@/analytics/searchFlow";
import { getHighCreditOptions } from "@/domain/creditFilter";
import { inferProfileStudyLevel } from "@/domain/eligibility";
import { departmentRelation } from "@/domain/department";
import { defaultPreferredWeekdays } from "@/domain/profileDefaults";
import { rankCoursesWithDiagnostics } from "@/domain/recommendation";
import { coursesInPlan, meetingsInPlan } from "@/domain/scheduleUtils";
import type { SearchPlan } from "@/domain/searchPlan";
import { useLocalDataState, useLocalRecords, useProfile } from "@/hooks/localData";
import { useSchedulePlans } from "@/hooks/useSchedulePlans";
import { CourseCard } from "@/components/CourseCard";
import { BlurFade } from "@/components/motion/BlurFade";
import { EmptyState, LoadingSkeleton, Modal, SideDrawer, StateAlert } from "@/components/ui";
import { changeScope, initialScope, readScope, scopePreferenceId, type ScopePreference, type ScopeSwitches } from "@/domain/recommendationScope";
import { RecommendationScope } from "./RecommendationScope";
import { FilterPanel, type FacetOption } from "./FilterPanel";
import {
  activeFilterCount,
  appliedFilterTags,
  clearFilters,
  createFilters,
  removeAppliedFilters,
  weekdayRange,
  type RecommendFilters,
} from "./filterState";
import type { CompletedCourse, CourseSummary, Recommendation } from "@/domain/types";

/** Stable identity so the `useMemo`s below do not rerun while facets are loading. */
const emptyFacets: FacetMap = {};

const SearchInspector = import.meta.env.DEV ? lazy(() => import("./SearchInspector")) : null;

const topicExamples = [
  "我想學剪輯短片、配樂和加字幕",
  "只找 2 學分的課，星期五不能上課",
] as const;

type RecommendationEmbedding = {
  query?: Float32Array;
  weeklyScores?: (number | null)[];
  weeklyMatches?: WeeklyMatches;
  queryText: string;
  rawQuery: string;
  plan: SearchPlan;
  courseIds: string[];
  vectors: Float32Array;
  dimension: number;
  assetWaitMs: number;
  embeddingMs: number;
  assetState: "prefetched" | "in_flight" | "indexed_db" | "network";
  queryCacheState: "hit" | "miss" | "unknown";
};

/**
 * What analytics needs to know about a run that has been requested but whose
 * results have not been ranked yet.
 *
 * `queryLength` — the number of characters, never the characters. The subject
 * query is free text a student typed; §7's first-phase answer is that it is not
 * stored anywhere, so only its length survives this line.
 */
interface PendingSearch {
  interactionId: string;
  flow: SearchFlowState;
  queryLength: number;
  startedAt: number;
}

/** A request token is separate from the run id, which must not change while
 * the previous result cards are still visible. */
interface ActiveRecommendationRequest {
  requestId: number;
  flow: SearchFlowState;
  queryLength: number;
  startedAt: number;
}

/**
 * One result card, with its impression observer.
 *
 * A component rather than an inline `map` body because `useRecommendationImpression`
 * is a hook and needs one instance per card. The observer is attached to the
 * `BlurFade` wrapper, which is the grid item — so the box measured is exactly
 * the box the student sees.
 */
function RecommendationResult({ item, index, passages }: {
  item: Recommendation;
  index: number;
  passages?: ReadonlyMap<string, WeeklyPassage>;
}) {
  const profile = useProfile();
  const impressionRef = useRecommendationImpression(item.course.course_id, index + 1, departmentRelation(item.course, profile));
  return (
    <BlurFade className="result-reveal" index={index} ref={impressionRef}>
      <CourseCard
        course={item.course}
        alternatives={item.alternatives}
        rank={index + 1}
        reasons={item.reasons}
        weeklyPassages={passages}
        alternativeReasons={item.alternativeReasons}
        recommendationCategory={item.category}
      />
    </BlurFade>
  );
}

const PAGE_SIZE = 20;

// Route changes share this tab's query client. Keep the draft and loaded assets
// in memory only. Re-rank on return against the current plan and completed list.
interface SearchView {
  profileVersion?: string;
  planVersion: string;
  interest: string;
  manualOnly: boolean;
  filters: RecommendFilters;
  manualFilters: RecommendFilters;
  touched: string[];
  limit: number;
  lastEmbedding?: RecommendationEmbedding;
  catalog: CourseSummary[];
  scrollY: number;
}
const previousViews = new WeakMap<QueryClient, SearchView>();

export function RecommendPage() {
  const { writable } = useLocalDataState();
  const profile = useProfile();
  const client = useQueryClient();
  const [saved] = useState(() => {
    const view = previousViews.get(client);
    return profile && view?.profileVersion === profile.updatedAt ? view : undefined;
  });
  const [catalog, setCatalog] = useState<CourseSummary[]>(saved?.catalog ?? []);
  const [limit, setLimit] = useState(saved?.limit ?? PAGE_SIZE);
  const [hasMore, setHasMore] = useState(false);
  const [manualOnly, setManualOnly] = useState(saved?.manualOnly ?? false);
  const [relaxation, setRelaxation] = useState<{ label: string; filters: RecommendFilters }>();
  // Same cache entry as ExplorePage's — the facet list is fetched once per session.
  const facets = useFacets().data ?? emptyFacets;
  const completed = useLocalRecords<CompletedCourse & { id: string }>("completedCourses");
  const dismissed = useLocalRecords<{ id: string; term?: string }>("dismissedCourses");
  const { activePlan } = useSchedulePlans();
  const [interest, setInterest] = useState(saved?.interest ?? profile?.interests ?? "");
  const queryInput = useRef<HTMLTextAreaElement>(null);
  const isDesktop = useIsDesktop();
  // The route waits for the profile. Reapplying saved weekdays on a search
  // history write would overwrite the current filters.
  const preference = useLocalRecords<ScopePreference>("recommendationPreferences").find(item => item.id === scopePreferenceId);
  const [defaults] = useState(() => ({
    ...createFilters(profile?.preferredWeekdays?.length ? profile.preferredWeekdays : defaultPreferredWeekdays),
    ...(profile ? initialScope(profile, preference) : {}),
  }));
  const [filters, setFilters] = useState<RecommendFilters>(saved?.filters ?? defaults);
  // Each new sentence starts from explicit selections. AI changes belong to one search.
  const manualFilters = useRef(saved?.manualFilters ?? filters);
  const rememberedScope = useRef(profile ? readScope(defaults, profile) : undefined);
  const [filterSurface, setFilterSurface] = useState<"modal" | "drawer" | null>(null);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const filterOrigin = useRef<HTMLElement | null>(null);
  const openedAt = useRef(0);
  const closeFilters = () => {
    setFilterSurface(null);
    const origin = filterOrigin.current;
    const changed = openedAt.current !== filterRevision.current;
    window.requestAnimationFrame(() => {
      if (lastEmbedding && changed) {
        statusRef.current?.focus({ preventScroll: true });
        statusRef.current?.scrollIntoView?.({ block: "start" });
      } else if (origin?.isConnected && origin !== document.body) origin.focus();
      else filterTrigger.current?.focus();
    });
  };
  const [lastEmbedding, setLastEmbedding] = useState<RecommendationEmbedding | undefined>(saved?.lastEmbedding);
  const [results, setResults] = useState<Recommendation[]>([]);
  const passages = useWeeklyPassages(results, lastEmbedding?.weeklyMatches);
  const [candidateCount, setCandidateCount] = useState(0);
  // A mutation, so only the newest run drives `loading`/`error` and a superseded
  // response can no longer overwrite fresher results.
  const features = useFeatures().data;
  const parseConditions = features?.search_plan_enabled === true;
  const sources = useRecommendationSources(parseConditions);
  const loading = sources.isPending;
  const errorMessage = sources.error?.message ?? "";
  const searchText = manualOnly ? "" : interest.trim();
  const error = sources.isError && sources.variables?.text === searchText
    ? (/[\u4e00-\u9fff]/.test(errorMessage) ? errorMessage.replace(/，請先到「探索課程」使用手動篩選。$/, "。") : "暫時無法取得推薦，請檢查網路連線或稍後再試。")
    : "";
  const [validationError, setValidationError] = useState("");
  const touchedFilters = useRef(new Set<string>(saved?.touched));
  const planVersion = JSON.stringify([activePlan?.id, activePlan?.updatedAt]);
  const view = useRef<SearchView>(undefined);
  useLayoutEffect(() => {
    view.current = {
      profileVersion: profile?.updatedAt, planVersion, interest, manualOnly, filters,
      manualFilters: manualFilters.current, touched: [...touchedFilters.current], limit, lastEmbedding, catalog, scrollY: 0,
    };
  });
  useLayoutEffect(() => () => {
    if (view.current?.profileVersion) previousViews.set(client, { ...view.current, scrollY: window.scrollY });
    else previousViews.delete(client);
  }, [client]);
  useEffect(() => {
    if (!saved?.scrollY) return;
    // RouteFocusManager focuses the new heading on the first frame.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => window.scrollTo({ top: saved.scrollY, behavior: "instant" }));
    });
    return () => cancelAnimationFrame(frame);
  }, [saved]);
  const filterRevision = useRef(0);
  // Analytics only; none of these hold anything the student typed.
  const recommendationRun = useRecommendationRun("semantic");
  const searchFlow = useRef<SearchFlowState>(undefined);
  /** In flight: the clock and the flow position, before there is a run to stamp. */
  const activeRequest = useRef<ActiveRecommendationRequest>(undefined);
  const requestSequence = useRef(0);
  /** Results are back; the next re-rank emits the `search` event and clears this. */
  const pendingSearch = useRef<PendingSearch>(undefined);
  const statusRef = useRef<HTMLDivElement>(null);
  const showNewSearch = useRef(false);
  useEffect(() => {
    if (!showNewSearch.current || !lastEmbedding || loading) return;
    showNewSearch.current = false;
    if (isDesktop) return;
    const frame = requestAnimationFrame(() => {
      statusRef.current?.scrollIntoView?.({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [isDesktop, lastEmbedding, loading]);
  // A restored query is not a new search. Only prefetch after user input,
  // and wait for the planner if the text might contain only constraints.
  const editInterest = (value: string) => {
    setInterest(value);
    setManualOnly(false);
    setValidationError("");
    if (value.trim() && features?.search_plan_enabled === false) {
      void preloadRecommendationAssets("prefetch").catch(() => undefined);
    }
  };

  const creditOptions = useMemo(() => (facets.credits ?? [])
    .map((item) => Number(item.value))
    .filter((value) => Number.isFinite(value)), [facets]);
  const highCreditOptions = useMemo(() => getHighCreditOptions(creditOptions), [creditOptions]);
  const individualCreditOptions = useMemo(() => creditOptions.filter((credits) => !highCreditOptions.includes(credits)), [creditOptions, highCreditOptions]);
  const courseTagOptions = useMemo(() => (facets.course_tags ?? [])
    .map((item) => ({ value: item.value, label: item.label })), [facets]);
  const facetOptions = (key: string) => (facets[key] ?? []) as FacetOption[];
  const labelMaps = useMemo(() => ({
    relation: Object.fromEntries(facetOptions("relations").map((item) => [item.value, item.label])),
    teachingMethod: Object.fromEntries(facetOptions("teaching_methods").map((item) => [item.value, item.label])),
    assessment: Object.fromEntries(facetOptions("assessments").map((item) => [item.value, item.label])),
    department: Object.fromEntries(facetOptions("departments").map((item) => [item.value, item.label])),
    instructor: Object.fromEntries(facetOptions("teachers").map((item) => [item.value, item.label])),
  // Facets are semester-static; this memo only changes when that single response changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [facets]);

  const filterCount = activeFilterCount(filters);
  const displayTags = appliedFilterTags(filters, highCreditOptions, labelMaps).map(tag => {
    if (tag.id === "weekdays" && !filters.weekdayExclusion && filters.preferredWeekdays.length >= 3) {
      return { ...tag, label: weekdayRange(filters.preferredWeekdays) };
    }
    if (tag.id === "divisions") return { ...tag, label: filters.divisions.join("、") };
    if (tag.id === "categories" && filters.categoryFilters.length === 4) return { ...tag, label: "本系、外系與通識" };
    if (tag.id === "categories" && filters.categoryFilters.length === 3 && !filters.categoryFilters.includes("general_education")) {
      return { ...tag, label: "本系與外系" };
    }
    if (tag.id === "categories" && filters.categoryFilters.length === 2
        && filters.categoryFilters.includes("home_required") && filters.categoryFilters.includes("home_elective")) {
      return { ...tag, label: "本系必修與選修" };
    }
    return tag;
  });
  const scope = [...displayTags].sort((a, b) => Number(["categories", "divisions"].includes(a.id)) -
    Number(["categories", "divisions"].includes(b.id))).map(tag => tag.label);
  const buildRankingInput = useCallback((embedding: RecommendationEmbedding, applied: RecommendFilters) => {
    const scheduledCourses = coursesInPlan(catalog, activePlan);
    const scheduledMeetings = meetingsInPlan(catalog, activePlan);
    return {
      catalog,
      courseIds: embedding.courseIds,
      vectors: embedding.vectors,
      dimension: embedding.dimension,
      query: embedding.query,
      weeklyScores: embedding.weeklyScores,
      filterOnly: !embedding.queryText,
      queryText: embedding.queryText,
      profile,
      categoryFilters: applied.categoryFilters,
      courseTagFilters: applied.courseTagFilters,
      creditFilters: applied.creditFilters,
      requiredElectiveFilters: applied.requiredElectiveFilters,
      completed,
      dismissedIds: dismissed.filter(isCurrent).map((item) => item.id),
      preferredWeekdays: applied.preferredWeekdays,
      includeNonPreferredWeekdays: applied.showOtherWeekdays,
      advancedFilters: applied,
      filterEvidenceLabels: labelMaps,
      includeUnknownSchedule: applied.includeUnknownSchedule,
      scheduledCourses: applied.includeScheduleInfo ? scheduledCourses : [],
      scheduledMeetings: applied.includeScheduleInfo ? scheduledMeetings : [],
    };
  }, [activePlan, catalog, completed, dismissed, labelMaps, profile]);
  const rerank = useCallback((embedding: RecommendationEmbedding, applied: RecommendFilters) => {
    const rankingStarted = performance.now();
    const input = buildRankingInput(embedding, applied);
    const diagnostic = rankCoursesWithDiagnostics({ ...input, selectionLimit: limit + 1 });
    const visible = diagnostic.recommendations.slice(0, limit);
    setHasMore(diagnostic.recommendations.length > limit);
    const rankingMs = Math.round(performance.now() - rankingStarted);
    setResults(visible);
    // Only offer a targeted change if it actually brings back courses.
    let suggestion;
    if (!visible.length) {
      const options: { label: string; filters: RecommendFilters }[] = [];
      if (applied.includeScheduleInfo) options.push({
        label: "顯示衝堂備選", filters: { ...applied, includeScheduleInfo: false },
      });
      if (!applied.showOtherWeekdays && applied.preferredWeekdays.length === 1 && !applied.weekdayExclusion) {
        options.push({ label: "移除" + weekdayRange(applied.preferredWeekdays) + "限制", filters: { ...applied, showOtherWeekdays: true } });
      }
      suggestion = options.find(option => rankCoursesWithDiagnostics({
        ...buildRankingInput(embedding, option.filters), selectionLimit: 1,
      }).candidateCount > 0);
    }
    setRelaxation(suggestion);
    setCandidateCount(diagnostic.candidateCount);
    recommendationRun.settle(visible.length);

    // The `search` event is emitted here rather than in `onSuccess` because
    // "how many results" only exists once ranking has run — the API returns the
    // whole catalogue and the browser does the ranking. `pendingSearch` is
    // cleared immediately, so the re-ranks that follow a filter change update
    // the run's result count without logging another search.
    const pending = pendingSearch.current;
    if (!pending) return;
    pendingSearch.current = undefined;
    const resultCount = visible.length;
    const totalMs = Math.round(performance.now() - pending.startedAt);
    const timing = {
      asset_wait_ms: Math.max(0, Math.round(embedding.assetWaitMs)),
      embedding_ms: Math.max(0, Math.round(embedding.embeddingMs)),
      ranking_ms: rankingMs,
      total_ms: totalMs,
      asset_state: embedding.assetState,
      ...(embedding.queryCacheState === "unknown" ? {} : { query_cache_state: embedding.queryCacheState }),
    };
    track("search", {
      search_mode: "semantic",
      query_length: pending.queryLength,
      result_count: resultCount,
      latency_ms: totalMs,
      ...timing,
    }, { interactionId: pending.interactionId });
    if (resultCount === 0) {
      // Derivable from `result_count = 0`, kept as its own event so the
      // zero-result rate stays a single row lookup on the dashboard (§6.5).
      track("zero_result", { search_mode: "semantic" }, { interactionId: pending.interactionId });
    }
    if (pending.flow.refinementIndex > 0) {
      track("search_refined", { refinement_index: pending.flow.refinementIndex }, { interactionId: pending.flow.flowId });
    }
  }, [buildRankingInput, limit, recommendationRun]);
  useEffect(() => {
    if (lastEmbedding) rerank(lastEmbedding, filters);
  }, [filters, lastEmbedding, rerank]);

  /**
   * @param silent suppresses `filter_used` for programmatic resets. 「清除全部」
   * already reports itself as one `feature_clicked`; also emitting a dozen
   * `filter_used` events for the fields it happened to touch would make the
   * usage ranking a measure of the reset button.
   */
  const applyFilters = (next: RecommendFilters, { silent = false, viaSwitch = false } = {}) => {
    filterRevision.current += 1;
    let manual = { ...manualFilters.current };
    const keys = new Set([...Object.keys(filters), ...Object.keys(next)] as Array<keyof RecommendFilters>);
    for (const key of keys) {
      if (JSON.stringify(filters[key]) === JSON.stringify(next[key])) continue;
      touchedFilters.current.add(key);
      if (!viaSwitch) Object.assign(manual, { [key]: next[key] });
    }
    if (profile && rememberedScope.current && !silent) {
      const before = readScope(filters, profile);
      const after = readScope(next, profile);
      const changes: Partial<ScopeSwitches> = {};
      for (const key of Object.keys(after) as Array<keyof ScopeSwitches>) {
        if (before[key] !== after[key]) changes[key] = after[key];
      }
      if (viaSwitch) manual = changeScope(manual, profile, { ...readScope(manual, profile), ...changes });
      if (Object.keys(changes).length) {
        rememberedScope.current = { ...rememberedScope.current, ...changes };
        void putRecord("recommendationPreferences", {
          id: scopePreferenceId, division: profile.division, switches: rememberedScope.current,
        }).catch(() => setValidationError("已更新這次的範圍，但無法儲存到這台裝置。"));
      }
    }
    manualFilters.current = silent ? next : manual;
    if (!silent) {
      for (const use of changedFilters(filters, next)) {
        track("filter_used", use);
        if (use.filter === "conflict_filter") {
          track("schedule_conflict_action", {
            action: use.value === "on" ? "enable_conflict_filter" : "disable_conflict_filter",
          });
        }
      }
    }
    setLimit(PAGE_SIZE);
    setFilters(next);
    setValidationError("");
  };
  const clearAllFilters = () => {
    track("feature_clicked", { feature: "clear_filters" });
    applyFilters(clearFilters(filters), { silent: true });
  };
  const openFilters = () => {
    void preloadRecommendationAssets("filter").catch(() => undefined);
    openedAt.current = filterRevision.current;
    filterOrigin.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    track("feature_clicked", { feature: isDesktop ? "open_full_filter" : "open_filter_drawer" });
    setFilterSurface(isDesktop ? "modal" : "drawer");
  };

  const recommend = async () => {
    if (!manualOnly && !searchText && !touchedFilters.current.size) {
      setValidationError("請寫下想學的內容，或用「手動篩選」設定條件。");
      return;
    }
    // Reusing an unchanged sentence preserves user edits/removals of its tags.
    if (lastEmbedding?.rawQuery === searchText) {
      sources.reset();
      setValidationError("");
      rerank(lastEmbedding, filters);
      return;
    }
    const startedAt = performance.now();
    setValidationError("");
    if (profile) {
      try {
        await putRecord("profile", {
          ...profile,
          interests: interest.trim(),
          preferredWeekdays: manualFilters.current.preferredWeekdays,
          studyLevel: inferProfileStudyLevel(profile),
          updatedAt: new Date().toISOString(),
        });
      } catch {
        setValidationError("無法儲存推薦條件，請重新連線瀏覽器儲存空間後再試。");
        return;
      }
    }
    // Keep the current run and its surface while this request is in flight. The
    // previous cards remain interactive until a newer result set is ready.
    const flow = nextSearchStep(searchFlow.current, Date.now());
    searchFlow.current = flow;
    const requestId = requestSequence.current + 1;
    requestSequence.current = requestId;
    activeRequest.current = { requestId, flow, queryLength: searchText.length, startedAt };
    const revision = filterRevision.current;
    const rawQuery = searchText;

    sources.mutate({ text: rawQuery, filters: manualFilters.current, profile, touched: new Set(touchedFilters.current) }, {
      onError: () => {
        if (activeRequest.current?.requestId !== requestId) return;
        activeRequest.current = undefined;
        pendingSearch.current = undefined;
        track("error", { component: "recommendation", error_code: "RECOMMENDATION_REQUEST_FAILED" });
      },
      onSuccess: (loaded) => {
        // Ignore a late response from an older request. The request token is
        // intentionally not the funnel interaction id: that id only changes
        // once these results replace the cards on screen.
        const request = activeRequest.current;
        if (!request || request.requestId !== requestId) return;
        activeRequest.current = undefined;
        if (filterRevision.current !== revision) {
          setValidationError("分析期間篩選條件已變更，請再次搜尋以使用最新設定。");
          return;
        }
        const interactionId = recommendationRun.start();
        showNewSearch.current = true;
        pendingSearch.current = { interactionId, flow: request.flow, queryLength: request.queryLength, startedAt: request.startedAt };
        // Do not let the new interaction observe the previous cards during the
        // render between request completion and browser-side re-ranking.
        setLimit(PAGE_SIZE);
        setResults([]);
        setCandidateCount(0);
        setCatalog(loaded.catalog);
        setFilters(loaded.appliedFilters);
        setLastEmbedding({
          query: loaded.query,
          weeklyScores: loaded.weeklyScores,
          weeklyMatches: loaded.weeklyMatches,
          queryText: loaded.embeddingInput,
          rawQuery,
          plan: loaded.plan,
          courseIds: loaded.courseIds,
          vectors: loaded.vectors,
          dimension: loaded.dimension,
          assetWaitMs: loaded.assetWaitMs ?? 0,
          embeddingMs: loaded.embeddingMs ?? 0,
          assetState: loaded.assetState ?? "network",
          queryCacheState: loaded.queryCacheState ?? "unknown",
        });
      },
    });
  };

  if (!profile) return <EmptyState action="開始設定" body="設定系所與年級後，才能判斷課程限制並產生推薦。" href="/onboarding" title="先完成個人設定" variant="missing-prerequisite" />;

  const subjectInvalid = Boolean(validationError);
  const previousResults = Boolean(lastEmbedding && (loading || error || validationError || lastEmbedding.rawQuery !== searchText));
  const returnToSearch = () => {
    queryInput.current?.focus({ preventScroll: true });
    queryInput.current?.scrollIntoView({ block: "center" });
  };
  const jumpToResults = () => {
    const target = document.getElementById(results.length ? "recommendation-results" : "recommendation-filters");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  };
  const weekdayError = filters.preferredWeekdays.length ? undefined : <small className="field-error">請至少選擇一個星期</small>;
  const scopeControl = (
    <RecommendationScope profile={profile} value={readScope(filters, profile)}
      onChange={value => applyFilters(changeScope(filters, profile, value), { viaSwitch: true })} />
  );
  const panelProps = {
    scopeControl,
    activePlanName: activePlan?.name,
    courseTagOptions,
    relationOptions: facetOptions("relations"),
    teachingMethodOptions: facetOptions("teaching_methods"),
    assessmentOptions: facetOptions("assessments"),
    teachingLanguageOptions: facetOptions("teaching_languages"),
    materialLanguageOptions: facetOptions("material_languages"),
    divisionOptions: facetOptions("divisions"),
    departmentOptions: facetOptions("departments"),
    instructorOptions: facetOptions("teachers"),
    sectionOptions: facetOptions("sections"),
    profileDepartmentIdentity: profile.department_identity,
    highCreditOptions,
    individualCreditOptions,
    weekdayError,
  };

  return (
    <section className="page recommend-page" data-page="recommend">
      <Card className="recommend-query" variant="default">
        <Card.Content className="recommend-query-body">
          <h1><label htmlFor="subject-query">這學期想上什麼課？</label></h1>
          <p id="recommend-subject-help">{parseConditions
            ? "寫下想學什麼，也可以只寫條件，例如「不要星期五的課」。"
            : "輸入想學的主題。時間、學分等條件請用「手動篩選」設定。"}</p>
          <div className="recommend-composer">
            <TextArea
              ref={queryInput}
              aria-describedby={`recommend-subject-help recommend-privacy${subjectInvalid ? " recommend-subject-error" : ""}`}
              aria-invalid={subjectInvalid || undefined}
              fullWidth
              id="subject-query"
              maxLength={500}
              placeholder={parseConditions ? "例如，想用 Python 分析資料，不要早八" : "例如，用 Python 分析資料"}
              rows={2}
              value={interest}
              onChange={(event) => editInterest(event.target.value)}
            />
            <div className="recommend-query-actions">
              <Button ref={filterTrigger} aria-haspopup="dialog" aria-expanded={filterSurface !== null}
                className="recommend-manual min-h-11" variant="ghost" size="sm" onPress={openFilters}>
                <SlidersHorizontal aria-hidden="true" />
                手動篩選
                <CaretDown aria-hidden="true" />
              </Button>
              <Button className="min-h-11" isDisabled={!writable} isPending={loading} onPress={() => void recommend()}>
                {loading ? "分析中…" : error && !subjectInvalid ? "重試" : manualOnly ? "依條件找課" : "找課程"}
                {!loading && <ArrowRight aria-hidden="true" />}
              </Button>
            </div>
          </div>
          {subjectInvalid && <small className="field-error" role="alert" id="recommend-subject-error">{validationError}</small>}
          {!lastEmbedding && (
            <p className="recommend-scope" aria-live="polite">
              目前範圍 {scope.slice(0, 3).join(" · ") || "未設定篩選條件"}
              {scope.length > 3 && `，另有 ${scope.length - 3} 項條件`}
            </p>
          )}
          {manualOnly && (
            <div className="manual-search-note">
              只用手動條件，暫不判讀上方文字。
              <Button size="sm" variant="ghost" onPress={() => { setManualOnly(false); returnToSearch(); }}>恢復文字搜尋</Button>
            </div>
          )}
          {!lastEmbedding && !interest.trim() && (
            <div role="group" aria-label="找課範例" className="topic-examples">
              <span>試試看</span>
              {(parseConditions ? topicExamples : [topicExamples[0], "資料視覺化"]).map(example => (
                <Button className="topic-example min-h-11" key={example} size="sm" variant="secondary" onPress={() => {
                  track("feature_clicked", { feature: "use_topic_example" });
                  editInterest(example);
                  queryInput.current?.focus();
                }}>
                  {example}
                </Button>
              ))}
            </div>
          )}
          <p id="recommend-privacy">{parseConditions ? "搜尋文字會送交 AI 判讀。" : "搜尋文字只送到本站比對課程。"}系級、修課紀錄、收藏和課表只留在這台裝置。</p>
          {error && !subjectInvalid && (
            <div className="recommend-query-error" role="alert">
              <strong>推薦失敗</strong>　<span>{error}</span>
              {searchText && <Button className="min-h-11" variant="secondary" onPress={() => {
                sources.reset();
                setManualOnly(true);
                openFilters();
              }}>改用手動篩選</Button>}
              {lastEmbedding && <div>下方保留上一次的搜尋結果。</div>}
            </div>
          )}
          <div ref={statusRef} tabIndex={-1} role="status" aria-atomic="true" className="recommend-query-status">
            {loading ? "正在分析需求與比對課程…" : lastEmbedding && !error && !subjectInvalid && (
              previousResults ? "需求已修改，請再按「找課程」。下方仍是上一次的結果。" :
              results.length ? (
                <>
                  <span>共符合 {candidateCount} 門，顯示 {results.length} 門推薦。</span>
                  {results.some(item => item.alternatives?.length) && <small>同課程的不同班別合併顯示，可展開選擇。</small>}
                </>
              ) :
              "目前符合 0 門。"
            )}
          </div>
          {lastEmbedding && results.length > 0 && !loading && !previousResults && (
            <Button className="min-h-11 self-start" variant="ghost" size="sm" onPress={jumpToResults}>
              查看推薦結果
            </Button>
          )}
        </Card.Content>
      </Card>

      {SearchInspector && lastEmbedding?.rawQuery && (
        <Suspense fallback={null}>
          <SearchInspector original={lastEmbedding.rawQuery} plan={lastEmbedding.plan}
            usesWeeklyScores={Boolean(lastEmbedding.weeklyScores)}
            embeddingInput={lastEmbedding.queryText} cached={lastEmbedding.queryCacheState === "hit"}
            changed={lastEmbedding.rawQuery !== searchText || loading || Boolean(error)} />
        </Suspense>
      )}

      <div className="recommend-results">
        {lastEmbedding && scopeControl}
        {lastEmbedding && (
          <section aria-label="已套用的篩選條件" className="applied-filters" aria-live="polite" id="recommendation-filters" tabIndex={-1}>
            <TagGroup
              className="applied-filter-tags"
              selectionMode="none"
              onRemove={(keys: Set<Key>) => applyFilters(removeAppliedFilters(filters, highCreditOptions, [...keys].map(String), labelMaps))}
            >
              <Label>已套用 {filterCount} 項條件</Label>
              <TagGroup.List
                items={displayTags}
                renderEmptyState={() => <span className="applied-filter-note">目前沒有其他篩選條件</span>}
              >
                {(tag) => (
                  <Tag id={tag.id} textValue={tag.label}>
                    {tag.label}
                    {/* Explicit: React Aria's auto-rendered button is labelled
                        "Remove tag" in English on an otherwise zh-Hant page. */}
                    <Tag.RemoveButton aria-label={`移除條件：${tag.label}`} />
                  </Tag>
                )}
              </TagGroup.List>
            </TagGroup>
            <div className="applied-filter-actions">
              <Button
                className="min-h-11"
                isDisabled={filterCount === 0}
                size="sm"
                variant="tertiary"
                onPress={clearAllFilters}
              >
                清除全部
              </Button>
            </div>
          </section>
        )}

        {lastEmbedding && (
          <section aria-label={previousResults ? "上一次搜尋內容" : "本次搜尋內容"} className="search-execution-summary"
            id="recommendation-results" tabIndex={-1}>
            {saved?.lastEmbedding === lastEmbedding && saved.planVersion !== planVersion && filters.includeScheduleInfo && (
              <span>課表已變更，已依目前課表重新檢查衝堂。</span>
            )}
            {previousResults && <strong>以下為上一次的搜尋結果</strong>}
            <span><strong>{previousResults ? "上一次學科主題" : "本次學科主題"}</strong>{lastEmbedding.queryText || "只依條件篩選"}</span>
            {filters.assessmentStyle === "no_exams" && <span>「無考試」依官方評量資料判斷，實際安排仍以授課教師公告為準。</span>}
          </section>
        )}

        {lastEmbedding && lastEmbedding.plan.unsupported.length > 0 && (
          <StateAlert title="以下要求尚未套用" tone="warning">
            <ul>{lastEmbedding.plan.unsupported.map((message, index) => <li key={index}>{message}</li>)}</ul>
          </StateAlert>
        )}

        {loading && <LoadingSkeleton count={4} label="正在產生推薦，正在比對課程內容與你設定的修課條件。" variant="card-grid" />}
        {lastEmbedding && !results.length && !loading && !error && (
          <EmptyState
            action={relaxation?.label ?? "調整篩選條件"}
            body={relaxation ? "放寬這一項就能看到課程，其他條件會保留。" : "試著移除上方的一項條件，或打開手動篩選重新設定。"}
            headingLevel={2} live title="沒有符合全部條件的課程" variant="over-filtered"
            onAction={() => relaxation ? applyFilters(relaxation.filters) : openFilters()}>
            {lastEmbedding.queryText && <div className="empty-actions"><button type="button" onClick={returnToSearch}>修改主題</button></div>}
          </EmptyState>
        )}
        {/* The only place §4.6 allows `blur-fade`. `index` is the stagger
            step and BlurFade clamps it at 6, so the grid finishes inside
            ~460ms however many results came back. */}
        {/* The provider is the analytics boundary: inside it a card is a
            recommendation with a run and a position, outside it (探索課程) the
            same component is just a catalogue row and reports no funnel
            events at all. */}
        {passages.isError && results.length > 0 && (
          <p className="muted">暫時無法顯示相關週次，仍可查看課程詳情。
            <Button size="sm" variant="ghost" onPress={() => void passages.refetch()}>重新載入週次</Button>
          </p>
        )}
        <RecommendationSurface value={recommendationRun.surface}>
          <div className="course-grid">{results.map((item, index) => <RecommendationResult index={index} item={item} passages={passages.data} key={item.course.course_id} />)}</div>
        </RecommendationSurface>
        {results.length > 0 && (
          <div className="recommend-list-actions">
            {hasMore && <Button className="min-h-11" onPress={() => setLimit(current => current + PAGE_SIZE)}>顯示更多課程</Button>}
            <Button className="min-h-11" variant="secondary" onPress={openFilters}>調整篩選</Button>
            <Button className="min-h-11" variant="ghost" onPress={returnToSearch}>回到搜尋</Button>
          </div>
        )}
      </div>

      <Modal
        className="recommend-filter-modal"
        closeLabel="關閉完整篩選"
        open={filterSurface === "modal"}
        title="完整篩選條件"
        onClose={closeFilters}
      >
        <div className="recommend-filter-modal-summary">
          <span><strong>{filterCount}</strong> 項條件已即時套用</span>
          <Button
            className="min-h-11"
            aria-disabled={filterCount === 0}
            size="sm"
            variant="tertiary"
            onPress={() => { if (filterCount) clearAllFilters(); }}
          >
            清除全部
          </Button>
        </div>
        <FilterPanel {...panelProps} mode="modal" value={filters} onChange={applyFilters} />
      </Modal>

      <SideDrawer
        className="recommend-filter-sheet"
        open={filterSurface === "drawer"}
        title="完整篩選條件"
        onClose={closeFilters}
      >
        <div className="recommend-filter-modal-summary">
          <span><strong>{filterCount}</strong> 項條件已即時套用</span>
          <Button className="min-h-11" aria-disabled={filterCount === 0} size="sm" variant="tertiary" onPress={() => { if (filterCount) clearAllFilters(); }}>清除全部</Button>
        </div>
        <FilterPanel {...panelProps} mode="drawer" value={filters} onChange={applyFilters} />
      </SideDrawer>
    </section>
  );
}
