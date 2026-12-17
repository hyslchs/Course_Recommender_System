import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { I18nProvider } from "@heroui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExplorePage, pageNumbers } from "./ExplorePage";
import { sortCourseRows, type CourseRow } from "./CourseTable";
import { CARD_LAYOUT_ANNOUNCEMENT, TABLE_LAYOUT_ANNOUNCEMENT } from "./useLayoutSwitchFocus";
import { DESKTOP_QUERY } from "@/hooks/useIsDesktop";
import { FeedbackProvider } from "@/components/ui";
import { LocalDataProvider } from "@/hooks/localData";
import { SchedulePlanProvider } from "@/hooks/useSchedulePlans";
import type { Course } from "@/domain/types";

const apiMocks = vi.hoisted(() => ({
  askCourseAssistant: vi.fn(),
  embedQuery: vi.fn(),
  getCatalog: vi.fn(),
  getClassGroups: vi.fn(),
  getCourses: vi.fn(),
  getCoursesByIds: vi.fn(),
  getDepartmentCatalog: vi.fn(),
  getEmbeddingBundle: vi.fn(),
  getFacets: vi.fn(),
  getFeatures: vi.fn(),
  lookupCourses: vi.fn(),
}));
const dbMocks = vi.hoisted(() => ({
  clearPersonalData: vi.fn(),
  createBackup: vi.fn(),
  deleteRecord: vi.fn(),
  getAllRecords: vi.fn(),
  getRecord: vi.fn(),
  importBackup: vi.fn(),
  putRecord: vi.fn(),
  validateBackup: vi.fn(),
}));
const analyticsMocks = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@/data/api", () => apiMocks);
vi.mock("@/data/db", () => dbMocks);
vi.mock("@/analytics/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/analytics/client")>()),
  track: analyticsMocks.track,
}));

function course(overrides: Partial<Course> = {}): Course {
  return {
    academic_year: 115,
    ava_no: "1",
    class_group: "A",
    course_id: "CS101",
    credits: 3,
    department: "資訊工程學系",
    division: "日間部",
    eligibility_base_status: "no_known_restriction",
    eligibility_rules: [],
    enrollment_note: "",
    grade: 2,
    meetings: [],
    name_en: "Introduction to Machine Learning",
    name_zh: "機器學習概論",
    prerequisite: "",
    raw_department: "資訊工程學系",
    required_elective_name: "選修",
    sections: { objective: "" },
    semester: 1,
    source_url: "https://example.test/CS101",
    teacher: "王老師",
    teacher_en: "Wang",
    ...overrides,
  };
}

const row = (overrides: Partial<Course>, status: CourseRow["status"] = "no_known_restriction"): CourseRow =>
  ({ course: course(overrides), status });

/**
 * `test/setup.ts` stubs `matchMedia` to report "no match" for everything, which
 * is the `<lg` (card) branch. Swapping in a stub that answers `true` for the one
 * query `useIsDesktop` asks is what drives the table branch — the same switch a
 * real 1024px viewport flips.
 *
 * Unlike the original stub this one is *live*: `matches` is a getter over a
 * module-level flag and the change listeners are really registered, so
 * `flipViewport` can move the breakpoint mid-test the way dragging a window edge
 * — or enlarging the browser's default text size, since the query is `64rem` —
 * moves it for a real user. A stub with a no-op `addEventListener` can only ever
 * assert the two layouts in isolation, never the transition between them, and
 * the transition is where the state and the focus were being lost.
 */
let desktopMatches = false;
const mediaListeners = new Set<() => void>();

function setViewport(desktop: boolean) {
  desktopMatches = desktop;
  mediaListeners.clear();
  window.matchMedia = ((query: string) => ({
    addEventListener: (_type: string, listener: () => void) => {
      if (query === DESKTOP_QUERY) mediaListeners.add(listener);
    },
    addListener: () => {},
    dispatchEvent: () => false,
    get matches() { return desktopMatches && query === DESKTOP_QUERY; },
    media: query,
    onchange: null,
    removeEventListener: (_type: string, listener: () => void) => { mediaListeners.delete(listener); },
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

/** Crosses the `lg` breakpoint on a rendered page and lets React settle. */
async function flipViewport(desktop: boolean) {
  desktopMatches = desktop;
  await act(async () => { for (const listener of [...mediaListeners]) listener(); });
}

function renderPage(initialEntry = "/explore") {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false, staleTime: Infinity } },
  });
  return render(
    <I18nProvider locale="zh-Hant-TW">
      <QueryClientProvider client={client}>
        <LocalDataProvider>
          <SchedulePlanProvider>
            <FeedbackProvider>
              <MemoryRouter initialEntries={[initialEntry]}><ExplorePage /></MemoryRouter>
            </FeedbackProvider>
          </SchedulePlanProvider>
        </LocalDataProvider>
      </QueryClientProvider>
    </I18nProvider>,
  );
}

