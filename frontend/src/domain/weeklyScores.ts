import type { ArtifactManifest } from "./types";

export interface WeeklyResponse {
  index_sha256: string;
  embeddings_sha256: string;
  scores: (number | null)[];
  passage_version?: string;
  passage_slots?: number[];
}

export interface WeeklyPassage {
  course_id: string;
  weeks: number[];
  text: string;
}

export interface WeeklyMatches {
  version: string;
  slots: Map<string, number>;
}

// Only use this after checking the embedding bundle. Old servers can still rank.
export function weeklyMatches(weekly: WeeklyResponse | undefined, courseIds: string[]): WeeklyMatches | undefined {
  const rows = weekly?.passage_slots;
  if (!weekly?.passage_version || !Array.isArray(rows) || rows.length !== courseIds.length) return;
  const slots = new Map<string, number>();
  for (const [row, slot] of rows.entries()) {
    if (Number.isSafeInteger(slot) && slot >= 0 && weekly.scores[row] != null) slots.set(courseIds[row], slot);
  }
  return { version: weekly.passage_version, slots };
}

// A tab can still hold assets from the previous semester when the API updates.
export function checkedWeeklyScores(weekly: WeeklyResponse | undefined, manifest: ArtifactManifest, count: number) {
  if (!weekly) return undefined;
  const hash = (file: string) => Array.isArray(manifest.files)
    ? manifest.files.find(entry => entry.filename === file)?.sha256
    : manifest.files?.[file]?.sha256;
  if (!weekly.index_sha256 || weekly.index_sha256 !== hash("embedding-index.json")
    || !weekly.embeddings_sha256 || weekly.embeddings_sha256 !== hash("course-embeddings.f32")
    || !Array.isArray(weekly.scores) || weekly.scores.length !== count
    || !weekly.scores.every(value => value === null || Number.isFinite(value))) {
    throw new Error("每週進度分數與課程資料不一致，請重新整理頁面再試。");
  }
  return weekly.scores;
}
