import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { defaultSwitches as defaults } from "@/domain/recommendationScope";
import type { Profile } from "@/domain/types";
import { RecommendationScope } from "./RecommendationScope";

const profile: Profile = {
  id: "current", division: "日間部", department: "資訊工程學系", grade: 1,
  admissionYear: 115, interests: "", preferredWeekdays: [1, 2, 3, 4, 5], updatedAt: "now",
};

function ControlledScope() {
  const [value, setValue] = useState(defaults);
  return <RecommendationScope value={value} profile={profile} onChange={setValue} />;
}

describe("RecommendationScope", () => {
  it("keeps each switch independent and operable with Tab and Space", async () => {
    const user = userEvent.setup();
    render(<ControlledScope />);
    const area = within(screen.getByRole("group", { name: "推薦範圍" }));
    const controls = ["外系課程", "比我年級高的課", "進修部", "研究所"].map(
      (name, index) => area.getByRole("switch", { name, checked: index < 2 }),
    );
    await user.tab();
    expect(area.getByRole("button", { name: "推薦範圍說明" })).toHaveFocus();
    for (const control of controls) {
      await user.tab();
      expect(control).toHaveFocus();
      await user.keyboard(" ");
    }
    expect(controls[0]).not.toBeChecked();
    expect(controls[1]).not.toBeChecked();
    expect(controls[2]).toBeChecked();
    expect(controls[3]).toBeChecked();
  });

  it("shows the user's grade and the scope boundaries without changing any switch", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RecommendationScope value={defaults} profile={{ ...profile, grade: 2 }} onChange={onChange} />);
    const help = screen.getByRole("button", { name: "推薦範圍說明", expanded: false });
    await user.tab();
    await user.keyboard("{Enter}");
    expect(help).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/開關會記在這台裝置.*文字指定的範圍只用於這次搜尋/)).toBeVisible();
    expect(screen.getByText(/你是 2 年級.*開給 3 年級以上.*未標年級/)).toBeVisible();
    expect(screen.getByText(/開課年級只供參考.*另外開啟「研究所」/)).toBeVisible();
    expect(screen.getByText(/外系課程.*不含通識/)).toBeVisible();
    expect(screen.getByText(/進修部.*上課時段/)).toBeVisible();
    await user.click(help);
    expect(screen.getByText(/你是 2 年級/)).not.toBeVisible();
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    ["進修部", "日間部", "研究所"],
    ["夜間部", "日間部", "研究所"],
    ["研究所", "進修部", "日間大學部"],
  ])("uses the complementary division and level for %s students", async (division, crossDivision, crossLevel) => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RecommendationScope profile={{ ...profile, division }} value={defaults} onChange={onChange} />);
    await user.click(screen.getByText(crossDivision));
    expect(onChange).toHaveBeenLastCalledWith({ ...defaults, crossDivision: true });
    await user.click(screen.getByRole("switch", { name: crossLevel }));
    expect(onChange).toHaveBeenLastCalledWith({ ...defaults, crossLevel: true });
  });
});