/** One page of `total` results, so the pagination boundaries are exercisable. */
function respondWith(items: Course[], total = items.length) {
  apiMocks.getCourses.mockImplementation(async (params: URLSearchParams) => {
    const page = Number(params.get("page") ?? 1);
    return { items, page, total, total_pages: Math.max(1, Math.ceil(total / 25)) };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  setViewport(false);
  dbMocks.getAllRecords.mockResolvedValue([]);
  dbMocks.putRecord.mockResolvedValue(undefined);
  apiMocks.getFacets.mockResolvedValue({ departments: [] });
  apiMocks.getCatalog.mockResolvedValue([]);
  apiMocks.getCoursesByIds.mockResolvedValue([]);
  respondWith([]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

/**
 * The core of T34: catalogue browsing is *comparison* on a wide screen and
 * *reading* on a phone, so the two layouts are different components, not one
 * component with a media query. Both branches are asserted from the same
 * fixture so a regression in either is visible.
 */
describe("ExplorePage — layout switches at lg", () => {
  it("renders cards, not a table, below lg", async () => {
    respondWith([course()]);
    renderPage();

    expect(await screen.findByRole("heading", { level: 2, name: "機器學習概論" })).toBeInTheDocument();
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    // The card's own action. FIX53: the table now carries this too, in its 操作
    // column — the previous version of this assertion said it deliberately did
    // not, which was the gap FIX53 closed, not a property worth pinning.
    expect(screen.getByRole("button", { name: /加入/ })).toBeInTheDocument();
    // ...and there is no table column to be found at this width.
    expect(screen.queryByRole("columnheader", { name: "操作" })).not.toBeInTheDocument();
  });

  it("renders the sortable table, not cards, at lg and above", async () => {
    setViewport(true);
    respondWith([course()]);
    renderPage();

    const table = await screen.findByRole("grid", { name: "課程查詢結果" });
    // Every one of the seven comparison axes plan T34 names, plus FIX53's 操作.
    for (const label of ["課號", "課名", "教師", "時間", "學分", "系所", "資格", "操作"]) {
      expect(within(table).getByRole("columnheader", { name: new RegExp(label) })).toBeInTheDocument();
    }
    expect(screen.queryByRole("heading", { level: 2, name: "機器學習概論" })).not.toBeInTheDocument();
  });

  it("gives the table an accessible name and keeps the route's single h1", async () => {
    setViewport(true);
    respondWith([course()]);
    renderPage();

    await screen.findByRole("grid", { name: "課程查詢結果" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("探索課程");
  });

  it("reserves table-shaped space while the first page loads, so nothing jumps", async () => {
    setViewport(true);
    apiMocks.getCourses.mockReturnValue(new Promise(() => {}));
    renderPage();

    const status = await screen.findByRole("status", { name: "正在載入課程" });
    // A table skeleton, not the card-grid one: same columns, same row box —
    // and `aria-hidden`, so eight rows of bones are not read out.
    const bones = status.querySelector("table");
    expect(bones).toHaveAttribute("aria-hidden", "true");
    expect(bones?.querySelectorAll("thead th")).toHaveLength(8);
    expect(bones?.querySelectorAll("tbody tr")).toHaveLength(8);
    // Not focusable, which is what makes hiding it from the a11y tree legitimate.
    expect(status.querySelectorAll("[tabindex]")).toHaveLength(0);
  });
});

describe("ExplorePage — complete filter dialog", () => {
  it("shows quick selections in the draft, discards cancellation and clears both controls on apply", async () => {
    const user = userEvent.setup();
    respondWith([course()]);
    renderPage();
    await user.click(await screen.findByRole("button", { name: /上課星期/ }));
    await user.click(await screen.findByRole("option", { name: "星期三" }));
    const open = screen.getByRole("button", { name: /完整篩選條件 · 已套用 1 項/ });
    await user.click(open);
    const draft = within(await screen.findByRole("dialog"));
    expect(draft.getByRole("button", { name: "星期三", pressed: true })).toBeVisible();
    await user.click(draft.getByRole("button", { name: "清除全部" }));
    await user.click(draft.getByRole("button", { name: "取消" }));
    expect(screen.getByText("已套用 1 項條件")).toBeVisible();
    await user.click(open);
    const reopened = within(await screen.findByRole("dialog"));
    await user.click(reopened.getByRole("button", { name: "清除全部" }));
    await user.click(reopened.getByRole("button", { name: "套用" }));
    expect(screen.queryByText("已套用 1 項條件")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /上課星期/ })).toHaveTextContent("所有星期");
  });

  it("returns from favorites to the previous results page with the quick weekday intact", async () => {
    const user = userEvent.setup();
    respondWith([course()], 51);
    renderPage();
    await user.click(await screen.findByRole("button", { name: /上課星期/ }));
    await user.click(await screen.findByRole("option", { name: "星期三" }));
    await user.click(await screen.findByRole("button", { name: "第 2 頁" }));
    expect(await screen.findByText(/第 26–50 筆/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "只看收藏" }));
    expect(await screen.findByText("還沒有收藏課程")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "只看收藏" }));
    expect(await screen.findByText(/第 26–50 筆/)).toBeVisible();
    expect(screen.getByRole("button", { name: /上課星期/ })).toHaveTextContent("星期三");
  });

  it("renders empty favorites without fetching the catalog or a results page", async () => {
    renderPage("/explore?favorites=1");
    expect(await screen.findByText("還沒有收藏課程")).toBeVisible();
    expect(apiMocks.getCatalog).not.toHaveBeenCalled();
    expect(apiMocks.getCourses).not.toHaveBeenCalled();
  });

  it("opens the favorites link and can switch back to the full catalog", async () => {
    const user = userEvent.setup();
    const items = [course(), course({ course_id: "CS102", name_zh: "未收藏的課" })];
    dbMocks.getAllRecords.mockImplementation(async (store: string) => store === "favorites" ? [{ id: "CS101" }] : []);
    apiMocks.getCatalog.mockResolvedValue(items);
    respondWith(items);
    renderPage("/explore?favorites=1");
    expect(await screen.findByText("1 門結果")).toBeVisible();
    expect(screen.queryByText("未收藏的課")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "只看收藏", pressed: true }));
    expect(await screen.findByText("2 門結果")).toBeVisible();
  });

  it("explains when all matches conflict and can show alternatives without dropping credits", async () => {
    const user = userEvent.setup();
    setViewport(true);
    const meetings = [{ weekday: 2, sections: ["D5", "D6"], room: null, week_pattern: "A" }];
    const items = [
      course({ credits: 2, meetings }),
      course({ course_id: "CS102", name_zh: "資料結構", credits: 2, meetings }),
      course({ course_id: "CS103", name_zh: "三學分課", credits: 3 }),
    ];
    dbMocks.getAllRecords.mockImplementation(async (store: string) => store === "schedulePlans"
      ? [{ id: "plan", name: "我的課表", entries: [{ courseId: "CS101" }] }] : []);
    apiMocks.getFacets.mockResolvedValue({ credits: [{ value: "2", label: "2 學分" }] });
    apiMocks.getCatalog.mockResolvedValue(items);
    respondWith(items);
    renderPage();
    await user.click(await screen.findByRole("button", { name: "完整篩選條件" }));
    const draft = within(await screen.findByRole("dialog"));
    await user.click(draft.getByRole("button", { name: "2 學分" }));
    await user.click(draft.getByRole("switch", { name: "避開衝堂" }));
    await user.click(draft.getByRole("button", { name: "套用" }));
    expect(await screen.findByText(/隱藏了 2 門課/)).toHaveTextContent("機器學習概論");
    await user.click(screen.getByRole("button", { name: "顯示衝堂課程" }));
    expect(await screen.findByText("2 門結果")).toBeVisible();
    expect(screen.getByText("已加入課表")).toBeVisible();
    expect(screen.getByText("資料結構")).toBeVisible();
    expect(screen.queryByText("三學分課")).not.toBeInTheDocument();
  });

  it("activates the selected weekday, displays the exact count and clears the last day", async () => {
    const user = userEvent.setup();
    const items = [3, 6].map((weekday) => course({
      course_id: String(weekday), name_zh: weekday === 6 ? "週六班" : "週三班",
      meetings: [{ weekday, sections: ["D1"], room: null, week_pattern: null }],
    }));
    items.push(course({ course_id: "pending", name_zh: "時間待定班", meetings: [] }));
    apiMocks.getCatalog.mockResolvedValue(items);
    respondWith(items);
    renderPage();
    expect(await screen.findByText("3 門結果")).toBeVisible();
    const trigger = screen.getByRole("button", { name: "完整篩選條件" });
    await user.click(trigger);
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "星期六" }));
    expect(dialog.getByRole("button", { name: "星期六", pressed: true })).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "套用" }));
    expect(await screen.findByText("2 門結果")).toBeVisible();
    expect(screen.getByText(/其中 1 門上課星期未定/)).toBeVisible();
    expect(screen.queryByText("週三班")).not.toBeInTheDocument();
    expect(screen.getByText("週六班")).toBeVisible();
    await user.click(trigger);
    const reopened = within(await screen.findByRole("dialog"));
    await user.click(reopened.getByRole("button", { name: "星期六" }));
    await user.click(reopened.getByRole("button", { name: "套用" }));
    expect(await screen.findByText("3 門結果")).toBeVisible();
    expect(screen.queryByText(/上課星期未定/)).not.toBeInTheDocument();
  });

  it("saves the draft filters, closes the dialog, and re-renders tagged results", async () => {
    const user = userEvent.setup();
    const items = [
      course({ course_id: "CS101", name_zh: "三學分課", credits: 3 }),
      course({ course_id: "CS102", name_zh: "二學分課", credits: 2 }),
    ];
    apiMocks.getFacets.mockResolvedValue({ credits: [{ value: "2", label: "2 學分" }, { value: "3", label: "3 學分" }] });
    apiMocks.getCatalog.mockResolvedValue(items);
    respondWith(items);
    renderPage();

    const trigger = await screen.findByRole("button", { name: "完整篩選條件" });
    await user.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "完整篩選條件" });
    for (const group of ["時間、學分與課表", "課程條件", "上課方式", "評量方式"]) {
      expect(within(dialog).getByRole("button", { name: new RegExp(group) })).toBeInTheDocument();
    }
    expect(within(dialog).getByRole("button", { name: "必修", pressed: false })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "選修", pressed: false })).toBeInTheDocument();
    expect(dialog.querySelector(".recommend-filter-modal-summary")).toHaveTextContent("已選 0 項條件");

    await user.click(within(dialog).getByRole("button", { name: "3 學分", pressed: false }));
    expect(dialog.querySelector(".recommend-filter-modal-summary")).toHaveTextContent("已選 1 項條件");
    expect(trigger).toHaveTextContent("完整篩選條件");

    await user.click(within(dialog).getByRole("button", { name: "套用" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "完整篩選條件" })).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    const appliedFilters = screen.getByRole("region", { name: "已套用的篩選條件" });
    expect(within(appliedFilters).getByText("已套用 1 項條件")).toBeInTheDocument();
    expect(within(appliedFilters).getByText("3 學分")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "三學分課" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "二學分課" })).not.toBeInTheDocument();
    expect(analyticsMocks.track).toHaveBeenCalledWith("filter_used", { filter: "credits", value: "3" });
  });
});

