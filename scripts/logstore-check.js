#!/usr/bin/env node
/**
 * P6-3 紀錄壓縮的離線檢查：不連 Firestore，只驗證 functions/logstore.js。
 *   * 你的備份壓縮、解壓後與原始資料逐字相同
 *   * 放大到超過 1 MiB 的紀錄壓縮後塞得進一份文件
 *   * 舊格式（jsonString、records、空文件）照常讀得到
 *   * 三站的 logstore.js 內容完全相同
 *
 * 用法（工作區根目錄）：node Firebase-endfieldgacha/scripts/logstore-check.js
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '../..');
const { decodeLogs, encodeLogs } = require(path.resolve(__dirname, '../functions/logstore.js'));

const FIRESTORE_FIELD_LIMIT = 1048487;   // 錯誤訊息裡的實際上限
const SNAPSHOTS = [
    'gacha-backup/[2026]ef_visit_logs/ef_bak0519_visit_logs.json',
    'gacha-backup/[2026]visit_logs/bak0805_visit_logs.json',
];
const SITE_COPIES = [
    'Firebase-endfieldgacha/functions/logstore.js',
    'Firebase-txwy-arknightsgacha/functions/logstore.js',
    'Firebase-global-arknightsgacha/functions/logstore.js',
];

let failed = 0;
function check(name, ok, detail = '') {
    if (ok) { console.log(`  ✅ ${name}`); return; }
    failed++;
    console.log(`  ❌ ${name} ${detail}`);
}
function load(rel) {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    return Array.isArray(raw) ? raw : Object.values(raw)[0];
}

for (const rel of SNAPSHOTS) {
    const logs = load(rel);
    const s = JSON.stringify(logs);
    console.log(`\n[${path.basename(rel)}] ${logs.length} 筆，${Buffer.byteLength(s)} bytes`);
    const doc = encodeLogs(logs);
    check('只有 jsonGzip 一個欄位', JSON.stringify(Object.keys(doc)) === '["jsonGzip"]');
    check(`壓縮後 ${doc.jsonGzip.length} bytes`, doc.jsonGzip.length < Buffer.byteLength(s));
    check('還原後逐字相同', JSON.stringify(decodeLogs(doc)) === s);
    check('Uint8Array 也讀得到', JSON.stringify(decodeLogs({ jsonGzip: new Uint8Array(doc.jsonGzip) })) === s);
    check('舊格式 jsonString', JSON.stringify(decodeLogs({ jsonString: s })) === s);
    check('更舊的格式 records', JSON.stringify(decodeLogs({ records: logs })) === s);

    const big = Array.from({ length: 5 }, () => logs).flat();
    const bigRaw = Buffer.byteLength(JSON.stringify(big));
    const bigDoc = encodeLogs(big);
    check(`放大 5 倍：原始 ${bigRaw} bytes（超過上限）→ 壓縮後 ${bigDoc.jsonGzip.length} bytes（塞得下）`,
        bigRaw > FIRESTORE_FIELD_LIMIT && bigDoc.jsonGzip.length < FIRESTORE_FIELD_LIMIT);
    check('放大版本還原後逐字相同', JSON.stringify(decodeLogs(bigDoc)) === JSON.stringify(big));
}

console.log('\n[空文件]');
check('{} → []', JSON.stringify(decodeLogs({})) === '[]');

console.log('\n[三站的 logstore.js]');
const [first, ...rest] = SITE_COPIES.map(rel => fs.readFileSync(path.join(ROOT, rel)));
rest.forEach((buf, i) => check(`${SITE_COPIES[i + 1]} 與終末地相同`, buf.equals(first)));

console.log(failed === 0 ? '\n✅ 全部通過\n' : `\n❌ ${failed} 項失敗\n`);
process.exit(failed === 0 ? 0 : 1);
