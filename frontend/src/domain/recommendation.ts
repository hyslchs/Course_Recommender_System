import { evaluateEligibility, courseConflicts, inferCourseStudyLevel, meetingsConflict, studyLevelsMatch } from "./eligibility";
import { matchesScope } from "./recommendationScope";
import { sameDepartment } from "./department";
import { completedCourseIds, semanticCandidate } from "./semester";
import { matchesAdvancedCourseFilters, matchesRequiredElectiveFilters, type AdvancedCourseFilters, type RequiredElectiveFilter } from "./courseFilters";
import type {
  CompletedCourse,
  Course,
  CourseSummary,
  Profile,
  Recommendation,
  RecommendationCategory,
  RecommendationCategoryFilters,
  HardConstraints,
} from "./types";

export const recommendationCategoryLabels: Record<RecommendationCategory, string> = {
  home_required: "本系必修",
  home_elective: "本系選修",
  general_education: "通識課程",
  external_department: "外系課程",
};

const COURSE_FAMILY_SIMILARITY = 0.975;

// v1.0 freezes phase 2 D. A missing weekly score keeps the full course score.
export const RECOMMENDATION_ALGORITHM = Object.freeze({ version: "v1.0", whole: 0.7, weeklyMax: 0.3 });

export type TimeOfDayFilter = "all" | "daytime" | "evening" | "weekday_evening_or_saturday";
export interface FilterEvidenceLabels {
  relation?: Record<string, string>;
  teachingMethod?: Record<string, string>;
  assessment?: Record<string, string>;
}

export function classifyRecommendationCategory(course: CourseSummary, profile?: Profile): RecommendationCategory {
  const isSameDepartment = sameDepartment(course, profile);
  if (isSameDepartment && course.required_elective_name === "必修") return "home_required";
  if (isSameDepartment && course.required_elective_name !== "通識") return "home_elective";
  if (course.required_elective_name === "通識") return "general_education";
  return "external_department";
}

const dot = (a: Float32Array, b: Float32Array): number => {
  let result = 0;
  for (let index = 0; index < a.length; index += 1) result += a[index] * b[index];
  return result;
};

function vectorAt(vectors: Float32Array, row: number, dimension: number): Float32Array {
  return vectors.subarray(row * dimension, (row + 1) * dimension);
}

function cosine(left: Float32Array, right: Float32Array): number {
  let numerator = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    numerator += left[index] * right[index];
    leftMagnitude += left[index] ** 2;
    rightMagnitude += right[index] ** 2;
  }
  return numerator / Math.max(Math.sqrt(leftMagnitude * rightMagnitude), 1e-12);
}