describe("ExplorePage — search analytics", () => {
  it("does not count initial loading, pagination, or filters as searches", async () => {
    const user = userEvent.setup();
    respondWith([course()], 51);
    renderPage();

    await screen.findByRole("heading", { level: 2, name: "機器學習概論" });
    expect(analyticsMocks.track.mock.calls.filter(([event]) => event === "search")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "第 2 頁" }));
    await waitFor(() => expect(apiMocks.getCourses.mock.calls.some(
      ([params]) => params.get("page") === "2",
    )).toBe(true));
    expect(analyticsMocks.track.mock.calls.filter(([event]) => event === "search")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: /上課星期/ }));
    await user.click(await screen.findByRole("option", { name: "星期三" }));
    await waitFor(() => expect(apiMocks.getCourses.mock.calls.some(
      ([params]) => params.get("weekday") === "3",
    )).toBe(true));
    expect(analyticsMocks.track.mock.calls.filter(([event]) => event === "search")).toHaveLength(0);
  });
});

describe("ExplorePage — mobile high-cardinality filter controls", () => {
  const manyDepartments = Array.from({ length: 13 }, (_, index) => ({ value: `department-${index + 1}`, label: `系所 ${index + 1}` }));
  const manyTeachers = Array.from({ length: 13 }, (_, index) => ({ value: `teacher-${index + 1}`, label: `老師 ${index + 1}` }));

  it("uses search-first controls for every large multi-select on mobile", async () => {
    const user = userEvent.setup();
    apiMocks.getFacets.mockResolvedValue({ departments: manyDepartments, teachers: manyTeachers });
    respondWith([course()]);
    renderPage();

    const trigger = await screen.findByRole("button", { name: "完整篩選條件" });
    await user.click(trigger);
    const dialog = within(await screen.findByRole("dialog", { name: "完整篩選條件" }));

    expect(dialog.getByRole("checkbox", { name: "系所 1" })).toBeInTheDocument();
    expect(dialog.getByRole("checkbox", { name: "老師 1" })).toBeInTheDocument();
    expect(dialog.getAllByText("輸入關鍵字開始搜尋，也可以直接瀏覽下方選項")).toHaveLength(2);

    await user.type(dialog.getByPlaceholderText("搜尋開課單位"), "系所 13");
    expect(await dialog.findByRole("checkbox", { name: "系所 13" })).toBeInTheDocument();
  });

  it("keeps the complete option lists on desktop", async () => {
    setViewport(true);
    apiMocks.getFacets.mockResolvedValue({ departments: manyDepartments, teachers: manyTeachers });
    respondWith([course()]);
    renderPage();

    const trigger = await screen.findByRole("button", { name: "完整篩選條件" });
    await userEvent.setup().click(trigger);
    const dialog = within(await screen.findByRole("dialog", { name: "完整篩選條件" }));

    expect(dialog.getByRole("checkbox", { name: "系所 1" })).toBeInTheDocument();
    expect(dialog.getByRole("checkbox", { name: "老師 1" })).toBeInTheDocument();
    expect(dialog.queryByText("輸入關鍵字開始搜尋")).not.toBeInTheDocument();
  });
});

