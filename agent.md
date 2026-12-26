# Endfield Gacha Analyzer - Agent Context 指南

這份 `agent.md` 的目的是為了幫助後續接手的 AI Agent 或真人開發者，能夠快速且無縫地載入整個 `Firebase-endfieldgacha` 專案的上下文（Context），避免重複踩坑並維持架構一致性。

---

## 📌 1. Project Overview & Context (專案概述與當前上下文)

**核心目標**：
本專案為「明日方舟：終末地 (Arknights: Endfield)」專用的抽卡紀錄分析與視覺化工具。透過與官方 Gryphline 服務介接，獲取玩家的尋訪紀錄，並在不持久化保存敏感個人資訊的前提下，提供深度的抽卡統計（各卡池出金率、平均抽數、保底墊抽數等）。

**技術棧 (Tech Stack)**：
*   **後端**：Node.js + Firebase Cloud Functions + Express。
*   **前端**：EJS 樣板引擎 + Vanilla JS/CSS（零前端框架，追求極致輕量化與快速渲染）。
*   **儲存**：Firestore（僅用於快取與匿名化統計）。授權憑證**不寫入資料庫** —— 它只存在於已簽章的 httpOnly `__session` cookie 中（見下方第 4 節的不可違反原則 7）。
*   **輔助工具**：Chromium 擴充功能 (`Endfield-Overseas-Gacha-Helper-Extension`)，在使用者已登入的 `gryphline.com` 分頁內呼叫官方的 `https://web-api.gryphline.com/cookie_store/account_token` 取得 `account_token`，再以隱藏表單 POST 到正式站的 `https://endfield-gacha.web.app/login`（`method=accountToken`；網址寫死在擴充裡，所以本機模擬器測不到這條路徑）。送出的是該 API 回應的整段 JSON，`index.js` 會從中取出 `data.content`；使用者手動貼上時，整段 JSON 或只貼權杖本身都可以。

