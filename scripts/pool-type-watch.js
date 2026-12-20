#!/usr/bin/env node
/**
 * 角色卡池型態監控（GitHub Actions 每天跑一次，也可以在本機跑）。
 *
 * 角色紀錄 API 強制要求 pool_type，我們只抓得到 CHAR_POOL_TYPES 列出的型態；
 * 官方新增的型態一筆紀錄都不會進來，也不會落到「其他尋訪」（見 agent.md 第 4、6 點）。
 * 官方角色紀錄頁的前端 JS 裡有一張「頁籤 → pool_type」對照表，官方要顯示新的卡池型態就得改這張表。
 * 這支把表裡的 enum 和 functions/utils.js 的 CHAR_POOL_TYPES 比對，出現我們沒有的就以非零結束，
 * 讓 workflow 失敗、GitHub 寄信通知。抓不到頁面、找不到 JS、一個 enum 都沒找到也當成失敗：代表官方改版，偵測本身失效了。
 *
 * 用法（在本 repo 根目錄）：node scripts/pool-type-watch.js
 * 不需要任何權杖，只用 Node 內建的 fetch（Node 18 以上）。
 */
const fs = require('fs');
const path = require('path');

const PAGE_URL = process.env.POOL_WATCH_PAGE_URL || 'https://ef-webview.gryphline.com/page/gacha_char';
const UTILS_PATH = path.join(__dirname, '../functions/utils.js');
const ENUM_RE = /E_CharacterGachaPoolType_\w+/g;

async function get(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}：${url}`);
    return res.text();
}

// 只讀 CHAR_POOL_TYPES 那一段的文字，不 require utils.js：它依賴 axios，CI 上不想為此裝套件
function knownTypes() {
    const block = fs.readFileSync(UTILS_PATH, 'utf8').match(/const CHAR_POOL_TYPES = \[([\s\S]*?)\];/);
    if (!block) throw new Error('functions/utils.js 裡找不到 CHAR_POOL_TYPES');
    return new Set(block[1].match(ENUM_RE) || []);
}

(async () => {
    const known = knownTypes();
    if (known.size === 0) throw new Error('CHAR_POOL_TYPES 裡沒有任何型態');

    // 官方 JS 的檔名帶雜湊、每次改版都會變，所以每次都從頁面解析
    const html = await get(PAGE_URL);
    const scripts = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map(m => new URL(m[1], PAGE_URL).href);
    if (scripts.length === 0) throw new Error(`官方頁裡找不到任何 <script src>：${PAGE_URL}`);

    const official = new Set();
    for (const url of scripts) for (const e of (await get(url)).match(ENUM_RE) || []) official.add(e);
    if (official.size === 0) throw new Error(`官方的 ${scripts.length} 個 JS 裡找不到任何 pool_type`);

    const added = [...official].filter(e => !known.has(e)).sort();
    const gone = [...known].filter(e => !official.has(e)).sort();
    console.log(`官方頁：${[...official].sort().join(', ')}`);
    console.log(`CHAR_POOL_TYPES：${[...known].sort().join(', ')}`);
    // 官方頁拿掉的型態只要 API 還接受就不影響抓取（多請求一種沒有紀錄的型態只回 0 筆），所以只提醒；
    // API 也不接受時會回非 0 的 code，fetchVisitLogPage 丟錯、整個抓取失敗（見 agent.md 第 6 點）
    if (gone.length) console.log(`::warning::官方頁沒有、CHAR_POOL_TYPES 有：${gone.join(', ')}`);
    if (added.length) {
        console.log(`::error::官方頁出現 CHAR_POOL_TYPES 沒有的型態：${added.join(', ')}`);
        process.exit(1);
    }
    console.log('沒有新的型態');
})().catch(e => {
    console.log(`::error::${e.message}`);
    process.exit(1);
});