describe("ExplorePage — sorting", () => {
  const rows = [
    row({ course_id: "b", name_zh: "乙課", credits: 1 }),
    row({ course_id: "a", name_zh: "甲課", credits: 3 }),
    row({ course_id: "c", name_zh: "丙課", credits: 2 }),
  ];

  it("sorts ascending then descending on the same column", () => {
    const ascending = sortCourseRows(rows, { column: "credits", direction: "ascending" });
    expect(ascending.map((item) => item.course.credits)).toEqual([1, 2, 3]);
    const descending = sortCourseRows(rows, { column: "credits", direction: "descending" });
    expect(descending.map((item) => item.course.credits)).toEqual([3, 2, 1]);
  });

  it("leaves the server order alone when nothing is sorted", () => {
    expect(sortCourseRows(rows, undefined)).toBe(rows);
  });

  /** "Not stated" is not "zero credits", so it must not lead an ascending sort. */
  it("sinks courses with no credits to the bottom of an ascending sort", () => {
    const withUnknown = [row({ course_id: "x", credits: null }), ...rows];
    expect(sortCourseRows(withUnknown, { column: "credits", direction: "ascending" })
      .map((item) => item.course.course_id)).toEqual(["b", "c", "a", "x"]);
  });

  it("orders 課號 numerically, not as text", () => {
    const numbered = [row({ course_id: "10", ava_no: "10" }), row({ course_id: "9", ava_no: "9" })];
    expect(sortCourseRows(numbered, { column: "ava_no", direction: "ascending" })
      .map((item) => item.course.ava_no)).toEqual(["9", "10"]);
  });

  it("orders 時間 by the earliest slot, with undated courses last", () => {
    const timed = [
      row({ course_id: "none", meetings: [] }),
      row({ course_id: "tue", meetings: [{ weekday: 2, sections: ["D1"], room: null, week_pattern: null }] }),
      row({ course_id: "mon-late", meetings: [{ weekday: 1, sections: ["D6"], room: null, week_pattern: null }] }),
      row({ course_id: "mon-early", meetings: [{ weekday: 1, sections: ["D2"], room: null, week_pattern: null }] }),
    ];
    expect(sortCourseRows(timed, { column: "meeting", direction: "ascending" })
      .map((item) => item.course.course_id)).toEqual(["mon-early", "mon-late", "tue", "none"]);
  });

  it("orders 資格 best-first, so one click surfaces what a student can take", () => {
    const graded = [
      row({ course_id: "blocked" }, "blocked_confirmed"),
      row({ course_id: "ok" }, "eligible_confirmed"),
      row({ course_id: "maybe" }, "needs_confirmation"),
    ];
    expect(sortCourseRows(graded, { column: "eligibility", direction: "ascending" })
      .map((item) => item.course.course_id)).toEqual(["ok", "maybe", "blocked"]);
  });

  it("reorders the rendered rows when a column header is activated", async () => {
    const user = userEvent.setup();
    setViewport(true);
    respondWith([
      course({ course_id: "b", name_zh: "乙課", credits: 1 }),
      course({ course_id: "a", name_zh: "甲課", credits: 3 }),
    ]);
    renderPage();

    const table = await screen.findByRole("grid", { name: "課程查詢結果" });
    const names = () => within(table).getAllByRole("rowheader").map((cell) => cell.textContent ?? "");
    expect(names()[0]).toContain("乙課");

    await user.click(within(table).getByRole("columnheader", { name: /學分/ }));
    await waitFor(() => expect(names()[0]).toContain("乙課"));
    await user.click(within(table).getByRole("columnheader", { name: /學分/ }));
    await waitFor(() => expect(names()[0]).toContain("甲課"));
  });

  it("says out loud that the sort only covers the page on screen", async () => {
    setViewport(true);
    respondWith([course()], 400);
    renderPage();

    await screen.findByRole("grid", { name: "課程查詢結果" });
    expect(screen.getByText(/排序套用於目前這一頁的 1 筆結果/)).toBeInTheDocument();
  });
});

