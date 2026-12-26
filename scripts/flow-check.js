#!/usr/bin/env node
/**
 * P0-9 登入／抓取流程的端到端檢查。
 *
 * 用 mock 的 Firestore 與 mock 的 Gryphline API 跑完整條流程，驗證：
 *   * 權杖從不進 Firestore（稽核每一次寫入的 payload）
 *   * 權杖不出現在 login 頁的 HTML 裡
 *   * 舊的裸字串 __session cookie 會自動升級而非登出
 *   * 互斥檔得住重新整理造成的重複抓取
 *   * uid consistency check 擋得住不屬於該權杖的 roleId
 *   * 重構尋訪（角色與武器兩側）都被抓取並正確標記 poolType
 *   * selectRole 先向官方確認角色屬於這個權杖，寫進 Firestore 的是官方的值，不是表單的（2026-12-24）
 *   * 抓取失敗時 /check-ready 回報失敗，不會把舊資料當成完成；已經抓完的登入不會重抓（2026-12-24）
 *   * 每一頁紀錄只向官方抓一次、只用 zh-tw；新紀錄沒有 cnName；統計頁的圖用 ID 查（2026-12-26）
 *   * 資料上鎖：只憑 UID、偽造的 cookie 都看不到也改不了已上鎖的紀錄；上鎖的 Google 帳號和官方憑證拿得到鑰匙
 *
 * 前置：需要 functions/ 的相依套件
 *   npm --prefix Firebase-endfieldgacha/functions install
 * （firebase.json 的 postdeploy hook 會在部署後清掉 node_modules，所以本機要自己裝）
 *
 * 用法（工作區根目錄）：node Firebase-endfieldgacha/scripts/flow-check.js
 */
const Module = require('module'), path = require('path'), http = require('http');
const EF = path.resolve(__dirname, '..');

