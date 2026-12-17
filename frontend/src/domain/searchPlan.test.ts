import { describe, expect, it } from "vitest";
import { applySearchPlan, type SearchCondition, type SearchPlan } from "./searchPlan";
import { createFilters, appliedFilterTags, removeAppliedFilters } from "@/pages/recommend/filterState";

const plan = (filters: SearchCondition[]): SearchPlan => ({
  semanticQuery: "Python", filters, unsupported: [], version: "test",
  options: {
    weekdays: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ value: String(day), label: String(day) })),
    sections: ["D1", "D2"].map((value) => ({ value, label: value })),
    creditFilters: ["2", "3"].map((value) => ({ value, label: value })),
    teachingLanguages: [{ value: "全英文", label: "全英文" }],
    assessmentStyle: [{ value: "no_exams", label: "無考試" }],
    requiredElectiveFilters: [{ value: "選修", label: "選修" }],
    materialLanguages: [], divisions: [], courseTagFilters: [],
  },
});
const condition = (field: SearchCondition["field"], values: string[], operator: SearchCondition["operator"] = "include"): SearchCondition => ({ field, values, operator, source: "原句片段" });

describe("search plan to shared filter state", () => {
  it("turns sentence conditions into the same manual filter fields", () => {
    const result = applySearchPlan(createFilters([1, 2, 3]), plan([
      condition("weekdays", ["5"]), condition("teachingLanguages", ["全英文"]), condition("assessmentStyle", ["no_exams"]),
    ]));
    expect(result.preferredWeekdays).toEqual([5]);
    expect(result.showOtherWeekdays).toBe(false);
    expect(result.teachingLanguages).toEqual(["全英文"]);
    expect(result.assessmentStyle).toBe("no_exams");
    expect(result.includeUnknownSchedule).toBe(false);
  });

  it("subtracts Friday from the default week and restores the original scope on removal", () => {
    const current = createFilters([1, 2, 3, 4, 5]);
    const result = applySearchPlan(current, plan([condition("weekdays", ["5"], "exclude")]));
    expect(result.preferredWeekdays).toEqual([1, 2, 3, 4]);
    expect(result.includeUnknownSchedule).toBe(false);
    expect(appliedFilterTags(result, [])[0].label).toBe("排除週五（週一至週四）");
    expect(removeAppliedFilters(result, [], ["weekdays"])).toEqual(current);
  });

  it("respects custom and unrestricted schedules and rejects an empty week", () => {
    const exclude = plan([condition("weekdays", ["5"], "exclude")]);
    expect(applySearchPlan(createFilters([2, 5, 6]), exclude).preferredWeekdays).toEqual([2, 6]);
    const all = { ...createFilters([1, 2]), showOtherWeekdays: true };
    const result = applySearchPlan(all, exclude);
    expect(result.preferredWeekdays).toEqual([1, 2, 3, 4, 6, 7]);
    expect(removeAppliedFilters(result, [], ["weekdays"])).toEqual(all);
    expect(() => applySearchPlan(createFilters([5]), exclude)).toThrow("沒有可上課");
    expect(applySearchPlan(createFilters([1, 2]), plan([condition("weekdays", ["6"])])).preferredWeekdays).toEqual([6]);
  });

  it("excludes early sections without excluding Mondays or requiring early sections", () => {
    const result = applySearchPlan(createFilters([1, 2, 3]), plan([condition("sections", ["D1"], "exclude")]));
    expect(result.excludedSections).toEqual(["D1"]);
    expect(result.classTime).toEqual({ mode: "all" });
    expect(result.preferredWeekdays).toEqual([1, 2, 3]);
  });

  it("rejects conflict with a manual selection instead of silently overriding it", () => {
    expect(() => applySearchPlan(createFilters([1]), plan([condition("weekdays", ["5"])]), new Set(["preferredWeekdays"]))).toThrow("衝突");
    const current = { ...createFilters([1]), creditFilters: [2, 3] };
    expect(applySearchPlan(current, plan([condition("creditFilters", ["3"])]), new Set(["creditFilters"])).creditFilters).toEqual([3]);
  });

  it("does not leave a category filter masking a parsed required/elective selection", () => {
    expect(applySearchPlan(createFilters([1]), plan([condition("requiredElectiveFilters", ["選修"])] )).categoryFilters).toEqual([]);
    expect(() => applySearchPlan(createFilters([1]), plan([condition("requiredElectiveFilters", ["選修"])]), new Set(["categoryFilters"]))).toThrow("重疊");
  });

  it("rejects invented options and empty intersections", () => {
    expect(() => applySearchPlan(createFilters([1]), plan([condition("weekdays", ["8"])]))).toThrow("無效");
    expect(() => applySearchPlan(createFilters([1]), plan([condition("weekdays", ["5"]), condition("weekdays", ["5"], "exclude")]))).toThrow("矛盾");
  });
});
