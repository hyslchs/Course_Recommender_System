import { inferAudienceGrade, inferCourseStudyLevel, inferProfileStudyLevel } from "./eligibility";
import type { AdvancedCourseFilters, RecommendFilters } from "./courseFilters";
import type { CourseSummary, Profile, RecommendationCategoryFilters, StudyLevel } from "./types";

export interface ScopeSwitches {
  external: boolean;
  higher: boolean;
  crossDivision: boolean;
  crossLevel: boolean;
}

export const defaultSwitches: ScopeSwitches = {
  external: true, higher: true, crossDivision: false, crossLevel: false,
};

export const scopePreferenceId = "recommendation-scope-v1";
export interface ScopePreference {
  id: typeof scopePreferenceId;
  division: string;
  switches: ScopeSwitches;
}

export const homeCategories: RecommendationCategoryFilters = ["home_required", "home_elective"];
const allCategories: RecommendationCategoryFilters = [...homeCategories, "external_department", "general_education"];
const allDivisions = ["日間部", "進修部", "研究所", "二年制"];

export function scopeDivisions(profile: Profile) {
  const own = profile.division === "夜間部" ? "進修部" : profile.division;
  return {
    own,
    crossDivision: own === "進修部" ? "日間部" : "進修部",
    crossLevel: own === "研究所" ? "日間部" : "研究所",
  };
}

export function initialScope(profile: Profile, saved?: ScopePreference): Pick<RecommendFilters, "divisions" | "categoryFilters" | "includeHigherGrades"> {
  const settings = saved?.division === profile.division && saved.switches &&
    Object.values(saved.switches).every(v => typeof v === "boolean")
    ? { ...defaultSwitches, ...saved.switches } : defaultSwitches;
  const { own, crossDivision, crossLevel } = scopeDivisions(profile);
  return {
    categoryFilters: settings.external ? [...homeCategories, "external_department"] : [...homeCategories],
    divisions: [own, ...(settings.crossDivision ? [crossDivision] : []), ...(settings.crossLevel ? [crossLevel] : [])],
    includeHigherGrades: settings.higher,
  };
}

/** The switches are projections of the manual controls, never a second predicate. */
export function readScope(f: RecommendFilters, profile: Profile): ScopeSwitches {
  const { crossDivision, crossLevel } = scopeDivisions(profile);
  return {
    external: !f.categoryFilters.length || f.categoryFilters.includes("external_department"),
    higher: f.includeHigherGrades !== false,
    crossDivision: !f.divisions.length || f.divisions.includes(crossDivision),
    crossLevel: !f.divisions.length || f.divisions.includes(crossLevel),
  };
}

export function changeScope(f: RecommendFilters, profile: Profile, next: ScopeSwitches): RecommendFilters {
  const previous = readScope(f, profile);
  const out = { ...f };
  if (next.external !== previous.external) {
    const categories = f.categoryFilters.length ? f.categoryFilters : allCategories;
    out.categoryFilters = next.external
      ? [...categories, "external_department"]
      : categories.filter(item => item !== "external_department");
    if (!out.categoryFilters.length) out.categoryFilters = [...homeCategories];
  }
  if (next.higher !== previous.higher) out.includeHigherGrades = next.higher;
  const divisions = scopeDivisions(profile);
  for (const key of ["crossDivision", "crossLevel"] as const) {
    if (next[key] === previous[key]) continue;
    const choices = out.divisions.length ? out.divisions : allDivisions;
    const target = divisions[key];
    out.divisions = next[key] ? [...choices, target] : choices.filter(value => value !== target);
    if (!out.divisions.length) out.divisions = [divisions.own];
    if (target === "研究所") out.graduateLevel = undefined;
  }
  return out;
}

export function matchesScope(course: CourseSummary, filters: AdvancedCourseFilters, profile?: Profile): boolean {
  const level = inferCourseStudyLevel(course);
  if (filters.graduateLevel && course.division === "研究所" && filters.graduateLevel !== level) return false;
  if (filters.includeHigherGrades !== false || !profile || level === "unknown") return true;
  const studentLevel = profileLevel(profile);
  if (level !== studentLevel) return true;
  const grade = inferAudienceGrade(course);
  return grade == null || grade <= profile.grade;
}

export function profileLevel(profile: Profile): StudyLevel {
  return profile.division === "研究所" && (profile.studyLevel === "doctoral" || profile.department.includes("博士"))
    ? "doctoral" : inferProfileStudyLevel(profile);
}
