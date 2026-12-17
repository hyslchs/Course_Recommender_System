import { useEffect, useState } from "react";
import { ArrowSquareOut, Heart } from "@phosphor-icons/react";
import { Alert, Button, Card, Chip, Disclosure, Radio, RadioGroup, ToggleButton, Tooltip } from "@heroui/react";
import { getCourse } from "@/data/api";
import { useFetchCoursesByIds } from "@/data/queries";
import { deleteRecord, putRecord } from "@/data/db";
import { track, trackWithLegacy } from "@/analytics/client";
import { useRecommendationClick, useRecommendationSurface } from "@/analytics/recommendation";
import { useSearchResultClick, useSearchSurface } from "@/analytics/search";
import {
  courseConflicts,
  courseConflictCounts,
  evaluateEligibility,
  formatCourseStudyLevelLabel,
  getEligibilityRules,
  inferAudienceDepartment,
  inferAudienceGrade,
  inferCourseStudyLevel,
  meetingsConflict,
  meetingConflictCounts,
} from "@/domain/eligibility";
import { profileLevel } from "@/domain/recommendationScope";
import { classifyRecommendationCategory } from "@/domain/recommendation";
import { departmentRelation } from "@/domain/department";
import { describeConflicts } from "@/pages/schedule/conflictDetails";
import { coursesInPlan } from "@/domain/scheduleUtils";
import { formatMeetingsWithTime } from "@/domain/schedule";
import { useLocalDataState, useLocalRecords, useProfile } from "@/hooks/localData";
import { useSchedulePlans } from "@/hooks/useSchedulePlans";
import { ConfirmDialog, useFeedback } from "@/components/ui";
import { CategoryChip, EligibilityChip } from "./statusPresentation";
import type { CompletedCourse, Course, CourseSummary, Recommendation, SchedulePlan } from "@/domain/types";
import type { WeeklyPassage } from "@/domain/weeklyScores";

/** Syllabus field names the assistant may cite, as shown on a recommendation card. */
const assistantFieldLabels: Record<string, string> = {
  title: "課名／課號",
  skills: "技能與學習成果",
  objective: "課程目標",
  weekly_progress: "每週進度",
  prerequisite: "先修／加選備註",
  materials: "教材",
  history: "最近對話課程",
};

/**
 * A blocking prerequisite is a *reason* for `blocked_confirmed`, not a fifth
 * status, so it only replaces the wording — `EligibilityChip` still draws the
 * Prohibit glyph and the danger colour from the status itself.
 */
const PREREQUISITE_LABEL = "有擋修條件";

export function dcardCourseSearchUrl(courseName: string, teacher = ""): string {
  const query = [courseName, teacher].map((value) => value.trim()).filter(Boolean).join(" ");
  return `https://www.dcard.tw/search?forum=fju&query=${encodeURIComponent(query)}&tab=latest`;
}

function ExpandableText({ value }: { value: string }) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [value]);
  const canExpand = value.length > 180;
  return (
    <div className="course-card-long-text">
      <p className={!expanded && canExpand ? "course-card-clamped-text" : undefined}>{value}</p>
      {canExpand ? (
        <Button aria-expanded={expanded} className="details-expand-button min-h-11" size="sm" variant="ghost" onPress={() => setExpanded((current) => !current)}>
          {expanded ? "收合內容" : "查看完整內容"}
        </Button>
      ) : null}
    </div>
  );
}

type CardCourse = CourseSummary | Course;

export function formatCourseSearchCount(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "—";
}

