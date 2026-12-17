import type { AssessmentStyle, RecommendFilters } from "./courseFilters";

import { changeScope, homeCategories, readScope, scopeDivisions } from "./recommendationScope";
import type { Profile } from "./types";

type ScopeField = "departmentScope" | "gradeScope" | "divisionScope" | "studyLevelScope";
export type SearchFilterField = ScopeField | "weekdays" | "creditFilters" | "sections" | "teachingLanguages"
  | "materialLanguages" | "requiredElectiveFilters" | "divisions" | "courseTagFilters" | "assessmentStyle";

export interface SearchCondition {
  field: SearchFilterField;
  operator: "include" | "exclude";
  values: string[];
  source: string;
}

export interface SearchPlan {
  version: string;
  semanticQuery: string;
  /** Verbatim evidence only returned by a development backend. */
  topicSources?: string[];
  preferenceSources?: string[];
  filters: SearchCondition[];
  unsupported: string[];
  options: Partial<Record<SearchFilterField, { value: string; label: string }[]>>;
}

const stateKeys: Record<Exclude<SearchFilterField, ScopeField>, keyof RecommendFilters> = {
  weekdays: "preferredWeekdays", creditFilters: "creditFilters", sections: "classTime",
  teachingLanguages: "teachingLanguages", materialLanguages: "materialLanguages",
  requiredElectiveFilters: "requiredElectiveFilters", divisions: "divisions",
  courseTagFilters: "courseTagFilters", assessmentStyle: "assessmentStyle",
};

/** Compile the plan into the SAME state used by manual controls, never a second predicate engine. */
export function applySearchPlan(current: RecommendFilters, plan: SearchPlan, touched: Set<string> = new Set(), profile?: Profile): RecommendFilters {
  const next = { ...current };
  for (const field of new Set(plan.filters.map((item) => item.field))) {
    const include = plan.filters.find((item) => item.field === field && item.operator === "include");
    const exclude = plan.filters.find((item) => item.field === field && item.operator === "exclude");
    const allowed = plan.options[field]?.map((item) => item.value) ?? [];
    if ([...(include?.values ?? []), ...(exclude?.values ?? [])].some((value) => !allowed.includes(value))) {
      throw new Error("搜尋條件包含無效選項，請重新分析需求。");
    }
    let values = (include?.values ?? allowed).filter((value) => !exclude?.values.includes(value));
    if (!values.length) throw new Error("搜尋條件互相矛盾，請修改需求。");
    if (field === "departmentScope") {
      next.categoryFilters = [
        ...(values.includes("home") ? homeCategories : []),
        ...(values.includes("external") ? ["external_department" as const] : []),
        ...(values.includes("general") ? ["general_education" as const] : []),
      ];
      continue;
    }
    if (field === "gradeScope") {
      next.includeHigherGrades = !values.includes("not_higher");
      continue;
    }
    // Resolve all division-related fields together below, independent of model order.
    if (field === "divisionScope" || field === "studyLevelScope" || field === "divisions" && profile) continue;
    const key = stateKeys[field];
    if (field === "sections") {
      if (touched.has("classTime") && current.classTime.mode !== "all") {
        throw new Error("句子的節次條件與手動時間設定重疊，請先清除時間條件或修改需求。");
      }
      if (include) next.classTime = { mode: "sections", sections: values, within: true };
      next.excludedSections = exclude?.values ?? [];
      next.includeUnknownSchedule = false;
      continue;
    }
    // An exclusion only narrows the current scope, even before a manual edit.
    // An explicit inclusion (e.g. Saturday) may still replace the weekday default.
    const subtractDays = field === "weekdays" && exclude && !include;
    if (subtractDays || touched.has(key) || field === "weekdays" && touched.has("showOtherWeekdays")) {
      const existing = field === "weekdays" ? (current.showOtherWeekdays ? [] : current.preferredWeekdays.map(String))
        : field === "assessmentStyle" ? (current.assessmentStyle === "all" ? [] : [current.assessmentStyle])
        : (current[key] as Array<string | number>).map(String);
      if (existing.length) {
        values = values.filter((value) => existing.includes(value));
        if (!values.length && subtractDays) throw new Error("排除後沒有可上課的日子，請調整「手動篩選」中的上課星期。");
        if (!values.length) throw new Error("句子中的條件與手動篩選衝突，請先修改或移除對應標籤。");
      }
    }
    if (field === "weekdays") {
      const base = current.weekdayExclusion ?? current;
      next.weekdayExclusion = subtractDays ? {
        days: [...new Set([...(current.weekdayExclusion?.days ?? []), ...exclude.values.map(Number)])],
        preferredWeekdays: base.preferredWeekdays,
        showOtherWeekdays: base.showOtherWeekdays,
        includeUnknownSchedule: base.includeUnknownSchedule,
      } : undefined;
      next.preferredWeekdays = values.map(Number);
      next.showOtherWeekdays = false;
      next.includeUnknownSchedule = false;
    } else if (field === "creditFilters") next.creditFilters = values.map(Number);
    else if (field === "assessmentStyle") next.assessmentStyle = values[0] as AssessmentStyle;
    else if (field === "requiredElectiveFilters") {
      if (!profile && touched.has("categoryFilters") && current.categoryFilters.length) {
        throw new Error("句子的必選修條件與手動課程類別重疊，請先清除課程類別或修改需求。");
      }
      if (!profile) next.categoryFilters = [];
      next.requiredElectiveFilters = values as RecommendFilters["requiredElectiveFilters"];
    } else next[field] = values;
  }
  if (profile) applyDivisionScope(next, plan.filters, profile);
  return next;
}

function applyDivisionScope(next: RecommendFilters, filters: SearchCondition[], profile: Profile) {
  const find = (field: SearchFilterField, operator = "include") =>
    filters.find(item => item.field === field && item.operator === operator)?.values;
  const across = find("divisionScope");
  const levels = find("studyLevelScope");
  const only = find("divisions");
  const excluded = find("divisions", "exclude");
  if (!across && !levels && !only && !excluded) return;
  const { own, crossDivision, crossLevel } = scopeDivisions(profile);
  const switches = readScope(next, profile);
  if (across) switches.crossDivision = across.includes("all");
  if (levels?.includes("same") || levels?.includes("all")) switches.crossLevel = levels.includes("all");
  let allowed = changeScope(next, profile, switches).divisions;
  if (!allowed.length) allowed = ["日間部", "進修部", "研究所", "二年制"];
  if (only) allowed = only;
  if (only || levels) next.graduateLevel = undefined;
  if (levels && !levels.includes("all")) {
    const undergrad = levels.includes("undergraduate") || levels.includes("same") && own !== "研究所";
    const grad = levels.includes("master") || levels.includes("doctoral") || levels.includes("same") && own === "研究所";
    if (!only && grad && !undergrad) allowed = ["研究所"];
    if (!only && undergrad && !allowed.some(d => d !== "研究所")) allowed = [own === "研究所" ? crossLevel : own];
    allowed = allowed.filter(d => d === "研究所" ? grad : undergrad);
    if (levels.includes("master") !== levels.includes("doctoral")) {
      next.graduateLevel = levels.includes("master") ? "master" : "doctoral";
    }
  }
  if (across?.includes("same")) allowed = allowed.filter(d => d !== crossDivision);
  next.divisions = allowed.filter(value => !excluded?.includes(value));
  if (!next.divisions.includes("研究所")) next.graduateLevel = undefined;
  if (!next.divisions.length) throw new Error("部別與學制條件沒有交集，請調整需求。");
}
