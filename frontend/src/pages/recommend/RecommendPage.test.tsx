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
  getCatalog: vi.fn(),
  getEmbeddingBundle: vi.fn(),
  preloadRecommendationAssets: vi.fn(),
  getFacets: vi.fn(),
}));
const dbMocks = vi.hoisted(() => ({ getAllRecords: vi.fn(), putRecord: vi.fn() }));
vi.mock("@/data/api", () => apiMocks);
vi.mock("@/data/db", () => dbMocks);

const profile: Profile = {
  id: "current", division: "日間部", department: "測試系", grade: 1, admissionYear: 115,
  interests: "", preferredWeekdays: [1, 2, 3], updatedAt: "now",
};
const plan: SchedulePlan = { id: "plan", name: "測試方案", entries: [], createdAt: "now", updatedAt: "now" };

const trigger = () => screen.getByRole("button", { name: "手動篩選" });
const scope = () => document.querySelector(".recommend-scope");

describe("recommend page filters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getFeatures.mockResolvedValue({ search_plan_enabled: true });
    apiMocks.parseSearchPlan.mockImplementation(async (text: string) => ({ semanticQuery: text, filters: [], unsupported: [], options: {}, version: "test" }));
    apiMocks.getFacets.mockResolvedValue({ credits: [{ value: "2", label: "2" }, { value: "3", label: "3" }] });
    apiMocks.preloadRecommendationAssets.mockResolvedValue({
      catalog: [], courseIds: [], vectors: new Float32Array(), dimension: 1,
      manifest: {},
    });
    dbMocks.getAllRecords.mockResolvedValue([]);
    dbMocks.putRecord.mockResolvedValue(undefined);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ProfileContext.Provider value={profile}>
          <SchedulePlanContext.Provider value={{ plans: [plan], activePlan: plan, selectPlan: async () => undefined }}>
            <RecommendPage />
          </SchedulePlanContext.Provider>
        </ProfileContext.Provider>
      </QueryClientProvider>,
    );
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("keeps the page's single h1 and drops the technical hero badge", () => {
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(document.querySelector(".hero")).toBeNull();
    expect(screen.queryByText("● Local-first")).not.toBeInTheDocument();
  });

  it("shows a compact scope and one manual entry point without preset tags", () => {
    expect(scope()).toHaveTextContent("週一至週三 · 本系與外系 · 日間部");
    expect(screen.queryByRole("region", { name: "已套用的篩選條件" })).not.toBeInTheDocument();
    expect(trigger()).toHaveAttribute("aria-haspopup", "dialog");
    expect(document.querySelector(".recommend-sidebar, .recommend-filter-launcher")).toBeNull();
    expect(screen.queryByRole("button", { name: "通識課程" })).not.toBeInTheDocument();
  });

  it("offers two editable examples and hides them while writing", async () => {
    const user = userEvent.setup();
    const input = screen.getByRole("textbox", { name: "這學期想上什麼課？" });
    await waitFor(() => expect(input).toHaveAttribute("placeholder", expect.stringContaining("不要早八")));
    const examples = within(screen.getByRole("group", { name: "找課範例" }));
    expect(examples.getAllByRole("button")).toHaveLength(2);
    await user.click(examples.getByRole("button", { name: /只找 2 學分/ }));
    expect(input).toHaveValue("只找 2 學分的課，星期五不能上課");
    expect(input).toHaveFocus();
    expect(screen.queryByRole("group", { name: "找課範例" })).not.toBeInTheDocument();
    await user.clear(input);
    await user.click(screen.getByRole("button", { name: /剪輯短片/ }));
    expect(input).toHaveValue("我想學剪輯短片、配樂和加字幕");
    expect(apiMocks.parseSearchPlan).not.toHaveBeenCalled();
  });

  it("opens the desktop filter dialog and applies changes immediately", async () => {
    const original = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...original(query), matches: query === "(min-width: 64rem)",
    }));
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox"), "Python");
    const button = trigger();
    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: "完整篩選條件" });
    const fullFilters = within(dialog);
    expect(dialog.querySelector(".recommend-filter-modal-summary")).toHaveTextContent("3 項條件已即時套用");
    for (const group of ["時間與課表", "課程條件", "上課方式", "評量方式"]) {
      expect(fullFilters.getByRole("button", { name: new RegExp(group) })).toHaveAttribute("aria-expanded", "true");
    }
    expect(fullFilters.getByRole("button", { name: /進階條件/ })).toHaveAttribute("aria-expanded", "false");

    // Both quick-filter categories start on; avoiding conflicts starts off.
    expect(fullFilters.getByRole("button", { name: "本系必修", pressed: true })).toBeInTheDocument();
    expect(fullFilters.getByRole("button", { name: "本系選修", pressed: true })).toBeInTheDocument();
    expect(fullFilters.getByRole("button", { name: "通識課程", pressed: false })).toBeInTheDocument();
    expect(fullFilters.getByRole("button", { name: "外系課程", pressed: true })).toBeInTheDocument();
    expect(fullFilters.getByRole("switch", { name: "避開衝堂", checked: false })).toBeInTheDocument();

    expect(fullFilters.getByRole("button", { name: "必修", pressed: false })).toBeInTheDocument();
    expect(fullFilters.getByRole("button", { name: "選修", pressed: false })).toBeInTheDocument();
    await user.click(fullFilters.getByRole("button", { name: "必修", pressed: false }));
    expect(fullFilters.getByRole("button", { name: "必修", pressed: true })).toBeInTheDocument();
    expect(fullFilters.getByRole("button", { name: "本系必修", pressed: true })).toBeInTheDocument();
    expect(fullFilters.getByRole("button", { name: "本系選修", pressed: true })).toBeInTheDocument();
    expect(scope()).toHaveTextContent("修課性質：必修");
    await user.click(fullFilters.getByRole("switch", { name: "避開衝堂", checked: false }));
    expect(fullFilters.getByRole("switch", { name: "避開衝堂", checked: true })).toBeInTheDocument();
    expect(dialog.querySelector(".recommend-filter-modal-summary")).toHaveTextContent("5 項條件已即時套用");
    expect(scope()).toHaveTextContent("避開衝堂");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(button).toHaveFocus());
    expect(screen.getByRole("textbox")).toHaveValue("Python");
  });

  it("applies mobile drawer changes and restores focus on dismissal", async () => {
    const user = userEvent.setup();
    await user.click(trigger());
    const sheet = within(await screen.findByRole("dialog", { name: "完整篩選條件" }));
    expect(sheet.getByRole("button", { name: "2 學分" })).toBeVisible();
    const exact = sheet.getByRole("button", { name: "指定節次與時間" });
    expect(exact).toHaveAttribute("aria-expanded", "false");
    await user.click(exact);
    expect(sheet.getByRole("button", { name: /D1 08:10–09:00，0 門/ })).toBeVisible();
    expect(sheet.queryByText("課程程度")).not.toBeInTheDocument();
    expect(sheet.queryByText("先修條件")).not.toBeInTheDocument();
    expect(sheet.queryByText("修課資格")).not.toBeInTheDocument();
    await user.click(sheet.getByRole("switch", { name: "避開衝堂", checked: false }));
    expect(scope()).toHaveTextContent("避開衝堂");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger()).toHaveFocus());
    await user.click(trigger());
    const reopened = within(await screen.findByRole("dialog"));
    expect(reopened.getByRole("switch", { name: "避開衝堂", checked: true })).toBeInTheDocument();
    await user.click(reopened.getByRole("button", { name: "清除全部" }));
    expect(scope()).toHaveTextContent("未設定篩選條件");
  });

  it("requires text or a manual selection and clears the inline error on edit", async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "找課程" }));
    expect(screen.getByRole("alert")).toHaveTextContent("請寫下想學的內容");
    expect(apiMocks.parseSearchPlan).not.toHaveBeenCalled();
    await user.type(screen.getByRole("textbox"), "資料分析");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
