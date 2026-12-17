import { describe, expect, it } from "vitest";
import { createFilters, clearFilters } from "@/pages/recommend/filterState";
import { applySearchPlan, type SearchCondition } from "./searchPlan";
import { changeScope, defaultSwitches, initialScope, matchesScope, readScope, scopePreferenceId } from "./recommendationScope";
import type { CourseSummary, Profile } from "./types";

const student: Profile = {
  id: "current", department: "心理學系", grade: 2, division: "日間部",
  admissionYear: 114, interests: "", preferredWeekdays: [1, 2, 3, 4, 5], updatedAt: "now",
};
const initial = { ...createFilters(student.preferredWeekdays), ...initialScope(student) };
const rule = (field: SearchCondition["field"], ...values: string[]): SearchCondition =>
  ({ field, values, source: "選課", operator: "include" });
const apply = (filters: SearchCondition[], current = initial) => applySearchPlan(current, {
  filters, version: "test", semanticQuery: "", unsupported: [],
  options: Object.fromEntries(filters.map(f => [f.field, f.values.map(value => ({ value, label: value }))])),
}, new Set(), student);

describe("recommendation scope", () => {
  it("uses the student's own division and remembers only compatible choices", () => {
    expect(readScope(initial, student)).toEqual(defaultSwitches);
    const switches = { ...defaultSwitches, higher: false, crossLevel: true };
    const saved = { id: scopePreferenceId, division: "日間部", switches } as const;
    expect(initialScope(student, saved)).toMatchObject({ divisions: ["日間部", "研究所"], includeHigherGrades: false });
    expect(initialScope({ ...student, division: "夜間部" }, saved).divisions).toEqual(["進修部"]);
    expect(initialScope({ ...student, division: "研究所" }, saved).divisions).toEqual(["研究所"]);
  });

  it("maps a sentence to the same four manual settings independently of field order", () => {
    const rules = [rule("departmentScope", "home"), rule("gradeScope", "not_higher"),
      rule("divisionScope", "all"), rule("studyLevelScope", "all")];
    const switches = { external: false, higher: false, crossDivision: true, crossLevel: true };
    expect(apply(rules)).toEqual(changeScope(initial, student, switches));
    expect(readScope(apply(rules.reverse()), student)).toEqual(switches);
  });

  it("preserves general education and unrelated filters when switching off external courses", () => {
    const f = apply([rule("departmentScope", "external", "general"), rule("creditFilters", "2")]);
    expect(changeScope(f, student, { ...defaultSwitches, external: false })).toMatchObject({
      categoryFilters: ["general_education"], creditFilters: [2],
    });
    const unrestricted = clearFilters(f);
    const next = changeScope(unrestricted, student, { ...defaultSwitches, crossLevel: true });
    expect(next.divisions).toEqual(["日間部", "研究所", "二年制"]);
    expect(next.categoryFilters).toEqual([]);
  });

  it("turning off a sole source restores home instead of accidentally allowing everything", () => {
    const f = apply([rule("departmentScope", "external"), rule("studyLevelScope", "master")]);
    expect(f.graduateLevel).toBe("master");
    expect(changeScope(f, student, { ...defaultSwitches, external: false })).toMatchObject({
      categoryFilters: ["home_required", "home_elective"], divisions: ["日間部"], graduateLevel: undefined,
    });
  });

  it("compares grades within a study level and retains unmarked courses", () => {
    const f = apply([rule("gradeScope", "not_higher"), rule("studyLevelScope", "all")]);
    for (const [grade, ok] of [[null, true], [1, true], [2, true], [3, false]] as const) {
      expect(matchesScope({ grade, division: "日間部" } as CourseSummary, f, student)).toBe(ok);
    }
    expect(matchesScope({ raw_department: "心理三甲", division: "進修部" } as CourseSummary, f, student)).toBe(false);
    expect(matchesScope({ grade: 3, division: "研究所" } as CourseSummary, f, student)).toBe(true);
  });

  it("can exclude master's courses without hiding undergraduates or opening other divisions", () => {
    const f = apply([rule("studyLevelScope", "undergraduate", "doctoral")],
      { ...initial, divisions: ["日間部", "研究所"] });
    expect(f.divisions).toEqual(["日間部", "研究所"]);
    expect(matchesScope({ division: "研究所", study_level: "master" } as CourseSummary, f, student)).toBe(false);
    expect(matchesScope({ division: "研究所", study_level: "doctoral" } as CourseSummary, f, student)).toBe(true);
    expect(matchesScope({ division: "日間部" } as CourseSummary, f, student)).toBe(true);
  });
});
