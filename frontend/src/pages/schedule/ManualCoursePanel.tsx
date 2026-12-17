import { useEffect, useState } from "react";
import { useCourses } from "@/data/queries";
import { putRecord } from "@/data/db";
import { track, trackWithLegacy } from "@/analytics/client";
import { courseConflictCounts, courseConflicts, meetingConflictCounts, meetingsConflict } from "@/domain/eligibility";
import { departmentRelation } from "@/domain/department";
import { describeConflicts } from "./conflictDetails";
import { formatMeetingsWithTime, parseManualSections, weekdayLabels } from "@/domain/schedule";
import { coursesInPlan } from "@/domain/scheduleUtils";
import { useLocalDataState, useProfile } from "@/hooks/localData";
import { ConfirmDialog, useFeedback } from "@/components/ui";
import type { Course, ScheduleEntry, SchedulePlan } from "@/domain/types";

export function ManualCoursePanel({ catalog, plan, onAdded }: { catalog: Course[]; plan: SchedulePlan; onAdded: () => void }) {
  const { writable } = useLocalDataState();
  const profile = useProfile();
  const [query, setQuery] = useState("");
  const [selectedCourseId, setSelectedCourseId] = useState("");
  const [useCustomTime, setUseCustomTime] = useState(false);
  const [customWeekday, setCustomWeekday] = useState(3);
  const [customSections, setCustomSections] = useState("D5,D6");
  const [adding, setAdding] = useState(false);
  const [pendingConflict, setPendingConflict] = useState<{ entry: ScheduleEntry; courseName: string; reason: string }>();
  // This panel used to own a third feedback channel — an inline `.notice`
  // paragraph whose role flipped between `alert` and `status`. It now goes
  // through the same queue as everything else (plan §6.3-3), which is also what
  // fixes the old failure mode: the message sat in the card, below the fold on
  // a phone, while the button that triggered it was on screen.
  const { notify } = useFeedback();
  const showMessage = (text: string, kind: "success" | "error") => notify(text, kind);
  const normalizedQuery = query.trim();
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(normalizedQuery), 250);
    return () => window.clearTimeout(timer);
  }, [normalizedQuery]);
  const searchQuery = useCourses(debouncedQuery ? { q: debouncedQuery, page: 1, pageSize: 50 } : null);
  const searching = normalizedQuery !== debouncedQuery || searchQuery.isFetching;
  const courseOptions: Course[] = normalizedQuery && !searching ? (searchQuery.data?.items ?? []) : [];
  useEffect(() => {
    if (searchQuery.error) showMessage("搜尋課程失敗：" + (searchQuery.error as Error).message, "error");
  }, [searchQuery.error]);
  const selectedCourse = courseOptions.find((course) => course.course_id === selectedCourseId);
  const customTimeRequired = Boolean(selectedCourse && !selectedCourse.meetings.some((meeting) => meeting.weekday && meeting.sections.length));
  const customTimeActive = useCustomTime || customTimeRequired;

  const saveEntry = async (entry: ScheduleEntry, courseName: string, warning?: string) => {
    if (!writable) return;
    setAdding(true);
    try {
      await putRecord("schedulePlans", { ...plan, entries: [...plan.entries, { ...entry, originalSource: "manual", addedAt: entry.addedAt ?? new Date().toISOString() }], updatedAt: new Date().toISOString() });
      const addedCourse = catalog.find((course) => course.course_id === entry.courseId);
      trackWithLegacy("course_added", { course_id: entry.courseId, source: "manual", department_relation: addedCourse ? departmentRelation(addedCourse, profile) : "unknown" }, { course_id: entry.courseId, source: "manual" });
      setSelectedCourseId("");
      setQuery("");
      setUseCustomTime(false);
      showMessage(`已加入「${courseName}」。${warning ? "這門課可能與其他安排重疊，請查看課表。" : ""}`, "success");
      setPendingConflict(undefined);
      onAdded();
    } catch (error) {
      track("error", { component: "schedule", error_code: "SCHEDULE_WRITE_FAILED" });
      showMessage("加入課表失敗：" + (error as Error).message, "error");
    } finally {
      setAdding(false);
    }
  };
  const addCourse = async () => {
    if (!writable) return;
    if (!selectedCourse) return showMessage("請先搜尋並選擇要加入的課程。", "error");
    if (plan.entries.some((entry) => entry.courseId === selectedCourse.course_id)) return showMessage("這門課已經在目前課表中。", "error");
    let meetings = selectedCourse.meetings;
    if (customTimeActive) {
      const sections = parseManualSections(customSections);
      if (!sections.length) return showMessage("請輸入有效節次，例如 D5,D6 或 DN。", "error");
      meetings = [{ weekday: customWeekday, sections, room: null, week_pattern: "A" }];
    }
    if (!meetings.length) return showMessage("這門課沒有可用的上課時間，請使用指定時間加入。", "error");
    const entry: ScheduleEntry = { courseId: selectedCourse.course_id, locked: false, ...(customTimeActive ? { meetingsOverride: meetings } : {}) };
    const scheduledCourse = { ...selectedCourse, meetings };
    const scheduled = coursesInPlan(catalog, plan);
    const courseConflict = courseConflicts(scheduledCourse, scheduled);
    const fixedConflict = meetingsConflict(meetings, (plan.fixedEntries ?? []).flatMap((item) => item.meetings));
    const courseCounts = courseConflictCounts(scheduledCourse, scheduled);
    const fixedCounts = meetingConflictCounts(meetings, (plan.fixedEntries ?? []).flatMap((item) => item.meetings));
    if (courseConflict.conflict || fixedConflict.conflict || courseConflict.uncertain || fixedConflict.uncertain) {
      const reason = describeConflicts(scheduledCourse, scheduled, plan.fixedEntries);
      trackWithLegacy("schedule_conflict", { actual_conflict_count: courseCounts.actual + fixedCounts.actual, uncertain_conflict_count: courseCounts.uncertain + fixedCounts.uncertain, action: "course_added" }, { conflict_count: 1, action: "course_added" });
      setPendingConflict({ entry, courseName: selectedCourse.name_zh, reason });
      return;
    }
    await saveEntry(entry, selectedCourse.name_zh);
  };
  // T41b: the bare legacy `.card` is gone from here. It collided by NAME with
  // HeroUI's `.card`, which is why /data and /assistant needed a page-scoped
  // `revert-layer` patch to get their real Card box back. `.schedule-add-card`
  // carries the identical legacy box now, and nothing else claims the name.
  return <section className="schedule-add-card">
    <p>可搜尋學校分發的課程，加入前會檢查衝堂。</p>
    <div className="schedule-add-grid">
      <label>搜尋課程<input value={query} onChange={(event) => { setSelectedCourseId(''); setQuery(event.target.value); }} placeholder="輸入課名、課號或教師，例如：國文" /></label>
      <label>選擇課程<select value={selectedCourseId} onChange={(event) => setSelectedCourseId(event.target.value)} disabled={!courseOptions.length}><option value="">{courseOptions.length ? "請選擇課程" : !normalizedQuery ? "請先輸入搜尋文字" : searching ? "搜尋中…" : "查無課程，請更換關鍵字"}</option>{courseOptions.map((course) => <option key={course.course_id} value={course.course_id}>{course.name_zh}｜{course.ava_no}｜{formatMeetingsWithTime(course)}</option>)}</select></label>
    </div>
    {selectedCourse && <>
      <p className="muted">課程資料時間：{formatMeetingsWithTime(selectedCourse)}</p>
      <label className="check"><input type="checkbox" checked={customTimeActive} disabled={customTimeRequired} onChange={(event) => setUseCustomTime(event.target.checked)} />使用指定時間加入{customTimeRequired ? "（此課程沒有完整時間）" : ""}</label>
      {customTimeActive && <div className="schedule-add-grid"><label>星期<select value={customWeekday} onChange={(event) => setCustomWeekday(Number(event.target.value))}>{weekdayLabels.map((day, index) => <option key={index + 1} value={index + 1}>星期{day}</option>)}</select></label><label>節次<input value={customSections} onChange={(event) => setCustomSections(event.target.value)} placeholder="例如 D5,D6 或 DN" /></label></div>}
    </>}
    <button className="primary" type="button" onClick={() => void addCourse()} disabled={!writable || !selectedCourse || adding} aria-busy={adding}>{adding ? "加入中…" : "加入「" + plan.name + "」"}</button>
    <ConfirmDialog open={Boolean(pendingConflict)} title="確認加入衝堂課程" description={<p>{pendingConflict?.reason}仍要加入課表嗎？</p>} confirmLabel="仍要加入" busy={adding} onCancel={() => { track("schedule_conflict_action", { action: "cancel_add" }); setPendingConflict(undefined); }} onConfirm={() => { track("schedule_conflict_action", { action: "keep_conflict" }); if (pendingConflict) void saveEntry(pendingConflict.entry, pendingConflict.courseName, pendingConflict.reason); }} />
  </section>;
}
