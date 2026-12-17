import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Button, Card, Checkbox, Label, TextArea } from "@heroui/react";
import { useCoursesByIds, useLookupCourses } from "@/data/queries";
import {
  clearPersonalData,
  createBackup,
  deleteRecord,
  putRecord,
  putRecords,
} from "@/data/db";
import { track } from "@/analytics/client";
import { useLocalDataState, useLocalRecords, useProfile } from "@/hooks/localData";
import { ConfirmDialog, EmptyState, Modal, StateAlert, useFeedback } from "@/components/ui";
import { BackupImport } from "./BackupImport";
import { sameDepartment } from "@/domain/department";
import { CourseCard } from "@/components/CourseCard";
import { formatMeetingsWithTime } from "@/domain/schedule";
import { coursesInPlan } from "@/domain/scheduleUtils";
import { useSchedulePlans } from "@/hooks/useSchedulePlans";
import { describeConflicts } from "@/pages/schedule/conflictDetails";
import type { CompletedCourse, Course, SchedulePlan } from "@/domain/types";
import { currentTerm, isCurrent, legacyTerm, pastCourses } from "@/domain/semester";

type CompletedRow = CompletedCourse & { id: string; courseLabel?: string };

function courseLabel(course: Course) {
  return [
    course.ava_no ? "課號 " + course.ava_no : "課程 ID " + course.course_id,
    course.department_display || course.department,
    course.class_group,
    course.teacher || "教師未定",
  ].filter(Boolean).join(" · ");
}

/** Card titles render as `h3` by default; the page owns the only `<h1>` (plan R9). */
const asHeading2 = (props: React.JSX.IntrinsicElements["h2"]) => <h2 {...props} />;

