import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { eligibilityStatusLabels, eligibilityStatusShortLabels } from "@/domain/eligibility";
import { recommendationCategoryLabels } from "@/domain/recommendation";
import type { Course, EligibilityStatus, RecommendationCategory } from "@/domain/types";
import { CourseCard, dcardCourseSearchUrl, formatCourseSearchCount } from "./CourseCard";
import { CategoryChip, EligibilityChip } from "./statusPresentation";

/**
 * Plan R3 guard.
 *
 * `category` and `eligibility` used to reach the DOM as `` `status ${status}` ``
 * — a class name assembled at runtime from a TS union, which no static analysis
 * can see. A CSS purge would delete `.status.blocked_confirmed` without a single
 * warning and the chip would lose its colour in production, silently.
 *
 * The values now ride on data attributes matched by literal selectors, and this
 * table is what stops anyone quietly dropping one channel of the §4.3 triple:
 * icon (`data-eligibility-icon`), text (the label), colour (HeroUI's own
 * `chip--*` class, which is where the token actually resolves).
 */
const ELIGIBILITY_CASES: Array<{ status: EligibilityStatus; chipClass: string; icon: string }> = [
  { chipClass: "chip--success", icon: "CheckCircle", status: "eligible_confirmed" },
  { chipClass: "chip--warning", icon: "Question", status: "needs_confirmation" },
  { chipClass: "chip--danger", icon: "Prohibit", status: "blocked_confirmed" },
  // Neutral on purpose: "we could not judge" must never read as "you are cleared".
  { chipClass: "chip--default", icon: "Info", status: "no_known_restriction" },
];

const CATEGORY_CASES: RecommendationCategory[] = [
  "home_required",
  "home_elective",
  "general_education",
  "external_department",
];

function course(overrides: Partial<Course> = {}): Course {
  return {
    academic_year: 113,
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
    sections: { objective: "認識機器學習的基本觀念。" },
    semester: 1,
    source_url: "https://example.test/CS101",
    teacher: "王老師",
    teacher_en: "Wang",
    ...overrides,
  };
}

