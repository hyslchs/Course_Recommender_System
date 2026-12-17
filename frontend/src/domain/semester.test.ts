import { afterEach, describe, expect, it } from "vitest";
import { completedCourseIds, isCurrent, semanticCandidate, setSemester } from "./semester";
import { analyzeQuery } from "./queryAnalysis";

describe("semester transitions", () => {
  afterEach(() => setSemester({ academic_year: 115, semester: 1 }));
  it("keeps legacy schedules apart and accepts plans from this term", () => {
    expect(isCurrent({})).toBe(true);
    setSemester({ academic_year: 115, semester: 2 });
    expect(isCurrent({})).toBe(false);
    expect(isCurrent({ term: "115-2" })).toBe(true);
    expect(analyzeQuery("115-2 經濟").unsupportedConditions.some(c => c.kind === "temporal")).toBe(false);
    expect(analyzeQuery("115-1 經濟").unsupportedConditions.some(c => c.kind === "temporal")).toBe(true);
  });
  it("requires a verified match and respects continued learning", () => {
    setSemester({ academic_year: 115, semester: 2 }, {
      old: { name: "程式設計", term: "115-1", code: "D01", matches: ["new"] },
    });
    const item = { courseName: "程式設計", courseId: "old", addedAt: "", continueLearning: false };
    expect(completedCourseIds([item]).has("new")).toBe(true);
    expect(completedCourseIds([{ ...item, courseName: "不同課名" }]).has("new")).toBe(false);
    expect(completedCourseIds([{ ...item, continueLearning: true }]).has("new")).toBe(false);
  });
  it("only offers SIS-only rows when no semantic query is being ranked", () => {
    expect(semanticCandidate({ has_outline: false })).toBe(false);
    expect(semanticCandidate({ has_outline: false }, true)).toBe(true);
    expect(semanticCandidate({})).toBe(true);
  });
});