export function DataPage() {
  const { writable } = useLocalDataState();
  const profile = useProfile();
  const completed = useLocalRecords<CompletedRow>("completedCourses");
  const favorites = useLocalRecords<{ id: string; addedAt: string }>("favorites");
  const storedDismissals = useLocalRecords<{ id: string; addedAt: string; term?: string }>("dismissedCourses");
  const dismissed = useMemo(() => storedDismissals.filter(isCurrent), [storedDismissals]);
  const archives = useLocalRecords<SchedulePlan>("schedulePlans").filter(plan => !isCurrent(plan));
  const { activePlan } = useSchedulePlans();
  const favoriteIds = useMemo(() => favorites.map((item) => item.id), [favorites]);
  const dismissedIds = useMemo(() => dismissed.map((item) => item.id), [dismissed]);
  const personalCourseIds = useMemo(
    () => [...new Set([
      ...favoriteIds, ...dismissedIds,
      ...(favoriteIds.length ? activePlan?.entries.map(entry => entry.courseId) ?? [] : []),
    ])],
    [dismissedIds, favoriteIds, activePlan],
  );
  const personalCoursesQuery = useCoursesByIds(personalCourseIds);
  const coursesById = useMemo(
    () => new Map((personalCoursesQuery.data ?? []).map((course) => [course.course_id, course])),
    [personalCoursesQuery.data],
  );
  const favoriteCourses = useMemo(() => {
    const scheduled = coursesInPlan(personalCoursesQuery.data ?? [], activePlan);
    return favorites.map(favorite => {
      const catalogCourse = coursesById.get(favorite.id);
      const planned = scheduled.find(item => item.course_id === favorite.id);
      const course = planned ?? catalogCourse;
      const conflict = course && describeConflicts(course, scheduled.filter(item => item.course_id !== course.course_id), activePlan?.fixedEntries);
      return { favorite, course, conflict };
    });
  }, [activePlan, coursesById, favorites, personalCoursesQuery.data]);
  const dismissedCourses = useMemo(
    () => dismissed.map((item) => ({ item, course: coursesById.get(item.id) })),
    [coursesById, dismissed],
  );
  const lookup = useLookupCourses();
  const { notify } = useFeedback();
  const [codes, setCodes] = useState("");
  const [review, setReview] = useState<{ groups: Course[][]; unmatched: string[] }>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const existing = new Set(completed.map((item) => item.courseId));
  const chosen = review?.groups.flat().filter((item) => selected.has(item.course_id) && !existing.has(item.course_id)) ?? [];
  const [busy, setBusy] = useState<"recognize" | "export" | "clear" | "">("");
  const [clearOpen, setClearOpen] = useState(false);
  const codesRef = useRef<HTMLTextAreaElement>(null);

  const previewCodes = async () => {
    if (!codes.trim() || busy || !writable) return;
    setBusy("recognize");
    try {
      const values = codes.split(/[\s,，;；]+/).filter(Boolean);
      const result = await lookup.mutateAsync(values.map((value) => value.toLowerCase()));
      const missing = new Set(result.unmatched_values);
      const unmatched = values.filter((value) => missing.has(value.toLowerCase()));
      const byName = new Map<string, Course[]>();
      for (const item of result.items) {
        const name = item.name_zh.trim().toLowerCase();
        const group = byName.get(name) ?? [];
        group.push(item);
        byName.set(name, group);
      }
      const groups = [...byName.values()];
      for (const group of groups) {
        group.sort((a, b) => Number(sameDepartment(b, profile)) - Number(sameDepartment(a, profile)));
      }
      groups.sort((a, b) => Number(sameDepartment(b[0], profile)) - Number(sameDepartment(a[0], profile)));
      // A department match is a hint, never a reason to select a namesake.
      setSelected(new Set(groups
        .filter(group => group.length === 1 && !existing.has(group[0].course_id))
        .map(group => group[0].course_id)));
      setReview({ groups, unmatched });
    } catch (error) { track("error", { component: "data_management", error_code: "COURSE_LOOKUP_FAILED" }); notify("辨識課程失敗：" + (error as Error).message, "error"); }
    finally { setBusy(""); }
  };
  const confirmCodes = async () => {
    if (!review || !chosen.length || busy || !writable) return;
    setBusy("recognize");
    try {
      await putRecords("completedCourses", chosen.map((course) => ({
        addedAt: new Date().toISOString(),
        continueLearning: false,
        courseId: course.course_id,
        courseName: course.name_zh,
        courseLabel: courseLabel(course),
        id: course.course_id,
      })));
      setCodes(review.unmatched.join("\n"));
      setReview(undefined);
      notify("已加入 " + chosen.length + " 門" + (review.unmatched.length ? "，未找到的項目已留在輸入框" : ""));
    } catch { notify("無法儲存已修課程，請再試一次。", "error"); }
    finally { setBusy(""); }
  };
  const exportData = async () => {
    if (busy) return;
    setBusy("export");
    track("feature_clicked", { feature: "export_backup" });
    try {
      const backup = await createBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "fju-course-backup-" + new Date().toISOString().slice(0, 10) + ".json";
      anchor.click();
      URL.revokeObjectURL(url);
      notify("備份已匯出");
    } catch (error) { notify("匯出失敗：" + (error as Error).message, "error"); }
    finally { setBusy(""); }
  };
  const clearAll = async () => {
    if (!writable) return;
    setBusy("clear");
    track("feature_clicked", { feature: "clear_local_data" });
    try { await clearPersonalData(); notify("這台裝置上的個人資料已清除"); setClearOpen(false); }
    catch (error) { notify("清除失敗：" + (error as Error).message, "error"); }
    finally { setBusy(""); }
  };
  const removeCompleted = async (item: CompletedCourse & { id: string }) => {
    if (!writable) return;
    try {
      await deleteRecord("completedCourses", item.id);
      notify("已移除「" + item.courseName + "」", "success", { label: "復原", onAction: () => putRecord("completedCourses", item) });
    } catch (error) { notify("移除失敗：" + (error as Error).message, "error"); }
  };
  const removeFavorite = async (item: { id: string; addedAt: string }, courseName?: string) => {
    if (!writable) return;
    try {
      await deleteRecord("favorites", item.id);
      notify("已取消收藏「" + (courseName ?? item.id) + "」", "success", { label: "復原", onAction: () => putRecord("favorites", item) });
    } catch (error) { notify("取消收藏失敗：" + (error as Error).message, "error"); }
  };
  const restoreDismissed = async (item: { id: string; addedAt: string }, courseName?: string) => {
    if (!writable) return;
    try {
      await deleteRecord("dismissedCourses", item.id);
      notify("已恢復推薦「" + (courseName ?? item.id) + "」", "success", { label: "復原", onAction: () => putRecord("dismissedCourses", item) });
    } catch (error) { notify("恢復推薦失敗：" + (error as Error).message, "error"); }
  };
  const toggleContinueLearning = async (item: CompletedCourse & { id: string }) => {
    if (!writable) return;
    try { await putRecord("completedCourses", { ...item, continueLearning: !item.continueLearning }); }
    catch (error) { notify("更新已修課程失敗：" + (error as Error).message, "error"); }
  };

  return (
    <section className="page" data-page="data">
      <div className="page-heading"><div><div className="eyebrow">你的資料由你掌控</div><h1>資料管理</h1></div></div>
      {archives.length > 0 && (
        <details className="data-card mb-4">
          <summary>歷史課表（{archives.length}）</summary>
          <p>舊課表保留在這台裝置，並包含在備份中。排課與衝堂檢查只使用 {currentTerm} 的課表。</p>
          {archives.map(plan => (
            <p key={plan.id}>{plan.term ?? legacyTerm} · {plan.name}　{[
              ...plan.entries.map(entry => pastCourses[entry.courseId]?.name ?? entry.courseId),
              ...(plan.fixedEntries ?? []).map(entry => entry.name),
            ].join("、") || "空白課表"}</p>
          ))}
        </details>
      )}

      {/* Single column below `md`; the mobile acceptance width (375px) never sees two. */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="data-card">
          <Card.Header>
            <Card.Title render={asHeading2}>批次加入已修課程</Card.Title>
            <Card.Description id="completed-course-helper">輸入完整課名或課號，以空白、逗號或換行分隔。下方是格式範例，請換成自己的修課資料。</Card.Description>
            <p className="data-card-note">目前查詢 {currentTerm} 的課程。過去修過的課若本學期沒有開設，可能查不到。</p>
          </Card.Header>
          <Card.Content className="flex flex-col gap-2">
            <Label htmlFor="completed-course-codes">課號或完整課名</Label>
            <TextArea
              ref={codesRef}
              aria-describedby="completed-course-helper"
              disabled={busy === "recognize"}
              fullWidth
              id="completed-course-codes"
              placeholder={"D511102392\n資料結構"}
              rows={6}
              value={codes}
              onChange={(event) => setCodes(event.target.value)}
            />
          </Card.Content>
          <Card.Footer>
            <Button
              className="min-h-11 w-full sm:w-auto"
              isDisabled={!writable || !/[^\s,，;；]/.test(codes) || Boolean(busy)}
              isPending={busy === "recognize"}
              onPress={() => void previewCodes()}
            >
              {busy === "recognize" ? "處理中…" : "辨識並預覽"}
            </Button>
          </Card.Footer>
        </Card>

        <Card className="data-card">
          <Card.Header>
            <Card.Title render={asHeading2}>備份與清除</Card.Title>
            <Card.Description>匯出或匯入個人資料備份，也可以清除這台裝置上的資料。</Card.Description>
            {/* The page that promises this data stays local should say where
                that promise is written down, and where to switch off the
                anonymous usage statistics. */}
            <p className="data-card-note">
              這些資料只存在這台裝置。想知道系統蒐集哪些匿名使用統計，或要關閉統計，請看
              <Link className="data-course-link" to="/privacy">資料蒐集說明</Link>。
            </p>
          </Card.Header>
          <Card.Footer className="flex flex-wrap gap-2">
            <Button
              className="min-h-11 w-full sm:w-auto"
              isDisabled={busy === "export"}
              isPending={busy === "export"}
              variant="secondary"
              onPress={() => void exportData()}
            >
              {busy === "export" ? "匯出中…" : "匯出備份檔案"}
            </Button>
            <BackupImport disabled={Boolean(busy)} />
            {/* Irreversible: never wired straight to the handler (ux `Confirmation Dialogs`). */}
            <Button className="min-h-11 w-full sm:w-auto" isDisabled={!writable} variant="danger" onPress={() => setClearOpen(true)}>清除所有個人資料</Button>
          </Card.Footer>
        </Card>
      </div>

      <Card className="data-card mt-4">
        <Card.Header>
          <Card.Title render={asHeading2}>收藏課程</Card.Title>
          <Card.Description>{activePlan && favoriteIds.length
            ? `目前比對「${activePlan.name}」的已知時段。時間未定的課程仍需自行確認。`
            : "你點過愛心的課程會顯示在這裡。"}</Card.Description>
          {favoriteIds.length > 0 && <Link className="data-course-link" to="/explore?favorites=1">到探索課程只看收藏</Link>}
        </Card.Header>
        <Card.Content className="flex flex-col">
          {favoriteIds.length > 0 && personalCoursesQuery.isPending ? <p role="status">正在載入收藏課程…</p> : null}
          {favoriteIds.length > 0 && personalCoursesQuery.error ? (
            <StateAlert tone="danger" title="無法載入收藏課程">
              {(personalCoursesQuery.error as Error).message}
            </StateAlert>
          ) : null}
          {!favoriteIds.length ? (
            <EmptyState
              body="在推薦或探索頁面點愛心，就能把課程收藏到這裡。"
              headingLevel={2}
              title="尚未收藏課程"
              variant="first-run"
            />
          ) : null}
          {!personalCoursesQuery.isPending && !personalCoursesQuery.error ? favoriteCourses.map(({ favorite, course, conflict }) => (
            <div className="favorite-row flex flex-col gap-2 border-b border-separator py-3 last:border-b-0 sm:flex-row sm:items-center sm:gap-4" key={favorite.id}>
              <div className="favorite-course flex min-w-0 flex-1 flex-col gap-1">
                <strong>{course?.name_zh ?? pastCourses[favorite.id]?.name ?? "課程資料暫時無法取得"}</strong>
                {!course && pastCourses[favorite.id] && <span>{pastCourses[favorite.id].term} 收藏 · {
                  pastCourses[favorite.id].matches.length ? "本學期有相同課號與課名，可至探索課程搜尋 " + pastCourses[favorite.id].code : "本學期未找到相同課號與課名"
                }</span>}
                <span className="favorite-meta">
                  {course
                    ? [course.department_display ?? course.department, course.teacher || "教師未定", course.credits === null ? null : `${course.credits} 學分`].filter(Boolean).join(" · ")
                    : `課程 ID：${favorite.id}`}
                </span>
                {course && <span>{formatMeetingsWithTime(course)}</span>}
                {conflict && <strong className="text-danger">{conflict}</strong>}
              </div>
              <div className="favorite-actions flex flex-wrap items-center gap-2">
                {course && <CourseCard course={course} scheduleActionOnly />}
                {course?.source_url ? <a className="data-course-link" href={course.source_url} rel="noreferrer" target="_blank">{course.has_outline === false ? "查詢校方課表" : "查看官方課綱"}</a> : null}
                <Button className="min-h-11" isDisabled={!writable} variant="secondary" onPress={() => void removeFavorite(favorite, course?.name_zh)}>取消收藏</Button>
              </div>
            </div>
          )) : null}
        </Card.Content>
      </Card>

      <Card className="data-card mt-4">
        <Card.Header>
          <Card.Title render={asHeading2}>不感興趣的課程</Card.Title>
          <Card.Description>這些課程不會出現在個人化推薦中。</Card.Description>
        </Card.Header>
        <Card.Content className="flex flex-col">
          {dismissedIds.length > 0 && personalCoursesQuery.isPending ? <p role="status">正在載入不感興趣的課程…</p> : null}
          {dismissedIds.length > 0 && personalCoursesQuery.error ? (
            <StateAlert tone="danger" title="無法載入不感興趣的課程">
              {(personalCoursesQuery.error as Error).message}
            </StateAlert>
          ) : null}
          {!dismissedIds.length ? (
            <EmptyState
              body="在推薦頁面標記不感興趣後，課程會列在這裡。"
              headingLevel={2}
              title="沒有不感興趣的課程"
              variant="first-run"
            />
          ) : null}
          {!personalCoursesQuery.isPending && !personalCoursesQuery.error ? dismissedCourses.map(({ item, course }) => (
            <div className="dismissed-row flex flex-col gap-2 border-b border-separator py-3 last:border-b-0 sm:flex-row sm:items-center sm:gap-4" key={item.id}>
              <div className="favorite-course flex min-w-0 flex-1 flex-col gap-1">
                <strong>{course?.name_zh ?? "課程資料暫時無法取得"}</strong>
                <span className="favorite-meta">
                  {course
                    ? [course.department_display ?? course.department, course.teacher || "教師未定", course.credits === null ? null : `${course.credits} 學分`].filter(Boolean).join(" · ")
                    : `課程 ID：${item.id}`}
                </span>
              </div>
              <div className="dismissed-actions flex flex-wrap items-center gap-2">
                {course?.source_url ? <a className="data-course-link" href={course.source_url} rel="noreferrer" target="_blank">{course.has_outline === false ? "查詢校方課表" : "查看官方課綱"}</a> : null}
                <Button className="min-h-11" isDisabled={!writable} variant="secondary" onPress={() => void restoreDismissed(item, course?.name_zh)}>恢復推薦</Button>
              </div>
            </div>
          )) : null}
        </Card.Content>
      </Card>

      <Card className="data-card mt-4">
        <Card.Header><Card.Title render={asHeading2}>已修課程</Card.Title></Card.Header>
        <Card.Content className="flex flex-col">
          {!completed.length ? (
            <EmptyState
              action="前往批次加入"
              body="加入後可讓推薦避開重複修課。"
              headingLevel={2}
              title="尚未加入已修課程"
              variant="first-run"
              onAction={() => codesRef.current?.focus()}
            />
          ) : null}
          {completed.map((item) => (
            <div className="completed-row flex flex-col gap-2 border-b border-separator py-3 last:border-b-0 sm:flex-row sm:items-center sm:gap-4" key={item.id}>
              <div className="completed-name flex-1">
                <span>{item.courseName}</span>
                <small className="block text-muted">{typeof item.courseLabel === "string" ? item.courseLabel : "課程 ID " + item.courseId}</small>
              </div>
              <div className="completed-actions">
                <Checkbox
                  isDisabled={!writable}
                  isSelected={item.continueLearning}
                  onChange={() => void toggleContinueLearning(item)}
                >
                  <Checkbox.Content className="min-h-11">
                    <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                    想繼續深入
                  </Checkbox.Content>
                </Checkbox>
                <Button className="min-h-11" isDisabled={!writable} variant="secondary" onPress={() => void removeCompleted(item)}>移除</Button>
              </div>
            </div>
          ))}
        </Card.Content>
      </Card>

      <Modal open={Boolean(review)} title="核對已修課程" onClose={() => { if (!busy) setReview(undefined); }}>
        {review && <>
          {review.unmatched.length > 0 && (
            <StateAlert title="找不到以下項目" tone="warning">
              <span className="break-all">{review.unmatched.join("、")}</span>
              <br />請核對課號或完整課名。這些項目會保留在輸入框中。
            </StateAlert>
          )}
          {review.groups.length > 0 && <p>同名課程請勾選實際修過的班別。已加入的紀錄會保留原設定。</p>}
          <div className="flex flex-col divide-y divide-separator">
            {review.groups.map(courses => (
              <section className="py-3" key={courses[0].course_id}>
                <h3 className="font-semibold">{courses[0].name_zh}{courses.length > 1 && `（${courses.length} 筆）`}</h3>
                <div className="flex flex-col">
                  {courses.map((course) => {
                    const id = course.course_id;
                    const added = existing.has(id);
                    return (
                      <Checkbox key={id} className="py-2" isDisabled={added || Boolean(busy)}
                        isSelected={added || selected.has(id)}
                        onChange={(checked) => setSelected((previous) => {
                          const next = new Set(previous);
                          if (checked) next.add(id);
                          else next.delete(id);
                          return next;
                        })}>
                        <Checkbox.Content className="min-h-11">
                          <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                          <span className="min-w-0 break-words">
                            <span className="sr-only">{course.name_zh}</span>
                            {sameDepartment(course, profile) && <strong className="text-accent">本系 </strong>}
                            {added && <strong>已加入</strong>}
                            <span className="block text-sm">{courseLabel(course)}</span>
                            <span className="block text-sm text-muted">{formatMeetingsWithTime(course)}</span>
                          </span>
                        </Checkbox.Content>
                      </Checkbox>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
          <div className="course-review-actions">
            <Button className="min-h-11" isDisabled={Boolean(busy)} variant="secondary" onPress={() => setReview(undefined)}>返回修改</Button>
            {review.groups.length > 0 && <Button className="min-h-11" isDisabled={!writable || !chosen.length || Boolean(busy)}
              isPending={Boolean(busy)} onPress={() => void confirmCodes()}>確認加入 {chosen.length} 門</Button>}
          </div>
        </>}
      </Modal>
      <ConfirmDialog open={clearOpen} title="清除所有個人資料？" description={<p>將清除這台裝置上的個人設定、已修課、收藏、不感興趣的課程與課表。此操作無法復原。</p>} confirmLabel="清除所有資料" destructive busy={busy === "clear"} onCancel={() => setClearOpen(false)} onConfirm={clearAll} />
    </section>
  );
}