/**
 * FIX53 work item A. Seven read-only columns meant a desktop student could
 * compare the whole catalogue and act on none of it, because every action lived
 * on a `CourseCard` that is not mounted at `lg`.
 */
describe("ExplorePage — the table's 操作 column", () => {
  const tableAt = () => screen.findByRole("grid", { name: "課程查詢結果" });

  it("offers the card's two course actions on every row, named after the course", async () => {
    setViewport(true);
    respondWith([course(), course({ course_id: "CS102", name_zh: "資料結構" })]);
    renderPage();

    const table = await tableAt();
    // Icon-only controls, so the name has to come from `aria-label` — and it
    // names the row, because focus moving cell to cell re-announces neither.
    expect(within(table).getByRole("button", { name: "將機器學習概論加入我的課表" })).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "收藏機器學習概論" })).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "將資料結構加入我的課表" })).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "收藏資料結構" })).toBeInTheDocument();
  });

  it("writes the course into the schedule plan when 加入 is pressed", async () => {
    const user = userEvent.setup();
    setViewport(true);
    respondWith([course()]);
    renderPage();

    const table = await tableAt();
    await user.click(within(table).getByRole("button", { name: "將機器學習概論加入我的課表" }));

    // The whole point of the column: a real mutation of the real store, through
    // the same `putRecord("schedulePlans", …)` shape the card writes.
    await waitFor(() => expect(dbMocks.putRecord).toHaveBeenCalledWith(
      "schedulePlans",
      expect.objectContaining({
        entries: [expect.objectContaining({ courseId: "CS101", locked: false, originalSource: "search", addedAt: expect.any(String) })],
        name: "我的課表",
      }),
    ));
  });

  it("writes a favourite, and flips the toggle's name once it is one", async () => {
    const user = userEvent.setup();
    setViewport(true);
    respondWith([course()]);
    renderPage();

    const table = await tableAt();
    const heart = within(table).getByRole("button", { name: "收藏機器學習概論" });
    expect(heart).toHaveAttribute("aria-pressed", "false");
    await user.click(heart);

    await waitFor(() => expect(dbMocks.putRecord).toHaveBeenCalledWith(
      "favorites",
      expect.objectContaining({ id: "CS101" }),
    ));

    // The store is mocked, so mirror what a real write would broadcast and check
    // the row reads back as favourited rather than silently staying "收藏".
    dbMocks.getAllRecords.mockImplementation(async (store: string) => (
      store === "favorites" ? [{ id: "CS101", addedAt: "2026-01-01T00:00:00.000Z" }] : []
    ));
    await act(async () => { window.dispatchEvent(new CustomEvent("fju-local-data", { detail: "favorites" })); });
    await waitFor(() => expect(
      within(screen.getByRole("grid")).getByRole("button", { name: "取消收藏機器學習概論" }),
    ).toHaveAttribute("aria-pressed", "true"));
  });

  it("leaves 操作 unsortable while the other seven columns stay sortable", async () => {
    const user = userEvent.setup();
    setViewport(true);
    respondWith([
      course({ course_id: "b", name_zh: "乙課", credits: 1 }),
      course({ course_id: "a", name_zh: "甲課", credits: 3 }),
    ]);
    renderPage();

    const table = await tableAt();
    const actions = within(table).getByRole("columnheader", { name: "操作" });
    const credits = within(table).getByRole("columnheader", { name: /學分/ });
    // React Aria only puts `aria-sort` on columns that `allowsSorting`.
    expect(credits).toHaveAttribute("aria-sort");
    expect(actions).not.toHaveAttribute("aria-sort");

    // And activating it is inert — there is no ordering of two buttons.
    const names = () => within(screen.getByRole("grid")).getAllByRole("rowheader").map((cell) => cell.textContent ?? "");
    const before = names();
    await user.click(actions);
    expect(names()).toEqual(before);
  });
});

