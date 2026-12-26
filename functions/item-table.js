// 幹員、武器的對照表：charId／weaponId → 各語言名稱、官網頭像。
// item-table.json 由 scripts/build-item-table.js 產生，不要手改。
const table = require('./item-table.json');

const ID_RE = /^(?:chr_\d{4}_[a-z0-9]+|wpn_[a-z]+_\d{4})$/;
const WARFARIN = 'https://static.warfarin.wiki/v5';

// 沒有 ID 的紀錄（例如別的工具匯出的檔案）用名稱找。cnName 只有較早的紀錄有（2026-12 起不再存）
const idByName = new Map();
for (const items of [table.operators, table.weapons]) {
    for (const [id, item] of Object.entries(items)) {
        for (const locale of ['zh-tw', 'zh-cn']) if (item.names[locale]) idByName.set(item.names[locale], id);
    }
}

// 紀錄 → ID。上傳的紀錄可以帶任何內容，所以一定要檢查格式：回傳值會放進網址和 data-id，
// 只會是符合 ID_RE 的字串或空字串
function itemId(item) {
    const id = item.itemCategory === 'weapon' ? item.weaponId : item.charId;
    if (typeof id === 'string' && ID_RE.test(id)) return id;
    return idByName.get(item.cnName) || idByName.get(item.charName) || '';
}

// ID → 圖片網址。幹員用官網頭像；武器、表裡還沒有的幹員（剛推出）用 warfarin.wiki 以 ID 命名的圖，不用等對照表更新。
// 載入失敗時由 index.ejs <head> 的 script 換成備援，兩邊的網址規則要一致
function itemImage(id) {
    if (!id) return '';
    if (id.startsWith('wpn_')) return `${WARFARIN}/itemicon/${id}.webp`;
    const known = table.operators[id];
    return (known && known.avatar) || `${WARFARIN}/charroundicon/icon_round_${id}.webp`;
}

module.exports = { itemId, itemImage };
