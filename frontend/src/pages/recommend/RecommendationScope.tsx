import { useId, useState } from "react";
import { Button, Label, Switch } from "@heroui/react";
import { Question } from "@phosphor-icons/react";
import { scopeDivisions, type ScopeSwitches } from "@/domain/recommendationScope";
import type { Profile } from "@/domain/types";
import "./RecommendationScope.css";

interface RecommendationScopeProps {
  value: ScopeSwitches;
  onChange: (next: ScopeSwitches) => void;
  profile: Profile;
}

export function RecommendationScope({ value, onChange, profile }: RecommendationScopeProps) {
  const [showHelp, setShowHelp] = useState(false);
  const titleId = useId();
  const helpId = useId();
  const { crossDivision: divisionLabel, crossLevel } = scopeDivisions(profile);
  const levelLabel = crossLevel === "日間部" ? "日間大學部" : crossLevel;
  const controls: [keyof ScopeSwitches, string][] = [
    ["external", "外系課程"],
    ["higher", "比我年級高的課"],
    ["crossDivision", divisionLabel],
    ["crossLevel", levelLabel],
  ];

  return (
    <div className="recommendation-scope" role="group" aria-labelledby={titleId}>
      <div className="scope-row">
        <div className="scope-heading">
          <strong id={titleId}>推薦範圍</strong>
          <Button
            aria-label="推薦範圍說明"
            aria-expanded={showHelp}
            aria-controls={helpId}
            className="scope-help-button"
            isIconOnly
            type="button"
            variant="ghost"
            onPress={() => setShowHelp(!showHelp)}
          >
            <Question aria-hidden="true" />
          </Button>
        </div>
        <div className="scope-options">
          {controls.map(([key, label]) => (
            <Switch key={key} size="sm" isSelected={value[key]}
              onChange={(selected) => onChange({ ...value, [key]: selected })}>
              <Switch.Content>
                <Switch.Control><Switch.Thumb /></Switch.Control>
                <Label>{label}</Label>
              </Switch.Content>
            </Switch>
          ))}
        </div>
      </div>
      <div className="scope-help" id={helpId} hidden={!showHelp}>
        <p>手動調整的開關會記在這台裝置，文字指定的範圍只用於這次搜尋。</p>
        <p>你是 {profile.grade} 年級。開啟「比我年級高的課」，也會看到同一學制中開給 {profile.grade + 1} 年級以上的課。未標年級的課會保留。</p>
        <p>開課年級只供參考，修課限制請看課綱。想看{levelLabel}的課，請另外開啟「{levelLabel}」。</p>
        <p>「外系課程」不含通識，想找通識可在手動篩選勾選「通識課程」。</p>
        <p>「{divisionLabel}」指開課部別。想找晚上的課，請在手動篩選設定上課時段。</p>
      </div>
    </div>
  );
}
