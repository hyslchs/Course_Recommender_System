import { meetingsConflict } from "@/domain/eligibility";
import { formatSectionTimes, weekdayLabels } from "@/domain/schedule";
import type { CourseSummary, FixedScheduleEntry, Meeting } from "@/domain/types";

export function describeConflicts(
  candidate: Pick<CourseSummary, "name_zh" | "meetings">,
  scheduled: readonly CourseSummary[],
  fixed: readonly FixedScheduleEntry[] = [],
): string {
  const details = new Set<string>();
  function check(name: string, meetings: Meeting[]) {
    for (const left of candidate.meetings) {
      for (const right of meetings) {
        const { conflict, uncertain } = meetingsConflict([left], [right]);
        if (!left.weekday || (!conflict && !uncertain)) continue;
        const sections = left.sections.filter(section => right.sections.includes(section));
        const times = formatSectionTimes(sections);
        const when = `星期${weekdayLabels[left.weekday - 1]} ${sections.join("、")}${times ? "（" + times + "）" : ""}`;
        details.add(`「${candidate.name_zh}」與「${name}」在${when}${uncertain ? "可能衝堂，請確認上課週次" : "衝堂"}。`);
      }
    }
  }
  for (const course of scheduled) check(course.name_zh, course.meetings);
  for (const item of fixed) check(item.name, item.meetings);
  return [...details].join(" ");
}
