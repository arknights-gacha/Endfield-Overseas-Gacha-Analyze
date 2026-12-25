const { onRequest } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
// 模擬器會把 admin.firestore 換成 bind 過的函式，admin.firestore.FieldValue 在那裡是 undefined，所以從子模組取
const { FieldValue } = require('firebase-admin/firestore');
const express = require('express');
const path = require('path');
const operatorImages = require('./operators');
const weaponImages = require('./weapons');
const { 
    getRoles, 
    fetchBindingRoles,
    fetchAllLogsSlowly, 
    mergeLogs,
    analyzeLogs,
    serverUtcOffset,
    displayTime,
    withUtcTime
} = require('./utils');
const { decodeLogs, encodeLogs } = require('./logstore');

admin.initializeApp();
const db = admin.firestore();

const app = express();
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'ejs');

app.set('trust proxy', 1);

const rateLimit = require('express-rate-limit');
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, 
  max: 100, 
  message: '存取過於頻繁，請稍後再試。'
});
app.use(limiter);

app.use(express.urlencoded({ limit: '10mb', extended: true }));
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, '../public')));

// 對外宣告站台身分的網址（canonical、og:url、JSON-LD、sitemap.xml）一律用這個常數，不用 req.get('host')：
// Firebase Hosting 把請求轉給 Function 之前，會把 Host 改寫成 Cloud Run 的網址。
// 網域寫死也順便避免 web.app 和 firebaseapp.com 被當成兩個網站重複索引。
const CANONICAL_ORIGIN = 'https://endfield-gacha.web.app';
app.use((req, res, next) => {
    res.locals.origin = CANONICAL_ORIGIN;
    // 安全網：partials/seo-head.ejs 會用到 page，漏傳時不要整頁 500（res.render() 傳的值會蓋過這裡）。
    // 漏傳時 canonical 會指到首頁，所以新增 render 時仍要明確傳 page
    res.locals.page = '';
    next();
});