/**
 * FIX53 work item B. `CourseTable` used to own `sortDescriptor`, and
 * `ExplorePage` unmounts `CourseTable` below `lg` — so the order a student chose
 * vanished on any trip across the breakpoint, including one caused by nothing
 * more than a browser text-size change.
 */
describe("ExplorePage — crossing the lg breakpoint", () => {
  const rowNames = () => within(screen.getByRole("grid")).getAllByRole("rowheader").map((cell) => cell.textContent ?? "");

  async function renderSortedDescending() {
    const user = userEvent.setup();
    setViewport(true);
    respondWith([
      course({ course_id: "b", name_zh: "乙課", credits: 1 }),
      course({ course_id: "a", name_zh: "甲課", credits: 3 }),
    ]);
    renderPage();

    const table = await screen.findByRole("grid", { name: "課程查詢結果" });
    expect(rowNames()[0]).toContain("乙課");
    await user.click(within(table).getByRole("columnheader", { name: /學分/ }));
    await user.click(within(table).getByRole("columnheader", { name: /學分/ }));
    await waitFor(() => expect(rowNames()[0]).toContain("甲課"));
  }

  it("keeps the chosen sort when the layout drops to cards and comes back", async () => {
    await renderSortedDescending();

    await flipViewport(false);
    await waitFor(() => expect(screen.queryByRole("grid")).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { level: 2, name: "甲課" })).toBeInTheDocument();

    await flipViewport(true);
    const table = await screen.findByRole("grid", { name: "課程查詢結果" });
    // Both halves matter: the rows are still in the chosen order, and the header
    // still says so — a sort the table applies but cannot report is its own bug.
    expect(rowNames()[0]).toContain("甲課");
    expect(within(table).getByRole("columnheader", { name: /學分/ })).toHaveAttribute("aria-sort", "descending");
  });

  it("hands focus to the results region and announces the new layout", async () => {
    setViewport(true);
    respondWith([course()]);
    renderPage();

    const table = await screen.findByRole("grid", { name: "課程查詢結果" });
    const link = within(table).getByRole("link", { name: "機器學習概論" });
    await act(async () => { link.focus(); });
    expect(document.activeElement).toBe(link);

    await flipViewport(false);

    // Without the handoff `activeElement` is `<body>` here and the next Tab
    // restarts at the top of the document with nothing said about why.
    const region = screen.getByRole("region", { name: "課程結果" });
    expect(document.activeElement).toBe(region);
    expect(screen.getByText(CARD_LAYOUT_ANNOUNCEMENT)).toBeInTheDocument();

    await flipViewport(true);
    expect(screen.getByText(TABLE_LAYOUT_ANNOUNCEMENT)).toBeInTheDocument();
  });

  /**
   * Regression from the headless-Chrome run of this change: Chrome dispatches no
   * focus events while `document.hasFocus()` is false, so a gate that waits for
   * a `focusin` before it will act is disarmed for the whole session whenever the
   * window is in the background — which is exactly the OS-driven resize this
   * feature exists for. "No evidence" must therefore mean "go ahead", not "stop".
   */
  it("still hands focus over when no focus event was ever observed", async () => {
    setViewport(true);
    respondWith([course()]);
    renderPage();

    await screen.findByRole("grid", { name: "課程查詢結果" });
    // Nothing has been focused, so nothing has been recorded.
    expect(document.activeElement).toBe(document.body);

    await flipViewport(false);
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "課程結果" }));
  });

  it("does not steal focus that was never in the results, and says nothing on first paint", async () => {
    setViewport(true);
    respondWith([course()]);
    renderPage();

    await screen.findByRole("grid", { name: "課程查詢結果" });
    // Nothing announced merely for having rendered a layout.
    expect(screen.queryByText(CARD_LAYOUT_ANNOUNCEMENT)).not.toBeInTheDocument();
    expect(screen.queryByText(TABLE_LAYOUT_ANNOUNCEMENT)).not.toBeInTheDocument();

    const search = screen.getByRole("searchbox", { name: "搜尋課程" });
    await act(async () => { search.focus(); });
    await flipViewport(false);

    // The switch is still announced, but a caret mid-word is not yanked out of
    // the search field to a region the user was not in.
    expect(document.activeElement).toBe(search);
    expect(screen.getByText(CARD_LAYOUT_ANNOUNCEMENT)).toBeInTheDocument();
  });
});

