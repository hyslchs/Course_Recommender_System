import "@testing-library/jest-dom/vitest";
import { MemoryRouter } from "react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DataPage } from "./DataPage";
import type { Profile, SchedulePlan } from "@/domain/types";
import { SchedulePlanContext } from "@/hooks/useSchedulePlans";
import { FeedbackProvider } from "@/components/ui";

const dbMocks = vi.hoisted(() => ({
  clearPersonalData: vi.fn(),
  createBackup: vi.fn(),
  deleteRecord: vi.fn(),
  getAllRecords: vi.fn(),
  getRecord: vi.fn(),
  importBackup: vi.fn(),
  putRecord: vi.fn(),
  putRecords: vi.fn(),
  validateBackup: vi.fn(),
}));
const localDataMocks = vi.hoisted(() => ({ profile: undefined as Profile | undefined, schedulePlans: [] as unknown[], completedCourses: [] as unknown[], favorites: [] as unknown[], dismissedCourses: [] as unknown[] }));
const queryMocks = vi.hoisted(() => ({ courses: [] as unknown[], lookup: vi.fn() }));
vi.mock("@/data/db", () => dbMocks);
vi.mock("@/hooks/localData", () => ({
  useLocalDataState: () => ({ writable: true }),
  useProfile: () => localDataMocks.profile,
  useLocalRecords: (store: "completedCourses" | "favorites" | "dismissedCourses") => localDataMocks[store],
}));
vi.mock("@/data/queries", () => ({
  useFetchCoursesByIds: () => async () => queryMocks.courses,
  useCoursesByIds: () => ({ data: queryMocks.courses, error: null, isPending: false }),
  useLookupCourses: () => ({ mutateAsync: queryMocks.lookup }),
}));

function mount(activePlan?: SchedulePlan) {
  return render(<SchedulePlanContext.Provider value={{ activePlan, plans: activePlan ? [activePlan] : [], selectPlan: vi.fn() }}>
    <MemoryRouter initialEntries={["/data"]}><FeedbackProvider><DataPage /></FeedbackProvider></MemoryRouter>
  </SchedulePlanContext.Provider>);
}

const profile: Profile = {
  id: "current", division: "日間部", department: "資訊工程學系", grade: 1,
  admissionYear: 115, interests: "", preferredWeekdays: [1, 2], updatedAt: "now",
};

async function openBackup(user: ReturnType<typeof userEvent.setup>, saved?: Profile) {
  const backup = {
    exportedAt: "2026-12-17T03:40:00.000Z",
    data: { profile: saved ? [saved] : [], completedCourses: [], favorites: [], dismissedCourses: [], schedulePlans: [] },
  };
  dbMocks.validateBackup.mockReturnValue(backup);
  const file = new File([JSON.stringify(backup)], "backup.json", { type: "application/json" });
  await user.upload(screen.getByLabelText("選擇備份檔案"), file);
  return within(await screen.findByRole("dialog", { name: "確認匯入備份" }));
}

