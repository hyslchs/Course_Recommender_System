import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecommendPage } from "./RecommendPage";
import { ProfileContext } from "@/hooks/localData";
import { SchedulePlanContext } from "@/hooks/useSchedulePlans";
import type { Profile, SchedulePlan } from "@/domain/types";

const apiMocks = vi.hoisted(() => ({
  getFeatures: vi.fn(),
  parseSearchPlan: vi.fn(),
  embedQuery: vi.fn(),
  embedQueryDetailed: vi.fn(),
  getWeeklyPassages: vi.fn(),
  getCatalog: vi.fn(),
  getEmbeddingBundle: vi.fn(),
  preloadRecommendationAssets: vi.fn(),
  getFacets: vi.fn(),
  getRecommendationAssetState: vi.fn(),
}));
const dbMocks = vi.hoisted(() => ({ getAllRecords: vi.fn(), putRecord: vi.fn() }));
const rankMock = vi.hoisted(() => vi.fn());
const trackMock = vi.hoisted(() => vi.fn());

vi.mock("@/data/api", () => apiMocks);
vi.mock("@/data/db", () => dbMocks);
vi.mock("@/domain/recommendation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/domain/recommendation")>()),
  rankCoursesWithDiagnostics: rankMock,
}));
// Only `track` is replaced; the session and interaction-id helpers stay real, so
// the ids asserted below are the ones the app would really mint.
vi.mock("@/analytics/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/analytics/client")>()),
  track: trackMock,
}));
// The card is not under test here and needs a fully-formed Course to render.
vi.mock("@/components/CourseCard", () => ({
  CourseCard: ({ course }: { course: { course_id: string } }) => <div data-testid="card">{course.course_id}</div>,
}));

const profile: Profile = {
  id: "current", division: "日間部", department: "測試系", grade: 1, admissionYear: 115,
  interests: "", preferredWeekdays: [1, 2, 3], updatedAt: "now",
};
const plan: SchedulePlan = { id: "plan", name: "測試方案", entries: [], createdAt: "now", updatedAt: "now" };

/** Just enough shape for the page; `CourseCard` is stubbed above. */
function fakeRecommendations(count: number) {
  return {
    candidateCount: count,
    recommendations: Array.from({ length: count }, (_, index) => ({
      course: { course_id: `C${index}` },
      alternatives: [],
      reasons: [],
      category: "home_elective",
    })),
  };
}

const eventsNamed = (name: string) => trackMock.mock.calls.filter(([event]) => event === name);

async function runSearch(user: ReturnType<typeof userEvent.setup>, topic: string) {
  const field = screen.getByRole("textbox", { name: "這學期想上什麼課？" });
  await user.clear(field);
  await user.type(field, topic);
  await user.click(screen.getByRole("button", { name: "找課程" }));
}

