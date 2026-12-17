import { sectionGridSpan, type ScheduleBlock, type ScheduleSection } from "@/domain/schedule";

export interface GridBooking {
  weekday: number;
  start: number;
  end: number;
  blocks: ScheduleBlock[];
}

/** Group connected intervals by the space they occupy on screen. Single and
 * double weeks can share a cell without being a conflict. Keep that decision
 * with buildScheduleBlocks and never infer it from the group size. */
export function gridBookings(blocks: ScheduleBlock[], visibleSections: readonly ScheduleSection[]) {
  const bookings: GridBooking[] = [];
  const positions = blocks.flatMap(block => {
    const span = sectionGridSpan(block, visibleSections);
    return span ? [{ block, start: span.start, end: span.start + span.span }] : [];
  }).sort((a, b) => a.block.weekday - b.block.weekday || a.start - b.start);
  for (const { block, start, end } of positions) {
    const previous = bookings.at(-1);
    if (previous && previous.weekday === block.weekday && start < previous.end) {
      previous.end = Math.max(previous.end, end);
      previous.blocks.push(block);
    } else {
      bookings.push({ weekday: block.weekday, start, end, blocks: [block] });
    }
  }
  return bookings;
}
