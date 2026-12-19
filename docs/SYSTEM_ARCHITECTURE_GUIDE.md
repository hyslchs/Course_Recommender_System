# 系統架構導覽

本文依原始碼整理。各環境是否啟用搜尋判讀與使用分析，取決於該環境的設定。

## 1. 系統全貌：誰負責什麼

```mermaid
flowchart TB
  U[學生] --> UI
  subgraph B[學生的瀏覽器]
    UI[React 介面：推薦、探索、課表]
    R[TypeScript 推薦引擎：篩選、搜尋、排序]
    DB[(IndexedDB：個人設定、課表、收藏與資料快取)]
    UI --> R
    UI <--> DB
    DB --> R
  end
  subgraph S[伺服器：Docker 應用容器]
    API[FastAPI：網頁、課程與查詢 API]
    MODEL[本機 EmbeddingGemma：文字轉數字向量]
    FILES[(預先建好的課程目錄與課程向量)]
    AI[可選的搜尋需求判讀]
    LOG[(使用分析與搜尋判讀用量：SQLite)]
    API --> MODEL
    FILES --> API
    API -.-> AI
    API -.-> LOG
    AI -->|檢查與記錄額度| LOG
  end
  UI <-->|讀課程、下載資料、取得查詢向量| API
  UI -.->|使用分析事件：啟用時| API
  AI -.->|送出搜尋文字與合法篩選選項| O[OpenAI API]
```

瀏覽器負責篩選與排序，並用 IndexedDB 儲存學生設定、課表和收藏。伺服器提供課程資料，用本機的 EmbeddingGemma 模型把搜尋主題轉成可以比較相似度的數字向量。伺服器上的 SQLite 資料庫用於記錄搜尋判讀用量及已啟用的使用分析。

虛線表示條件式功能。啟用搜尋判讀後，後端會將新的搜尋文字與篩選選項送給 OpenAI 的大型語言模型（LLM），把需求拆成學習主題和篩選條件。例如「想學 Python，不要早八」可拆成「Python」及「排除早八」。判讀服務會計次，用量紀錄不保存搜尋原文。未啟用時，系統把整句當成主題，時間等條件可手動設定。

對照：`frontend/src/data/api.ts`、`frontend/src/data/db.ts`、`frontend/src/domain/recommendation.ts`、`src/fju_outline/web.py`、`src/fju_outline/search_plan.py`、`src/fju_outline/analytics.py`、`Dockerfile`、`compose.yaml`。

## 2. 一次推薦搜尋：怎麼變成課程清單

```mermaid
flowchart TB
  Q[輸入搜尋文字] --> P[啟用判讀時拆解需求，未啟用時保留整句]
  P -->|有篩選條件| F[瀏覽器套用篩選條件與修課資格]
  H[手動篩選、個人設定、課表] --> F
  A[課程摘要] --> F
  P -->|有學習主題| E[後端產生主題向量並比對逐週進度]
  E --> V[瀏覽器比較課程相似度]
  F -->|有主題| V
  F -->|只有篩選條件| C[沿用課程目錄順序]
  C --> G[合併同課班別]
  V --> G
  G --> OUT[顯示課程、推薦理由與資格提示]
```

有學習主題時，瀏覽器為符合條件的課程計算分數。整體課程相似度占 70%，最相關的單週進度相似度占 30%。沒有逐週資料時只看整體相似度。單純使用手動篩選時，可略過需求判讀和主題向量計算。

搜尋時請確認介面實際套用的條件。系統可能保留資格尚待確認的課程，最終選課資格以校方規定為準。

對照：[搜尋判讀與額度設定](llm-search-plan.md)、`frontend/src/pages/recommend/RecommendPage.tsx`、`frontend/src/domain/searchPlan.ts`、`frontend/src/data/queries.ts` 的 `useRecommendationSources`、`frontend/src/domain/recommendation.ts` 的 `rankCoursesWithDiagnostics`、`src/fju_outline/web.py` 的 `/api/v1/search-plan` 與 `/api/v1/query-embedding`。

## 3. 資料更新：網站的課程從哪裡來

```mermaid
flowchart TB
  SRC[輔大課綱來源] --> CRAWL[資料蒐集：discover、crawl]
  CRAWL --> RAW[(原始課程 JSONL：逐筆保存來源資料)]
  REF[系所參考資料：departments] --> NORMAL
  RAW --> NORMAL[normalize：統一欄位、整理課程資料]
  NORMAL --> CAN[(標準課程 JSONL)]
  CAN --> CHECK[validate：檢查筆數、重複與缺漏，輸出報告]
  CAN --> BUILD[建立搜尋資料包：課程目錄、摘要、詞彙索引與向量]
  MODEL[固定版本 EmbeddingGemma 模型] --> BUILD
  BUILD --> BUNDLE[(搜尋資料包及版本、檔案校驗資訊)]
  BUNDLE --> VERIFY[verify_artifact_bundle：驗證資料包與來源相符]
  CAN --> VERIFY
  VERIFY --> IMAGE[Docker 建置：打包前端、後端、資料包與模型]
  IMAGE --> DEPLOY[deploy.sh：啟動並檢查服務健康狀態]
  DEPLOY --> API[FastAPI 提供新版本資料]
  API --> CACHE[瀏覽器依資料版本與檔案雜湊選用快取]
```

這是更新資料時才進行的準備工作，不是學生每搜尋一次就重新爬資料。JSONL 是每行存一筆資料的文字格式；搜尋資料包是預先算好的課程目錄、索引和向量；雜湊是用來辨識檔案內容是否改變的指紋。課程向量與查詢向量必須使用相容模型，否則相似度比較沒有可靠意義。

圖呈現程式支援的資料路徑，不表示有一條已確認的自動排程會一路執行到底。`validate` 是獨立命令，產生報告，不是圖中建置步驟的強制自動關卡。正式資料包有較嚴格的 `scripts/build_embedding_bundle.py` 建置與鎖定資訊；一般 CLI `artifacts` 入口也存在。額外的開課人數資料可經選用的 sidecar（附加資料檔）併入，此圖省略該支線。

對照：`src/fju_outline/cli.py`、`src/fju_outline/crawler.py`、`src/fju_outline/normalize.py`、`src/fju_outline/config.py`、`src/fju_outline/artifacts.py`、`scripts/build_embedding_bundle.py`、`scripts/verify_artifact_bundle.py`、`Dockerfile`、`deploy.sh`、`frontend/src/data/api.ts` 的 `artifactCacheKey`。

## 維護上的取捨

- 學生端：本機保存設定、重用課程資料，可減少重複下載；換裝置時資料是否搬移要另外處理，瀏覽器清除資料也會影響保存內容。
- 維護端：瀏覽器排序減少伺服器逐次排序工作，但較多課程資料需要送到使用者裝置，裝置效能也會影響體驗。
- 資料端：固定版本與校驗讓結果較容易重現；代價是新學期資料要重新整理、建置與部署，不會只因來源網站更新就自動出現在服務中。