/** `useFetchCoursesByIds` reaches for a QueryClient; every other context this card uses has a safe default. */
function Providers({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("recommendation cards", () => {
  it("keeps hours and actions visible while deferring secondary details", async () => {
    const user = userEvent.setup();
    render(<Providers><CourseCard rank={1} course={course({
      meetings: [{ weekday: 2, sections: ["D3", "D4"], room: null, week_pattern: null }],
    })} reasons={["符合喜好"]} /></Providers>);
    expect(screen.getByText(/10:10–12:00/)).toBeVisible();
    expect(screen.getByRole("button", { name: /加入 我的課表/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: "標記已修" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /查看課綱與判斷依據/ }));
    expect(screen.getByRole("button", { name: "標記已修" })).toBeVisible();
    expect(screen.getByText("符合喜好")).toBeVisible();
  });
});

describe("eligibility and category chips", () => {
  it.each(ELIGIBILITY_CASES)("gives $status an icon, the long wording and the $chipClass token", ({ status, chipClass, icon }) => {
    const { container } = render(<EligibilityChip status={status} />);
    const chip = container.querySelector(`[data-eligibility="${status}"]`);
    expect(chip).not.toBeNull();
    expect(chip).toHaveClass("chip--soft", chipClass);
    expect(chip!.querySelector(`[data-eligibility-icon="${icon}"]`)).not.toBeNull();
    expect(chip).toHaveTextContent(eligibilityStatusLabels[status]);
  });

  /**
   * T02 handoff: there are two label sets and all four values differ. Both must
   * reach the same icon+text+colour treatment, so the short set is not a
   * second-class citizen with a bare `<span>`. Merging them is explicitly not
   * wanted — `eligibility.test.ts` pins both string tables.
   */
  it.each(ELIGIBILITY_CASES)("carries the same $chipClass token with the short wording for $status", ({ status, chipClass, icon }) => {
    const { container } = render(<EligibilityChip labels="short" status={status} />);
    const chip = container.querySelector(`[data-eligibility="${status}"]`);
    expect(chip).toHaveClass("chip--soft", chipClass);
    expect(chip!.querySelector(`[data-eligibility-icon="${icon}"]`)).not.toBeNull();
    expect(chip).toHaveTextContent(eligibilityStatusShortLabels[status]);
    expect(chip).not.toHaveTextContent(eligibilityStatusLabels[status]);
  });

  it("keeps the danger icon and colour when a blocking prerequisite replaces the wording", () => {
    const { container } = render(<EligibilityChip overrideLabel="有擋修條件" status="blocked_confirmed" />);
    const chip = container.querySelector('[data-eligibility="blocked_confirmed"]');
    expect(chip).toHaveClass("chip--danger");
    expect(chip!.querySelector('[data-eligibility-icon="Prohibit"]')).not.toBeNull();
    expect(chip).toHaveTextContent("有擋修條件");
  });

  it.each(CATEGORY_CASES)("labels %s with a neutral chip, never a status colour", (category) => {
    const { container } = render(<CategoryChip category={category} />);
    const chip = container.querySelector(`[data-category="${category}"]`);
    expect(chip).not.toBeNull();
    expect(chip).toHaveTextContent(recommendationCategoryLabels[category]);
    // §4.3: the category scale is separate from the semantic palette. The colour
    // arrives through `--category-bar` on the 4px leading rule, never through a
    // success/warning/danger chip token.
    expect(chip).toHaveClass("chip--default");
    for (const semantic of ["chip--success", "chip--warning", "chip--danger"]) {
      expect(chip).not.toHaveClass(semantic);
    }
  });
});

describe("CourseCard", () => {
  it("renders the course as an article with a single h2 title", () => {
    render(<Providers><CourseCard course={course()} /></Providers>);
    const card = screen.getByRole("article");
    expect(within(card).getByRole("heading", { level: 2 })).toHaveTextContent("機器學習概論");
    expect(within(card).getByText("Introduction to Machine Learning")).toBeInTheDocument();
    // No runtime-composed class names left on the card at all.
    expect(card.querySelector(".category-tag, .status")).toBeNull();
    expect(card.querySelector("[data-eligibility]")).toBeNull();
  });

  it("exposes the favourite toggle as a named, pressable icon-only control", async () => {
    const user = userEvent.setup();
    render(<Providers><CourseCard course={course()} /></Providers>);
    const toggle = screen.getByRole("button", { name: "收藏課程" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    // The tooltip mirrors the accessible name; it is not a substitute for it.
    // Asserted through keyboard focus rather than hover: React Aria opens a
    // focused tooltip immediately, where the hover path waits out the 700ms
    // warmup that jsdom has no real clock for.
    await user.tab();
    expect(toggle).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("收藏課程");
  });

  it("offers the three actions as buttons, with the schedule action disabled once scheduled", () => {
    render(<Providers><CourseCard course={course()} /></Providers>);
    expect(screen.getByRole("button", { name: "加入 我的課表" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "標記已修" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "不感興趣" })).toBeEnabled();
    expect(screen.getByRole("link", { name: "到 Dcard 查詢課程評價" })).toHaveAttribute("href", dcardCourseSearchUrl("機器學習概論", "王老師"));
    expect(screen.getByRole("link", { name: "到 Dcard 查詢課程評價" })).toHaveAttribute("target", "_blank");
  });

  it("encodes the course and teacher as one Dcard search query with a space", () => {
    expect(dcardCourseSearchUrl("大數據資料分析與應用", "杜海倫")).toBe("https://www.dcard.tw/search?forum=fju&query=%E5%A4%A7%E6%95%B8%E6%93%9A%E8%B3%87%E6%96%99%E5%88%86%E6%9E%90%E8%88%87%E6%87%89%E7%94%A8%20%E6%9D%9C%E6%B5%B7%E5%80%AB&tab=latest");
  });

  it("shows syllabus evidence behind a disclosure rather than a bare details element", async () => {
    const user = userEvent.setup();
    const { container } = render(<Providers><CourseCard course={course()} /></Providers>);
    expect(container.querySelector("details")).toBeNull();
    const trigger = screen.getByRole("button", { name: /查看課綱與判斷依據/ });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "開啟官方課綱" })).toHaveAttribute("href", "https://example.test/CS101");
  });

  it("changes the original weekly excerpt and filters with the selected section", async () => {
    const user = userEvent.setup();
    const passages = new Map([
      ["CS101", { course_id: "CS101", weeks: [3, 5], text: "決策樹與分類" }],
      ["CS101-B", { course_id: "CS101-B", weeks: [12], text: "類神經網路" }],
    ]);
    render(<Providers><CourseCard course={course()} alternatives={[
      course({ course_id: "CS101-B", teacher: "李老師" }),
      course({ course_id: "CS101-C", teacher: "張老師" }),
    ]} weeklyPassages={passages} reasons={["實作 30%"]} alternativeReasons={{ "CS101-B": ["實作 50%"] }} /></Providers>);
    expect(screen.getByText("第 3、5 週")).toBeInTheDocument();
    expect(screen.getByText("決策樹與分類")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /可選的班別／共同開課項目/ }));
    await user.click(screen.getByRole("radio", { name: /李老師/ }));
    expect(screen.getByText("第 12 週")).toBeInTheDocument();
    expect(screen.getByText("類神經網路")).toBeInTheDocument();
    expect(screen.getByText("實作 50%")).toBeInTheDocument();
    expect(screen.queryByText("實作 30%")).not.toBeInTheDocument();
    expect(screen.queryByText("決策樹與分類")).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /張老師/ }));
    expect(screen.queryByText("為什麼推薦這堂？")).not.toBeInTheDocument();
  });

  it("turns mutually exclusive class variants into one radio group", async () => {
    const user = userEvent.setup();
    const alternative = course({ course_id: "CS101-B", official_department_label: "資工系乙班", teacher: "李老師" });
    render(<Providers><CourseCard alternatives={[alternative]} course={course()} /></Providers>);
    await user.click(screen.getByRole("button", { name: /可選的班別／共同開課項目/ }));
    const group = screen.getByRole("radiogroup", { name: "選擇班別／共同開課項目" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(radios[0]).toBeChecked();
    await user.click(radios[1]);
    expect(radios[1]).toBeChecked();
    // The department, teacher, meetings and eligibility wording are the radio's
    // accessible name, so a screen-reader user hears the whole option, not "選項二".
    expect(radios[1]).toHaveAccessibleName(/資工系乙班/);
    expect(radios[1]).toHaveAccessibleName(/李老師/);
    // Selecting a variant re-renders the whole card against it.
    expect(within(screen.getByRole("article").querySelector(".meta")!).getByText("資工系乙班")).toBeInTheDocument();
  });

  it("announces cautions through an alert with an indicator, not colour alone", () => {
    const { container } = render(<Providers><CourseCard course={course({
      eligibility_rules: [{
        kind: "course_prerequisite",
        reason_code: "course_prerequisite",
        source_field: "prerequisite",
        message: "須先修程式設計",
        evidence: "須先修程式設計",
        value: { course_name: "程式設計" },
      }],
    })} /></Providers>);
    const alert = screen.getByRole("status");
    expect(alert).toHaveClass("alert--warning");
    expect(alert).toHaveTextContent("修課前請確認");
    expect(alert).toHaveTextContent("本課程設有先修條件，請確認你是否已修畢。");
    expect(container.querySelector(".alert__indicator")).not.toBeNull();
  });
  it("shows course-search counts in the collapsed card metadata", async () => {
    const user = userEvent.setup();
    const { container } = render(<Providers><CourseCard course={course({
      course_search_counts: { selectable_count: 55, external_count: 10 },
    })} /></Providers>);
    const card = screen.getByRole("article");
    const meta = card.querySelector(".meta");
    expect(meta).not.toBeNull();
    expect(within(meta as HTMLElement).getByText("可選課人數：55")).toBeInTheDocument();
    expect(within(meta as HTMLElement).getByText("外系人數：10")).toBeInTheDocument();
    expect(card).not.toHaveTextContent("totNum");
    expect(card).not.toHaveTextContent("outNum");

    await user.click(screen.getByRole("button", { name: /查看課綱與判斷依據/ }));
    expect(within(card.querySelector(".meta")!).getByText("可選課人數：55")).toBeInTheDocument();
  });

  it("renders zero and an em dash for course-search count values", () => {
    render(<Providers><CourseCard course={course({
      course_search_counts: { selectable_count: 0, external_count: null },
    })} /></Providers>);
    expect(screen.getByText("可選課人數：0")).toBeInTheDocument();
    expect(screen.getByText("外系人數：—")).toBeInTheDocument();
    expect(formatCourseSearchCount(undefined)).toBe("—");
  });
});