describe("recommend page analytics", () => {
  let client: QueryClient;
  function mountPage(activePlan = plan, current = profile) {
    return render(
      <QueryClientProvider client={client}>
        <ProfileContext.Provider value={current}>
          <SchedulePlanContext.Provider value={{ plans: [activePlan], activePlan, selectPlan: async () => undefined }}>
            <RecommendPage />
          </SchedulePlanContext.Provider>
        </ProfileContext.Provider>
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getFeatures.mockResolvedValue({ search_plan_enabled: true });
    apiMocks.parseSearchPlan.mockImplementation(async (text: string) => ({ semanticQuery: text, filters: [], unsupported: [], options: {}, version: "test" }));
    apiMocks.getFacets.mockResolvedValue({});
    apiMocks.getCatalog.mockResolvedValue([]);
    apiMocks.getEmbeddingBundle.mockResolvedValue({
      manifest: {}, index: { course_ids: [], dimension: 1 }, vectors: new Float32Array(),
    });
    apiMocks.preloadRecommendationAssets.mockResolvedValue({
      catalog: [], courseIds: [], vectors: new Float32Array(), dimension: 1,
      manifest: {},
    });
    apiMocks.embedQuery.mockResolvedValue(new Float32Array([1]));
    apiMocks.embedQueryDetailed.mockResolvedValue({
      vector: new Float32Array([1]), modelVersion: "test", dimension: 1,
      queryCacheState: "miss", requestMs: 0,
    });
    apiMocks.getRecommendationAssetState.mockReturnValue("prefetched");
    dbMocks.getAllRecords.mockResolvedValue([]);
    dbMocks.putRecord.mockResolvedValue(undefined);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mountPage();
  });
  afterEach(() => cleanup());

  it("matches the original topic without calling the disabled parser", async () => {
    client.setQueryData(["features"], { search_plan_enabled: false });
    rankMock.mockReturnValue(fakeRecommendations(1));
    await screen.findByText(/時間、學分等條件請用/);
    await runSearch(userEvent.setup(), "Python");
    await screen.findByText("C0");
    expect(apiMocks.parseSearchPlan).not.toHaveBeenCalled();
    expect(apiMocks.embedQueryDetailed).toHaveBeenCalledWith("Python");
  });

  it("keeps manual scope changes across queries without remembering AI-only conditions", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(1));
    apiMocks.parseSearchPlan.mockResolvedValueOnce({
      semanticQuery: "統計", version: "test", unsupported: [],
      filters: [
        { field: "weekdays", operator: "exclude", values: ["2"], source: "排除週二" },
        { field: "studyLevelScope", operator: "include", values: ["all"], source: "研究所也可以" },
        { field: "departmentScope", operator: "include", values: ["home"], source: "只看本系" },
      ],
      options: {
        weekdays: ["1", "2", "3"].map(value => ({ value })),
        studyLevelScope: [{ value: "all" }], departmentScope: [{ value: "home" }],
      },
    });
    await runSearch(user, "統計，只看本系，研究所也可以，排除週二");
    await screen.findByText("C0");
    expect(rankMock.mock.calls.at(-1)?.[0].preferredWeekdays).toEqual([1, 3]);
    expect(screen.getByRole("switch", { name: "研究所" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "外系課程" })).not.toBeChecked();
    expect(dbMocks.putRecord).not.toHaveBeenCalledWith("recommendationPreferences", expect.anything());
    await user.click(screen.getByRole("switch", { name: "比我年級高的課" }));
    expect(dbMocks.putRecord).toHaveBeenCalledWith("recommendationPreferences", expect.objectContaining({
      switches: { higher: false, crossLevel: false, external: true, crossDivision: false },
    }));
    expect(apiMocks.parseSearchPlan).toHaveBeenCalledTimes(1);
    expect(apiMocks.embedQueryDetailed).toHaveBeenCalledTimes(1);
    await runSearch(user, "會計");
    await waitFor(() => expect(screen.getByRole("switch", { name: "研究所" })).not.toBeChecked());
    expect(screen.getByRole("switch", { name: "外系課程" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "比我年級高的課" })).not.toBeChecked();
    expect(rankMock.mock.calls.at(-1)?.[0].preferredWeekdays).toEqual([1, 2, 3]);
  });

  it("restores results, draft and filters on return without resending the query", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(2));
    await user.click(screen.getByRole("button", { name: "手動篩選" }));
    await user.click(await screen.findByRole("switch", { name: "避開衝堂" }));
    await user.keyboard("{Escape}");
    await runSearch(user, "心理學");
    await screen.findByText("C1");
    await user.type(screen.getByRole("textbox", { name: "這學期想上什麼課？" }), "入門");
    cleanup();
    mountPage({ ...plan, updatedAt: "changed" });
    await screen.findByText("C1");
    expect(screen.getByText(/課表已變更/)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "這學期想上什麼課？" })).toHaveValue("心理學入門");
    expect(apiMocks.parseSearchPlan).toHaveBeenCalledTimes(1);
    expect(eventsNamed("search")).toHaveLength(1);
    cleanup();
    mountPage(plan, { ...profile, updatedAt: "other" });
    expect(screen.queryByTestId("card")).not.toBeInTheDocument();
  });

  it("switches to filters without losing the failed sentence or resending it", async () => {
    const user = userEvent.setup();
    apiMocks.parseSearchPlan.mockRejectedValue(new Error("判讀暫停"));
    rankMock.mockReturnValue(fakeRecommendations(1));
    await runSearch(user, "學剪輯");
    await user.click(await screen.findByRole("button", { name: "改用手動篩選" }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "依條件找課" }));
    await screen.findByText("C0");
    expect(rankMock.mock.calls.at(-1)?.[0].filterOnly).toBe(true);
    expect(apiMocks.parseSearchPlan).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "這學期想上什麼課？" })).toHaveValue("學剪輯");
  });

  it("loads further results without another search or a second run", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(21));
    await runSearch(user, "資料科學");
    const more = await screen.findByRole("button", { name: "顯示更多課程" });
    expect(screen.getAllByTestId("card")).toHaveLength(20);
    await user.click(more);
    await screen.findByText("C20");
    expect(screen.queryByRole("button", { name: "顯示更多課程" })).toBeNull();
    expect(eventsNamed("search")).toHaveLength(1);
  });

  it("reports one search per run, carrying the length of the query and never the query", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(3));
    await runSearch(user, "資料分析");

    await waitFor(() => expect(eventsNamed("search")).toHaveLength(1));
    const [, data, context] = eventsNamed("search")[0];
    expect(data).toMatchObject({
      search_mode: "semantic", query_length: 4, result_count: 3,
      asset_state: "prefetched", query_cache_state: "miss",
    });
    expect(data.latency_ms).toBeGreaterThanOrEqual(0);
    expect(data.total_ms).toBe(data.latency_ms);
    expect(data.asset_wait_ms).toBeGreaterThanOrEqual(0);
    expect(data.embedding_ms).toBeGreaterThanOrEqual(0);
    expect(data.ranking_ms).toBeGreaterThanOrEqual(0);
    expect(context.interactionId).toMatch(/^rec_/);
    // The text the student typed appears in no event, in any field.
    expect(JSON.stringify(trackMock.mock.calls)).not.toContain("資料分析");
  });

  /**
   * The regression this file exists for.
   *
   * Opening a run re-renders, and the re-rank effect depends on the run — so a
   * run opened at *request* time made the effect fire against the results still
   * on screen, and the second search reported the first search's result count
   * with a near-zero latency. The run is now opened in `onSuccess`, batched with
   * the new embedding.
   */
  it("reports the new result count on a second search, not the previous one", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(3));
    await runSearch(user, "資料分析");
    await waitFor(() => expect(eventsNamed("search")).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByTestId("card")).toHaveLength(3));

    rankMock.mockReturnValue(fakeRecommendations(7));
    await runSearch(user, "行銷");
    await waitFor(() => expect(eventsNamed("search")).toHaveLength(2));
    expect(eventsNamed("search")[1][1]).toMatchObject({ result_count: 7, query_length: 2 });
    // And the two runs are distinct interactions, so their funnels do not merge.
    expect(eventsNamed("search")[1][2].interactionId).not.toBe(eventsNamed("search")[0][2].interactionId);
  });

  it("loads only winning passages for displayed sections and drops them on filter-only searches", async () => {
    apiMocks.preloadRecommendationAssets.mockResolvedValue({
      catalog: [], courseIds: ["C0", "C1", "C2"], vectors: new Float32Array([1, 1, 1]), dimension: 1,
      manifest: { files: { "embedding-index.json": { sha256: "i" }, "course-embeddings.f32": { sha256: "v" } } },
    });
    apiMocks.embedQueryDetailed.mockResolvedValue({
      vector: new Float32Array([1]), weekly: { index_sha256: "i", embeddings_sha256: "v", scores: [0.5, 0.7, 0.1],
        passage_slots: [0, 20, 38], passage_version: "test" },
      modelVersion: "test", dimension: 1, queryCacheState: "miss", requestMs: 0,
    });
    apiMocks.getWeeklyPassages.mockResolvedValue([
      { course_id: "C0", weeks: [2], text: "土壤" }, { course_id: "C1", weeks: [3], text: "肥料" },
    ]);
    const result = fakeRecommendations(1);
    rankMock.mockReturnValue({ ...result, recommendations: [{ ...result.recommendations[0], alternatives: [{ course_id: "C1" }] }] });
    const user = userEvent.setup();
    await runSearch(user, "土壤與肥料");
    await waitFor(() => expect(apiMocks.getWeeklyPassages).toHaveBeenCalledWith("test", [0, 20], expect.anything()));
    apiMocks.parseSearchPlan.mockResolvedValue({ semanticQuery: "", filters: [], unsupported: [], options: {}, version: "test" });
    await runSearch(user, "星期五");
    await waitFor(() => expect(rankMock.mock.calls.at(-1)?.[0].filterOnly).toBe(true));
    expect(apiMocks.getWeeklyPassages).toHaveBeenCalledTimes(1);
    expect(apiMocks.embedQueryDetailed).toHaveBeenCalledTimes(1);
  });

  it("parses the original sentence and embeds only its topic, with removable shared tags", async () => {
    apiMocks.preloadRecommendationAssets.mockResolvedValue({
      catalog: [], courseIds: ["X"], vectors: new Float32Array([1]), dimension: 1,
      manifest: { files: { "embedding-index.json": { sha256: "i" }, "course-embeddings.f32": { sha256: "v" } } },
    });
    apiMocks.embedQueryDetailed.mockResolvedValue({
      vector: new Float32Array([1]), weekly: { index_sha256: "i", embeddings_sha256: "v", scores: [0.42] },
      modelVersion: "test", dimension: 1, queryCacheState: "miss", requestMs: 0,
    });
    apiMocks.parseSearchPlan.mockResolvedValue({
      semanticQuery: "NLP", version: "test", unsupported: ["適合新手尚未套用"],
      filters: [{ field: "weekdays", values: ["5"], operator: "include", source: "星期五" }],
      options: { weekdays: [{ value: "5", label: "星期五" }] },
    });
    rankMock.mockReturnValue(fakeRecommendations(1));
    const user = userEvent.setup();
    await runSearch(user, "星期五的 NLP，最好適合新手");
    await waitFor(() => expect(eventsNamed("search")).toHaveLength(1));
    expect(apiMocks.parseSearchPlan).toHaveBeenCalledWith("星期五的 NLP，最好適合新手");
    expect(apiMocks.embedQueryDetailed).toHaveBeenCalledWith("NLP");
    expect(rankMock.mock.calls.at(-1)?.[0].weeklyScores).toEqual([0.42]);
    expect(rankMock.mock.calls.at(-1)?.[0].preferredWeekdays).toEqual([5]);
    expect(screen.getByText("適合新手尚未套用")).toBeInTheDocument();
    const region = within(screen.getByRole("region", { name: "已套用的篩選條件" }));
    const tag = region.getByText("星期五").closest("[data-slot='tag']") as HTMLElement;
    await user.click(within(tag).getByRole("button"));
    expect(rankMock.mock.calls.at(-1)?.[0].weeklyScores).toEqual([0.42]);
    expect(apiMocks.embedQueryDetailed).toHaveBeenCalledTimes(1);
    expect(rankMock.mock.calls.at(-1)?.[0].includeNonPreferredWeekdays).toBe(true);
    await user.click(screen.getByRole("button", { name: "找課程" }));
    expect(apiMocks.parseSearchPlan).toHaveBeenCalledTimes(1);
    expect(rankMock.mock.calls.at(-1)?.[0].includeNonPreferredWeekdays).toBe(true);
  });

  it("shows the original sources and the actual embedding request without re-parsing on edits", async () => {
    const original = "想學人工智慧，星期五不行，最好不要考試，但有也沒關係";
    apiMocks.parseSearchPlan.mockResolvedValue({
      semanticQuery: "  人工智慧  ", version: "test", unsupported: ["無考試偏好未套用"],
      topicSources: ["人工智慧"], preferenceSources: ["最好不要考試,但有也沒關係"],
      filters: [{ field: "weekdays", values: ["5"], operator: "exclude", source: "星期五不行" }],
      options: { weekdays: [{ value: "1", label: "星期一" }, { value: "5", label: "星期五" }] },
    });
    rankMock.mockReturnValue(fakeRecommendations(1));
    const user = userEvent.setup();
    await runSearch(user, original);
    const panel = await screen.findByLabelText("搜尋語句判讀");
    expect(panel.querySelector("blockquote")?.textContent).toBe(original);
    expect(panel.querySelector("mark[data-kind=topic]")).toHaveTextContent("人工智慧");
    expect(panel.querySelector("mark[data-kind=required]")).toHaveTextContent("星期五不行");
    expect(panel.querySelector("mark[data-kind=preference]")).toHaveTextContent("最好不要考試，但有也沒關係");
    expect(panel).toHaveTextContent("排除星期五");
    expect(panel).toHaveTextContent("未篩選或加權");
    expect(panel.querySelector("code")?.textContent).toBe(apiMocks.embedQueryDetailed.mock.calls[0][0]);
    expect(apiMocks.embedQueryDetailed).toHaveBeenCalledWith("人工智慧");
    await user.clear(screen.getByRole("textbox", { name: "這學期想上什麼課？" }));
    expect(panel).toHaveTextContent("上一次成功判讀");
    expect(panel.querySelector("blockquote")?.textContent).toBe(original);
    await user.click(within(panel).getByText("搜尋語句判讀"));
    expect(panel).not.toHaveAttribute("open");
    expect(apiMocks.parseSearchPlan).toHaveBeenCalledTimes(1);
    expect(apiMocks.embedQueryDetailed).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(trackMock.mock.calls)).not.toContain("人工智慧");
  });

  it("allows a filter-only sentence without requesting a topic embedding", async () => {
    apiMocks.parseSearchPlan.mockResolvedValue({
      semanticQuery: "", version: "test", unsupported: [],
      filters: [{ field: "weekdays", values: ["5"], operator: "include", source: "星期五" }],
      options: { weekdays: [{ value: "5", label: "星期五" }] },
    });
    rankMock.mockReturnValue(fakeRecommendations(1));
    await runSearch(userEvent.setup(), "星期五");
    await waitFor(() => expect(eventsNamed("search")).toHaveLength(1));
    expect(apiMocks.embedQueryDetailed).not.toHaveBeenCalled();
    expect(apiMocks.embedQuery).not.toHaveBeenCalled();
    expect(apiMocks.preloadRecommendationAssets.mock.calls).toEqual([["filter"]]);
    expect(rankMock.mock.calls.at(-1)?.[0]).toMatchObject({ filterOnly: true, preferredWeekdays: [5] });
    expect(screen.getByText("只依條件篩選")).toBeInTheDocument();
    expect(await screen.findByLabelText("搜尋語句判讀")).toHaveTextContent("未呼叫，這次只套用篩選");
  });

  it("does not embed or change filters when sentence parsing fails", async () => {
    apiMocks.parseSearchPlan.mockRejectedValue(new Error("無法判讀，請重試"));
    await runSearch(userEvent.setup(), "奇怪的句子");
    await screen.findByText("無法判讀，請重試");
    expect(apiMocks.embedQueryDetailed).not.toHaveBeenCalled();
    expect(rankMock).not.toHaveBeenCalled();
    expect(screen.getByText(/週一至週三/)).toBeInTheDocument();
  });

  it("turns the example into removable day and credit filters and preserves the profile", async () => {
    const user = userEvent.setup();
    const sentence = "只找 2 學分的課，星期五不能上課";
    apiMocks.parseSearchPlan.mockResolvedValue({
      semanticQuery: "", version: "test", unsupported: [],
      filters: [
        { field: "weekdays", values: ["5"], operator: "exclude", source: "星期五不能上課" },
        { field: "creditFilters", values: ["2"], operator: "include", source: "2 學分" },
      ],
      options: {
        weekdays: [1, 2, 3, 4, 5, 6, 7].map(day => ({ value: String(day) })),
        creditFilters: [{ value: "2" }],
      },
    });
    rankMock.mockReturnValue(fakeRecommendations(1));
    await user.click(screen.getByRole("button", { name: "手動篩選" }));
    await user.click(await screen.findByRole("button", { name: "星期五", pressed: false }));
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: sentence }));
    await user.click(screen.getByRole("button", { name: "找課程" }));
    const tags = within(await screen.findByRole("region", { name: "已套用的篩選條件" }));
    expect(apiMocks.parseSearchPlan).toHaveBeenCalledWith(sentence);
    expect(tags.getByText("2 學分")).toBeInTheDocument();
    expect(rankMock.mock.calls.at(-1)?.[0].preferredWeekdays).toEqual([1, 2, 3]);
    const dayTag = tags.getByText("排除週五（週一至週三）").closest("[data-slot='tag']") as HTMLElement;
    await user.click(within(dayTag).getByRole("button"));
    expect(rankMock.mock.calls.at(-1)?.[0]).toMatchObject({ preferredWeekdays: [1, 2, 3, 5], creditFilters: [2] });
    expect(dbMocks.putRecord).toHaveBeenCalledWith("profile", expect.objectContaining({ preferredWeekdays: [1, 2, 3, 5] }));
    expect(apiMocks.parseSearchPlan).toHaveBeenCalledTimes(1);
  });

  it("searches with a manual selection alone and clears the resulting filters without AI", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(1));
    await user.click(screen.getByRole("button", { name: "手動篩選" }));
    await user.click(await screen.findByRole("button", { name: "星期三", pressed: true }));
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "找課程" }));
    const tags = within(await screen.findByRole("region", { name: "已套用的篩選條件" }));
    expect(tags.getByText("星期一、二")).toBeInTheDocument();
    expect(apiMocks.parseSearchPlan).not.toHaveBeenCalled();
    expect(apiMocks.embedQueryDetailed).not.toHaveBeenCalled();
    await user.click(tags.getByRole("button", { name: "清除全部" }));
    expect(tags.getByText("目前沒有其他篩選條件")).toBeInTheDocument();
  });

  it("raises zero_result alongside the search when nothing matched", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(0));
    await runSearch(user, "找不到的東西");

    await waitFor(() => expect(eventsNamed("zero_result")).toHaveLength(1));
    const [, , searchContext] = eventsNamed("search")[0];
    const [, zeroData, zeroContext] = eventsNamed("zero_result")[0];
    expect(zeroData).toEqual({ search_mode: "semantic" });
    // Same interaction, so the rate is a join on one id.
    expect(zeroContext.interactionId).toBe(searchContext.interactionId);
  });

  it("reports a refinement only from the second search of a flow", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(2));
    await runSearch(user, "AI");
    await waitFor(() => expect(eventsNamed("search")).toHaveLength(1));
    expect(eventsNamed("search_refined")).toHaveLength(0);

    await runSearch(user, "生成式 AI");
    await waitFor(() => expect(eventsNamed("search")).toHaveLength(2));
    expect(eventsNamed("search_refined")).toHaveLength(1);
    expect(eventsNamed("search_refined")[0][1]).toEqual({ refinement_index: 1 });
    expect(eventsNamed("search_refined")[0][2].interactionId).toMatch(/^flow_/);
  });

  it("reports the run as skipped when a new search replaces untouched results", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(4));
    await runSearch(user, "AI");
    await waitFor(() => expect(screen.getAllByTestId("card")).toHaveLength(4));
    expect(eventsNamed("recommendation_skipped")).toHaveLength(0);

    await runSearch(user, "行銷");
    await waitFor(() => expect(eventsNamed("recommendation_skipped")).toHaveLength(1));
    expect(eventsNamed("recommendation_skipped")[0][1]).toMatchObject({ result_count: 4, method: "semantic" });
  });

  it("records the filter that changed, with no personal field attached", async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "手動篩選" }));
    await user.click(await screen.findByRole("button", { name: /課程條件/ }));
    await user.click(screen.getByRole("button", { name: "通識課程", pressed: false }));

    const filterEvents = eventsNamed("filter_used");
    expect(filterEvents).toHaveLength(1);
    expect(filterEvents[0][1]).toEqual({ filter: "course_category", value: "general_education" });
    const serialised = JSON.stringify(trackMock.mock.calls);
    for (const personal of ["測試系", "日間部", "admissionYear", "preferredWeekdays", "grade"]) {
      expect(serialised).not.toContain(personal);
    }
  });

  /*
    Not tested here: "the page survives a throwing `track`". The real `track`
    cannot throw — it wraps its whole body — and the property that actually
    matters (the product works when the analytics endpoint is down) is covered
    where the transport lives, in `analytics/client.test.ts`, and server-side in
    `tests/test_analytics.py::test_analytics_outage_does_not_break_the_product`.
  */

  it("labels retained cards after a failed search and offers a retry by the query", async () => {
    const user = userEvent.setup();
    rankMock.mockReturnValue(fakeRecommendations(2));
    await runSearch(user, "資料分析");
    expect(await screen.findByText("共符合 2 門，顯示 2 門推薦。")).toBeVisible();
    expect(screen.getByRole("button", { name: "查看推薦結果" })).toBeEnabled();
    apiMocks.parseSearchPlan.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await runSearch(user, "攝影");
    const query = screen.getByRole("textbox", { name: "這學期想上什麼課？" }).closest(".recommend-query")!;
    await screen.findByText("推薦失敗");
    expect(query).toHaveTextContent("請檢查網路連線");
    expect(screen.queryByText(/Failed to fetch/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("上一次搜尋內容")).toHaveTextContent("資料分析");
    expect(screen.getAllByTestId("card")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(screen.getByLabelText("本次搜尋內容")).toHaveTextContent("攝影"));
    expect(screen.queryByText("推薦失敗")).not.toBeInTheDocument();
  });

  it("reports a failed recommendation as a fixed error code and no run", async () => {
    apiMocks.embedQueryDetailed.mockRejectedValue(new Error("query 向量服務失效：資料分析"));
    const user = userEvent.setup();
    await runSearch(user, "資料分析");

    await waitFor(() => expect(eventsNamed("error")).toHaveLength(1));
    expect(eventsNamed("error")[0][1]).toEqual({
      component: "recommendation",
      error_code: "RECOMMENDATION_REQUEST_FAILED",
    });
    // No results were shown, so there is no search and nothing to skip — and
    // the thrown message, which here contains the query, reaches no event.
    expect(eventsNamed("search")).toHaveLength(0);
    expect(eventsNamed("recommendation_skipped")).toHaveLength(0);
    expect(JSON.stringify(trackMock.mock.calls)).not.toContain("資料分析");
    await waitFor(() => expect(screen.getByRole("button", { name: "重試" })).toBeEnabled());
  });
});
