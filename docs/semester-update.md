# 手動更新課程

在專案根目錄開啟 PowerShell。這套工具只處理本機資料，沒有排程，也不會上傳到正式站。

## 當期大綱有變動

```powershell
.\scripts\Update-Semester.ps1
```

指令會讀取 `data/artifacts/current.json` 的學年與學期，重新下載輔大課表、通識分類和課程大綱。即使編號沒變也會重新查詢，因為教師可能只改了教材或其中一週的進度。每次仍須等候校方網站傳回資料。

若資料沒變，就保留原版本，不會重啟。若資料有變，工具會列出新增、變更和移除筆數，重建目錄和索引，並從本機快取重用相同的文字向量。確認學期、課程編號、檔案校驗碼及逐週索引一致後，才會切換版本。請等到顯示 Ready，再重新整理網頁。

若本機有用本專案 `.venv` 啟動的標準後端，指令會重啟它。重啟期間本機查詢會短暫中斷。若沒有啟動後端，下次開啟時會讀取新版本。加上 `-NoRestart` 可只切換檔案。若使用其他啟動方式，請自行重啟該服務。

## 換到新學期

以下以 116 學年度第 1 學期為例，等校方開放後再執行。

```powershell
.\scripts\Update-Semester.ps1 -Year 116 -Semester 1 -Preview
```

加上 `-Preview` 會先產生測試版並驗證，維持現用版本。新學期的課程編號會重新計算，首次建置的項目都列為新增。檢查輸出目錄的 `changes.json` 和 `snapshot.json` 後，把下方的版本名稱換成工具印出的完整資料夾名稱。

```powershell
.\scripts\Update-Semester.ps1 -Activate '版本名稱'
```

如果已經確認要直接切換，也可省略 `-Preview`。同學期的課表或大綱筆數比上一版減少超過 10% 時，工具會停在預覽，這是本專案的保護設定。課表、清單、明細編號不一致或有下載失敗時，會中止建置。

## 回復與重試

- 使用 `.\scripts\Update-Semester.ps1 -Rollback` 回復上一個由工具啟用的版本。可用的前一版記錄在 `current.json` 的 `previous`。目前 115-2 是第一個由此工具啟用的版本，第一次使用時尚無上一版。
- 115-1 舊資料仍在 `new-vector-data/1151-embeddinggemma-768`。如需臨時查看，另開一個 PowerShell 視窗，執行 `.\.venv\Scripts\python.exe -m fju_outline.web --artifacts-dir new-vector-data/1151-embeddinggemma-768 --port 8081`。原本的 8080 不受影響。
- 想重用已抓好的完整快照，可執行 `.\scripts\Update-Semester.ps1 -Snapshot 'data/artifacts/下載版本名稱' -Preview`。該資料夾須含 `data/raw` 及 `data/reference`。這個選項不會查詢校方最新資料。
- 若只想檢查目前服務，可開啟 [本機服務狀態](http://127.0.0.1:8080/health/ready)，確認學年度、學期、筆數，以及 `weekly_scores_enabled` 是否為 true。
- 不要手動覆寫現用版本。每批下載都會保留原始資料，以便追查更動。請定期確認磁碟容量。保留現用版、上一版以及需要備查的快照。
- 這台電腦使用 `.venv-gpu` 建置，缺少這個環境時使用 `.venv`。需有專案的 pipeline 套件和已下載的 EmbeddingGemma 模型。若使用 Python，可執行 `python scripts/update_semester.py --refresh` 或 `python scripts/update_semester.py --year 116 --semester 1 --preview`。Python 版本不管理後端程序。若資料相同仍需重建，例如曾修改目錄產生規則，請加 `--rebuild`。

## 學生資料與課程範圍

- 課表採用校方課程清單。沒有大綱的課可搜尋、查看及排課，不參與語意推薦。未排時段的課無法可靠判斷衝堂。
- 舊課表留在瀏覽器中，可在資料管理頁查看與備份。未標記學期的舊紀錄視為 115-1。切換學期後，使用新課表，不套用前一學期排除的課程。
- 收藏保留歷史紀錄。已修課程以舊課程編號找回原始資料，再用相同課號和課名比對，避免僅憑同名自動排除。此比對無法判斷正式抵免資格。
- 每次更新後請重新整理已開啟的分頁，避免繼續使用舊學期的記憶體快取。

## 公開課程資料的快取

網站從 `/api/v1/catalog/manifest` 取得當前版本。此清單每次重新開站都會更新。後端啟動時會先壓縮完整目錄、推薦摘要、索引與向量，並依未壓縮的內容計算 SHA-256 識別碼。各檔的網址為 `/api/v1/public-assets/{識別碼}/{檔名}`，可快取一年。內容改變時網址也會改變。未命中且版本已過期時，主機回傳 404 並禁止快取，重新整理頁面即可取得新清單。

[Cloudflare 預設快取副檔名](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/#default-cached-file-extensions)包含 GZ 和 BIN。部署後對同一個公開資源網址連續發送兩次 GET，檢查第二次的 `CF-Cache-Status` 是否為 `HIT`。若仍為 `DYNAMIC`，請檢查站台是否有略過 API 的規則。需要自訂規則時，可將下列範圍設為「符合快取資格」並遵守來源的 Cache-Control。保留完整路徑作為快取鍵，避免跨學期使用到舊檔。

```text
(http.host eq "crs.sixhuang.com" and http.request.method eq "GET" and starts_with(http.request.uri.path, "/api/v1/public-assets/"))
```

請勿將規則擴大到整個 API，尤其是版本清單、查詢、AI 判讀及分析服務。快取命中可減少來源主機傳輸量，第一次使用的學生仍需從網路下載對應資料。

## 正式站另行部署

本機資料夾受 Git 忽略。正式站需要另外準備含 `vector/`、`canonical/`、`bundle-lock.json` 與對應 `model-cache/` 的完整資料包。更新工具沿用本機模型快取，不會把模型複製進資料包。部署時須指定 `CRS_ARTIFACT_BUNDLE_DIR` 指向新包，使用相容的程式版本並完成 Linux 部署驗證。不要將本機的 .env、學生資料、分析記錄或原始下載目錄放入部署包。

換學期時在本機執行 `python frontend/scripts/font-tiers.py --catalog data/artifacts/版本名稱/vector/catalog.json`。將產生的單字清單及兩份字型分組一併提交。GitHub 會依單字清單、科系表與介面文字重建分組，不需要完整課程資料。

先備份正式站資料庫。在主機更新部署腳本後，執行下列命令。第一步只建置，請記下最後印出的完整映像檔識別碼。

```bash
export CRS_ARTIFACT_BUNDLE_DIR="$HOME/crs-artifact-bundles/版本名稱"
./deploy.sh --build-only
```

以該識別碼啟動獨立測試容器，僅對主機本身開放，使用獨立的資料目錄。確認學期、筆數、逐週推薦、查詢及排課均正常後，才執行 `./deploy.sh --activate sha256:完整識別碼`。若主分支或映像檔有變動，請重新建置和測試。切換時會短暫停止舊容器，若健康檢查失敗，腳本會嘗試重新啟動舊容器。