describe("ExplorePage — pagination boundaries", () => {
  it("disables 上一頁 on the first page and 下一頁 on the last", async () => {
    const user = userEvent.setup();
    // 51 results at 25 per page = three pages.
    respondWith([course()], 51);
    renderPage();

    expect(await screen.findByRole("button", { name: "上一頁" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下一頁" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "第 3 頁" }));
    // Both boundaries are asserted inside ONE waitFor. Waiting only on 下一頁
    // being disabled was ambiguous and made this flaky: while the page-3 request
    // is in flight every nav button is disabled, so that condition goes true
    // mid-load, at which point 上一頁 has not re-enabled yet and the assertion
    // after the waitFor failed. The pair is only true together once settled.
    await waitFor(
      () => {
        expect(screen.getByRole("button", { name: "下一頁" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "上一頁" })).toBeEnabled();
      },
      { timeout: 15000 },
    );
  });

  it("summarises the window of results, not just the page number", async () => {
    respondWith([course()], 51);
    renderPage();
    expect(await screen.findByText("第 1–25 筆，共 51 筆")).toBeInTheDocument();
  });

  /*
    Regression: the search debounce effect also runs on mount, and its original
    form called `setPage(1)` unconditionally 300ms later. A page chosen inside
    that window was silently thrown away — reachable by hand (load the page, click
    第 2 頁 straight away) and the cause of a flaky boundary test. Fake timers make
    the window deterministic instead of load-dependent.
  */
  it("keeps a page picked before the mount debounce fires", async () => {
    vi.useFakeTimers();
    respondWith([course()], 51);
    renderPage();

    // Let the first query settle without letting fake time reach 300ms, so the
    // click below genuinely happens inside the mount debounce window.
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const pageTwo = screen.getByRole("button", { name: "第 2 頁" });
    await act(async () => { fireEvent.click(pageTwo); });
    expect(screen.getByRole("button", { name: "第 2 頁" })).toHaveAttribute("aria-current", "page");

    // Cross the 300ms debounce. Before the fix this fired setPage(1) and the
    // selection above was silently lost.
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });

    expect(screen.getByRole("button", { name: "第 2 頁" })).toHaveAttribute("aria-current", "page");
    vi.useRealTimers();
  });

  it("hides pagination when a filter returns nothing", async () => {
    respondWith([], 0);
    renderPage();
    expect(await screen.findByText("找不到符合條件的課程")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "下一頁" })).not.toBeInTheDocument();
  });

  it("lists every page when there are few, and elides the middle when there are many", () => {
    expect(pageNumbers(1, 3)).toEqual([1, 2, 3]);
    expect(pageNumbers(1, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(pageNumbers(1, 20)).toEqual([1, 2, "ellipsis", 20]);
    expect(pageNumbers(10, 20)).toEqual([1, "ellipsis", 9, 10, 11, "ellipsis", 20]);
    expect(pageNumbers(20, 20)).toEqual([1, "ellipsis", 19, 20]);
  });
});

describe("ExplorePage — filters", () => {
  /**
   * The 300ms debounce predates this migration and has to survive it: 25 rows
   * per keystroke is the thing it exists to prevent.
   *
   * `fireEvent.change` rather than `user.type` because the assertion is about
   * the clock, and userEvent drives its own timers — under fake timers the two
   * deadlock, and under real timers a slow machine can spend 300ms typing two
   * characters and fire the request the test is asserting has not fired.
   */
  it("waits 300ms after the last keystroke before querying", async () => {
    vi.useFakeTimers();
    try {
      respondWith([course()]);
      renderPage();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      const input = screen.getByRole("searchbox", { name: "搜尋課程" });
      await act(async () => { fireEvent.change(input, { target: { value: "機器" } }); });

      await act(async () => { await vi.advanceTimersByTimeAsync(299); });
      expect(apiMocks.getCourses.mock.calls.every(([params]) => !params.get("q"))).toBe(true);

      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(apiMocks.getCourses.mock.calls.some(([params]) => params.get("q") === "機器")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The department list is the whole university, so the picker is a ComboBox and
   * its filter is `filterDepartmentOptions` — the same domain helper onboarding
   * uses. 「資訊」 must therefore match both the code-prefixed label and the name.
   */
  it("filters the department list with the shared domain matcher", async () => {
    const user = userEvent.setup();
    apiMocks.getFacets.mockResolvedValue({
      departments: [
        { value: "D:52:department", label: "52-資訊工程學系", code: "52", name_zh: "資訊工程學系", department_type: "department" },
        { value: "D:70:department", label: "70-護理學系", code: "70", name_zh: "護理學系", department_type: "department" },
      ],
    });
    respondWith([course()]);
    renderPage();
    // Wait for the facets to land: an empty ComboBox is a different widget from
    // a populated one, and the point of the test is the populated one.
    await screen.findByRole("heading", { level: 2, name: "機器學習概論" });

    const field = screen.getByRole("combobox", { name: "開課系所" });
    await user.click(field);
    /*
      A regex, not an exact string, and onboarding's test does the same for the
      same reason: React Aria points the popover listbox's `aria-labelledby` at
      both the field label AND the element wrapping the options, so its computed
      accessible name is 「52-資訊工程學系70-護理學系 開課系所」. Pre-existing
      HeroUI behaviour, not something this page introduces — pinned here so a
      future exact-match assertion is not written by mistake.
    */
    const list = await screen.findByRole("listbox", { name: /開課系所/ });
    expect(within(list).getAllByRole("option")).toHaveLength(2);

    await user.type(field, "資訊");
    await waitFor(() => expect(within(list).getAllByRole("option")).toHaveLength(1));
    expect(within(list).getByRole("option")).toHaveTextContent("52-資訊工程學系");

    await user.click(within(list).getByRole("option"));
    await waitFor(() => expect(
      apiMocks.getCourses.mock.calls.some(([params]) => params.get("department") === "D:52:department"),
    ).toBe(true));
  });

  it("sends the chosen weekday and returns to page 1", async () => {
    const user = userEvent.setup();
    respondWith([course()], 51);
    renderPage();

    await user.click(await screen.findByRole("button", { name: "第 2 頁" }));
    await waitFor(() => expect(
      apiMocks.getCourses.mock.calls.some(([params]) => params.get("page") === "2"),
    ).toBe(true));

    await user.click(screen.getByRole("button", { name: /上課星期/ }));
    await user.click(await screen.findByRole("option", { name: "星期三" }));

    await waitFor(() => expect(apiMocks.getCourses.mock.calls.some(
      ([params]) => params.get("weekday") === "3" && params.get("page") === "1",
    )).toBe(true));
  });
});
