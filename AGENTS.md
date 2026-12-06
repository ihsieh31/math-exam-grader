# 開發說明（給 coding agent）

- **技術**：Electron 45 + electron-vite + React 19 + TypeScript。AI 透過 `grade` 指令（shell + curl）連到 App 內的本機 HTTP 伺服器。伺服器用隨機 port，每次啟動產生新金鑰，寫在 userData/agent.conf。仿照 `~/Downloads/答案擺放標註` 的 `label` 設計。
- **結構**：
  - `src/main/`：
    - `agent.ts`：AI 指令邏輯，包含領卷、暫停等待、預領下一份、重查、過期回收
    - `learn.ts`：學習邏輯。從老師的修正產生題目細則、靠證據升降級、判斷「偏了還是不穩」、用確認過的考卷核對、數量上限。不依賴 Electron，可以單獨測
    - `store.ts`：存檔。規則、刪除紀錄和變動歷史都在 rules.json
    - `server.ts`：本機伺服器
    - `excel.ts`：匯出成績
    - `index.ts`：視窗、IPC、選單、通知
  - `src/renderer/src/`：React 介面。
    - `draw.ts`：畫給 AI 看的圖，包含尺規座標、放大、紅筆分數。主程式透過 IPC 請畫面畫圖
    - `pdf.ts`：用 pdf.js 把 PDF 轉成 JPEG
  - `AI操作說明.md`：給 AI 的說明。`{GRADE}` 執行時會換成指令的完整路徑。
  - `grade`：AI 用的指令。
  - `scripts/install.sh`：一鍵安裝。依序 npm ci、install-electron、typecheck、test、dist，複製到 /Applications（`INSTALL_DIR` 可改），最後用 `grade status` 確認連得上。README 的安裝提示詞就是叫 AI 跑它。
  - `docs/`：README 用的截圖。
- **資料**：存 JSON。測試時用環境變數 `GRADER_DATA_DIR` 指定資料夾、`GRADE_AGENT_CONF` 指定連線設定檔，就不會動到真的資料。`grade` 指令也讀 `GRADE_AGENT_CONF`。
- **指令**：
  - `npm run typecheck`
  - `npm test`（vitest，`tests/learn.test.ts` 是學習邏輯的情境測試）
  - `npm run build`
  - `npm run dev`（可加 `--remoteDebuggingPort 9333` 用 CDP 測介面）
  - `npm run dist`（打包到 `release/mac-arm64/`；`grade` 和說明檔放在 Contents/Resources）
  - 測試安裝腳本又不想動到 /Applications：`INSTALL_DIR=/tmp/apps sh scripts/install.sh`
- **注意**：
  - 在 Devin Desktop / VS Code 這類 Electron 終端裡，要先 `unset ELECTRON_RUN_AS_NODE`，否則 Electron 會以 Node 模式啟動而失敗。
  - Electron 45 不會在 npm install 時自動下載執行檔，要另外執行 `npx install-electron`。
  - pdf.js 渲染要用 `intent: 'print'`；預設模式靠 requestAnimationFrame，視窗被遮住時會卡住。
  - 畫布要讀 `grader://` 的圖片，所以 protocol 回應要加 `Access-Control-Allow-Origin`，`img.crossOrigin = 'anonymous'`。
- **測試方式**：
  1. 用上面兩個環境變數開 dev。
  2. 透過 CDP 呼叫 `window.api.*` 匯入 `test-fixtures/` 的 PDF，也用同樣方式模擬老師的操作（確認答案、改分數、暫停、繼續）。
  3. 在暫存資料夾裡執行 `grade key/next/score/done…`，扮演 AI。
- **學習機制的設計原則**（改 `learn.ts` 前先讀）：
  - 學得快但學得窄：老師改一次並寫原因，只在同一題、同一類錯誤生效；擴大範圍要有證據。
  - AI 每一筆扣分都要標錯誤類型（`ERROR_TYPES`），統計和重查都靠它。
  - 規則的狀態（試行、確立、等老師決定）每次從考卷資料算出來，不另外存，所以取消確認、還原都不會不一致。
  - 規則由 App 檢查（`agent.ts` 的 `score`），不只靠提示詞。
  - 不要加「方向性」的自動規則（例如「扣少一點」）。這是從「答案擺放標註」學到的教訓：那種規則會互相矛盾、矯枉過正。
- **主控 AI 的指令**：`grade new "名稱" 學生.pdf 解答.pdf` 由主程式透過 IPC 請畫面轉 PDF（`src/renderer/src/importer.ts`，和「新增考試」共用）；`grade panes N` 設定格數。README 的批改提示詞靠這兩個指令做到一段話就開跑。
- **GitHub**：`ihsieh31/math-exam-grader`（私人）。README 的兩段提示詞寫死了這個 repo 名稱和 `/Applications` 路徑，改名或改路徑時要一起改。
