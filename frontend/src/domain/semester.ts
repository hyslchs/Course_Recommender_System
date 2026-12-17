import type { ArtifactManifest, CompletedCourse, CourseSummary } from "./types";

// Records created before semester-aware storage all belong to the original release.
export const legacyTerm = "115-1";
export let currentTerm = legacyTerm;
export let currentYear = 115;
export type TermRecord = { term?: string };
export type PastCourse = { name: string; code?: string; term: string; matches: string[] };
export let pastCourses: Record<string, PastCourse> = {};

export function setSemester(manifest: Pick<ArtifactManifest, "academic_year" | "semester">, past: Record<string, PastCourse> = {}) {
  if (!Number.isInteger(manifest.academic_year) || ![1, 2].includes(manifest.semester)) throw new Error("學期資料不完整");
  currentYear = manifest.academic_year;
  currentTerm = `${currentYear}-${manifest.semester}`;
  pastCourses = past;
}

export function isCurrent(row: TermRecord) {
  return (row.term ?? legacyTerm) === currentTerm;
}

export function completedCourseIds(completed: CompletedCourse[]) {
  const ids = new Set(completed.map(item => item.courseId));
  for (const item of completed) {
    if (item.continueLearning) continue;
    const previous = pastCourses[item.courseId];
    if (previous && previous.name.trim() === item.courseName.trim()) {
      for (const id of previous.matches) ids.add(id);
    }
  }
  return ids;
}

export function semanticCandidate(course: Pick<CourseSummary, "has_outline">, filterOnly = false) {
  return filterOnly || course.has_outline !== false;
}