function normalizeFamilyText(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("zh-Hant")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

function courseContentSignature(course: CourseSummary): string {
  if (course.family_signature) return course.family_signature;
  const sections = (course as Partial<Course>).sections;
  return normalizeFamilyText([
    sections?.objective,
    sections?.weekly_progress,
    course.prerequisite,
  ].filter(Boolean).join("\n"));
}

function courseDepartmentSignature(course: CourseSummary): string {
  const value = [
    course.department_identity,
    course.official_department_name_zh,
    course.department_display,
    course.department,
  ].find((candidate) => Boolean(candidate?.trim()));
  return normalizeFamilyText(value);
}

function isGenericIndependentCourseTitle(course: CourseSummary): boolean {
  return /(專題|論文|獨立研究|個別研究|書報討論|實習)/.test(course.name_zh);
}

/**
 * Treat offerings as the same family only when the normalized title and credits
 * agree and there is additional evidence (same teacher, identical substantial
 * syllabus content, or the same department for a non-generic course title).
 * This avoids merging generic titles such as 「專題（一）」 across departments.
 */
export function sameCourseFamily(
  left: CourseSummary,
  right: CourseSummary,
  leftVector?: Float32Array,
  rightVector?: Float32Array,
): boolean {
  if (normalizeFamilyText(left.name_zh) !== normalizeFamilyText(right.name_zh)) return false;
  if (left.credits !== null && right.credits !== null && left.credits !== right.credits) return false;

  const leftTeacher = normalizeFamilyText(left.teacher);
  const rightTeacher = normalizeFamilyText(right.teacher);
  if (leftTeacher && leftTeacher === rightTeacher) return true;

  const leftContent = courseContentSignature(left);
  const rightContent = courseContentSignature(right);
  if (leftContent.length >= 80 && leftContent === rightContent) return true;

  const leftDepartment = courseDepartmentSignature(left);
  const rightDepartment = courseDepartmentSignature(right);
  const sameDepartmentIdentity = Boolean(leftDepartment && leftDepartment === rightDepartment);
  if (sameDepartmentIdentity && !isGenericIndependentCourseTitle(left)) return true;

  return Boolean(
    sameDepartmentIdentity
    && leftVector
    && rightVector
    && cosine(leftVector, rightVector) >= COURSE_FAMILY_SIMILARITY,
  );
}

function eligibilityPriority(status: Recommendation["eligibility"]): number {
  return {
    eligible_confirmed: 0,
    no_known_restriction: 1,
    needs_confirmation: 2,
    blocked_confirmed: 3,
  }[status];
}

function advancedFilterReasons(
  course: CourseSummary,
  filters?: AdvancedCourseFilters,
  labels: FilterEvidenceLabels = {},
): string[] {
  if (!filters) return [];
  const reasons: string[] = [];
  if (filters.classTime.mode === "sections") {
    const selected = new Set(filters.classTime.sections);
    const matched = [...new Set(course.meetings.flatMap((meeting) => meeting.sections).filter((section) => selected.has(section)))];
    if (matched.length) reasons.push(`包含 ${matched.join("、")}`);
  }
  const matchedWeighted = (
    rows: CourseSummary["teaching_methods"] | CourseSummary["assessments"],
    selectedIds: string[],
    criterion: AdvancedCourseFilters["teachingMethodCriterion"],
  ) => {
    const available = rows ?? [];
    const maximum = available.length ? Math.max(...available.map((item) => item.percent)) : 0;
    return available
      .filter((item) => selectedIds.includes(item.id)
        && (criterion.mode === "minimum" ? item.percent >= criterion.minPercent : item.percent === maximum))
      .sort((left, right) => right.percent - left.percent);
  };
  const method = matchedWeighted(course.teaching_methods, filters.teachingMethodIds, filters.teachingMethodCriterion)[0];
  if (method) reasons.push(`${labels.teachingMethod?.[method.id] ?? method.label ?? method.id} ${method.percent}%`);
  const assessment = matchedWeighted(course.assessments, filters.assessmentMethodIds, filters.assessmentMethodCriterion)[0];
  if (assessment) reasons.push(`${labels.assessment?.[assessment.id] ?? assessment.label ?? assessment.id} ${assessment.percent}%`);
  if (filters.assessmentStyle !== "all") reasons.push({
    no_exams: "官方評量未列入考試",
    exam: "考試為主要評量",
    writing: "作業寫作為主要評量",
    presentation: "發表合作為主要評量",
    practical: "實作展演為主要評量",
    participation: "課堂參與為主要評量",
  }[filters.assessmentStyle]);
  if (filters.onlineTeaching.mode === "has_online") {
    const online = course.online_teaching;
    if (online?.sync && online.async) reasons.push("同步與非同步線上教學");
    else if (online?.sync) reasons.push("含同步線上教學");
    else if (online?.async) reasons.push("含非同步線上教學");
  } else if (filters.onlineTeaching.mode === "physical_only") reasons.push("純實體授課");
  if (filters.teachingLanguages.length && course.teaching_language) reasons.push(`授課語言：${course.teaching_language}`);
  if (filters.materialLanguages.length && course.material_language) reasons.push(`教材語言：${course.material_language}`);
  const selectedRelations = new Set([
    ...filters.relations.literacy,
    ...filters.relations.coreCompetencies,
    ...filters.relations.specialIssues,
  ]);
  const relation = (course.relations ?? []).find((item) => selectedRelations.has(item.id)
    && (filters.relations.includeIndirect || item.strength === "direct"));
  if (relation) reasons.push(`關聯：${labels.relation?.[relation.id] ?? relation.label ?? relation.id}`);
  return reasons.slice(0, 4);
}

interface RankingInput {
  filterOnly?: boolean;
  weeklyScores?: (number | null)[];
  catalog: CourseSummary[];
  courseIds: string[];
  vectors: Float32Array;
  dimension: number;
  query?: Float32Array;
  queryText?: string;
  profile?: Profile;
  categoryFilters?: RecommendationCategoryFilters;
  courseTagFilters?: string[];
  creditFilters?: number[];
  requiredElectiveFilters?: RequiredElectiveFilter[];
  completed: CompletedCourse[];
  dismissedIds: string[];
  scheduledCourses?: CourseSummary[];
  scheduledMeetings?: CourseSummary["meetings"];
  lockedCourses?: CourseSummary[];
  preferredWeekdays?: number[];
  includeNonPreferredWeekdays?: boolean;
  timeOfDayFilter?: TimeOfDayFilter;
  advancedFilters?: AdvancedCourseFilters;
  filterEvidenceLabels?: FilterEvidenceLabels;
  includeUnknownSchedule?: boolean;
  studyLevelFilter?: Profile["studyLevel"];
  includeUnknownStudyLevel?: boolean;
  hardConstraints?: HardConstraints;
  selectionLimit?: number;
}

function eligibleCourses(input: RankingInput) {
  if (!input.query && !input.filterOnly) return [];
  const rowById = new Map(input.courseIds.map((id, row) => [id, row]));
  const completedIds = completedCourseIds(input.completed);
  const completedNames = new Set(input.completed.map((item) => item.courseName));
  const dismissed = new Set(input.dismissedIds);
  const categoryFilters = input.categoryFilters ?? [];
  const courseTagFilters = new Set(input.courseTagFilters ?? []);
  const creditFilters = input.creditFilters ?? [];
  const requiredElectiveFilters = input.requiredElectiveFilters ?? [];
  const preferredWeekdays = input.preferredWeekdays ?? input.profile?.preferredWeekdays ?? [];
  const scheduledCourses = input.scheduledCourses ?? input.lockedCourses ?? [];

  return input.catalog.flatMap((course, order) => {
    if (!semanticCandidate(course, input.filterOnly)) return [];
    if (input.advancedFilters && !matchesScope(course, input.advancedFilters, input.profile)) return [];
    const row = rowById.get(course.course_id);
    if (row === undefined || completedIds.has(course.course_id) || dismissed.has(course.course_id)) return [];
    const eligibility = evaluateEligibility(course, input.profile, completedNames);
    const hasUnresolvedCoursePrerequisite = eligibility.blocked.some(
      (rule) => rule.kind === "course_prerequisite",
    );
    if (eligibility.status === "blocked_confirmed" && !hasUnresolvedCoursePrerequisite) return [];
    if (input.studyLevelFilter && input.studyLevelFilter !== "unknown") {
      const courseStudyLevel = inferCourseStudyLevel(course);
      if (courseStudyLevel === "unknown" && input.includeUnknownStudyLevel !== true) return [];
      if (courseStudyLevel !== "unknown" && !studyLevelsMatch(input.studyLevelFilter, courseStudyLevel)) return [];
    }
    if (courseConflicts(course, scheduledCourses).conflict) return [];
    if (input.scheduledMeetings && meetingsConflict(course.meetings, input.scheduledMeetings).conflict) return [];
    const broadTime = input.advancedFilters?.classTime.mode === "broad"
      ? input.advancedFilters.classTime.value
      : input.advancedFilters?.classTime.mode === "sections" ? "all" : input.timeOfDayFilter ?? "all";
    if (!matchesTimeOfDayFilter(course, broadTime, input.includeUnknownSchedule)) return [];
    if (input.advancedFilters && !matchesAdvancedCourseFilters(course, input.advancedFilters)) return [];
    const knownMeetings = course.meetings.filter((meeting) => meeting.weekday !== null);
    if (!input.includeNonPreferredWeekdays && preferredWeekdays.length > 0) {
      if (!knownMeetings.length && input.includeUnknownSchedule !== true) return [];
      if (knownMeetings.some((meeting) => !preferredWeekdays.includes(meeting.weekday!))) return [];
    }
    if (creditFilters.length > 0 && (course.credits === null || !creditFilters.includes(course.credits))) return [];
    if (courseTagFilters.size > 0 && !(course.course_tags ?? []).some((tag) => courseTagFilters.has(tag.code))) return [];
    if (input.hardConstraints && !matchesHardConstraints(course, input.hardConstraints)) return [];
    const category = classifyRecommendationCategory(course, input.profile);
    if (categoryFilters.length > 0 && !categoryFilters.includes(category)) return [];
    if ((!categoryFilters.length || input.advancedFilters?.includeHigherGrades !== undefined) && !matchesRequiredElectiveFilters(course, requiredElectiveFilters)) return [];

    return [{ course, order, row, eligibility: eligibility.status, category }];
  });
}

export function countCourseCandidates(input: RankingInput): number {
  return eligibleCourses(input).length;
}

export function rankCourses(input: RankingInput): Recommendation[] {
  return rankCoursesWithDiagnostics(input).recommendations;
}

export function rankCoursesWithDiagnostics(input: RankingInput): {
  recommendations: Recommendation[];
  candidateCount: number;
} {
  const candidates = eligibleCourses(input);
  const query = input.filterOnly ? undefined : input.query;
  const ranked = candidates.map((item) => {
    if (!query) return { ...item, score: 0 };
    const whole = dot(vectorAt(input.vectors, item.row, input.dimension), query);
    const weekly = input.weeklyScores?.[item.row];
    // Phase 2 D. Preserve the experiment's float32 tie behavior and empty-week fallback.
    const score = weekly == null ? whole : Math.fround(
      RECOMMENDATION_ALGORITHM.whole * whole + RECOMMENDATION_ALGORITHM.weeklyMax * weekly,
    );
    return { ...item, score };
  });
  if (query) ranked.sort((a, b) => b.score - a.score || a.order - b.order);

  // Only compare offerings with the same normalized title. Keep scanning after
  // the display limit so later sections can still appear as alternatives.
  type Family = typeof ranked;
  const families: Family[] = [];
  const byTitle = new Map<string, Family[]>();
  const limit = input.selectionLimit ?? 20;
  for (const item of ranked) {
    const key = normalizeFamilyText(item.course.name_zh);
    const bucket = byTitle.get(key);
    const family = bucket?.find(([first]) => sameCourseFamily(first.course, item.course));
    if (family) {
      family.push(item);
    } else if (families.length < limit) {
      const group = [item];
      families.push(group);
      if (bucket) bucket.push(group);
      else byTitle.set(key, [group]);
    }
  }

  const topic = input.queryText?.trim();
  const reasonsFor = (course: CourseSummary) => {
    const evidence = advancedFilterReasons(course, input.advancedFilters, input.filterEvidenceLabels);
    if (!query) return ["符合目前篩選條件", ...evidence];
    if (input.weeklyScores) return evidence;
    return [...evidence, topic ? `依「${topic}」的整體課程相似度排序` : "依整體課程相似度排序"];
  };
  const recommendations = families.map((members) => {
    // The strongest vector sets the family's rank. Personal preferences can
    // change which section is shown without moving the family.
    const score = members[0].score;
    if (query && input.profile && members.length > 1) {
      members.sort((a, b) =>
        eligibilityPriority(a.eligibility) - eligibilityPriority(b.eligibility)
        || Number(sameDepartment(b.course, input.profile)) - Number(sameDepartment(a.course, input.profile)));
    }
    const [first, ...others] = members;
    return {
      course: first.course,
      alternatives: others.map((item) => item.course),
      score,
      eligibility: first.eligibility,
      category: first.category,
      reasons: reasonsFor(first.course),
      alternativeReasons: Object.fromEntries(others.map(({ course }) => [course.course_id, reasonsFor(course)])),
    };
  });
  return { recommendations, candidateCount: candidates.length };
}

function matchesHardConstraints(course: CourseSummary, constraints: HardConstraints): boolean {
  const meetings = course.meetings ?? [];
  const inferredStudyLevel = inferCourseStudyLevel(course);
  if (constraints.weekdays?.length && !meetings.some((meeting) => meeting.weekday !== null && constraints.weekdays!.includes(meeting.weekday))) return false;
  if (constraints.excludedWeekdays?.length && meetings.some((meeting) => meeting.weekday !== null && constraints.excludedWeekdays!.includes(meeting.weekday))) return false;
  if (constraints.credits?.length && (course.credits === null || !constraints.credits.includes(course.credits))) return false;
  if (constraints.excludedCredits?.length && course.credits !== null && constraints.excludedCredits.includes(course.credits)) return false;
  if (constraints.sections?.length && !meetings.some((meeting) => meeting.sections.some((section) => constraints.sections!.includes(section)))) return false;
  if (constraints.excludedSections?.length && meetings.some((meeting) => meeting.sections.some((section) => constraints.excludedSections!.includes(section)))) return false;
  if (constraints.requiredElective?.length && !constraints.requiredElective.includes(course.required_elective_name)) return false;
  if (constraints.excludedRequiredElective?.length && constraints.excludedRequiredElective.includes(course.required_elective_name)) return false;
  if (constraints.divisions?.length && !constraints.divisions.includes(course.division)) return false;
  if (constraints.excludedDivisions?.length && constraints.excludedDivisions.includes(course.division)) return false;
  if (constraints.studyLevels?.length && !constraints.studyLevels.includes(inferredStudyLevel)) return false;
  if (constraints.excludedStudyLevels?.length && constraints.excludedStudyLevels.includes(inferredStudyLevel)) return false;
  if (constraints.departmentIdentity && course.department_identity !== constraints.departmentIdentity) return false;
  if (constraints.excludedDepartmentIdentity && course.department_identity === constraints.excludedDepartmentIdentity) return false;
  if (constraints.teacher && course.teacher !== constraints.teacher) return false;
  if (constraints.excludedTeacher && course.teacher === constraints.excludedTeacher) return false;
  return true;
}

export function matchesTimeOfDayFilter(
  course: Pick<Course, "meetings">,
  timeOfDayFilter: TimeOfDayFilter,
  includeUnknownSchedule?: boolean,
): boolean {
  const meetings = course.meetings ?? [];
  const hasUnknownSchedule = meetings.length === 0 || meetings.some(
    (meeting) => meeting.weekday === null || meeting.sections.length === 0,
  );
  if (hasUnknownSchedule && includeUnknownSchedule === false) return false;
  if (timeOfDayFilter === "all") return true;

  const knownMeetings = meetings.filter((meeting) => meeting.weekday !== null);
  const sections = knownMeetings.flatMap((meeting) => meeting.sections);
  if (!sections.length && includeUnknownSchedule !== true) return false;
  if (timeOfDayFilter === "weekday_evening_or_saturday") {
    return !knownMeetings.some((meeting) => (
      meeting.weekday !== 6
      && meeting.sections.some((section) => !section.toUpperCase().startsWith("E"))
    ));
  }

  const expectedPrefix = timeOfDayFilter === "evening" ? "E" : "D";
  return !sections.some((section) => !section.toUpperCase().startsWith(expectedPrefix));
}
