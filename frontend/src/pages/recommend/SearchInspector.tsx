import type { SearchFilterField, SearchPlan } from "@/domain/searchPlan";
import "./SearchInspector.css";

const fields: Record<SearchFilterField, string> = {
  departmentScope: "系所範圍", gradeScope: "年級範圍", divisionScope: "跨部別", studyLevelScope: "學制範圍",
  weekdays: "上課日", sections: "節次", creditFilters: "學分", teachingLanguages: "授課語言",
  materialLanguages: "教材語言", requiredElectiveFilters: "必選修", divisions: "學制",
  courseTagFilters: "課程標籤", assessmentStyle: "評量方式",
};

type Kind = "topic" | "required" | "preference";
type Quote = { kind: Kind; source: string };
const labels = { topic: "學習主題", required: "必要條件", preference: "偏好條件" };

// The server normalizes full-width characters before parsing. Keep the original
// spelling and UTF-16 boundaries for display, even when normalization changes length.
function annotate(original: string, quotes: Quote[]) {
  let text = "";
  const offsets = new Map<number, number>([[0, 0]]);
  let offset = 0;
  for (const char of original) {
    text += char.normalize("NFKC");
    offset += char.length;
    offsets.set(text.length, offset);
  }
  const warnings = new Set<string>();
  const ranges = quotes.flatMap(({ kind, source }) => {
    const needle = source.normalize("NFKC").trim();
    const index = text.indexOf(needle);
    const start = offsets.get(index);
    const end = offsets.get(index + needle.length);
    if (!needle || start === undefined || end === undefined || index !== text.lastIndexOf(needle)) {
      warnings.add(`無法在原句中唯一定位「${source}」`);
      return [];
    }
    return [{ kind, start, end }];
  });
  const cuts = [...new Set([0, original.length, ...ranges.flatMap(r => [r.start, r.end])])].sort((a, b) => a - b);
  const parts = cuts.slice(1).map((end, i) => {
    const start = cuts[i];
    const value = original.slice(start, end);
    const kinds = new Set(ranges.filter(r => r.start <= start && end <= r.end).map(r => r.kind));
    if (kinds.size > 1) warnings.add(`「${value}」同時出現在多種類別，請檢查模型判讀`);
    const [kind] = kinds;
    return kinds.size === 1
      ? <mark key={start} data-kind={kind} title={labels[kind]}>{value}</mark>
      : value;
  });
  return { parts, warnings };
}

interface Props {
  original: string;
  plan: SearchPlan;
  embeddingInput: string;
  usesWeeklyScores?: boolean;
  cached: boolean;
  changed: boolean;
}

export default function SearchInspector({ original, plan, embeddingInput, cached, changed, usesWeeklyScores }: Props) {
  const { topicSources, preferenceSources, filters } = plan;
  const { parts, warnings } = annotate(original, [
    ...(topicSources ?? []).map(source => ({ kind: "topic" as const, source })),
    ...filters.map(({ source }) => ({ kind: "required" as const, source })),
    ...(preferenceSources ?? []).map(source => ({ kind: "preference" as const, source })),
  ]);
  if (!topicSources || !preferenceSources) {
    warnings.add("後端未提供主題與偏好原文。請將後端 FJU_ENV 設為 development，重啟後端並重新整理頁面。");
  } else if (embeddingInput && !topicSources.length) {
    warnings.add("模型產生了向量搜尋文字，但未引用主題原文。");
  }
  return (
    <details className="search-inspector" open aria-label="搜尋語句判讀">
      <summary>搜尋語句判讀 <span>開發模式</span></summary>
      <div className="inspector-body">
        <p>{changed ? "目前顯示上一次成功判讀的原句。" : "以下是模型判讀原句的結果，手動調整篩選不會改變這份紀錄。"}</p>
        <blockquote>{parts}</blockquote>
        <dl>
          <div data-kind="topic">
            <dt>學習主題</dt>
            <dd>{topicSources ? topicSources.join("、") || "無" : "未提供"}</dd>
          </div>
          <div data-kind="required">
            <dt>必要條件</dt>
            <dd>{filters.length ? filters.map(({ source, field, operator, values }, i) => (
              <div key={i}>「{source}」→ {fields[field]} · {operator === "exclude" ? "排除" : "限"}
                {values.map(value => plan.options[field]?.find(o => o.value === value)?.label ?? value).join("、")}
              </div>
            )) : "無"}</dd>
          </div>
          <div data-kind="preference">
            <dt>偏好條件</dt>
            <dd>{preferenceSources?.length
              ? <>{preferenceSources.join("、")} <small>僅辨識，未篩選或加權</small></>
              : preferenceSources ? "無" : "未提供"}</dd>
          </div>
        </dl>
        <div className="inspector-input">
          <strong>Embedding 實際輸入</strong>
          {embeddingInput ? <code>{embeddingInput}</code> : <span>未呼叫，這次只套用篩選</span>}
          {cached && embeddingInput && <small>使用快取向量</small>}
          {embeddingInput && <small>{usesWeeklyScores
            ? "D 組排序 · 整體 70% ＋ 最相似週次 30%（缺進度時僅用整體）"
            : "未取得逐週分數，僅用整體課程向量"}</small>}
        </div>
        {[...warnings].map(message => <p className="inspector-note" key={message}>{message}</p>)}
      </div>
    </details>
  );
}
