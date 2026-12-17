import { Check, Plus, Warning } from "@phosphor-icons/react";
import { track } from "@/analytics/client";
import { useRecommendationClick, useRecommendationImpression } from "@/analytics/recommendation";
import { recommendationCategoryLabels } from "@/domain/recommendation";
import { departmentRelation } from "@/domain/department";
import { formatMeetingsWithTime, weekdayLabels } from "@/domain/schedule";
import { CategoryChip, EligibilityChip } from "@/components/CourseCard";
import { Modal, StateAlert } from "@/components/ui";
import { Button } from "@heroui/react";
import type { ScheduleSlotRecommendation } from "@/domain/scheduleRecommendation";
import { useProfile } from "@/hooks/localData";
import { scheduleRecommendationCategories, useSlotRecommendation } from "./SlotRecommendationContext";

/**
 * One row of the slot dialog, extracted so it can own its impression observer.
 *
 * Same rule as the recommendation grid: the row has to be at least half visible
 * for 300ms before it counts. The dialog scrolls, so a 20-item result set is
 * not 20 impressions.
 */
function SlotRecommendationRow({
  recommendation,
  index,
  adding,
  onAdd,
}: {
  recommendation: ScheduleSlotRecommendation;
  index: number;
  adding: string;
  onAdd: (courseId: string) => void;
}) {
  const courseId = recommendation.course.course_id;
  const profile = useProfile();
  const relation = departmentRelation(recommendation.course, profile);
  const impressionRef = useRecommendationImpression(courseId, index + 1, relation);
  const recordClick = useRecommendationClick(courseId, index + 1, relation);
  return <article ref={impressionRef}>
    <div className="slot-recommendation-rank" aria-label={`推薦順位 ${index + 1}`}>{index + 1}</div>
    <div className="slot-recommendation-content">
      <div className="slot-recommendation-heading"><div><h3>{recommendation.course.name_zh}</h3><p>{recommendation.course.name_en}</p></div>{/* T31 exported these two so the dialog reaches the same icon+text+colour
          treatment as the course cards. `labels="short"` is the dense wording
          (未見限制 / 資格符合 / 資格不符 / 資格待確認) this dialog has always used. */}
        <div className="slot-recommendation-tags"><CategoryChip category={recommendation.category} /><EligibilityChip labels="short" status={recommendation.eligibility} /></div></div>
      <div className="slot-recommendation-meta"><span>{recommendation.course.credits === null ? "學分未定" : `${recommendation.course.credits} 學分`}</span><span>{recommendation.course.teacher || "教師未定"}</span><span>{recommendation.course.required_elective_name || "類別未定"}</span></div>
      <p className="meeting">{formatMeetingsWithTime(recommendation.course)}</p>
      <details><summary>推薦理由</summary><ul className="reasons">{recommendation.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></details>
      {recommendation.alternatives.length > 0 && <p className="muted">另有 {recommendation.alternatives.length} 個符合時段的班別／共同開課項目</p>}
      <div className="slot-recommendation-actions"><a href={recommendation.course.source_url} target="_blank" rel="noreferrer" onClick={() => { track("feature_clicked", { feature: "open_official_syllabus" }); recordClick(); }}>查看官方課綱</a><button type="button" className="primary" disabled={Boolean(adding)} aria-busy={adding === courseId} onClick={() => onAdd(courseId)}><Plus aria-hidden="true" />{adding === courseId ? "加入中…" : "加入課表"}</button></div>
    </div>
  </article>;
}

export function SlotRecommendationDialog() {
  const {
    slot,
    result,
    loading,
    error,
    addingCourseId,
    categoryFilters,
    close,
    retry,
    add,
    toggleCategory,
    selectAllCategories,
  } = useSlotRecommendation();
  const slotLabel = slot ? `星期${weekdayLabels[slot.weekday - 1]} ${slot.section}` : "空白時段";
  return <Modal open={Boolean(slot)} title={`${slotLabel} 的課程推薦`} onClose={close} className="schedule-dialog slot-recommendation-dialog">
    <fieldset className="slot-category-filters" disabled={loading}>
      <legend className="sr-only">顯示哪些課程</legend>
      <div className="slot-category-filter-options">{scheduleRecommendationCategories.map((category) => {
        const selected = categoryFilters.includes(category);
        return <button type="button" key={category} className={`slot-category-filter ${category} ${selected ? "selected" : ""}`} aria-pressed={selected} onClick={() => toggleCategory(category)}>{selected && <Check aria-hidden="true" />}{recommendationCategoryLabels[category]}</button>;
      })}
        {categoryFilters.length !== scheduleRecommendationCategories.length && <button type="button" className="slot-category-filter" onClick={selectAllCategories}>全選</button>}
      </div>
    </fieldset>
    {loading && <div className="slot-recommendation-state" role="status"><strong>正在比對課表興趣…</strong><span>同時檢查完整時段、修課資格與重複課程。</span></div>}
    {!loading && error && <StateAlert action={<Button className="mt-2 min-h-11" variant="secondary" onPress={retry}>重試</Button>} title="無法產生推薦" tone="danger">{error}</StateAlert>}
    {!loading && !error && categoryFilters.length === 0 && <div className="slot-recommendation-state"><strong>尚未選擇課程分類</strong><span>請至少選擇一種分類，或使用「全選」恢復全部結果。</span><button type="button" onClick={selectAllCategories}>顯示全部分類</button></div>}
    {!loading && !error && categoryFilters.length > 0 && result?.basisCourseCount === 0 && <div className="slot-recommendation-state"><strong>目前無法根據已加入的課程找出合適選項</strong><span>先在這個方案加入至少一門課，再點選空白時段。</span></div>}
    {!loading && !error && categoryFilters.length > 0 && result && result.basisCourseCount > 0 && <>
      <details className="slot-info">
        <summary>{result.candidateCount} 門通過排課檢查 · 如何推薦？</summary>
        <p>只推薦完整上課時間能排入課表的課程。依課表中的 {result.basisCourseCount} 門課推測 {result.interestClusterCount} 個興趣方向，課表內容留在此裝置。</p>
      </details>
      {result.lowConfidence && <p className="slot-confidence-note"><Warning aria-hidden="true" />{result.requiredOnly ? "課表只有必修課，興趣推測僅供參考。" : "已排課程較少，興趣推測僅供參考。"}</p>}
      {!result.recommendations.length ? <div className="slot-recommendation-state"><strong>這個時段暫時沒有合適課程</strong><span>候選課程可能有其他節次衝堂、資格不符，或已經在課表與已修清單中。</span></div> : <div className="slot-recommendation-list">
        {result.recommendations.map((recommendation, index) => (
          <SlotRecommendationRow
            adding={addingCourseId}
            index={index}
            key={recommendation.course.course_id}
            onAdd={add}
            recommendation={recommendation}
          />
        ))}
      </div>}
    </>}
  </Modal>;
}