describe("DataPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localDataMocks.profile = undefined;
    localDataMocks.completedCourses = [];
    localDataMocks.favorites = [];
    localDataMocks.dismissedCourses = [];
    queryMocks.courses = [];
    dbMocks.clearPersonalData.mockResolvedValue(undefined);
    dbMocks.deleteRecord.mockResolvedValue(undefined);
  });
  /**
   * The one irreversible control on the page. `ConfirmDialog` is HeroUI's
   * `AlertDialog`, so this pins the three behaviours the plain button never had:
   * a contained Tab cycle, Escape to cancel, and focus back on the opener.
   */
  it("guards the destructive clear behind a focus-trapping alertdialog", async () => {
    const user = userEvent.setup();
    mount();
    const trigger = await screen.findByRole("button", { name: "清除所有個人資料" });
    await user.click(trigger);

    const dialog = await screen.findByRole("alertdialog");
    const cancel = within(dialog).getByRole("button", { name: "取消" });
    const confirm = within(dialog).getByRole("button", { name: "清除所有資料" });

    await user.tab();
    expect(cancel).toHaveFocus();
    await user.tab();
    expect(confirm).toHaveFocus();
    // Contained: Tab past the last control wraps back inside instead of escaping.
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(dbMocks.clearPersonalData).not.toHaveBeenCalled();
    // React Aria restores on the next animation frame rather than synchronously.
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("reviews ambiguous matches before writing and preserves unmatched input", async () => {
    const user = userEvent.setup();
    localDataMocks.profile = profile;
    queryMocks.lookup.mockResolvedValue({
      items: ["A", "B", "C", "D"].map((id) => ({
        course_id: id, department: id === "B" ? profile.department : "其他系", ava_no: "CS" + id, name_zh: "資料結構", teacher: id + "老師", meetings: [],
      })),
      unmatched_values: ["missing"],
    });
    localDataMocks.completedCourses = [{ id: "C", courseId: "C", courseName: "資料結構", continueLearning: true }];
    mount();
    const field = screen.getByLabelText("課號或完整課名");
    await user.type(field, "資料結構，Missing");
    await user.click(screen.getByRole("button", { name: "辨識並預覽" }));
    const review = within(await screen.findByRole("dialog"));
    expect(review.getByRole("heading", { name: "資料結構（4 筆）" })).toBeVisible();
    expect(review.getAllByRole("checkbox")[0]).toHaveAccessibleName(/本系.*CSB/);
    expect(review.getByRole("button", { name: "確認加入 0 門" })).toBeDisabled();
    expect(review.getByRole("checkbox", { name: /CSC/ })).toBeDisabled();
    expect(dbMocks.putRecords).not.toHaveBeenCalled();
    await user.click(review.getByText(/CSB/));
    await user.click(review.getByRole("button", { name: "確認加入 1 門" }));
    await waitFor(() => expect(field).toHaveValue("Missing"));
    expect(dbMocks.putRecords).toHaveBeenCalledWith("completedCourses", [expect.objectContaining({ id: "B" })]);
  });

  it("clears only after the confirm button, and announces the result", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "清除所有個人資料" }));
    const confirmation = await screen.findByRole("alertdialog", { name: "清除所有個人資料？" });
    await user.click(within(confirmation).getByRole("button", { name: "清除所有資料" }));
    await waitFor(() => expect(dbMocks.clearPersonalData).toHaveBeenCalledOnce());
    const message = await screen.findByText("這台裝置上的個人資料已清除");
    expect(message.closest('[role="status"]')).toBeInTheDocument();
  });

  it("keeps the route's single h1 and puts the card titles below it", async () => {
    mount();
    await screen.findByRole("button", { name: "清除所有個人資料" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("資料管理");
    expect(screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent))
      .toEqual(["批次加入已修課程", "備份與清除", "收藏課程", "尚未收藏課程", "不感興趣的課程", "沒有不感興趣的課程", "已修課程", "尚未加入已修課程"]);
    expect(screen.queryAllByRole("heading", { level: 3 })).toHaveLength(0);
  });


  it("removes the local summary while keeping data actions and the favorites section", async () => {
    mount();
    expect(await screen.findByRole("heading", { name: "收藏課程" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "尚未收藏課程" })).toBeInTheDocument();
    expect(screen.queryByText("本機資料摘要")).not.toBeInTheDocument();
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "匯出備份檔案" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "匯入備份檔案" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清除所有個人資料" })).toBeInTheDocument();
  });
  it("shows the batch-import note directly, without an info button", async () => {
    mount();
    expect(await screen.findByText("目前查詢 115-1 的課程。過去修過的課若本學期沒有開設，可能查不到。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看批次加入說明" })).not.toBeInTheDocument();
  });
  it("shows favorited course details and lets the user cancel the favorite", async () => {
    const user = userEvent.setup();
    localDataMocks.favorites = [{ id: "CS101", addedAt: "2026-08-26T00:00:00.000Z" }];
    queryMocks.courses = [{
      course_id: "CS101",
      name_zh: "機器學習概論",
      meetings: [{ weekday: 1, sections: ["D1"], week_pattern: "A", room: "" }],
      department: "資訊工程學系",
      department_display: "資訊工程學系",
      teacher: "王老師",
      credits: 3,
      source_url: "https://example.edu/course/CS101",
    }];

    mount();
    expect(screen.getByRole("link", { name: "到探索課程只看收藏" })).toHaveAttribute("href", "/explore?favorites=1");
    expect(screen.getByText(/08:10–09:00/)).toBeVisible();
    expect(screen.getByRole("button", { name: "加入 我的課表" })).toBeEnabled();
    expect(screen.getByText("機器學習概論")).toBeInTheDocument();
    expect(screen.getByText("資訊工程學系 · 王老師 · 3 學分")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看官方課綱" })).toHaveAttribute("href", "https://example.edu/course/CS101");
    await user.click(screen.getByRole("button", { name: "取消收藏" }));
    await waitFor(() => expect(dbMocks.deleteRecord).toHaveBeenCalledWith("favorites", "CS101"));
    expect(await screen.findByText("已取消收藏「機器學習概論」")).toBeInTheDocument();
  });
  it("checks an overridden time and asks before adding a conflicting favorite", async () => {
    const user = userEvent.setup();
    const meetings = [{ weekday: 2, sections: ["D2"], week_pattern: "A", room: "" }];
    localDataMocks.favorites = [{ id: "CS101" }, { id: "A" }];
    queryMocks.courses = [
      { course_id: "CS101", name_zh: "資料結構", meetings },
      { course_id: "A", name_zh: "微積分", meetings: [] },
    ];
    mount({ id: "plan", name: "週二課表", createdAt: "now", updatedAt: "now",
      entries: [{ courseId: "A", locked: false, meetingsOverride: meetings }] });
    expect(screen.getByRole("button", { name: "已加入課表" })).toBeDisabled();
    expect(screen.getByText(/「資料結構」與「微積分」.*衝堂/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "加入 週二課表" }));
    const dialog = within(await screen.findByRole("alertdialog", { name: "確認加入課表" }));
    expect(dialog.getByText(/微積分/)).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "取消" }));
    expect(dbMocks.putRecord).not.toHaveBeenCalled();
  });

  it("offers to restore a profile by default when the device has none", async () => {
    const user = userEvent.setup();
    mount();
    const dialog = await openBackup(user, profile);
    expect(dialog.getByText(/備份時間/)).not.toHaveTextContent("T03:40");
    expect(dialog.getByRole("checkbox", { name: /一併還原/ })).toBeChecked();
    await user.click(dialog.getByRole("button", { name: "匯入並合併" }));
    expect(dbMocks.importBackup).toHaveBeenCalledWith(expect.anything(), true);
    expect(await screen.findByText("匯入完成")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看我的課表" })).toHaveAttribute("href", "/schedule");
  });

  it("preserves an existing profile unless explicitly checked", async () => {
    const user = userEvent.setup();
    localDataMocks.profile = profile;
    mount();
    const dialog = await openBackup(user, { ...profile, department: "其他系" });
    const overwrite = dialog.getByRole("checkbox", { name: /覆蓋目前設定/ });
    expect(overwrite).not.toBeChecked();
    expect(dialog.getByText(/只合併紀錄/)).toBeVisible();
    await user.click(overwrite);
    expect(dialog.getByRole("button", { name: "匯入並覆蓋個人設定" })).toBeEnabled();
    await user.click(overwrite);
    await user.click(dialog.getByRole("button", { name: "匯入並合併" }));
    expect(dbMocks.importBackup).toHaveBeenCalledWith(expect.anything(), false);
  });

  it("does not offer to replace a profile when none is in the file", async () => {
    const user = userEvent.setup();
    localDataMocks.profile = profile;
    mount();
    const dialog = await openBackup(user);
    expect(dialog.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(dialog.getByText(/沒有個人設定，會保留本機設定/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "取消" }));
    expect(dbMocks.importBackup).not.toHaveBeenCalled();
  });

  it("shows dismissed course details and lets the user restore recommendations", async () => {
    const user = userEvent.setup();
    localDataMocks.dismissedCourses = [{ id: "CS202", addedAt: "2026-08-26T00:00:00.000Z" }];
    queryMocks.courses = [{
      course_id: "CS202",
      name_zh: "編譯器設計",
      department: "資訊工程學系",
      department_display: "資訊工程學系",
      teacher: "李老師",
      credits: 3,
      source_url: "https://example.edu/course/CS202",
    }];

    mount();
    expect(screen.getByRole("heading", { name: "不感興趣的課程" })).toBeInTheDocument();
    expect(screen.getByText("編譯器設計")).toBeInTheDocument();
    expect(screen.getByText("資訊工程學系 · 李老師 · 3 學分")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "恢復推薦" }));
    await waitFor(() => expect(dbMocks.deleteRecord).toHaveBeenCalledWith("dismissedCourses", "CS202"));
    expect(await screen.findByText("已恢復推薦「編譯器設計」")).toBeInTheDocument();
  });
});
