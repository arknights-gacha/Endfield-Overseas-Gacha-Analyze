#!/usr/bin/env node
/**
 * 產生幹員、武器的對照表 functions/item-table.json：charId／weaponId → 14 種語言的名稱，幹員另有官網頭像。
 *
 * 名稱來自 warfarin.wiki 的 JSON API（有 ID），頭像來自國際服官網的幹員頁。官網用自己的代號（data-key），
 * 和 charId 沒有固定規則可以換算，所以用繁中名稱對起來。武器和沒有頭像的幹員不用另外記網址，
 * functions/item-table.js 會用 ID 組出來。
 *
 * 平常只發 2 個請求：沒有新的 ID、每一筆都齊全就直接結束。有新項目才完整重建（約 41 個請求）。
 * 任何一項檢查不過都以非零結束，而且不寫檔。
 *
 * 用法（在本 repo 根目錄）：node scripts/build-item-table.js [輸出檔] [--force]
 *   --force  沒有新項目也完整重建
 * 不需要任何權杖，只用 Node 內建的 fetch（Node 18 以上）。
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const OUT = args.find(a => !a.startsWith('--')) || path.join(__dirname, '../functions/item-table.json');

const WARFARIN_API = process.env.ITEM_TABLE_API || 'https://api.warfarin.wiki/v1';
const WARFARIN_IMG = 'https://static.warfarin.wiki/v5';
const OFFICIAL = process.env.ITEM_TABLE_OFFICIAL || 'https://endfield.gryphline.com';
const AVATAR_ORIGIN = 'https://web-static.hg-cdn.com/';
const RETRY_WAIT_MS = Number(process.env.ITEM_TABLE_RETRY_WAIT_MS || 3000);

// 官方的語言代碼 → warfarin.wiki 的語言代碼
const LOCALES = {
    'zh-tw': 'tc', 'zh-cn': 'cn', 'en-us': 'en', 'ja-jp': 'jp', 'ko-kr': 'kr', 'es-mx': 'es', 'pt-br': 'br',
    'fr-fr': 'fr', 'de-de': 'de', 'ru-ru': 'ru', 'it-it': 'it', 'id-id': 'id', 'th-th': 'th', 'vi-vn': 'vn',
};
const KINDS = ['operators', 'weapons'];
const ID_RE = { operators: /^chr_\d{4}_[a-z0-9]+$/, weapons: /^wpn_[a-z]+_\d{4}$/ };
// 管理員不會出現在抽卡紀錄裡；官網有男女兩位，名稱相同，對不起來是正常的
const isProtagonist = (id) => /^chr_\d{4}_endmin/.test(id);

let requests = 0;
const warn = (msg) => console.log(`::warning::${msg}`);

// 連不上、逾時、5xx、429 是暫時的，重試；其他狀態碼直接失敗
async function get(url, type = 'text', tries = 3) {
    for (let attempt = 1; ; attempt++) {
        let error;
        requests++;
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
            if (res.ok) return await res[type]();
            error = new Error(`HTTP ${res.status}：${url}`);
            if (res.status < 500 && res.status !== 429) throw Object.assign(error, { fatal: true });
        } catch (e) {
            if (e.fatal) throw e;
            // 內容不是 JSON：多半是網站改版或錯誤頁，重試沒有用
            if (e instanceof SyntaxError) throw new Error(`回應不是 JSON：${url}`);
            error = error || new Error(`${e.message}${e.cause && e.cause.code ? `（${e.cause.code}）` : ''}：${url}`);
        }
        if (attempt >= tries) throw error;
        await new Promise(r => setTimeout(r, RETRY_WAIT_MS * attempt));
    }
}

async function getList(locale, kind) {
    const url = `${WARFARIN_API}/${LOCALES[locale]}/${kind}`;
    const { data } = await get(url, 'json');
    if (!Array.isArray(data) || data.length === 0) throw new Error(`回應裡沒有清單：${url}`);
    for (const x of data) {
        if (!x || !ID_RE[kind].test(x.id)) throw new Error(`ID 格式不對：${kind} ${JSON.stringify(x && x.id)}`);
    }
    return data;
}

// 泰文有零寬空格、法文有不換行空格，統一掉；其他照原字串
const clean = (s) => String(s ?? '').replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ').trim();

function checkName(name, where) {
    if (!name || name.length > 60 || /[<>\u0000-\u001f\u007f]/.test(name)) {
        throw new Error(`名稱不對：${where} ${JSON.stringify(name)}`);
    }
    return name;
}

// 官網幹員頁：頁面有「data-key → 名稱」，CSS 有「data-key → 頭像」。class 名稱後面的雜湊會變，只比對前半
async function officialAvatars() {
    const html = await get(`${OFFICIAL}/zh-tw/operator`);
    const operators = [...html.matchAll(/class="OperatorItem_image.*?data-key="([^"]+)".*?class="OperatorItem_nameText.*?>([^<]*)<\/span>/gs)]
        .map(m => ({ key: m[1], name: clean(m[2]) }));
    if (operators.length === 0) throw new Error('官網幹員頁解析不到任何幹員');

    const cssUrls = [...new Set([...html.matchAll(/href="([^"]+\.css[^"]*)"/g)].map(m => new URL(m[1], OFFICIAL).href))];
    const images = new Map();
    for (const url of cssUrls) {
        for (const m of (await get(url)).matchAll(/\[data-key="?([\w-]+)"?\]\{background-image:url\(["']?([^)"']+)/g)) {
            if (!images.has(m[1])) images.set(m[1], m[2]);
        }
    }
    if (images.size === 0) throw new Error('官網的 CSS 解析不到任何頭像');
    for (const url of images.values()) {
        if (!url.startsWith(AVATAR_ORIGIN) || /[\s"'<>\\]/.test(url)) throw new Error(`頭像網址不對：${url}`);
    }
    return operators.map(o => ({ ...o, avatar: images.get(o.key) }));
}

function isComplete(table) {
    return KINDS.every(kind => Object.values(table[kind]).every(o => Object.keys(LOCALES).every(l => o.names[l])))
        && Object.entries(table.operators).every(([id, o]) => o.avatar || isProtagonist(id));
}

// 一筆一行，新增項目時 diff 只多一行
function serialize(table) {
    const lines = (items) => Object.keys(items).sort().map(id => `    ${JSON.stringify(id)}: ${JSON.stringify(items[id])}`).join(',\n');
    return `{\n${KINDS.map(kind => `  "${kind}": {\n${lines(table[kind])}\n  }`).join(',\n')}\n}\n`;
}

(async () => {
    const oldText = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : null;
    const old = oldText ? JSON.parse(oldText) : { operators: {}, weapons: {} };

    if (oldText && !FORCE) {
        let hasNew = false;
        for (const kind of KINDS) hasNew = (await getList('zh-tw', kind)).some(x => !old[kind][x.id]) || hasNew;
        if (!hasNew && isComplete(old)) {
            console.log(`沒有新的項目（${requests} 個請求）`);
            return;
        }
    }

    const table = { operators: {}, weapons: {} };
    for (const kind of KINDS) {
        for (const locale of Object.keys(LOCALES)) {
            for (const x of await getList(locale, kind)) {
                const item = table[kind][x.id] || (table[kind][x.id] = { rarity: x.rarity, names: {} });
                item.names[locale] = checkName(clean(x.name), `${x.id} ${locale}`);
            }
        }
        for (const [id, item] of Object.entries(table[kind])) {
            if (![3, 4, 5, 6].includes(item.rarity)) throw new Error(`星級不對：${id} ${JSON.stringify(item.rarity)}`);
            // 網站的紀錄都是繁中，少了繁中就沒有用；其他語言缺了先記下來，之後每次執行都會再試
            if (!item.names['zh-tw']) throw new Error(`沒有繁中名稱：${id}`);
            const missing = Object.keys(LOCALES).filter(l => !item.names[l]);
            if (missing.length) warn(`${id} ${item.names['zh-tw']} 缺語言：${missing.join(', ')}`);
        }
        const gone = Object.keys(old[kind]).filter(id => !table[kind][id]);
        if (gone.length) throw new Error(`上一版有、這次沒有：${gone.join(', ')}`);
    }

    // 頭像用繁中名稱接。同名的兩邊都不接，避免配錯人
    const idsByName = new Map();
    for (const [id, item] of Object.entries(table.operators)) {
        const name = item.names['zh-tw'];
        idsByName.set(name, [...(idsByName.get(name) || []), id]);
    }
    const official = await officialAvatars();
    const unmatched = [];
    for (const { key, name, avatar } of official) {
        const ids = idsByName.get(name) || [];
        const unique = ids.length === 1 && official.filter(o => o.name === name).length === 1;
        if (unique && !isProtagonist(ids[0]) && avatar) table.operators[ids[0]].avatar = avatar;
        else unmatched.push(`${key} ${name}`);
    }
    const lost = Object.keys(old.operators).filter(id => old.operators[id].avatar && !table.operators[id].avatar);
    if (lost.length) throw new Error(`原本有官網頭像、這次沒有：${lost.join(', ')}`);

    // 新項目在 warfarin.wiki 還沒有圖時，頁面會暫時缺圖，只提醒
    const added = KINDS.flatMap(kind => Object.keys(table[kind]).filter(id => !old[kind][id]));
    if (oldText) {
        for (const id of added) {
            const file = id.startsWith('wpn_') ? `itemicon/${id}.webp` : `charroundicon/icon_round_${id}.webp`;
            const res = await fetch(`${WARFARIN_IMG}/${file}`, { method: 'HEAD', signal: AbortSignal.timeout(20000) }).catch(() => null);
            if (!res || !res.ok) warn(`${id} 在 warfarin.wiki 還沒有圖`);
        }
    }

    const text = serialize(table);
    JSON.parse(text);
    if (text !== oldText) fs.writeFileSync(OUT, text);

    const ops = Object.values(table.operators);
    console.log(`${ops.length} 位幹員（${ops.filter(o => o.avatar).length} 位有官網頭像）、${Object.keys(table.weapons).length} 把武器，${requests} 個請求`);
    // 官網會先放還沒上線的幹員，列出來就好
    if (unmatched.length) console.log(`官網上沒有對到的：${unmatched.join('、')}`);
    if (oldText) console.log(added.length ? `新增：${added.map(id => `${id} ${(table.operators[id] || table.weapons[id]).names['zh-tw']}`).join('、')}` : '沒有新增項目');
    console.log(text === oldText ? '內容沒有改變，不寫檔' : `已寫入 ${path.relative(process.cwd(), OUT)}`);
})().catch(e => {
    console.log(`::error::${e.message}`);
    process.exit(1);
});
