import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { SearchPlan } from "@/domain/searchPlan";
import SearchInspector from "./SearchInspector";

const plan: SearchPlan = {
  semanticQuery: "AI NLP", topicSources: ["AI", "NLP"], preferenceSources: [],
  filters: [], version: "test", options: {} as SearchPlan["options"], unsupported: [],
};

it("keeps original punctuation and disjoint sources separate from the actual input", () => {
  const original = "想學ＡＩ，也想學 NLP";
  const { container } = render(<SearchInspector original={original} plan={plan}
    embeddingInput="AI NLP" cached changed={false} />);
  expect(container.querySelector("blockquote")?.textContent).toBe(original);
  expect([...container.querySelectorAll("mark")].map(mark => mark.textContent)).toEqual(["ＡＩ", "NLP"]);
  expect(container.querySelector("code")?.textContent).toBe("AI NLP");
  expect(screen.getByText("使用快取向量")).toBeInTheDocument();
});

it("reports ambiguous and invented quotes instead of silently marking the wrong words", () => {
  const { container } = render(<SearchInspector original="AI 課或 AI 實習"
    plan={plan} embeddingInput="AI NLP" cached={false} changed={false} />);
  expect(container.querySelector("mark")).toBeNull();
  expect(screen.getAllByText(/無法在原句中唯一定位/)).toHaveLength(2);
});

it("flags conflicting classifications and does not extract preferences from unsupported prose", () => {
  const { container } = render(<SearchInspector original="AI 最好不用考試，限王老師"
    plan={{ ...plan, topicSources: ["AI"], preferenceSources: ["AI"], unsupported: ["教師尚未套用"] }}
    embeddingInput="AI" cached={false} changed={false} />);
  expect(container.querySelector("mark")).toBeNull();
  expect(screen.getByText(/同時出現在多種類別/)).toBeInTheDocument();
});