**當前系統最新狀態**：
*   **（2026-12-20）P2-1 SEO**：各頁共用 `functions/views/partials/seo-head.ejs`（description、Open Graph、JSON-LD、canonical）。網址一律來自 `index.js` 的 `CANONICAL_ORIGIN`（網域寫死，避免 `web.app` 與 `firebaseapp.com` 被重複索引）；canonical、`og:url` 是每頁各自的網址，JSON-LD `WebSite` 描述整個網站，`url` 固定是首頁。另有 `/sitemap.xml`（只列 `/login`、`/privacy`）和進版控的 `public/robots.txt`；`/favicon.ico` 由 Hosting 直接 301 到 `/favicon.png`（`firebase.json` 的 `redirects`）。`loading.ejs` 爬蟲進不去，只有 title 和 icon。
*   已完成各卡池的「獨立統計與渲染」架構（角色池與武器池完全拆分）。
*   已對齊並修正終末地特有的星級邏輯：包含武器池在內，最高稀有度（出金）皆為 6 星。
*   **（2026-10-16）P0-8 完成**：新增「重構尋訪」抓取；分類改為抓取時標記 `poolType`；顯示層改為資料驅動；重構尋訪保底改以「同名」累積。
*   **（2026-10-16）P0-9 完成**：授權憑證只存在 httpOnly cookie，不經手 Firestore；新增 uid consistency check 與抓取互斥鎖。
*   **（2026-12-07）重構尋訪保底更正**：依遊戲內卡池說明，角色重構池的 80 抽保底改為所有重構尋訪共用；武器重構申領的保底只在當期有效，改為依 `poolId` 累積。P0-8 的「同名累積」套錯了範圍，同名只適用於網站沒有顯示的 UP 保底與累計獎勵。
*   **（2026-12-10）P6-3 紀錄壓縮**：`data/logs` 改存 gzip 壓縮後的 `jsonGzip`（Bytes），避開 Firestore 單一文件 1 MiB 的上限。讀寫都經過 `functions/logstore.js`，仍讀得懂舊的 `jsonString`、`records`，舊文件在下次寫入時才轉換。三站的 `logstore.js` 必須完全相同。上線後只能退回讀取相容的版本（`b3b1b38`），不能更早。
*   **（2026-12-10）P6-7 抓取逾時與節流**：抓取超過 60 秒時 Hosting 會回 504，載入頁改成輪詢 `/check-ready` 等它完成，不再顯示「抓取失敗」；每頁之間的 `sleep(200)` 拿掉（見下方「防爬蟲與併發限制」）。
*   **（2026-12-16）P1-9 時間顯示與公告框**：頁面上的時間改由 `gachaTs` 換算成角色所在伺服器的時間：`serverId` `2`（Asia）UTC+8、`3`（Americas / Europe）UTC-5，都是固定位移；`info` 沒有 `serverId` 時看 roleId 第一碼（`4` Asia、`6` Americas / Europe），都對不上用 UTC（`utils.js` 的 `serverUtcOffset`）。統計資訊最後新增注意事項區塊註明。存進資料庫和 `/export` 匯出的 `time` 一律是 UTC，欄位定義見 README 的「Data Format / 資料格式」。Function 和本機模擬器都跑在 UTC，不要用 `getHours()` 等本地時間函式產生給人看的時間。公告框（`.x82bAA .ab1yWq`）改由 CSS 補丁 `diff.txt` 跟著內容長高（2026-12-25 起最矮 `6.75rem`，約五行，就是官方原本的固定高度）：一個區塊用一個框就好，不要再為了框高把內容切成好幾個框；要改官方 CSS 時改 `diff.txt`（`asset_download.sh` 會套用它），不要只改不進版控的 `public/css/your.css`。
*   **（2026-12-20）P2-12 卡池型態監控**：新增 `scripts/pool-type-watch.js` 和 `.github/workflows/pool-type-watch.yml`，每天比對官方角色紀錄頁前端 JS 裡的卡池型態和 `CHAR_POOL_TYPES`，出現新型態就讓 workflow 失敗、GitHub 寄信通知（見第 4 節第 4、6 點）。只是監控，不部署任何東西。
*   **（2026-12-24）抓取失敗的回報**：`/fetch-logs` 失敗時寫下 `info.fetchFailedAt`（毫秒），不再把 `fetchStartedAt` 寫回 0。舊寫法讓 `/check-ready` 只剩 `lastFetchedAt >= 0` 可比：抓取超過 60 秒後才失敗時，以前抓成功過的帳號會被回報成完成，等待頁跳到舊資料、沒有任何錯誤。`pending` 另外多一個 `since`（`selectRole` 的時間），只有它之後的完成、失敗才算這次登入的結果；已經抓完的登入重新打開等待頁時直接完成，不再重抓。之前發的 `pending` 沒有 `since`，行為和以前一樣。`scripts/flow-check.js` 的 `[I]`～`[L]` 測這些情況。
*   **（2026-12-24）選角色時先向官方確認**：`selectRole` 以前直接採用表單送來的角色資料，要到 `/fetch-logs` 才驗證。現在先用 `fetchBindingRoles` 取得這個權杖名下的角色：表單的 `roleId` 不在裡面就退回登入頁，什麼都不寫；寫進 `info` 和 `pending` 的欄位一律用官方回傳的值，登入頁的表單因此只送 `roleId`。每次登入多 1 個請求。`/fetch-logs` 的 uid consistency check 仍然保留，因為 cookie 可以偽造。`scripts/flow-check.js` 的 `[M]`～`[O]` 測這些情況。
*   **（2026-12-24）P2-3 資料上鎖**：統計頁可以用 Google 帳號把紀錄鎖起來（和台服同一套）。已上鎖的角色，只憑 UID 看不到統計頁、不能匯出、也不能用上傳覆蓋；用官方憑證登入不受限制，登入後可以直接解鎖（見第 2 節第 5 點）。`scripts/flow-check.js` 的 `[P]`～`[U]` 測這些情況。
*   **（2026-12-26）對照表與圖片來源**：圖片改用 ID（`charId`、`weaponId`）查，不再用簡中名稱；`functions/item-table.json` 取代 `operators.js`、`weapons.js`，由 `scripts/build-item-table.js` 產生（取代 `wiki_crawler.py`）。抓紀錄時不再多抓一次 `zh-cn`，請求數減半，新紀錄不再有 `cnName`（舊紀錄保留）。見第 4 節第 13 點。
*   **（2026-12-26）特許尋訪保底更正**：80 抽六星保底改為所有特許尋訪共用；武器重構申領改依 `poolId` 加 `poolVersion`（期數）累積。之前把 120 抽 UP 保底的「關閉時歸零、不繼承」套到了 80 抽上。各類卡池的規則見第 4 節第 3 點。

