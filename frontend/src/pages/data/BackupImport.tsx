import { useRef, useState } from "react";
import { Link } from "react-router";
import { Button, Checkbox } from "@heroui/react";
import { track } from "@/analytics/client";
import { Modal, StateAlert, useFeedback } from "@/components/ui";
import { importBackup, validateBackup, type BackupV1 } from "@/data/db";
import type { Profile } from "@/domain/types";
import { useLocalDataState, useProfile } from "@/hooks/localData";

function profileLabel(profile: Profile) {
  return [profile.division, profile.department, profile.grade + " 年級", profile.classGroup].filter(Boolean).join(" · ");
}

function localDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未提供" : date.toLocaleString("zh-TW", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

interface BackupImportProps {
  onboarding?: boolean;
  disabled?: boolean;
  onRestored?: () => void;
}

/** Both the initial setup and the data page use the same preview and confirmation. */
export function BackupImport({ onboarding, disabled, onRestored }: BackupImportProps) {
  const { writable } = useLocalDataState();
  const profile = useProfile();
  const { notify } = useFeedback();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<BackupV1>();
  const [restoreProfile, setRestoreProfile] = useState(false);
  const [completion, setCompletion] = useState<string>();
  const incoming = preview?.data.profile.find(row => row.id === "current");

  const readImport = async (file: File) => {
    if (busy || !writable) return;
    setBusy(true);
    setCompletion(undefined);
    track("feature_clicked", { feature: "import_backup" });
    try {
      const backup = validateBackup(JSON.parse(await file.text()));
      const saved = backup.data.profile.find(row => row?.id === "current");
      if (backup.data.profile.length && (!saved || backup.data.profile.length !== 1
        || typeof saved.department !== "string" || typeof saved.division !== "string"
        || !Number.isInteger(saved.grade) || (saved.classGroup != null && typeof saved.classGroup !== "string"))) {
        throw new Error("備份中的個人設定格式不完整，請重新匯出備份。");
      }
      setRestoreProfile(Boolean(saved && !profile));
      setPreview(backup);
    } catch (error) {
      notify("無法匯入：" + (error as Error).message, "error");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const confirmImport = async () => {
    if (!preview || busy || !writable) return;
    setBusy(true);
    try {
      const restore = Boolean(incoming && restoreProfile);
      await importBackup(preview, restore);
      setPreview(undefined);
      const resultingProfile = restore ? incoming : profile;
      setCompletion(resultingProfile
        ? (restore ? "已帶入備份的個人設定" : "已保留本機的個人設定") + "（" + profileLabel(resultingProfile) + "）。"
        : "尚未設定系級，請先完成個人設定再找課。");
      if (restore) onRestored?.();
    } catch (error) {
      notify("匯入失敗：" + (error as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return <>
    {(!onboarding || !profile) && (
      <Button className="min-h-11 w-full sm:w-auto" isDisabled={!writable || disabled || busy}
        isPending={busy} variant={onboarding ? "ghost" : "secondary"} onPress={() => fileRef.current?.click()}>
        {busy ? "處理中…" : onboarding ? "已有備份？從檔案還原" : "匯入備份檔案"}
      </Button>
    )}
    <input ref={fileRef} hidden type="file" accept=".json,application/json" aria-label="選擇備份檔案"
      onChange={event => event.target.files?.[0] && void readImport(event.target.files[0])} />
    {completion && (
      <StateAlert className="w-full" title="匯入完成" tone="success" action={
        <div className="flex flex-wrap gap-x-4">
          {profile ? <Link className="inline-flex min-h-11 items-center underline" to="/recommend">前往找課</Link>
            : !onboarding && <Link className="inline-flex min-h-11 items-center underline" to="/onboarding">設定系級</Link>}
          <Link className="inline-flex min-h-11 items-center underline" to="/schedule">查看我的課表</Link>
        </div>
      }>{completion}</StateAlert>
    )}
    <Modal open={Boolean(preview)} title="確認匯入備份" onClose={() => { if (!busy) setPreview(undefined); }}>
      {preview && <div className="dialog-content">
        <p>備份時間（本機）　{localDate(preview.exportedAt)}</p>
        <p>已修 {preview.data.completedCourses.length} 門 · 收藏 {preview.data.favorites.length} 門 · 不感興趣 {preview.data.dismissedCourses.length} 門 · 課表 {preview.data.schedulePlans.length} 份</p>
        <p>遇到相同編號時，課表會另存一份，其他紀錄會用備份內容更新。</p>
        {incoming ? <>
          <p>備份設定　{profileLabel(incoming)}</p>
          {profile && <p>本機設定　{profileLabel(profile)}</p>}
          <Checkbox isDisabled={busy} isSelected={restoreProfile} onChange={setRestoreProfile}>
            <Checkbox.Content className="min-h-11">
              <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
              {profile ? "用備份中的個人設定覆蓋目前設定" : "一併還原系級與個人設定"}
            </Checkbox.Content>
          </Checkbox>
          <p>{profile
            ? restoreProfile ? "匯入後會取代這台裝置的個人設定。" : "只合併紀錄，保留這台裝置的個人設定。"
            : restoreProfile ? "這台裝置尚無個人設定，還原後就能直接找課。" : "只匯入紀錄，之後仍要設定系級。"}</p>
        </> : <p>{profile ? "這份備份沒有個人設定，會保留本機設定。" : "這份備份沒有個人設定，匯入後仍要設定系級。"}</p>}
      </div>}
      <div className="dialog-actions">
        <Button className="min-h-11" isDisabled={busy} variant="secondary" onPress={() => setPreview(undefined)}>取消</Button>
        <Button className="min-h-11" isDisabled={!writable || busy} isPending={busy} onPress={() => void confirmImport()}>
          {busy ? "匯入中…" : restoreProfile && profile ? "匯入並覆蓋個人設定" : "匯入並合併"}
        </Button>
      </div>
    </Modal>
  </>;
}