export function CourseCard({ scheduleActionOnly, course, alternatives, rank, searchPosition, reasons, alternativeReasons, weeklyPassages, cautions, matchedFields, recommendationCategory }: {
  scheduleActionOnly?: boolean;
  course: CardCourse;
  alternatives?: CardCourse[];
  rank?: number;
  searchPosition?: number;
  reasons?: string[];
  alternativeReasons?: Recommendation["alternativeReasons"];
  weeklyPassages?: ReadonlyMap<string, WeeklyPassage>;
  cautions?: string[];
  matchedFields?: string[];
  recommendationCategory?: Recommendation["category"];
}) {
  // Context, not props: 25 cards used to mean 25 IndexedDB reads of each store
  // and a three-level `profile` prop drill (plan §6.3-1 and §6.3-2).
  const completed = useLocalRecords<CompletedCourse & { id: string }>("completedCourses");
  const favorites = useLocalRecords<{ id: string }>("favorites");
  const profile = useProfile();
  const { writable } = useLocalDataState();
  const { activePlan, selectPlan } = useSchedulePlans();
  const fetchCoursesByIds = useFetchCoursesByIds();
  const { notify } = useFeedback();
  const [pending, setPending] = useState<"favorite" | "completed" | "schedule" | "dismiss" | "">("");
  const [conflictRequest, setConflictRequest] = useState<{ plan: SchedulePlan; message: string }>();
  // `undefined` on 探索課程, where the card is a catalogue row rather than a
  // recommendation: the funnel events below then no-op instead of inventing a
  // run to attribute them to.
  const recommendationSurface = useRecommendationSurface();
  const searchSurface = useSearchSurface();
  const variants = [course, ...(alternatives ?? [])].filter((item, index, values) => values.findIndex((candidate) => candidate.course_id === item.course_id) === index);
  const [selectedCourseId, setSelectedCourseId] = useState(course.course_id);
  useEffect(() => setSelectedCourseId(course.course_id), [course.course_id]);
  const selectedCourse = variants.find((item) => item.course_id === selectedCourseId) ?? course;
  const passage = weeklyPassages?.get(selectedCourse.course_id);
  const selectedReasons = selectedCourse === course ? reasons : alternativeReasons?.[selectedCourse.course_id];
  const relation = departmentRelation(selectedCourse, profile);
  const recordRecommendationClick = useRecommendationClick(selectedCourse.course_id, rank, relation);
  const recordSearchResultClick = useSearchResultClick(selectedCourse.course_id, searchPosition);
  const addSource = recommendationSurface ? "recommendation" : searchSurface ? "search" : "manual";
  const [courseDetails, setCourseDetails] = useState<Record<string, Course>>({});
  const [detailLoadingFor, setDetailLoadingFor] = useState<string>();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailError, setDetailError] = useState("");
  const selectedDetail: Course | undefined = "sections" in selectedCourse
    ? selectedCourse
    : courseDetails[selectedCourse.course_id];
  const loadCourseDetail = async (courseId: string, force = false) => {
    const source = variants.find((item) => item.course_id === courseId);
    if (!force && courseDetails[courseId]) return;
    if (source && "sections" in source) {
      setCourseDetails((current) => ({ ...current, [courseId]: source }));
      return;
    }
    setDetailLoadingFor(courseId);
    setDetailError("");
    try {
      const detail = await getCourse(courseId);
      setCourseDetails((current) => ({ ...current, [courseId]: detail }));
    } catch (error) {
      setDetailError((error as Error).message || "無法載入課程詳細資料");
    } finally {
      setDetailLoadingFor(undefined);
    }
  };
  const selectedRecommendationCategory = recommendationCategory ? classifyRecommendationCategory(selectedCourse, profile) : undefined;
  const completedNames = new Set(completed.map((item) => item.courseName));
  const eligibility = evaluateEligibility(selectedCourse, profile, completedNames);
  const hasPrerequisiteBlock = eligibility.blocked.some((rule) => rule.kind === "course_prerequisite");
  const grade = inferAudienceGrade(selectedCourse);
  const higherGrade = rank && profile && grade && grade > profile.grade && inferCourseStudyLevel(selectedCourse) === profileLevel(profile);
  // Show the source wording for cross-department exceptions. An advisory note
  // alone cannot tell us whether a double major has received permission.
  const externalNote = selectedRecommendationCategory === "external_department" && eligibility.pending.find(
    rule => rule.kind === "manual_confirmation" && /外系|跨系|限本系/.test(rule.evidence),
  )?.evidence;
  const eligibilityCautions = hasPrerequisiteBlock
    ? ["本課程設有先修條件，請確認你是否已修畢。"]
    : eligibility.status === "blocked_confirmed"
      ? ["目前可能不符合修課資格，請展開查看規定。"]
      : eligibility.status === "needs_confirmation"
        ? [externalNote ? `加選備註「${externalNote}」` : "修課資格尚未能確認，建議先查看課綱或選課系統。"]
        : [];
  const courseCautions = [...new Set([...eligibilityCautions, ...(cautions ?? [])])];
  const favorite = favorites.some((item) => item.id === selectedCourse.course_id);
  const isCompleted = completed.some((item) => item.id === selectedCourse.course_id);
  const scheduled = Boolean(activePlan?.entries.some((item) => item.courseId === selectedCourse.course_id));

  const toggleFavorite = async () => {
    if (pending || !writable) return;
    setPending("favorite");
    track("feature_clicked", { feature: "toggle_favorite" });
    try {
      if (favorite) await deleteRecord("favorites", selectedCourse.course_id);
      else await putRecord("favorites", { id: selectedCourse.course_id, addedAt: new Date().toISOString() });
    } catch (error) { notify("收藏操作失敗：" + (error as Error).message, "error"); }
    finally { setPending(""); }
  };
  const toggleCompleted = async () => {
    if (pending || !writable) return;
    setPending("completed");
    track("feature_clicked", { feature: "mark_completed" });
    try {
      if (isCompleted) await deleteRecord("completedCourses", selectedCourse.course_id);
      else await putRecord("completedCourses", { id: selectedCourse.course_id, courseId: selectedCourse.course_id, courseName: selectedCourse.name_zh, continueLearning: false, addedAt: new Date().toISOString() });
    } catch (error) { notify("更新已修狀態失敗：" + (error as Error).message, "error"); }
    finally { setPending(""); }
  };
  const dismiss = async () => {
    if (pending || !writable) return;
    setPending("dismiss");
    track("feature_clicked", { feature: "dismiss_recommendation" });
    const id = selectedCourse.course_id;
    try {
      const addedAt = new Date().toISOString();
      await putRecord("dismissedCourses", { id, addedAt });
      notify("已從推薦中排除此課程", "success", { label: "復原", onAction: () => deleteRecord("dismissedCourses", id) });
    } catch (error) { notify("無法更新推薦偏好：" + (error as Error).message, "error"); }
    finally { setPending(""); }
  };
  const commitSchedule = async (plan: SchedulePlan) => {
    if (!writable) return;
    setPending("schedule");
    try {
      await putRecord("schedulePlans", { ...plan, entries: [...plan.entries, { courseId: selectedCourse.course_id, locked: false, originalSource: addSource, addedAt: new Date().toISOString() }], updatedAt: new Date().toISOString() });
      if (!activePlan) await selectPlan(plan.id);
      // Carries the result-set/run id when there is one, so impression → click
      // → add remains computable without turning it into a persistent user id.
      recommendationSurface?.markEngaged();
      const elapsedMs = recommendationSurface?.elapsedSinceReady() ?? searchSurface?.elapsedSinceReady();
      const position = rank ?? searchPosition;
      trackWithLegacy(
        "course_added",
        {
          course_id: selectedCourse.course_id,
          source: addSource,
          ...(position ? { position } : {}),
          department_relation: relation,
          ...(elapsedMs === undefined ? {} : { elapsed_ms: elapsedMs, elapsed_origin: recommendationSurface ? "recommendation_result" as const : "search_result" as const }),
        },
        { course_id: selectedCourse.course_id, source: addSource, ...(position ? { position } : {}) },
        { interactionId: recommendationSurface?.interactionId ?? searchSurface?.interactionId },
      );
      recommendationSurface?.recordAdd();
      notify("已加入「" + plan.name + "」");
    } catch (error) {
      track("error", { component: "schedule", error_code: "SCHEDULE_WRITE_FAILED" });
      notify("加入課表失敗：" + (error as Error).message, "error");
    }
    finally { setPending(""); setConflictRequest(undefined); }
  };
  const addSchedule = async () => {
    if (pending || scheduled || !writable) return;
    let plan = activePlan;
    if (!plan) plan = { id: crypto.randomUUID(), name: "我的課表", entries: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    let scheduledCourses: Course[];
    try {
      scheduledCourses = coursesInPlan(await fetchCoursesByIds(plan.entries.map((entry) => entry.courseId)), plan);
    } catch (error) {
      notify("無法檢查目前課表：" + (error as Error).message, "error");
      return;
    }
    const courseConflict = courseConflicts(selectedCourse, scheduledCourses);
    const fixedConflict = meetingsConflict(selectedCourse.meetings, (plan.fixedEntries ?? []).flatMap((entry) => entry.meetings));
    const courseCounts = courseConflictCounts(selectedCourse, scheduledCourses);
    const fixedCounts = meetingConflictCounts(selectedCourse.meetings, (plan.fixedEntries ?? []).flatMap((entry) => entry.meetings));
    if (courseConflict.conflict || fixedConflict.conflict) {
      // A count, not the two courses. How often students hit a clash is the
      // product question; *which* two courses clash would be a fragment of
      // their timetable.
      trackWithLegacy("schedule_conflict", { actual_conflict_count: courseCounts.actual + fixedCounts.actual, uncertain_conflict_count: courseCounts.uncertain + fixedCounts.uncertain, action: "course_added" }, { conflict_count: 1, action: "course_added" });
      setConflictRequest({ plan, message: (describeConflicts(selectedCourse, scheduledCourses, plan.fixedEntries) || "這門課與目前課表衝堂。") + "仍要加入嗎？" }); return;
    }
    if (courseConflict.uncertain || fixedConflict.uncertain) {
      trackWithLegacy("schedule_conflict", { actual_conflict_count: courseCounts.actual, uncertain_conflict_count: Math.max(1, courseCounts.uncertain + fixedCounts.uncertain), action: "course_added" }, { conflict_count: 1, action: "course_added" });
      setConflictRequest({ plan, message: (describeConflicts(selectedCourse, scheduledCourses, plan.fixedEntries) || "週次資料不完整，可能衝堂。") + "仍要加入嗎？" }); return;
    }
    await commitSchedule(plan);
  };
  const cancelConflict = () => {
    track("schedule_conflict_action", { action: "cancel_add" });
    setConflictRequest(undefined);
  };
  const keepConflict = () => {
    track("schedule_conflict_action", { action: "keep_conflict" });
    if (conflictRequest) void commitSchedule(conflictRequest.plan);
  };
  const scheduleAction = (
    <>
        <Button className="min-h-11" isDisabled={scheduled || !writable} isPending={pending === "schedule"} onPress={() => void addSchedule()}>
          {scheduled ? "已加入課表" : pending === "schedule" ? "加入中…" : "加入 " + (activePlan?.name ?? "我的課表")}
        </Button>
        <ConfirmDialog busy={pending === "schedule"} confirmLabel="仍要加入" description={<p>{conflictRequest?.message}</p>} onCancel={cancelConflict} onConfirm={keepConflict} open={Boolean(conflictRequest)} title="確認加入課表" />
    </>
  );
  if (scheduleActionOnly) return scheduleAction;

  const compact = rank !== undefined;
  const counts = (
    <>
          <span className="course-search-count">可選課人數：{formatCourseSearchCount(selectedCourse.course_search_counts?.selectable_count)}</span>
          <span className="course-search-count">外系人數：{formatCourseSearchCount(selectedCourse.course_search_counts?.external_count)}</span>
    </>
  );
  const tags = (
    <>
        {selectedCourse.course_tags?.length ? <div aria-label="官方課程標籤" className="official-course-tags">{selectedCourse.course_tags.map((tag) => <Chip key={tag.code} color="accent" variant="soft">{tag.label_zh}</Chip>)}</div> : null}
    </>
  );
  const reasonsPanel = (
    <>
        {passage || selectedReasons?.length ? (
          <div className="recommendation-reasons">
            <strong>為什麼推薦這堂？</strong>
            {passage && (
              <div className="weekly-passage">
                <div className="weekly-passage-heading">
                  <span>第 {passage.weeks.join("、")} 週</span>
                  與搜尋主題最接近的進度
                </div>
                <ExpandableText key={selectedCourse.course_id} value={passage.text} />
              </div>
            )}
            {selectedReasons?.length ? (
              <ul className="reasons">{selectedReasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
            ) : null}
          </div>
        ) : null}
        {matchedFields?.length ? <p className="matched-fields">參考課綱：{matchedFields.map((field) => assistantFieldLabels[field] ?? field).join("、")}</p> : null}
    </>
  );
  const secondaryActions = (
    <>
        <Button className="min-h-11" isDisabled={!writable} isPending={pending === "completed"} onPress={() => void toggleCompleted()} variant="secondary">
          {pending === "completed" ? "更新中…" : isCompleted ? "取消已修" : "標記已修"}
        </Button>
        <Button className="quiet min-h-11" isDisabled={!writable} isPending={pending === "dismiss"} onPress={() => void dismiss()} variant="ghost">
          {pending === "dismiss" ? "處理中…" : "不感興趣"}
        </Button>
        <a className="dcard-review-link button-link" href={dcardCourseSearchUrl(selectedCourse.name_zh, selectedCourse.teacher)} rel="noreferrer" target="_blank" onClick={() => { track("feature_clicked", { feature: "open_dcard_reviews" }); recordRecommendationClick(); recordSearchResultClick(); }}><span>到 Dcard 查詢課程評價</span><ArrowSquareOut aria-hidden="true" /></a>
    </>
  );
  const favoriteLabel = favorite ? "取消收藏課程" : "收藏課程";
  return (
    <Card className={compact ? "course-card course-card-compact" : "course-card"} render={(props) => <article {...props} />} variant="default">
      <Card.Header className="course-card-header">
        <div className="course-top">
          {rank && <span className="rank">#{rank}</span>}
          {selectedRecommendationCategory && <CategoryChip category={selectedRecommendationCategory} />}
          <EligibilityChip hideWhenNoKnown overrideLabel={hasPrerequisiteBlock ? PREREQUISITE_LABEL : undefined} status={eligibility.status} />
          {/* Icon-only control, so the name lives in `aria-label` and the Tooltip
              is the sighted-pointer mirror of it — not a substitute (§4.3). The
              delays are passed explicitly rather than read from
              `--tooltip-delay`, which resolves to "" under jsdom. */}
          <Tooltip closeDelay={300} delay={700}>
            <ToggleButton aria-label={favoriteLabel} className="heart min-h-11 min-w-11" isDisabled={!writable} isIconOnly isSelected={favorite} onChange={() => void toggleFavorite()} variant="ghost">
              <Heart aria-hidden="true" weight={favorite ? "fill" : "regular"} />
            </ToggleButton>
            <Tooltip.Content className="course-card-tooltip">{favoriteLabel}</Tooltip.Content>
          </Tooltip>
        </div>
        <Card.Title render={(props) => <h2 {...props} />}>{selectedCourse.name_zh}</Card.Title>
        {!compact && <Card.Description>{selectedCourse.name_en}</Card.Description>}
      </Card.Header>
      <Card.Content>
        <div className="meta">
          <span className="study-level-badge">{formatCourseStudyLevelLabel(selectedCourse)}{higherGrade ? ` · 開給 ${grade} 年級` : ""}</span>
          <span>{selectedCourse.official_department_label ?? selectedCourse.department_display ?? inferAudienceDepartment(selectedCourse)}</span>
          <span>{selectedCourse.teacher || "教師未定"}</span>
          <span>{selectedCourse.credits} 學分</span>
          <span>{selectedCourse.required_elective_name}</span>
          {!compact && counts}
        </div>
        {!compact && tags}
        <p className="meeting">{formatMeetingsWithTime(selectedCourse)}</p>
        {variants.length > 1 && (
          <Disclosure className="course-variants">
            <Disclosure.Heading>
              <Disclosure.Trigger className="course-disclosure-trigger">
                可選的班別／共同開課項目（{variants.length} 個）
                <Disclosure.Indicator />
              </Disclosure.Trigger>
            </Disclosure.Heading>
            <Disclosure.Content>
              {/* Was five `aria-pressed` buttons — a set of toggles that were in
                  truth mutually exclusive, with no group semantics and no arrow-key
                  navigation. A radio group says "pick exactly one" in the a11y tree
                  and gets roving tabindex for free. */}
              <RadioGroup aria-label="選擇班別／共同開課項目" className="variant-list" onChange={(id) => {
                setSelectedCourseId(id);
                if (detailsOpen) void loadCourseDetail(id);
              }} value={selectedCourse.course_id} variant="secondary">
                {variants.map((variant) => {
                  const variantEligibility = evaluateEligibility(variant, profile, completedNames);
                  const variantPrerequisite = variantEligibility.blocked.some((rule) => rule.kind === "course_prerequisite");
                  return (
                    <Radio key={variant.course_id} value={variant.course_id}>
                      <Radio.Content>
                        <Radio.Control><Radio.Indicator /></Radio.Control>
                        <span className="variant-option">
                          <strong>{variant.official_department_label ?? variant.department_display ?? inferAudienceDepartment(variant)}</strong>
                          <span>{variant.teacher || "教師未定"} · {formatMeetingsWithTime(variant)}</span>
                          <EligibilityChip hideWhenNoKnown overrideLabel={variantPrerequisite ? PREREQUISITE_LABEL : undefined} status={variantEligibility.status} />
                        </span>
                      </Radio.Content>
                    </Radio>
                  );
                })}
              </RadioGroup>
            </Disclosure.Content>
          </Disclosure>
        )}
        {!compact && reasonsPanel}
        {/* Was a `role="note"` div coloured amber. `Alert status="warning"` adds
            the indicator glyph, so the severity is not colour-only. `role="status"`
            keeps it polite: nothing here is an error the student caused. */}
        {courseCautions.length ? (
          <Alert className="cautions" role="status" status="warning">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>修課前請確認</Alert.Title>
              {/* Explicit type argument: `render` alone does not drive the
                  element generic, which defaults to "span" and then fights the
                  `<ul>` ref type. */}
              <Alert.Description<"ul"> render={(props) => <ul {...props} />}>{courseCautions.map((caution) => <li key={caution}>{caution}</li>)}</Alert.Description>
            </Alert.Content>
          </Alert>
        ) : null}
        {/* Opening the syllabus panel is what "clicked this recommendation"
            means here: it is the student choosing to read the course, and it is
            the only in-card action that is about the result rather than about
            their own lists. Favourite/已修/不感興趣 stay `feature_clicked` — folding
            them into CTR would make the ratio mean nothing in particular. */}
        <Disclosure
          className="course-details"
          onExpandedChange={(expanded) => {
            setDetailsOpen(expanded);
            if (!expanded) return;
            track("feature_clicked", { feature: "open_course_detail" });
            recordRecommendationClick();
            recordSearchResultClick();
            void loadCourseDetail(selectedCourse.course_id);
          }}
        >
          <Disclosure.Heading>
            <Disclosure.Trigger className="course-disclosure-trigger">
              查看課綱與判斷依據
              <Disclosure.Indicator />
            </Disclosure.Trigger>
          </Disclosure.Heading>
          <Disclosure.Content>
            {compact && (
              <>
                {selectedCourse.name_en && <p>{selectedCourse.name_en}</p>}
                <div className="meta">{counts}</div>
                {tags}
                {reasonsPanel}
                <div className="card-actions">{secondaryActions}</div>
              </>
            )}
            {!selectedDetail && detailLoadingFor === selectedCourse.course_id ? (
              <p role="status">正在載入課綱詳細資料…</p>
            ) : !selectedDetail && detailError ? (
              <div role="alert">
                <p>課綱詳細資料載入失敗：{detailError}</p>
                <Button className="min-h-11" onPress={() => void loadCourseDetail(selectedCourse.course_id, true)} variant="secondary">重試</Button>
              </div>
            ) : selectedDetail ? <div className="details">
              {/* h4, not h3: `Disclosure.Heading` is itself the h3 under the card's h2. */}
              <h4>課程目標</h4>
              <ExpandableText value={selectedDetail.sections.objective || "未提供"} />
              {selectedCourse.prerequisite && <><h4>先備知識</h4><ExpandableText value={selectedCourse.prerequisite} /></>}
              {getEligibilityRules(selectedDetail).map((rule, index) => <div className="evidence" key={rule.kind + "-" + index}><strong>{rule.message}</strong><ExpandableText value={rule.evidence} /></div>)}
              <a className="outline-link button-link" href={selectedCourse.source_url} rel="noreferrer" target="_blank" onClick={() => { track("feature_clicked", { feature: "open_official_syllabus" }); recordRecommendationClick(); recordSearchResultClick(); }}><span>{selectedCourse.has_outline === false ? "暫無課綱，查詢校方課表" : "開啟官方課綱"}</span><ArrowSquareOut aria-hidden="true" /></a>
            </div>
            : <p role="status">展開後載入課綱詳細資料。</p>
            }
          </Disclosure.Content>
        </Disclosure>
      </Card.Content>
      {/* `isPending` rather than `disabled`: React Aria keeps the button focusable
          and announces the state change, where `disabled` drops it out of the tab
          order mid-interaction. `min-h-11` restores the 44px touch target §5.3
          asks for — HeroUI's `md` button is 40px, and 36px from `md:` up. */}
      <Card.Footer className="card-actions">
        {scheduleAction}
        {!compact && secondaryActions}
      </Card.Footer>
    </Card>
  );
}