// 收集 log，最後稽核有沒有印出鑰匙、權杖
const LOGS = [];
for (const k of ['log', 'warn', 'error']) {
    const print = console[k];
    console[k] = (...a) => { LOGS.push(a.map(x => (x && x.stack) || (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ')); print(...a); };
}

// ---------- mock Firestore ----------
const STORE = {};                       // docPath -> data
const WRITES = [];                      // 所有寫入的 payload，用來稽核權杖
const FV_DELETE = { __delete: true };
function deepMerge(dst, src) {
    for (const [k, v] of Object.entries(src)) {
        if (v === FV_DELETE) { delete dst[k]; continue; }
        if (v && typeof v === 'object' && !Array.isArray(v)) { dst[k] = deepMerge(dst[k] || {}, v); }
        else dst[k] = v;
    }
    return dst;
}
function docRef(p) {
    return {
        get: async () => ({ exists: !!STORE[p], data: () => STORE[p] }),
        set: async (d, o) => { WRITES.push({ path: p, data: d }); STORE[p] = (o && o.merge) ? deepMerge(STORE[p] || {}, d) : JSON.parse(JSON.stringify(d)); },
        // 欄位名稱可以是 'info.Lock' 這種路徑，只改那一個欄位
        update: async (d) => {
            if (!STORE[p]) throw new Error('NOT_FOUND');
            WRITES.push({ path: p, data: d });
            for (const [k, v] of Object.entries(d)) deepMerge(STORE[p], k.split('.').reduceRight((x, key) => ({ [key]: x }), v));
        },
        collection: (c) => ({ doc: (id) => docRef(`${p}/${c}/${id}`) }),
    };
}
// transaction 一次只跑一個，寫入在函式跑完之後才生效
let txQueue = Promise.resolve();
function runTransaction(fn) {
    const run = async () => {
        const ops = [];
        const result = await fn({ get: (ref) => ref.get(), update: (ref, d) => { ops.push(() => ref.update(d)); } });
        for (const op of ops) await op();
        return result;
    };
    const p = txQueue.then(run);
    txQueue = p.catch(() => {});
    return p;
}
const adminMock = {
    initializeApp: () => {},
    firestore: () => ({ collection: (c) => ({ doc: (id) => docRef(`${c}/${id}`) }), runTransaction }),
    // 假的 idToken 寫成 'google:<Firebase uid>'
    auth: () => ({ verifyIdToken: async (t) => {
        if (!String(t).startsWith('google:')) throw new Error('mock: invalid ID token');
        return { uid: t.slice('google:'.length) };
    } }),
};
adminMock.firestore.FieldValue = { delete: () => FV_DELETE };

// ---------- mock Gryphline ----------
const OAUTH = 'OAUTH_' + 'x'.repeat(234);     // 實測 240 字元
const recordLangs = [];
let bindingCalls = 0, recordCalls = 0, failRecords = false, failBinding = false;
const axiosMock = {
    post: async (url) => {
        if (url.includes('oauth2/v2/grant')) return { data: { status: 0, data: { token: OAUTH } } };
        if (url.includes('u8_token_by_uid')) return { data: { status: 0, data: { token: 'U8_' + 'y'.repeat(177) } } };
        throw new Error('unexpected post ' + url);
    },
    get: async (url, cfg) => {
        if (url.includes('binding_list')) {
            bindingCalls++;
            if (failBinding) return { data: { status: 1, msg: 'mock token expired' } };
            return { data: { status: 0, data: { list: [{ appCode: 'endfield', bindingList: [
                { uid: '100000001', roles: [{ roleId: '4000000000', serverId: 2, serverName: 'Asia', nickName: 'tester', level: 60 }] }
            ] }] } } };
        }
        if (url.includes('/weapon/pool')) return { data: { code: 0, data: [
            { poolId: 'rerun_wpn_yvonne', poolName: '點繪申領', poolType: 'rerun', online: false },
            { poolId: 'weponbox_1_5_1', poolName: '幽寒申領', poolType: 'normal', online: true } ] } };
        if (url.includes('/api/record/')) {
            recordCalls++;
            recordLangs.push(cfg.params.lang);
            if (failRecords) throw new Error('mock record failure');
            const pt = cfg.params.pool_type;
            if (cfg.params.seq_id) return { data: { code: 0, data: { list: [], hasMore: false } } };
            const mk = (o) => Object.assign({ seqId: String(recordCalls * 10), gachaTs: '1760000000000',
                rarity: 3, isFree: false, charId: 'c1', charName: '佩麗卡', weaponId: 'w1', weaponName: 'ww', kind: 'draw' }, o);
            if (pt === 'E_CharacterGachaPoolType_Rerun') return { data: { code: 0, data: { list: [mk({ poolId: 'rerun_chr_yvonne', poolName: '點繪尋訪' })], hasMore: false } } };
            if (pt === 'E_CharacterGachaPoolType_Special') return { data: { code: 0, data: { list: [mk({ poolId: 'special_1_6_1', poolName: '萬物更新' })], hasMore: false } } };
            if (!pt) return { data: { code: 0, data: { list: [mk({ poolId: 'rerun_wpn_yvonne', poolName: '點繪申領' })], hasMore: false } } };
            return { data: { code: 0, data: { list: [], hasMore: false } } };
        }
        throw new Error('unexpected get ' + url);
    },
};

const DEPS = path.join(EF, 'functions/node_modules');
const origLoad = Module._load;
Module._load = function (r, parent, isMain) {
    if (r === 'axios') return axiosMock;
    if (r === 'firebase-admin') return adminMock;
    if (r === 'firebase-admin/firestore') return { FieldValue: adminMock.firestore.FieldValue };
    if (r === 'firebase-functions/v2/https') return { onRequest: (opts, app) => ({ opts, app }) };
    if (['express', 'cookie-parser', 'ejs', 'express-rate-limit'].includes(r)) return origLoad.call(this, path.join(DEPS, r), parent, isMain);
    return origLoad.call(this, r, parent, isMain);
};

const mod = require(path.join(EF, 'functions/index.js'));
const { decodeLogs } = require(path.join(EF, 'functions/logstore.js'));
const app = mod.app.app;
console.log('timeoutSeconds =', mod.app.opts.timeoutSeconds);

// ---------- 迷你 HTTP client ----------
const server = http.createServer(app);
let cookie = '';
function req(method, p, body, json = false) {
    return new Promise((resolve) => {
        const data = !body ? null : json ? JSON.stringify(body) : new URLSearchParams(body).toString();
        const r = http.request({ port: server.address().port, method, path: p, headers: Object.assign(
            cookie ? { Cookie: cookie } : {},
            data ? { 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}) },
        (res) => {
            let b = ''; res.on('data', c => b += c);
            res.on('end', () => {
                const sc = res.headers['set-cookie'];
                if (sc) cookie = sc.map(x => x.split(';')[0]).join('; ');
                resolve({ status: res.statusCode, body: b, loc: res.headers.location });
            });
        });
        if (data) r.write(data); r.end();
    });
}

let fails = 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));   // 讓前後兩步的 Date.now() 不會落在同一毫秒
const ck =(n, cond, extra='') => { console.log(`  ${cond ? '✅' : '❌'} ${n}${cond ? '' : ' ' + extra}`); if (!cond) fails++; };

(async () => {
    await new Promise(r => server.listen(0, r));

    console.log('\n[A] 舊的裸字串 cookie 應自動升級，不被登出');
    STORE['endfieldUsers/4000000000'] = { info: { roleId: '4000000000', nickName: 'old' } };
    const signed = require(path.join(DEPS, 'cookie-signature'));
    cookie = '__session=' + encodeURIComponent('s:' + signed.sign('4000000000', 'firebase-arknights-secret'));
    const r0 = await req('GET', '/');
    ck('舊 cookie 仍可讀取資料（非 302 導向 login）', r0.status === 200, `status=${r0.status} loc=${r0.loc}`);
    ck('cookie 已升級為 j: 物件格式', decodeURIComponent(cookie).includes('j:{"roleId"'), cookie.slice(0, 60));

    console.log('\n[B] accountToken：權杖進 cookie，不進 HTML');
    cookie = '';
    const r1 = await req('POST', '/login', { method: 'accountToken', accountToken: 'ACCT_TOKEN' });
    ck('回應 200', r1.status === 200);
    ck('HTML 不含 oauthToken 字串', !r1.body.includes(OAUTH), '洩漏到 HTML！');
    ck('cookie 內含 pendingAuth', decodeURIComponent(cookie).includes('pendingAuth'));

    console.log('\n[C] selectRole：Firestore 不得有權杖');
    const r2 = await req('POST', '/login', { method: 'selectRole', uid: '100000001', roleId: '4000000000', serverId: '2', serverName: 'Asia', nickName: 'tester' });
    ck('導向 /loading', r2.loc === '/loading', r2.loc);
    ck('Firestore 無 pendingFetch', !STORE['endfieldUsers/4000000000'].pendingFetch);
    // selectRole 刻意不寫 fetchStartedAt —— 否則第一次 /fetch-logs 會被互斥誤判為進行中
    ck('selectRole 不寫 fetchStartedAt（否則首抓會被互斥擋死）', !STORE['endfieldUsers/4000000000'].info.fetchStartedAt);
    ck('cookie 內含 pending', decodeURIComponent(cookie).includes('"pending"'));

    console.log('\n[D] /fetch-logs：從 cookie 取權杖、uid check、寫入紀錄');
    const bc = bindingCalls, rcD = recordCalls;
    const r3 = await req('POST', '/fetch-logs');
    ck('回應 200', r3.status === 200, r3.body);
    ck('做了 uid consistency check（多呼叫一次 binding_list）', bindingCalls === bc + 1, `${bc}->${bindingCalls}`);
    const stored = decodeLogs(STORE['endfieldUsers/4000000000/data/logs']);
    ck('抓到紀錄', stored.length === 3, `len=${stored.length}`);
    ck('角色 Rerun 已被抓取並標記 poolType', stored.some(x => x.poolType === 'E_CharacterGachaPoolType_Rerun'));
    ck('武器 rerun 已由註冊表標記 poolType=rerun', stored.some(x => x.poolId === 'rerun_wpn_yvonne' && x.poolType === 'rerun'));
    // 5 種角色卡池型態加武器，各一頁
    ck('每一頁只打一次官方 API', recordCalls - rcD === 6, `${recordCalls - rcD} 次`);
    ck('只用 zh-tw 抓', recordLangs.every(l => l === 'zh-tw'), [...new Set(recordLangs)].join(','));
    ck('新紀錄沒有 cnName', stored.every(x => !('cnName' in x)));
    ck('info.lastFetchedAt 已寫入', !!STORE['endfieldUsers/4000000000'].info.lastFetchedAt);
    ck('cookie 已清掉 pending', !decodeURIComponent(cookie).includes('"pending"'), cookie.slice(0,80));

    console.log('\n[E] /check-ready 應回 ready');
    const r4 = await req('GET', '/check-ready');
    ck('ready=true', JSON.parse(r4.body).ready === true, r4.body);

    console.log('\n[F] 互斥：進行中時再打 /fetch-logs 不得重跑');
    STORE['endfieldUsers/4000000000'].info.fetchStartedAt = Date.now();
    STORE['endfieldUsers/4000000000'].info.lastFetchedAt = 0;
    // 重跑完整登入以讓 cookie 重新帶上 pending（模擬使用者重新整理 /loading）
    await req('POST', '/login', { method: 'accountToken', accountToken: 'ACCT_TOKEN' });
    await req('POST', '/login', { method: 'selectRole', uid: '100000001', roleId: '4000000000', serverId: '2', serverName: 'Asia', nickName: 'tester' });
    const before = recordCalls;
    // 手動模擬「另一個請求已經開始抓了」
    STORE['endfieldUsers/4000000000'].info.fetchStartedAt = Date.now();
    STORE['endfieldUsers/4000000000'].info.lastFetchedAt = 0;
    const r5 = await req('POST', '/fetch-logs');
    ck('回應 inProgress', JSON.parse(r5.body).inProgress === true, r5.body);
    ck('沒有發出新的 record 請求', recordCalls === before, `${before}->${recordCalls}`);

    console.log('\n[G] uid consistency check 擋下不屬於該權杖的 roleId');
    STORE['endfieldUsers/9999999999'] = { info: { roleId: '9999999999' } };
    STORE['endfieldUsers/4000000000'].info.fetchStartedAt = 0;
    const victimSess = 'j:' + JSON.stringify({ roleId: '9999999999', pending: { uid: '100000001', serverId: '2', oauthToken: OAUTH } });
    cookie = '__session=' + encodeURIComponent('s:' + signed.sign(victimSess, 'firebase-arknights-secret'));
    const r6 = await req('POST', '/fetch-logs');
    ck('回應 403', r6.status === 403, `${r6.status} ${r6.body}`);
    ck('未寫入受害者的 logs', !STORE['endfieldUsers/9999999999/data/logs']);

    const relogin = async (form = {}) => {
        cookie = '';
        await sleep(5);
        await req('POST', '/login', { method: 'accountToken', accountToken: 'ACCT_TOKEN' });
        await req('POST', '/login', { method: 'selectRole', uid: '100000001', roleId: '4000000000', serverId: '2', serverName: 'Asia', nickName: 'tester', ...form });
        await sleep(5);
    };

    console.log('\n[I] 抓取失敗：/check-ready 要回報失敗，不能把舊資料當成完成');
    await relogin();
    await req('POST', '/fetch-logs');                       // 先成功一次：以前抓成功過的帳號（lastFetchedAt > 0）才會被誤報
    await relogin();
    failRecords = true;
    const r7 = await req('POST', '/fetch-logs');            // 正式環境超過 60 秒時，瀏覽器早已拿到 504、在輪詢 /check-ready
    failRecords = false;
    ck('抓取失敗回 500', r7.status === 500, `${r7.status} ${r7.body}`);
    const info7 = STORE['endfieldUsers/4000000000'].info;
    ck('寫下 fetchFailedAt，fetchStartedAt 沒有被寫回 0', info7.fetchStartedAt > 0 && info7.fetchFailedAt >= info7.fetchStartedAt, JSON.stringify(info7));
    const r8 = JSON.parse((await req('GET', '/check-ready')).body);
    ck('/check-ready 回 failed，不是 ready', r8.failed === true && r8.ready === false, JSON.stringify(r8));
    ck('cookie 仍有 pending（「重新嘗試」可以直接再抓）', decodeURIComponent(cookie).includes('"pending"'));
    await sleep(5);
    const rcI = recordCalls;
    const r9 = await req('POST', '/fetch-logs');
    ck('失敗後立刻重試：互斥放行並重新抓取', r9.status === 200 && !JSON.parse(r9.body).inProgress && recordCalls > rcI, r9.body);

    console.log('\n[J] 抓完之後才重新打開等待頁：直接完成，不再重抓');
    await relogin();
    const withPending = cookie;
    await req('POST', '/fetch-logs');                       // 慢路徑：清掉 pending 的 Set-Cookie 被 Hosting 換成 504，送不到瀏覽器
    cookie = withPending;
    const rcJ = recordCalls;
    const r10 = await req('POST', '/fetch-logs');
    ck('回「已經完成」', r10.status === 200 && JSON.parse(r10.body).message === 'already done', r10.body);
    ck('沒有發出新的 record 請求', recordCalls === rcJ, `${rcJ}->${recordCalls}`);
    ck('cookie 已清掉 pending', !decodeURIComponent(cookie).includes('"pending"'));

    console.log('\n[K] /check-ready 不把上一次登入的完成當成這一次');
    await relogin();
    const r11 = JSON.parse((await req('GET', '/check-ready')).body);
    ck('這次還沒開始抓：不是 ready、也不是 failed', r11.ready === false && !r11.failed, JSON.stringify(r11));

    console.log('\n[L] 2026-12-24 以前發的 pending（沒有 since）：照舊重新抓取');
    const oldPending = 'j:' + JSON.stringify({ roleId: '4000000000', pending: { uid: '100000001', serverId: '2', oauthToken: OAUTH } });
    cookie = '__session=' + encodeURIComponent('s:' + signed.sign(oldPending, 'firebase-arknights-secret'));
    const rcL = recordCalls;
    const r12 = await req('POST', '/fetch-logs');
    ck('回應 200 並重新抓取', r12.status === 200 && recordCalls > rcL, r12.body);
    const r13 = JSON.parse((await req('GET', '/check-ready')).body);
    ck('/check-ready 回 ready', r13.ready === true, JSON.stringify(r13));

    console.log('\n[M] selectRole 送別人的 roleId：退回登入頁，什麼都不寫');
    const victim = 'endfieldUsers/9999999999';
    STORE[victim] = { info: { roleId: '9999999999', nickName: 'victim' } };
    const wM = WRITES.length, bM = bindingCalls;
    await relogin({ roleId: '9999999999', nickName: 'hacked' });
    ck('向官方查了一次角色清單（列出角色那一步之外）', bindingCalls === bM + 2, `${bM}->${bindingCalls}`);
    ck('沒有任何寫入，對方的暱稱沒有被改', WRITES.length === wM && STORE[victim].info.nickName === 'victim', JSON.stringify(STORE[victim]));
    ck('cookie 沒有登入成對方', !decodeURIComponent(cookie).includes('9999999999'));
    const r14 = await req('POST', '/login', { method: 'selectRole', roleId: '9999999999' });
    ck('登入頁說明原因', r14.status === 200 && r14.body.includes('這個角色不屬於此 Token 的帳號'), `${r14.status} ${r14.loc}`);
    const r15 = await req('GET', '/');
    ck('打不開對方的統計頁', r15.status === 302 && r15.loc === '/login', `${r15.status} ${r15.loc}`);

    console.log('\n[N] 表單的其他欄位被改過：寫進 Firestore 的仍是官方的值');
    await relogin({ uid: '1', serverId: '3', serverName: 'fake', nickName: 'hacked' });
    const own = WRITES[WRITES.length - 1].data.info;
    ck('暱稱、伺服器、uid 都是官方的，serverId 維持字串', own.nickName === 'tester' && own.serverName === 'Asia' && own.serverId === '2' && own.uid !== '1', JSON.stringify(own));
    ck('cookie 的 pending 也是官方的', /"serverId":"2"/.test(decodeURIComponent(cookie)) && !decodeURIComponent(cookie).includes('"uid":"1"'));

    console.log('\n[O] 向官方查詢失敗（例如權杖過期）：退回登入頁，什麼都不寫');
    cookie = '';
    await req('POST', '/login', { method: 'accountToken', accountToken: 'ACCT_TOKEN' });
    const wO = WRITES.length;
    failBinding = true;
    const r16 = await req('POST', '/login', { method: 'selectRole', roleId: own.roleId });
    failBinding = false;
    ck('登入頁說明原因，沒有英文錯誤', r16.status === 200 && r16.body.includes('無法向官方確認角色') && !r16.body.includes('Binding list failed'), `${r16.status} ${r16.loc}`);
    ck('沒有任何寫入', WRITES.length === wO);

    // ---------- 資料上鎖 ----------
    const ROLE = '4000000000', DOC = `endfieldUsers/${ROLE}`, LOGS_DOC = `${DOC}/data/logs`;
    const lockInfo = () => STORE[DOC].info;
    const postJson = async (p, body) => { const r = await req('POST', p, body, true); return { status: r.status, ...JSON.parse(r.body) }; };
    const forge = (sess) => { cookie = '__session=' + encodeURIComponent('s:' + signed.sign('j:' + JSON.stringify(sess), 'firebase-arknights-secret')); };
    const sessionOf = () => { const m = /j:(\{.*\})/.exec(decodeURIComponent(cookie)); return m ? JSON.parse(m[1]) : null; };
    const locked = (r) => r.status === 200 && r.body.includes('資料已上鎖') && !r.body.includes('的尋訪紀錄</div>');
    const byId = async () => { cookie = ''; return req('POST', '/login', { method: 'existing', uid: ROLE }); };
    const pages = [];                                       // 已上鎖時看得到的頁面，最後稽核有沒有鑰匙

    console.log('\n[P] 上鎖：要登入 Google');
    const p1 = await byId();
    ck('沒上鎖：只憑 UID 就能登入（和以前一樣）', p1.status === 302 && p1.loc === '/', `${p1.status} ${p1.loc}`);
    ck('統計頁的選單是「資料上鎖」', /資料上鎖\s*<\/a>/.test((await req('GET', '/')).body));
    const p2 = await postJson('/api/toggleLock', { action: 'lock', idToken: 'bad' });
    ck('idToken 無效：不上鎖', !p2.success && !lockInfo().Lock, JSON.stringify(p2));
    const both = await Promise.all([1, 2].map(() => postJson('/api/toggleLock', { action: 'lock', idToken: 'google:G1' })));
    ck('同時送兩次：只有一個成功，另一個回「已經上鎖」', both.filter(r => r.success).length === 1 && both.some(r => r.status === 400), JSON.stringify(both));
    ck('info 有 Lock（Google 帳號）和 Key（鑰匙）', lockInfo().Lock === 'G1' && Buffer.from(lockInfo().Key, 'base64url').length === 32);
    forge({ roleId: ROLE, lockKey: lockInfo().Key });       // 兩個回應的順序不一定，用成功的那一個拿到的 cookie
    const p3 = await req('GET', '/');
    pages.push(p3.body);
    ck('有鑰匙：看得到統計頁，選單變成「資料解鎖」', p3.status === 200 && /資料解鎖\s*<\/a>/.test(p3.body));
    ck('有鑰匙：可以匯出', (await req('GET', '/export')).status === 200);

    console.log('\n[Q] 已上鎖：只憑 UID 或偽造 cookie 都看不到、改不了');
    const q1 = await byId();
    pages.push(q1.body);
    ck('方法二（UID）：顯示「資料已上鎖」，沒有登入', locked(q1) && !sessionOf(), `${q1.status} ${cookie}`);
    const recordsBefore = JSON.stringify(decodeLogs(STORE[LOGS_DOC])), wQ = WRITES.length;
    cookie = '';
    const q2 = await req('POST', '/login', { method: 'upload', uid: ROLE, logs: [{ poolId: 'standard', charId: 'x</script>' }] }, true);
    ck('方法三（上傳）：顯示「資料已上鎖」，沒有寫入', locked(q2) && !sessionOf() && WRITES.length === wQ, `${q2.status}`);
    ck('上傳的紀錄放進頁面時有跳脫', q2.body.includes('x\\u003c/script>') && !q2.body.includes('x</script>'));
    for (const [name, sess] of [['沒有鑰匙', {}], ['錯的鑰匙', { lockKey: 'x'.repeat(43) }], ['拿 info.Lock 當鑰匙', { lockKey: 'G1' }], ['鑰匙不是字串', { lockKey: { length: 43 } }], ['以前的 authUid', { authUid: 'G1' }]]) {
        forge({ roleId: ROLE, ...sess });
        const page = await req('GET', '/'), file = await req('GET', '/export'), un = await postJson('/api/toggleLock', { action: 'unlock' });
        pages.push(page.body, file.body);
        ck(`偽造的 cookie（${name}）：統計頁、匯出、解鎖都擋下`, locked(page) && file.status === 401 && un.status === 403 && lockInfo().Lock === 'G1', `${page.status} ${file.status} ${JSON.stringify(un)}`);
    }

    console.log('\n[R] /login_locked：上鎖的 Google 帳號才拿得到鑰匙');
    cookie = '';
    ck('別的 Google 帳號：403', (await postJson('/login_locked', { idToken: 'google:G2', uid: ROLE, method: 'existing' })).status === 403 && !sessionOf());
    ck('idToken 無效：401', (await postJson('/login_locked', { idToken: 'bad', uid: ROLE, method: 'existing' })).status === 401 && !sessionOf());
    ck('ID 不存在：404', (await postJson('/login_locked', { idToken: 'google:G1', uid: '4999999999', method: 'existing' })).status === 404 && !sessionOf());
    ck('被擋下時紀錄都沒有變', JSON.stringify(decodeLogs(STORE[LOGS_DOC])) === recordsBefore);
    ck('上鎖的 Google 帳號：拿到鑰匙', (await postJson('/login_locked', { idToken: 'google:G1', uid: ROLE, method: 'existing' })).success && sessionOf().lockKey === lockInfo().Key);
    ck('cookie 裡沒有 info.Lock', !decodeURIComponent(cookie).includes('G1'));
    const up = [{ itemCategory: 'char', poolId: 'standard', seqId: '1', gachaTs: '1760000000000', rarity: 6, charId: 'c1', charName: 'uploaded' }];
    await postJson('/login_locked', { idToken: 'google:G1', uid: ROLE, method: 'upload', logs: up });
    ck('上傳時通過驗證：寫入上傳的紀錄，鎖還在', decodeLogs(STORE[LOGS_DOC])[0].charName === 'uploaded' && lockInfo().Lock === 'G1');

    console.log('\n[S] 官方憑證登入不受鎖限制，可以直接解鎖');
    await relogin();
    ck('selectRole 就拿到鑰匙', sessionOf().lockKey === lockInfo().Key && !!sessionOf().pending);
    const slow = cookie;
    await req('POST', '/fetch-logs');
    ck('快路徑：抓完清掉權杖，鑰匙還在', sessionOf().lockKey === lockInfo().Key && !sessionOf().pending);
    cookie = slow;                                          // 慢路徑：/fetch-logs 的 Set-Cookie 送不到瀏覽器
    const s1 = JSON.parse((await req('GET', '/check-ready')).body);
    ck('慢路徑：/check-ready 清掉權杖，鑰匙還在', s1.ready === true && sessionOf().lockKey === lockInfo().Key && !sessionOf().pending);
    ck('抓取沒有動到鎖', lockInfo().Lock === 'G1' && !!lockInfo().Key);
    const oldKey = cookie;
    ck('不用登入 Google 就能解鎖，Lock 和 Key 一起刪掉', (await postJson('/api/toggleLock', { action: 'unlock' })).success && !('Lock' in lockInfo()) && !('Key' in lockInfo()));
    ck('解鎖後 cookie 沒有鑰匙；再按一次也算成功', !('lockKey' in sessionOf()) && (await postJson('/api/toggleLock', { action: 'unlock' })).success);
    ck('不明的操作：400', (await postJson('/api/toggleLock', { action: 'x' })).status === 400);
    await postJson('/api/toggleLock', { action: 'lock', idToken: 'google:G2' });
    const relocked = sessionOf().lockKey;
    cookie = oldKey;
    ck('重新上鎖會換鑰匙，舊的 cookie 失效', relocked === lockInfo().Key && locked(await req('GET', '/')));
    cookie = '';
    ck('沒有登入：401', (await postJson('/api/toggleLock', { action: 'unlock' })).status === 401 && lockInfo().Lock === 'G2');

    console.log('\n[T] 別人的權杖拿不到鑰匙');
    STORE[victim].info.Lock = 'V'; STORE[victim].info.Key = 'VICTIM_KEY'.padEnd(43, 'k');
    await relogin({ roleId: '9999999999' });
    ck('selectRole 送別人已上鎖的角色：沒有登入、沒有鑰匙', !decodeURIComponent(cookie).includes('VICTIM_KEY') && !decodeURIComponent(cookie).includes('9999999999'));
    forge({ roleId: '9999999999', pending: { uid: '100000001', serverId: '2', oauthToken: OAUTH, since: Date.now() } });
    ck('偽造的 pending：/fetch-logs 403，沒有鑰匙', (await req('POST', '/fetch-logs')).status === 403 && !sessionOf().lockKey);
    ck('對方的鎖沒有變', STORE[victim].info.Lock === 'V');

    console.log('\n[V] 統計頁的圖用 ID 查；沒有 ID 的用名稱找，格式不對的 ID 不會進網址');
    const EVIL = '"><script>alert(1)</script>';
    const shot = (o) => ({ seqId: String(o.gachaTs), rarity: 6, kind: 'draw', itemCategory: 'char', poolId: 'standard', poolName: '基礎尋訪', ...o });
    const wpn = (o) => shot({ itemCategory: 'weapon', poolId: 'weponbox_1_5_1', poolName: '幽寒申領', ...o });
    STORE['endfieldUsers/4000000001'] = { info: { roleId: '4000000001' } };
    STORE['endfieldUsers/4000000001/data/logs'] = { records: [
        shot({ gachaTs: '1760000000007', charId: 'chr_0026_lastrite', charName: '別禮' }),
        wpn({ gachaTs: '1760000000006', weaponId: 'wpn_lance_0017', charId: 'wpn_lance_0017', charName: '甜美交易' }),
        shot({ gachaTs: '1760000000005', charId: 'chr_9999_future', charName: '未來幹員' }),
        shot({ gachaTs: '1760000000004', charName: '餘燼' }),
        shot({ gachaTs: '1760000000003', charName: 'Ember', cnName: '余烬' }),
        shot({ gachaTs: '1760000000002', charId: EVIL, charName: EVIL }),
        wpn({ gachaTs: '1760000000001', weaponId: '../../evil', charName: '不存在的武器' }),
    ] };
    forge({ roleId: '4000000001' });
    const page = (await req('GET', '/')).body;
    // 近期出金、完整紀錄各出現一次；兩份都要一樣
    const imgOf = {};
    for (const [tag] of page.matchAll(/<img\s[^>]*data-id=[^>]*>/g)) {
        const at = (n) => (tag.match(new RegExp(`\\s${n}="([^"]*)"`)) || [])[1];
        (imgOf[at('alt')] = imgOf[at('alt')] || new Set()).add(`${at('data-id')} ${at('src')}`);
    }
    const img = (name) => [...(imgOf[name] || [])].join(' | ');
    const WIKI = 'https://static.warfarin.wiki/v5';
    ck('幹員：官網頭像', /^chr_0026_lastrite https:\/\/web-static\.hg-cdn\.com\/\S+$/.test(img('別禮')), img('別禮'));
    ck('武器：用 ID 組網址', img('甜美交易') === `wpn_lance_0017 ${WIKI}/itemicon/wpn_lance_0017.webp`, img('甜美交易'));
    ck('表裡還沒有的幹員：用 ID 組網址', img('未來幹員') === `chr_9999_future ${WIKI}/charroundicon/icon_round_chr_9999_future.webp`, img('未來幹員'));
    ck('沒有 ID：用繁中名稱、cnName 找', img('餘燼').startsWith('chr_0009_azrila https://') && img('Ember') === img('餘燼'), `${img('餘燼')} / ${img('Ember')}`);
    ck('格式不對的 ID：data-id 和 src 都是空的', img('不存在的武器') === ' ' && !page.includes('../../evil') && !page.includes(EVIL), img('不存在的武器'));

    console.log('\n[U] 稽核：鑰匙不出現在頁面、log');
    const keys = [relocked, 'VICTIM_KEY', ...WRITES.map(w => w.data['info.Key']).filter(k => typeof k === 'string')];
    ck('頁面沒有鑰匙', keys.length >= 4 && !pages.some(b => keys.some(k => b.includes(k))));
    ck('log 沒有鑰匙、權杖', !LOGS.some(l => keys.some(k => l.includes(k)) || l.includes(OAUTH)));

    console.log('\n[H] 稽核：所有 Firestore 寫入都不得包含權杖');
    // 紀錄是壓縮後的位元組，不解開就搜不到混在紀錄裡的權杖
    const auditable = WRITES.map(w => (w.data && w.data.jsonGzip) ? { path: w.path, data: decodeLogs(w.data) } : w);
    ck('紀錄以 jsonGzip 寫入，且已解開納入稽核', WRITES.some(w => w.data && w.data.jsonGzip));
    const dump = JSON.stringify(auditable);
    ck('無 oauthToken 值', !dump.includes(OAUTH));
    ck('無 OAUTH_ 前綴', !dump.includes('OAUTH_'));
    ck('無 U8_ 前綴', !dump.includes('U8_'));
    ck('無 pendingFetch 的實際賦值', !/"pendingFetch":\{(?!"__delete")/.test(dump));
    console.log(`     （共稽核 ${WRITES.length} 次寫入）`);

    console.log(fails === 0 ? '\n✅ 端到端全部通過\n' : `\n❌ ${fails} 項失敗\n`);
    server.close();
    process.exit(fails ? 1 : 0);
})();