// 只列爬蟲看得到的頁面：/ 對沒登入的訪客會 302 到 /login
app.get('/sitemap.xml', (req, res) => {
    const pages = [
        { path: '/login', changefreq: 'weekly', priority: '1.0' },
        { path: '/privacy', changefreq: 'yearly', priority: '0.3' },
    ];
    const entries = pages.map(p => `  <url>
    <loc>${CANONICAL_ORIGIN}${p.path}</loc>
    <changefreq>${p.changefreq}</changefreq>
    <priority>${p.priority}</priority>
  </url>`);
    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=3600'); // 讓 Hosting 的 CDN 快取，不用每次被爬都叫醒 Function
    res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join('\n')}
</urlset>
`);
});

const cookieParser = require('cookie-parser');
app.use(cookieParser('firebase-arknights-secret'));

// --- Session helpers（P0-9 / P4-2） ---
//
// __session 的 payload 從裸字串升級為物件 { roleId, pending?: { uid, serverId, oauthToken } }。
//
// 為什麼權杖放這裡而不是 Firestore：endfieldUsers 被 firestore-bigquery-export 監聽，
// 寫進受監聽文件的任何欄位都是永久的（changelog 的 old_data 連被刪掉的欄位都保留），
// 所以憑證絕不可進 Firestore，哪怕只是暫存一瞬間。
// Hosting 只放行 __session 這個 cookie，而實測權杖 240 字元，遠低於 4KB 上限。
//
// 讀寫一律經過三站共用的 gacha-analyze-common session.js（P4-2；原本是這裡自己的 getSession／setSession）——
// 一處改完三站生效，不要在這裡直接讀寫 req.signedCookies.__session。
// 舊 cookie 是裸的 roleId 字串：讀到時自動升級成 { roleId } 並寫回，不要讓既有使用者被登出。
// readSession 不檢查 roleId：selectRole 那一步的 pendingAuth 還沒有 roleId，getSession 會回 null。
const { createSession } = require('gacha-analyze-common/session');
const { readSession, getSession, setSession, clearSession } = createSession({ key: 'roleId', fromLegacy: (s) => ({ roleId: s }) });

// 判定「這次抓取已經死了」的門檻。必須略大於 Function 的 timeoutSeconds(300)，否則會在
// 抓取還在正常進行時就宣告失敗，並提前放開下面的互斥鎖而導致並行抓取。
// 一般錯誤會由 /fetch-logs 的 catch 寫下 fetchFailedAt，互斥立刻放行、/check-ready 回報失敗，
// 所以這個等待只會發生在 Function 被硬砍（逾時／OOM）、catch 根本沒執行的情況。
//
// info 裡的三個時間戳（毫秒）：fetchStartedAt 開始、lastFetchedAt 完成、fetchFailedAt 失敗。
// pending.since 是 selectRole 的時間：只有它之後的完成、失敗才算「這次登入」的結果。
// 2026-12-24 以前發的 pending 沒有 since，當成 0（和以前一樣只比三個時間戳）
const FETCH_STALE_MS = 320 * 1000;

app.get('/', async (req, res) => {
    const session = getSession(req, res);
    if (!session) {
        return res.redirect('/login');
    }
    const roleId = session.roleId;
    
    try {
        const userDoc = await db.collection('endfieldUsers').doc(roleId).get();
        if (!userDoc.exists) {
            return res.redirect('/login');
        }
        
        let info = userDoc.data().info || {};
        let nickname = info.nickName || roleId;
        let serverName = info.serverName || '';
        
        const logsDoc = await db.collection('endfieldUsers').doc(roleId).collection('data').doc('logs').get();
        let logs = [];
        if (logsDoc.exists) {
            const data = logsDoc.data();
            logs = decodeLogs(data);
        }
        
        const analyzed = analyzeLogs(logs);
        
        res.render('index', {
            logs: analyzed.logs,
            stats: analyzed,
            nickname: nickname,
            serverName: serverName,
            uid: roleId,
            operatorImages: operatorImages,
            weaponImages: weaponImages,
            displayTime: displayTime,
            serverOffset: serverUtcOffset(info.serverId, roleId),
            page: ''
        });
    } catch (e) {
        console.error(e);
        res.render('login', { flash: '加載錯誤，請重新登入', roles: null, page: 'login' });
    }
});

app.get('/login', (req, res) => {
    res.render('login', { flash: null, roles: null, page: 'login' });
});

app.get('/privacy', (req, res) => {
    res.render('privacy', { page: 'privacy' });
});

app.post('/login', async (req, res) => {
    const method = req.body.method;
    
    try {
        if (method === 'accountToken') {
            let accountToken = req.body.accountToken.trim().replace(/[\r\n]+/g, '');
            try {
                // If the user pasted the entire JSON string, extract the 'content' part
                const parsed = JSON.parse(accountToken);
                if (parsed && parsed.data && parsed.data.content) {
                    accountToken = parsed.data.content;
                }
            } catch (e) {
                // It's not JSON, assume it's just the token string itself
            }
            
            const { oauthToken, roles } = await getRoles(accountToken);
            
            if (roles.length === 0) {
                return res.render('login', { flash: '該帳號找不到任何遊戲角色，請確認是否玩過該遊戲。', roles: null, page: 'login' });
            }
            
            // 權杖只放進已簽章的 httpOnly cookie —— 不經過 HTML、頁面 JS 讀不到。
            // roleId 還不知道（使用者下一步才選），所以先用 pendingAuth 暫存。
            setSession(res, { roleId: null, pendingAuth: { oauthToken } });
            
            // Pass it to the view so the user can select（表單只送 roleId，其他欄位由 selectRole 向官方重新取得）
            return res.render('login', { flash: null, roles: roles, page: 'login' });
            
        } else if (method === 'selectRole') {
            // 權杖來自上一步寫進 cookie 的 pendingAuth，不是 req.body
            const prev = readSession(req);
            const oauthToken = prev && typeof prev === 'object' && prev.pendingAuth
                ? prev.pendingAuth.oauthToken : null;
            if (!oauthToken) {
                return res.render('login', { flash: '登入階段已逾時，請重新貼上 Token。', roles: null, page: 'login' });
            }
            
            // 表單的 roleId 是瀏覽器送來的，可以改成別人的角色，所以先問官方這個權杖名下有哪些角色：
            // 不在裡面就退回登入頁，什麼都不寫。寫進 Firestore 的欄位也一律用官方回傳的值，不看表單。
            // 成本是每次登入多 1 個請求。/fetch-logs 的 uid consistency check 仍然要保留：cookie 可以偽造，不能只靠這裡。
            let role;
            try {
                const ownedRoles = await fetchBindingRoles(oauthToken);
                role = ownedRoles.find(r => String(r.roleId) === String(req.body.roleId));
            } catch (e) {
                // 只記 message：axios 的錯誤物件帶著請求參數，裡面有權杖
                console.error('selectRole binding list error:', e.message);
                return res.render('login', { flash: '無法向官方確認角色，請重新貼上 Token 再試一次。', roles: null, page: 'login' });
            }
            if (!role) {
                console.warn('selectRole rejected: role does not belong to this token');
                return res.render('login', { flash: '這個角色不屬於此 Token 的帳號，請重新貼上 Token。', roles: null, page: 'login' });
            }
            // 維持字串，和以前由表單送來時存的格式相同
            const [uid, roleId, serverId, serverName, nickName] =
                [role.uid, role.roleId, role.serverId, role.serverName, role.nickName].map(v => String(v ?? ''));

            console.log(`Selected roleId: ${roleId}, uid: ${uid}, serverId: ${serverId}`);
            
            // Firestore 只存不敏感的資訊 —— 絕不含權杖。
            // ⚠️ 刻意不在這裡寫 fetchStartedAt：那會讓緊接著的第一次 /fetch-logs
            //    被下方的互斥檢查誤判為「已在進行中」而完全不抓取。
            //    開始標記只由真正開始抓取的 /fetch-logs 自己寫。
            await db.collection('endfieldUsers').doc(roleId).set({
                info: { uid, roleId, serverId, serverName, nickName },
                // 確保文件內沒有 pendingFetch 欄位：憑證不可進 Firestore（見 agent.md 不可違反原則 7）
                pendingFetch: FieldValue.delete()
            }, { merge: true });
            
            // 權杖留在 cookie 裡跨請求存活，並 redirect FAST（搶在 Hosting 的 60s 逾時之前）
            setSession(res, { roleId, pending: { uid, serverId, oauthToken, since: Date.now() } });
            return res.redirect('/loading');
        } else if (method === 'existing') {
            const roleId = req.body.uid;
            const userDoc = await db.collection('endfieldUsers').doc(roleId).get();
            if (userDoc.exists) {
                setSession(res, { roleId });
                return res.redirect('/');
            } else {
                return res.render('login', { flash: '找不到該 ID 的紀錄', roles: null, page: 'login' });
            }
        } else if (method === 'upload') {
            // Keep unchanged for local upload
            const roleId = req.body.uid;
            const logs = req.body.logs;
            if (!roleId || roleId.length < 5 || isNaN(roleId)) {
                return res.status(400).send('請提供有效的 ID');
            }
            if (logs && Array.isArray(logs)) {
                const logsDocRef = db.collection('endfieldUsers').doc(roleId).collection('data').doc('logs');
                await db.collection('endfieldUsers').doc(roleId).set({ info: { roleId: roleId, nickName: roleId } }, { merge: true });
                await logsDocRef.set(encodeLogs(logs));
                
                setSession(res, { roleId });
                return res.redirect('/');
            } else {
                return res.status(400).send('請提供 ID 與檔案格式錯誤');
            }
        }
    } catch (e) {
        console.error(e);
        return res.render('login', { flash: e.toString(), roles: null, page: 'login' });
    }
});

// --- Async loading flow (avoids Firebase Hosting 60s proxy timeout) ---

app.get('/loading', (req, res) => {
    const session = getSession(req, res);
    if (!session) return res.redirect('/login');
    res.render('loading');
});

app.post('/fetch-logs', async (req, res) => {
    const session = getSession(req, res);
    if (!session) return res.status(401).json({ error: 'unauthorized' });
    const roleId = session.roleId;
    
    // 權杖來自 cookie，不是 Firestore
    const pending = session.pending;
    if (!pending) return res.json({ success: true, message: 'already done' });
    
    try {
        const userDoc = await db.collection('endfieldUsers').doc(roleId).get();
        if (!userDoc.exists) return res.status(404).json({ error: 'user not found' });
        
        const info = userDoc.data().info || {};
        const startedAt = info.fetchStartedAt || 0;
        const fetchedAt = info.lastFetchedAt || 0;
        const failedAt = info.fetchFailedAt || 0;
        
        // 這次登入的抓取已經跑完了（慢路徑：等待頁在抓取途中被關掉，或清掉 pending 的回應被 Hosting 換成 504）：
        // 不用再抓一次，清掉 cookie 裡的權杖就好
        if (pending.since && fetchedAt >= pending.since) {
            setSession(res, { roleId });
            return res.json({ success: true, message: 'already done' });
        }
        
        // 互斥：抓取一次可能超過 60 秒，而 Hosting 會在 60 秒回 504 —— 使用者可能因此重新整理或重試。
        // 沒有這道檢查的話，重新整理 /loading 會讓第二次抓取與第一次並行，
        // 打向官方 API 的頻率加倍（每頁之間已經沒有休息，見 utils.js），也讓撞上 Function 逾時的機率翻倍。
        // 這是 best-effort 的保護而非分散式鎖（同時抵達的兩個請求仍可能都讀到舊值），
        // 對這個場景足夠 —— 要擋的是使用者重新整理頁面，不是高併發。
        // 上一次失敗（fetchFailedAt 比開始新）就放行，使用者可以立刻重試。
        const inProgress = startedAt > Math.max(fetchedAt, failedAt) && (Date.now() - startedAt) < FETCH_STALE_MS;
        if (inProgress) {
            return res.json({ success: true, inProgress: true, message: 'already running' });
        }
        
        const { uid, serverId, oauthToken } = pending;
        
        // uid consistency check：驗證這個權杖的持有者真的擁有 session 裡的 roleId。
        // 成本是 1 個請求（相對於一次完整抓取的約 200 個可忽略）。
        const ownedRoles = await fetchBindingRoles(oauthToken);
        if (!ownedRoles.some(r => String(r.roleId) === String(roleId))) {
            console.warn(`uid consistency check failed for roleId ${roleId}`);
            setSession(res, { roleId });
            return res.status(403).json({ error: 'role does not belong to this token' });
        }
        
        // 標記開始，讓 /check-ready 與上面的互斥檢查有依據（只有時間戳，無敏感內容）
        await db.collection('endfieldUsers').doc(roleId).set({
            info: { fetchStartedAt: Date.now() }
        }, { merge: true });
        
        let logs = await fetchAllLogsSlowly(uid, serverId, oauthToken);
        console.log(`Fetched ${logs.length} logs for roleId ${roleId}`);
        
        const logsDocRef = db.collection('endfieldUsers').doc(roleId).collection('data').doc('logs');
        const logsDoc = await logsDocRef.get();
        if (logsDoc.exists) {
            const data = logsDoc.data();
            let existing = decodeLogs(data);
            logs = mergeLogs(logs, existing);
        }
        
        await logsDocRef.set(encodeLogs(logs));
        
        // 完成旗標（非敏感時間戳）。/check-ready 以 lastFetchedAt >= fetchStartedAt 判定完成。
        await db.collection('endfieldUsers').doc(roleId).set({
            info: { lastFetchedAt: Date.now() }
        }, { merge: true });
        
        // 清掉 cookie 裡的權杖。
        // ⚠️ 這個 Set-Cookie 只在 60 秒內跑完的快路徑送得到瀏覽器 —— 慢路徑時
        //    Hosting 早已回了 504。所以 /check-ready 也會做同一件事，那個請求一定送達得了。
        setSession(res, { roleId });
        
        return res.json({ success: true });
    } catch (e) {
        console.error('fetch-logs error:', e);
        // 失敗時寫下失敗的時間：互斥看到它就放行（使用者可以立刻重試，不用等 FETCH_STALE_MS），
        // /check-ready 看到它才會回報失敗 —— 超過 60 秒的抓取，瀏覽器早就拿到 504，只能靠輪詢知道結果。
        // ⚠️ 不要改回「把 fetchStartedAt 寫回 0」（2026-12-24 以前的寫法）：那樣 /check-ready 只剩 lastFetchedAt >= 0 可比，
        //    以前抓成功過的帳號會被回報成完成，等待頁跳到舊資料、沒有任何錯誤訊息
        try {
            await db.collection('endfieldUsers').doc(roleId).set({
                info: { fetchFailedAt: Date.now() }
            }, { merge: true });
        } catch (ignore) {}
        return res.status(500).json({ error: e.message });
    }
});

// /check-ready 是毫秒級請求，它的回應一定送達得了 —— 所以收尾動作放在這裡，
// 而不是放在那個超過 60 秒就會被 Hosting 換成 504 的 /fetch-logs 回應上。
app.get('/check-ready', async (req, res) => {
    const session = getSession(req, res);
    if (!session) return res.status(401).json({ ready: false });
    const roleId = session.roleId;
    
    try {
        const userDoc = await db.collection('endfieldUsers').doc(roleId).get();
        if (!userDoc.exists) return res.json({ ready: false });
        
        const info = userDoc.data().info || {};
        const startedAt = info.fetchStartedAt || 0;
        const fetchedAt = info.lastFetchedAt || 0;
        const failedAt = info.fetchFailedAt || 0;
        // 只看這次登入：since 之前的完成、失敗、開始都是上一次登入的（pending 已清掉或沒有 since 時是 0）
        const since = (session.pending && session.pending.since) || 0;
        
        if (fetchedAt > 0 && fetchedAt >= startedAt && fetchedAt >= since) {
            // 完成 —— 順手把 cookie 裡的權杖清掉（這是真正會生效的那一次清除）
            if (session.pending || session.pendingAuth) {
                setSession(res, { roleId });
            }
            return res.json({ ready: true });
        }
        
        // 失敗：/fetch-logs 的 catch 寫下 fetchFailedAt。權杖留在 cookie 裡，等待頁的「重新嘗試」可以直接再抓
        if (failedAt > 0 && failedAt >= startedAt && failedAt >= since) {
            return res.json({ ready: false, failed: true });
        }
        
        // 逾時未完成：視為失敗，讓前端停止輪詢並顯示重試，而不是無限轉圈
        if (startedAt > 0 && startedAt >= since && (Date.now() - startedAt) >= FETCH_STALE_MS) {
            return res.json({ ready: false, failed: true });
        }
        
        return res.json({ ready: false });
    } catch (e) {
        return res.json({ ready: false });
    }
});

app.get('/export', async (req, res) => {
    const session = getSession(req, res);
    if (!session) {
        return res.redirect('/login');
    }
    const roleId = session.roleId;
    try {
        const logsDoc = await db.collection('endfieldUsers').doc(roleId).collection('data').doc('logs').get();
        if (!logsDoc.exists) {
            return res.status(404).send('No logs found.');
        }
        const data = logsDoc.data();
        const logs = decodeLogs(data);
        res.setHeader('Content-disposition', `attachment; filename=ef_visit_logs_${roleId}.json`);
        res.setHeader('Content-type', 'application/json');
        res.send(JSON.stringify(withUtcTime(logs), null, 2));
    } catch (e) {
        console.error(e);
        res.status(500).send('Internal Server Error');
    }
});

app.get('/logout', (req, res) => {
    clearSession(res);
    res.redirect('/login');
});

// timeoutSeconds 從 120 提高到 300：一次完整抓取當時約 60-90 秒（約 110 頁 × 2 個請求
// ＋ 每頁 sleep(200)；2026-12-10 拿掉 sleep 後約 40 秒），而特許尋訪的紀錄會隨每個新卡池單調成長，加上新增的重構尋訪抓取鏈
// 之後餘裕不足。Hosting 仍在 60 秒回 504，loading.ejs 收到 504 會改去輪詢 /check-ready（P6-7）。
exports.app = onRequest({ region: "asia-east1", invoker: "public", maxInstances: 20, concurrency: 40, memory: "256MiB", timeoutSeconds: 300 }, app);