**本機驗證腳本**（`scripts/`，在工作區根目錄執行）：
```bash
npm --prefix Firebase-endfieldgacha/functions install   # node_modules 會被 postdeploy hook 清掉，本機要自己裝
node Firebase-endfieldgacha/scripts/regression-check.js # 用 gacha-backup/ 快照比對 analyzeLogs 輸出（--update 重設基準）
node Firebase-endfieldgacha/scripts/pity-cases.js       # 分類與保底案例：哪些卡池共用保底（合成資料）
node Firebase-endfieldgacha/scripts/flow-check.js       # 登入／抓取／資料上鎖的流程端到端，稽核權杖從不進 Firestore
node Firebase-endfieldgacha/scripts/logstore-check.js   # 紀錄壓縮的離線檢查（用 gacha-backup/ 的備份），並比對三站的 logstore.js 是否相同
node Firebase-endfieldgacha/scripts/pool-type-watch.js  # 官方角色紀錄頁的卡池型態是否都在 CHAR_POOL_TYPES 裡（要連網、不需要 node_modules；GitHub Actions 每天跑一次）
node Firebase-endfieldgacha/scripts/build-item-table.js # 更新幹員、武器對照表（要連網、不需要 node_modules；沒有新項目就不寫檔）
```

---

## 🏗️ 2. Architecture & Core Concepts (架構與核心概念)

### 核心目錄與職責
*   `functions/index.js`：應用的進入點。負責初始化 Express、定義所有 API 路由 (`/login`, `/privacy`, `/api/log` 等)、處理跨域 (CORS) 以及中介軟體 (Middleware，如設定 SEO 用的 `origin`、`page`)。
*   `functions/utils.js`：核心業務邏輯的重鎮。包含向 Gryphline API 發送請求的 `fetchLogsByPool`，以及最關鍵的 `analyzeLogs`（負責計算保底、分類卡池、處理贈送抽邏輯）。
*   `functions/item-table.js`、`item-table.json`：幹員、武器的對照表，由紀錄取出 ID、由 ID 決定圖片網址（見第 4 節第 13 點）。
*   `functions/views/`：
    *   `login.ejs`：Landing Page，負責引導使用者安裝擴充功能或進行登入，包含完整的工具介紹與 SEO 內容。
    *   `index.ejs`：資料展示的儀表板 (Dashboard)。採用動態迴圈 (`categoriesArr.forEach`) 渲染各卡池狀態，並具備全域底部懸浮選單 (Footer Menu)。
    *   `privacy.ejs`：隱私權政策聲明頁面。
    *   `loading.ejs`：官方憑證登入後的等待頁。
    *   `auth_prompt.ejs`：「資料已上鎖」頁，用 Google 驗證（見下方第 5 點）。
    *   `partials/seo-head.ejs`：各頁共用的 SEO head（見第 4 節第 11 點）。
    *   `partials/google-login.ejs`：Firebase Auth 的 SDK 和 `googleIdToken()`（見下方第 5 點）。

