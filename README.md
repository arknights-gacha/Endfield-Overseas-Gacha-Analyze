# Arknights: Endfield Gacha Analyze / 明日方舟：終末地國際服尋訪紀錄分析 (Node.js & Firebase Edition)

## Features / 功能

* **Modern Serverless Architecture**: Fully built on Node.js/Express, deployed on Firebase Functions (2nd Gen) and Firebase Hosting, providing excellent scalability and extremely low maintenance costs.
* **Modern Serverless Architecture / 現代化無伺服器架構**: 全面基於 Node.js / Express，並部署於 Firebase Functions (2nd Gen) 與 Firebase Hosting，提供極佳的擴展性與極低的維護成本。

* **Database Integration**: Uses Firebase Firestore to securely store user gacha records (gzip-compressed into a Bytes field to stay under Firestore's 1 MiB document limit), allowing dynamic merging and updating across devices.
* **Database Integration / 資料庫整合**: 使用 Firebase Firestore 安全儲存用戶的抽卡紀錄（以 gzip 壓縮後存成 Bytes 欄位，避開 Firestore 單一文件 1 MiB 的上限），不再依賴本地端檔案 I/O，能動態合併與更新跨設備的老紀錄。

* **Dynamic Frontend**: Utilizes the EJS template engine to deliver real-time frontend rendering with responsive layouts for both mobile and desktop.
* **Dynamic Frontend / 動態前端介面**: 採用 EJS 模板引擎，並提供即時運算分析前端渲染，支援手機與電腦的響應式 (Responsive) 排版。

* **Enhanced Analytics**: Advanced analysis interface supporting layered collapsing of consecutive pull histories, "pity" accumulation statistics across gacha pools, and complete token-binding integration.
* **Enhanced Analytics / 進階資料分析**: 進階的分析介面，支援連續抽出歷史的分層折疊、跨卡池（如：基礎尋訪、特許尋訪、輝光慶典、啟程尋訪、武庫申領）的「已墊」累積抽數獨立統計。

* **Security & Cost Control**: Sets the maximum server execution instances (`maxInstances`) and strict timeout policies, ensuring no extra paid quota is consumed under the Blaze billing plan.
* **Security & Cost Control / 安全與成本控制**: 設定伺服器最高執行實例 (`maxInstances`) 以及嚴格的請求時長限制保護，保障 Blaze 計費方案下不花費任何額外的付費額度。

---

## Prerequisites / 前置需求

Before setting up, please ensure your system has the following environments and tools installed:
在開始架設之前，請確保您的系統已安裝下列環境與工具：

* **Node.js** (version >= 22 / 版本 >= 22)
* **npm** (usually included with Node.js / 通常隨附於 Node.js)
* **Firebase CLI** (`npm install -g firebase-tools`)
* A Google account with Firebase enabled and Firestore database permissions activated (requires switching the project to the Blaze plan).
* 已開通 Firebase 並啟用 Firestore 資料庫權限的 Google 帳號 (須將專案切換至 Blaze 方案)。
* Google sign-in enabled in Firebase Authentication (used to lock records).
* 在 Firebase Authentication 啟用 Google 登入（資料上鎖用）。

---

## Usage / 使用方法

### 1. Downloading Copyrighted Assets / 取得版權資產

Based on copyright protection principles, the repository of this project **does not directly contain any official artwork, fonts, or original CSS**. After cloning this project for the first time, you **must first execute the copyright asset fetch script**.
The script will automatically go to the official server to fetch all necessary public static resources and synthesize patches locally.

基於版權保護原則，本專案的儲存庫中**未直接包含任何官方美術圖片、字體與原始 CSS**。當您首次複製此專案後，**必須先執行版權資產抓取腳本**。
腳本會自動前往官方伺服器抓取所有所需的公開靜態資源，並在當地合成補丁。

```bash
# Execute this script in the root directory of the project
# 在專案根目錄中執行此腳本
bash asset_download.sh
```

> **Note:** After successful execution, you will see the complete `your.css`, `assets/images`, and `assets/fonts` folders automatically generated under `public/css/`, and you can begin development or deployment.
> **注意：** 執行完成後，您會看到 `public/css/` 底下自動長出完整的 `your.css`、`assets/images` 和 `assets/fonts` 資料夾，即可開始進行開發或部署。


### 2. Updating the Operator & Weapon Table / 更新幹員與武器對照表

`functions/item-table.json` maps each operator and weapon ID to its name in 14 languages, plus the official avatar URL for operators. It is included in the repository, so a fresh clone works as is. The repository contains **no game images**: the page loads them from the official website, [warfarin.wiki](https://warfarin.wiki/) and a GitHub asset repository, switching to the next source when one fails.
Run the script below after the game adds operators or weapons. Until then, new items still get a picture, because image URLs are built from the ID.

`functions/item-table.json` 是幹員、武器 ID 對應 14 種語言名稱的對照表，幹員另有官網頭像的網址。它已經放在儲存庫裡，複製專案後可以直接使用。儲存庫**不包含任何遊戲圖片**：頁面從官網、[warfarin.wiki](https://warfarin.wiki/) 和 GitHub 上的素材庫載入，其中一個失敗時自動換下一個。
遊戲推出新幹員或武器之後，執行下面的腳本更新。更新之前新項目一樣有圖，因為圖片網址是用 ID 組出來的。

```bash
# Execute this script in the root directory of the project (Node.js only, no packages needed)
# 在專案根目錄中執行此腳本（只需要 Node.js，不用安裝套件）
node scripts/build-item-table.js
```

> **Note:** The script does nothing when there is no new item. If a source is unreachable or its data looks wrong, it exits with an error and leaves the existing file untouched.
> **注意：** 沒有新項目時不會改動檔案。來源連不上或資料不對時會報錯結束，原本的檔案保持不變。

### 3. Install Dependencies / 安裝依賴庫

Server-side code is enclosed in the `functions/` folder. Please ensure you have installed these Node modules.

伺服器端代碼被封裝在 `functions/` 資料夾下，請確保您安裝了這些 Node 模組。

```bash
cd functions
npm install
cd ..
```

### 4. Local Emulator Testing / 本地端模擬與測試

If you need to develop or preview locally, Firebase provides a very convenient emulator feature.

如果您需要開發或是進行本地預覽，Firebase 提供了非常方便的模擬器功能。

```bash
# Ensure you are in the project root directory
# 請確保您位於專案根目錄
firebase emulators:start --only functions,hosting
```

After startup, open the local URL provided by the terminal in your browser (usually `http://localhost:5000` or `http://127.0.0.1:5000`) to test all connections and rendering results at any time.

啟動完畢後，在瀏覽器打開終端機提示的本機網址 (通常為 `http://localhost:5000` 或 `http://127.0.0.1:5000`) 即可隨時測試所有連線與渲染結果。

### 5. Deployment / 雲端部署

When all tests are confirmed green, simply run a single command to push the full stack to Google Cloud for official operation.

當所有的測試都確認綠燈，只需一行指令即可把全端推上 Google Cloud 進行正式營運。

> **Note:** Before deploying, put your own site icon at `public/favicon.png`. It is not in the repository, and `asset_download.sh` does not create it. Every page links to `/favicon.png` and `/favicon.ico` redirects to it, so the hosting `predeploy` check in `firebase.json` stops the deployment when the file is missing.
> **注意：** 部署前請自行準備網站圖示，放在 `public/favicon.png`。儲存庫不包含這個檔案，`asset_download.sh` 也不會產生。每一頁都連到 `/favicon.png`，`/favicon.ico` 也會轉到它，所以檔案不存在時，`firebase.json` 的 hosting `predeploy` 檢查會擋下部署。

```bash
# Default deployment region is asia-east1 (Taiwan)
# 預設部署區域為 asia-east1 (台灣)
firebase deploy
```

To speed up later deployments, you can deploy only the parts you changed. Page templates (`functions/views/*.ejs`) are rendered by Cloud Functions, so changing them requires deploying `functions`; static files under `public/` (such as css) only need `hosting`. If you changed both, deploy both.

若您後續想加速部署流程，可以只部署有修改的部分。頁面樣板（`functions/views/*.ejs`）是由 Cloud Functions 即時產生的，修改後必須部署 `functions`；`public/` 底下的靜態檔（例如 css）只需部署 `hosting`。兩者都有修改時請一起部署。

```bash
# Changed functions/ (including views/*.ejs) / 修改了 functions/（含 views/*.ejs）
firebase deploy --only functions
# Changed only public/ (e.g. css) / 只修改了 public/（例如 css）
firebase deploy --only hosting
# Changed both / 兩者都有修改
firebase deploy --only functions,hosting
```

---

## Data Format / 資料格式

Exported files (`/export`) and the "Upload JSON" login use the same format: a JSON array with one object per pull, character and weapon banners together, newest first.
匯出檔（`/export`）和「上傳 JSON」登入使用同一種格式：一個 JSON 陣列，每一抽一個物件，角色池和武器池放在一起，新的在前。

| Field / 欄位 | Type / 型別 | Meaning / 說明 |
|---|---|---|
| `gachaTs` | string | Pull time in Unix **milliseconds**, stored as a string. **This is the authoritative time.** / 抽取時間，Unix **毫秒**，型別是字串。**時間以這個欄位為準** |
| `time` | string | `YYYY/MM/DD HH:mm:ss` in UTC, for readability only / 方便閱讀的字串，UTC |
| `seqId` | string | Record sequence number from the official API / 官方 API 的紀錄序號 |
| `itemCategory` | string | `char` or `weapon`; added by the site / `char` 或 `weapon`，由網站補上 |
| `poolId` | string | Banner ID / 卡池 ID |
| `poolName` | string | Banner name / 卡池名稱 |
| `poolType` | string | Banner type; added by the site, missing on older records / 卡池類型，由網站補上，舊紀錄沒有 |
| `poolVersion` | number or null | Run number of a rerun banner, e.g. `1` = first run; `null` on other banners / 重構卡池的期數，例如 `1` 是第一期；其他卡池是 `null` |
| `charId`, `charName` | string | Operator ID and name; on weapon records they repeat `weaponId` and `weaponName` / 幹員 ID 與名稱；武器紀錄填的是武器的 ID 與名稱 |
| `cnName` | string | Simplified Chinese name; only on older records, no longer added since 2026-12 / 簡體中文名稱；只有較早的紀錄有，2026-12 起不再加上 |
| `weaponId`, `weaponName`, `weaponType` | string | Weapon records only / 只有武器紀錄有 |
| `rarity` | number | Star rating, e.g. `6` = 6★ / 星級，例如 `6` 是 6 星 |
| `isNew` | boolean | Obtained for the first time / 是否首次獲得 |
| `isFree` | boolean | Free pull; only on records from 2026-05 onward, missing means paid / 是否為贈送的免費抽；2026-05 起的紀錄才有，沒有這個欄位視為付費抽 |

Other fields returned by the official API are kept as they are. Records are deduplicated by `itemCategory` + `poolId` + `seqId`.
官方 API 回傳的其他欄位照原樣保留。紀錄以 `itemCategory` + `poolId` + `seqId` 去除重複。

* The page shows each pull's time converted from `gachaTs` to the server time of your character's server: Asia UTC+8, Americas / Europe UTC-5 (fixed offsets, no daylight saving). The export recomputes `time` from `gachaTs` in UTC, so it differs from the page by that offset.
* 頁面上的時間由 `gachaTs` 換算成角色所在伺服器的時間：Asia 是 UTC+8，Americas / Europe 是 UTC-5（固定位移，不隨日光節約時間變動）。匯出檔的 `time` 由 `gachaTs` 重算成 UTC，所以和頁面差這個位移。

* An uploaded record keeps its `time` string in the database, but the page and the export do not read it; they always use `gachaTs`. When uploading, include `gachaTs`; a record without it is shown with its `time` string as-is.
* 上傳的紀錄，資料庫裡會保留上傳檔的 `time` 字串，但頁面和匯出都不讀它，一律以 `gachaTs` 為準。上傳時請帶 `gachaTs`；沒有 `gachaTs` 的紀錄會照原樣顯示 `time` 字串。

---

## Disclaimer & Copyright / 免責與版權聲明

1. This project is not affiliated with, endorsed by, or authorized by the game's developers or publishers (including Hypergryph, Longcheng, Ariel, Yostar, or Studio Montagne).
1. 本專案與遊戲開發商或發行商（如鷹角網路、龍成網路、艾瑞爾網路、悠星網路或蒙塔山工作室）無任何關聯，也未經其授權。

2. Use this project entirely at your own risk. The author does not guarantee that using this project won't violate any terms of service or local laws, nor does the author guarantee protection against data leaks or provide any implied warranties. The author shall not be held liable for any damages or losses resulting from the use of this project.
2. 任何使用本專案的人士，須自行承擔一切風險，專案作者不保證使用本專案不會違反任何機構的使用條款或任何地區的法律規範，專案作者不保證使用本專案不會造成任何個人資料的洩漏，專案作者不會負責任何因使用本專案而引致之損失，專案作者不會作出任何默示的擔保。

3. The original source code of this project is licensed under the MIT License. However, all in-game assets, concepts, and intellectual properties associated with "Arknights: Endfield" are strictly for personal and academic research. Any commercial use or resale utilizing the IP is strictly prohibited. Users engaging in such infringing behavior will bear full legal responsibility.
3. 本專案的原創底層程式碼採 MIT 授權開源。但專案內包含或擷取的任何「明日方舟：終末地」相關資源、介面與概念，僅供學術與個人研究，**嚴禁將本專案基於遊戲的型態進行任何商業用途或轉售**。任何侵犯版權的商業行為須由使用者自行負擔完全之法律責任。

4. All in-game images, animations, audio, original text, styles, patterns, and selected layout designs used within the project are solely for the purpose of better presenting game data. The copyrights of these assets belong to Shanghai Hypergryph Network Technology Co., Ltd., Longcheng Network Co., Ltd., Ariel Co., Limited, GRYPH FRONTIER PTE. LTD., or their affiliated companies.
4. 專案內使用的遊戲圖片、動畫、音訊、文字原文、風格、樣式與部分版面設計，僅用於更好地表現遊戲資料，其版權屬於上海鷹角網路科技有限公司、龍成網路有限公司、艾瑞爾網路股份有限公司、GRYPH FRONTIER PTE. LTD 或以上之關聯公司。