### 核心架構決策 (Architecture Decisions)
1.  **無狀態架構與隱私優先**：伺服器端不保存憑證。抓取需要跨請求續傳（`selectRole` 必須搶在 Hosting 的 60 秒逾時前回應，慢速爬取交給 `/fetch-logs`），所以授權憑證存放在**已簽章的 httpOnly `__session` cookie**，而非資料庫或 Function 實例的記憶體 —— 這同時保證任何 instance 都能接手（真正的無狀態），且頁面 JS 讀不到。抓取完成後由 `/check-ready` 清除。
2.  **角色識別 (Role-based Indexing)**：由於 Gryphline 帳號支援跨服多角色，資料庫索引與快取機制必須使用 `data-list-bindingList-roles-[角色]-roleId`（10 位數字，例如 `4xxxxxxxxx`）作為主鍵，而非頂層的帳號 UID。
3.  **整頁的捲動條（P6-1）**：所有載入 `your.css` 的頁面（統計頁、登入頁、`loading`）在 `<head>` include `functions/views/partials/scrollbar.ejs`，從 jsDelivr 載入共用 repo [`arknights-gacha/gacha-analyze-common`](https://github.com/arknights-gacha/gacha-analyze-common) 的 `scrollbar.js`，鎖定 tag 並加上 `integrity`。它是鷹角官網捲動條的 vanilla JS 版，外觀全部用 `your.css` 已有的官方 class，共用 repo 裡不放 CSS。`html` 是 `overflow: hidden`，實際捲動的是 `body`，所以捲動條掛在整頁。統計頁的軌道從頁首 `.n9kTOc` 的下緣開始，其他頁面沒有頁首，從頂端開始。這是本站唯一從 jsDelivr 載入的東西。
    *   **升版**：共用 repo 發新 tag 之後，三站的 `partials/scrollbar.ejs` 都要改 tag 和 `integrity`，再部署（每站只有這一個地方）。`integrity` 要用 jsDelivr 實際提供的檔案計算（流程見共用 repo 的 `agent.md`）。
    *   **[CRITICAL] tag 不能移動或重打**：jsDelivr 會永久保存每個 tag 第一次抓到的內容。tag 移動之後 `integrity` 對不上，瀏覽器就不執行它，捲動條會消失。有問題一律在共用 repo 發新版。
    *   載入失敗（jsDelivr 連不上、被擋、`integrity` 不符）只是沒有捲動條。初始化那段用 `if (window.GachaScrollbar)` 判斷，頁面其他功能不受影響。
    *   原生捲軸：Chromium、Safari 的被官方 CSS 藏起來；Firefox 的刻意保留，所以 Firefox 上會同時看到兩條。
    *   **隱私權頁刻意不加**：它沒有載入 `your.css`，沒有官方樣式可用，捲動的是整個視窗，原生捲軸本來就在。新增頁面時，有載入 `your.css` 的才 include 這個片段。
4.  **登入狀態的 cookie 一律經過共用模組（P4-2）**：`__session` 的讀寫都用共用 repo [`arknights-gacha/gacha-analyze-common`](https://github.com/arknights-gacha/gacha-analyze-common) 的 `session.js`，以 npm 依賴安裝（`functions/package.json` 的 `github:arknights-gacha/gacha-analyze-common#<tag>`）。`index.js` 用 `createSession({ key: 'roleId', fromLegacy })` 設定一次，之後只呼叫 `readSession`、`getSession`、`setSession`、`clearSession`（2026-12 以前是 `index.js` 自己的 `getSession`／`setSession`，P0-9 時寫的，行為相同）。
    *   **[CRITICAL] 不要直接讀寫 `req.signedCookies.__session` 或 `res.cookie('__session', …)`**：舊 cookie 的升級和 cookie 選項（`{ signed: true, httpOnly: true }`）都集中在模組裡，繞過它就會有某一處忘了升級或漏了 `httpOnly`。簽章仍然由本站的 `cookieParser(secret)` 負責，模組不碰密鑰。
    *   `readSession` 不檢查 `roleId`：`selectRole` 那一步的 cookie 是 `{ roleId: null, pendingAuth }`，`getSession` 會回 `null`，所以那裡用 `readSession` 取權杖。
    *   舊的裸字串 cookie（只有 roleId）讀到時會升級成 `{ roleId }` 並寫回，使用者不會被登出。
    *   **升版**：共用 repo 發新 tag 之後，改 `functions/package.json` 的 tag，在有 `git` 的電腦上執行 `npm --prefix functions install "github:arknights-gacha/gacha-analyze-common#<tag>" --package-lock-only` 更新 lockfile（共用 repo 是 SHA-256 格式，解析 tag 要用 `git`），確認 `git diff functions/package-lock.json` 只變了這一筆，再 `firebase deploy --only functions`。部署時 predeploy 和 Cloud Build 都照 lockfile 安裝，不需要 `git`；GitHub 連不上時那次部署會失敗，線上繼續跑舊版，晚點重試即可。
    *   **[CRITICAL] tag 不能移動或重打**：lockfile 記的是 tag 當時的 commit，tag 移動之後兩邊就對不上。有問題一律在共用 repo 發新版。
5.  **資料上鎖（P2-3）**：上鎖要登入 Google，`endfieldUsers/{roleId}` 的 `info.Lock` 記下那個 Google 帳號的 Firebase uid，同時產生一把 32 bytes 的隨機鑰匙存進 `info.Key`。已上鎖的角色，cookie 的 `lockKey` 要等於 `info.Key`（用 `crypto.timingSafeEqual` 比對）才看得到統計頁、`/export`，也才能解鎖；`existing`、`upload` 登入會被擋下，改顯示 `auth_prompt`。
    *   拿得到鑰匙的只有三處：上鎖的人、`POST /login_locked` 通過 Google 驗證（Google 帳號等於 `info.Lock`）的人、用官方憑證登入的人（`selectRole`，已經向官方確認過角色屬於這個權杖）。官方憑證證明了角色是自己的，所以不論鎖是誰上的都能直接解開。
    *   鑰匙只能在 `selectRole` 發，不能改到 `/fetch-logs` 或 `/check-ready`：前者超過 60 秒時 Set-Cookie 送不到瀏覽器，後者不驗證權杖，而 cookie 可以偽造。它們清掉 `pending` 時要保留鑰匙（`sessionFor(roleId, session.lockKey)`），不然剛登入的人會被自己的鎖擋住。
    *   解鎖不用再登入 Google：看得到統計頁就代表有鑰匙，由伺服器檢查。不要改成「只把按鈕藏起來」：`/api/toggleLock` 誰都能直接呼叫，cookie 也能用 `index.js` 裡公開的密鑰偽造。
    *   **[CRITICAL] 不要把 `info.Lock` 放進 cookie**：同一個 Google 帳號可以鎖好幾個角色，拿到它就能偽造 cookie 看其他角色的紀錄。鑰匙也不能出現在 log、錯誤訊息或頁面上。
    *   重新上鎖會換一把鑰匙，舊 cookie 全部失效。
    *   上鎖本身不要求官方憑證：知道 UID 的人都鎖得了別人的紀錄（`existing` 只憑 UID 就能登入沒上鎖的角色），被鎖的人用官方憑證登入就能解開。
    *   **Google 登入**：`partials/google-login.ejs` 的 `googleIdToken()` 用 `signInWithPopup` 取得 idToken，由伺服器 `verifyIdToken`。要先在 Firebase Console 的 Authentication 啟用 Google 登入。**不要改用 `GoogleAuthProvider`**：它會多要名稱和頭像，Firebase Authentication 會存下來；`OAuthProvider('google.com')` 只要 email。**也不要刪除 Firebase Authentication 裡的使用者**：刪掉之後，同一個 Google 帳號再登入會拿到新的 uid，和 `info.Lock` 對不起來，那個人只剩官方憑證能解鎖。
    *   本機測試上鎖要多啟動 Auth 模擬器：`firebase emulators:start --only auth,functions,hosting`。`init.js` 的 `useEmulator=true` 會自動連過去；沒有啟動 `auth` 時連的是正式的 Google 登入。

---

## 🚦 3. Development Guidelines (開發與上手指南)

**本地啟動與測試**：
1.  **安裝依賴**：切換至 `functions/` 目錄並執行 `npm install`。
2.  **啟動 Firebase 模擬器**：執行 `firebase emulators:start --only functions,hosting` 啟動本地測試伺服器（通常運行於 `localhost:5000`）。
3.  **除錯建議**：若需測試 API 抓取邏輯，可從擴充功能攔截一組有效的 Token，利用 Postman 或本地腳本直接打 Localhost API。
4.  **部署上線**：確認無誤後，使用 `firebase deploy --only functions,hosting` 進行部署。

**代碼風格**：
*   **前端**：盡量維持 Vanilla JS，CSS 樣式可寫在樣板的 `<style>` 中，避免過早引入大型建置工具（如 Webpack/Vite）。
*   **後端**：維持無狀態 (Stateless)，確保所有的暫存與運算都不依賴特定的 Function 實例。

---

## ⚠️ 4. Trade-offs & Pitfalls (權衡取捨與已知陷阱)

在接手本專案時，請務必注意以下「雷區」與設計限制：

1.  **星級邏輯與武器池陷阱 (Critical Pitfall)**：
    *   **不要**假設武器最高只有 5 星。終末地的武器池（武庫申領）**同樣擁有 6 星項目**。
    *   在 `utils.js` 中判斷出金（重置保底）的邏輯必須統一為：`const isGold = (rarity === "6");`。
2.  **贈送抽 (Free Pulls) 的處理**：
    *   卡池中會出現「不計保底」的贈送抽，其欄位為 `item.isFree`（布林值）。
    *   **限制**：如果 `isFree === true`，該抽**絕對不可以**計入 `countAcc`（累計墊抽數）。如果抽出的 6 星是贈送抽，則不需要顯示耗費抽數（但仍須出現在「近期出金」列表中）。
3.  **獨立卡池的統計**：
    *   終末地卡池共 6 類真實分類：`特許尋訪`、`基礎尋訪`、`重構尋訪`、`輝光慶典`、`啟程尋訪`、`武庫申領`，外加一個診斷用的 `其他尋訪`。
    *   **分類與順序的唯一來源是 `utils.js` 的 `ALL_CATEGORIES`**。`index.ejs` 以 `Object.keys(stats.starcounts)` 推導按鈕列、面板與預設分類 —— **不要在樣板裡硬編碼分類清單**。
    *   **不要**嘗試把所有卡池的保底與抽數混在一起算。在 `index.ejs` 中，我們已經改為迴圈遍歷各卡池獨立渲染，請維持這個模式。
    *   **六星保底的範圍**（官方紀錄頁的規則文字，2026-12-26 核對；實作在 `utils.js` 的 `pityKeyOf`，案例在 `scripts/pity-cases.js`）：

        | 卡池 | 六星保底 | 範圍 |
        |---|---|---|
        | 特許尋訪 | 80 抽 | **所有特許尋訪共用** |
        | 重構尋訪（角色） | 80 抽 | **所有重構尋訪共用**，不分名稱 |
        | 基礎尋訪、啟程尋訪 | — | 各只有一個 `poolId` |
        | 輝光慶典 | 80 抽 | 不繼承，每個 `poolId` 獨立 |
        | 武庫申領（一般） | 第 4 次申領（40 件） | 不繼承，每個 `poolId` 獨立 |
        | 武庫申領（重構） | 第 4 次申領（40 件） | 只在當期有效，依 `poolId` 加 `poolVersion`，連同名的下一期也不繼承 |

        官方對不同的計數有不同的繼承規則，看規則時要分清楚講的是哪一個：UP 保底（角色 120 抽、武器第 8 次申領）和累計獎勵在特許、一般武庫關閉時歸零，在重構卡池則由同名的下一期繼承。網站目前不顯示這些。

4.  ⚠️ **`其他尋訪` 的真實作用範圍（別高估它）**
    *   它**必須存在於 `ALL_CATEGORIES`**，否則 `categoryOf()` 回傳的分類在 `starcounts` 裡查不到，`starcounts[category][rarity]++` 會對 `undefined` 取下標而讓整個 dashboard 爆掉。這是它最實際的功能：保證 `categoryOf` 有回傳值。
    *   它**只在真的有紀錄時才對使用者顯示**（`index.ejs` 用 `stats.unknownCategory` 過濾），因為它不是真實卡池，常駐顯示只會給每個人一個空頁籤。
    *   **什麼會進去**：角色紀錄的 `poolId` 不符任何已知前綴、`poolId` 缺失或型別異常、或連 `itemCategory` 都沒有的紀錄。實務上真正會觸發的是 **`index.js` 的 `method === 'upload'` 這條零驗證路徑**（直接存 `req.body.logs`），以及從 `gacha-backup/` 還原或他人工具導出的 JSON。
    *   **什麼永遠不會進去**：任何武器紀錄（`categoryOf` 第一行無條件回 `武庫申領`）；任何正常抓取的角色紀錄（抓取時一定被標上 5 個 enum 之一，而那 5 個都有對應分類）。
    *   🔴 **所以它不是「新卡池型態」的安全網 —— 這點務必分清**：
        *   **武器側確實免疫**：我們不帶 `pool_id` 分頁到底，新武器池自動被抓到並歸入 `武庫申領`。
        *   **角色側不免疫**：角色 API **強制要求** `pool_type`，我們只拿得到明確請求過的 enum 的紀錄。一個還不知道的新型態 → **根本沒有紀錄會進來** → 也不會落到 `其他尋訪`。
        *   角色側新卡池的真正防線是**發現新 enum 並加進 `CHAR_POOL_TYPES`**。`GET /api/record/char/pool` 回空陣列、無法列舉型態，所以改由 **`scripts/pool-type-watch.js` 監控**：GitHub Actions（`.github/workflows/pool-type-watch.yml`）每天抓官方角色紀錄頁，比對它前端 JS 裡「頁籤 → `pool_type`」對照表的 enum 和 `CHAR_POOL_TYPES`，出現我們沒有的就讓 workflow 失敗，GitHub 會寄信通知。收到通知之後怎麼做見下方第 6 點。
        *   ⚠️ **監控只負責發現，不會自動補抓** —— 「重構尋訪」當初整個漏掉的根因就在抓取層，而顯示層資料驅動只解決了「已抓到但分類未知的東西要看得見」這一半。新型態仍要人工加進 `CHAR_POOL_TYPES` 並部署，在那之前它的紀錄一筆都抓不到；官方只保留約 90 天的紀錄，所以收到通知要盡快處理。
5.  **防爬蟲與併發限制**：
    *   向官方抓取紀錄一律**循序**送出，一次只有一個請求在途。每頁之間原本的 `sleep(200)` 在 2026-12-10 決定拿掉（P6-7），`utils.js` 保留了那一行的註解；正式站每個請求約 93ms，循序送出約每秒 10.8 個，這個頻率沒有在正式站的網路環境實測過。
    *   Cloud Logging 若出現 HTTP 429／403、非 JSON 的回應（防火牆頁面）或 API code 錯誤，先恢復那一行 `sleep(200)`。官方的限流代碼是 `42900`（官方頁的前端用它顯示「請求過於頻繁」），在 log 裡是 `API code=42900`。
    *   **請勿**改成並行請求（例如用 `Promise.all` 同時抓多頁、多種語言或多個卡池）：頻率會成倍上升，也沒有實測過。
6.  **卡池型態的發現機制（可重複使用）**：
    *   API 對 `pool_type` 做應用層驗證，回應本身就是一個判定機制：<br>`code: 0` = enum 有效（**即使該帳號 0 筆也是 0**）／`code: 40000 "Invalid pool_type"` = enum 無效／`HTTP 400` = 參數型別或空值錯誤。
    *   據此探測 66 個候選名稱，**只有 5 個有效**，即 `utils.js` 的 `CHAR_POOL_TYPES`。大小寫敏感。
    *   角色側**強制要求** `pool_type`（不帶會回 400），所以無法用「省略參數」聚合全部卡池。武器側則相反，不帶 `pool_id` 分頁到底就是完整結果（已驗證 = 逐池列舉）。
    *   另有兩個端點：`GET /api/record/weapon/pool` 回傳武器卡池註冊表（`poolId` / `poolName` / `poolType` 為 `normal`｜`rerun` / `online`），我們用它標記武器側的重構池；`GET /api/record/char/pool` 存在但 `data` 為空陣列，**無法**用來列舉角色卡池。
    *   **收到 `Pool type watch` 失敗通知之後**（監控的原理見第 4 點）：
        1.  看 run 的摘要（`::error::` 那一行）：是「官方頁出現 `CHAR_POOL_TYPES` 沒有的型態」，還是監控本身失效（抓不到頁面、找不到 JS、一個 enum 都沒找到）。
        2.  **出現新的型態**：先用上面的探測法確認它有效（`code: 0`）；在遊戲裡查這種卡池的分類名稱和規則；把 `{ poolType, category }` 加進 `utils.js` 的 `CHAR_POOL_TYPES`。陣列順序就是頁面上的分類順序，`ALL_CATEGORIES` 和頁籤都由它推導，不用另外改。保底如果跨卡池共用（像特許尋訪、重構尋訪），要改 `pityKeyOf`；每抽成本不是 500 嵌晶玉的話，要加進 `index.ejs` 的 `POOL_COST`。跑過驗證腳本再部署，玩家下次獲取紀錄時就會抓到這個型態近 90 天內的紀錄。
        3.  **監控本身失效**：官方改版了。先看官方頁現在引用哪些 JS、對照表搬到哪裡，再修 `pool-type-watch.js`。修好之前等於沒有監控。
        4.  只有 `::warning::`（官方頁沒有、`CHAR_POOL_TYPES` 有）不會讓 job 失敗，也不會寄信。只要 API 還接受這個型態（探測回 `code: 0`），多請求它只會回 0 筆，不用處理；如果 API 也不接受了（`code: 40000`），`fetchVisitLogPage` 會丟錯、整個角色紀錄抓取失敗（Cloud Logging 會出現 `API code=40000`），要從 `CHAR_POOL_TYPES` 拿掉並部署。
    *   公開 repo 連續 60 天沒有任何活動時，GitHub 會自動停用排程 workflow，要到 Actions 頁面手動重新啟用。

7.  🔴 **不可違反：憑證絕不可寫入受 BigQuery extension 監聽的文件**
    *   Firebase Console 上的 `firestore-bigquery-export` extension 設定為 `COLLECTION_PATH=endfieldUsers` —— **直接監聽使用者文件**，且 `EXCLUDE_OLD_DATA=no`。
    *   寫進受監聽文件的任何欄位都是**永久的**：changelog 的 `old_data` 連被刪掉的欄位都會保留，`FieldValue.delete()` 救不回來。
    *   所以 `endfieldUsers/{roleId}` 只能放不敏感內容（`info` 與 `fetchStartedAt` / `lastFetchedAt` / `fetchFailedAt` 時間戳）。資料上鎖的 `info.Key` 是刻意的例外：它是本站自己產生的，只能打開這一份紀錄，重新上鎖就換掉，和玩家的官方憑證無關。憑證一律走 `__session` cookie（共用模組 `session.js` 的 `getSession` / `setSession`，見第 2 節「核心架構決策」第 4 點）。
    *   extension 設定由 Firebase Console 管理，**不納入本 repo**（BigQuery 匯出屬於獨立的分析工作流，`.gitignore` 已排除 `extensions/`）。設定快照在工作區的 `datastudio/firestore-bigquery-export.env`，不會自動跟隨 Console，變更後需手動 `firebase ext:export` 同步。任何 `firebase ext:*` 指令都會把 `etags` 寫回 `.firebaserc`，提交前請檢查 `git diff .firebaserc`。

8.  ⚠️ **新增的 API 欄位不可單獨作為演算法依據**
    *   舊紀錄沒有新欄位。任何依賴新欄位的判斷都**必須明確定義「欄位不存在」時的行為**。
    *   既有範例：`utils.js` 的 `logs.filter(item => !item.kind || item.kind === "draw")` —— `!item.kind` 正是為了保留沒有 `kind` 的舊紀錄；`categoryOf()` 在沒有 `poolType` 時退回 poolId 前綴；`isRerun()` 同理。
    *   已知的欄位斷代：`isFree` 在 2026-04-21 的備份裡**還沒有**（5-19 才有）；`kind` 在兩份備份裡都沒有；`poolVersion` 在一般卡池**恆為 `null`**，重構池（2026-09 起，角色和武器）是期數，目前都是第一期 `1`；官方頁把重構池顯示成「卡池名稱#`poolVersion`」。`pityKeyOf` 用它區分武器重構池的期數，沒有這個欄位時只看 `poolId`。
    *   ⚠️ **官方 API 只保留約 3 個月的紀錄**（實測最早一律是當下往前推約 3 個月），超窗歷史**不可重建**，只存在於 Firestore 與 `gacha-backup/`。所以 `mergeLogs` 的純聯集語意很重要，任何破壞性 DB 操作都是永久損失。

9.  **每抽成本**：角色池一律 500 嵌晶玉，`武庫申領` 是 198 武庫配額。重構尋訪、武器重構申領和一般卡池相同（2026-12 確認），所以 `index.ejs` 的 `POOL_COST` 只列 `武庫申領`，其餘走 500 的預設值。

10. **與 Arknights (明日方舟) 的差異**：
    *   如果您同時維護 `Firebase-global-arknightsgacha`，請注意明日方舟的官方 API 星級可能是從 0 開始索引的（即 `5` 代表 6 星），但**終末地的 API 是真實星級**（`6` 就是 6 星）。**不要**將明日方舟的 `lastCounts['5']` 邏輯直接複製到本專案中。

11. **[CRITICAL] 每個 render `login`、`privacy`、`index` 的 `res.render()` 都要傳 `page`**：
    *   `partials/seo-head.ejs` 用 `page`（`''` 統計頁／`'login'`／`'privacy'`）組出 canonical 和 `og:url`。中介軟體已設 `res.locals.page = ''` 當安全網（render 傳的值會蓋過它），漏傳不會 500，但 canonical 會指到首頁，所以新增 render 時仍要明確傳值。`loading.ejs`、`auth_prompt.ejs` 不 include partial，不用傳。
    *   對外宣告站台身分的網址一律用 `CANONICAL_ORIGIN`，不要用 `req.get('host')`：Firebase Hosting 把請求轉給 Function 之前，會把 `Host` 改寫成 Cloud Run 的網址。本機模擬器會原樣傳遞 `Host`，所以本機看不出這個問題。
    *   新增爬蟲看得到的頁面時，head 要 include `partials/seo-head`，也要加進 `/sitemap.xml`。

12. **每一頁的 `<head>` 都要有 `<link rel="icon" type="image/png" href="/favicon.png" />`，新增頁面也一樣**：
    *   沒宣告的頁面，瀏覽器會去要 `/favicon.ico`。`firebase.json` 讓 Hosting 把它 301 到 `/favicon.png`，不會叫醒 Function，但多一次轉址；有宣告就直接拿到。
    *   `public/favicon.png` 不進版控，hosting 的 `predeploy` 會檢查它存在（見 README 的部署段落）。

13. **幹員、武器的圖片與對照表**：
    *   圖片一律用 ID 查（`functions/item-table.js`）。幹員用國際服官網的頭像（對照表裡的 `avatar`）；武器、對照表還沒收錄的幹員，用 ID 組出 warfarin.wiki 的網址，所以剛推出的項目不用等更新就有圖。沒有 ID 的紀錄（別的工具匯出的檔案）退回用名稱找。
    *   **備援**：`index.ejs` 的 `<head>` 有一段同步 script 接圖片的 `error`，依序換成 warfarin.wiki、GitHub 素材庫 `555me/EndfieldAssets`，換到最後一個就停。它用 `data-id` 組網址，規則要和 `itemImage` 一致；warfarin.wiki 的路徑帶版號（現在是 `v5`），兩邊要一起改，`scripts/build-item-table.js` 也有一份。
    *   **[CRITICAL] `data-id` 只能放 `itemId()` 的回傳值**：上傳的紀錄可以帶任何內容，`itemId()` 會檢查格式，不符就回空字串。
    *   **對照表**：`node scripts/build-item-table.js`，不要手改 `item-table.json`。名稱來自 warfarin.wiki 的 JSON API（非官方、沒有文件），頭像來自官網幹員頁的 HTML 和 CSS。官網用自己的代號（`data-key`），和 `charId` 沒有換算規則，所以用繁中名稱對起來。
    *   腳本發現資料不對（ID 或名稱格式不對、上一版有的項目不見了、官網解析不到幹員或頭像…）就報錯結束、不寫檔。多半是來源改版，要先看來源現在長怎樣再修腳本，不要拿掉檢查。
