import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';

const PORT = Number.parseInt(process.env.PORT || '3008', 10) || 3008;
const NAPCAT_WEBUI_URL = String(process.env.NAPCAT_WEBUI_URL || 'http://napcat:6099').replace(/\/+$/, '').replace(/\/api$/i, '');
const NAPCAT_TOKEN_FILE = String(process.env.NAPCAT_TOKEN_FILE || '/app/napcat-auth/token').trim();
const EXPLICIT_NAPCAT_TOKEN = String(process.env.NAPCAT_TOKEN || '').trim();
const EXPLICIT_GATEWAY_SIGNATURE = String(process.env.GATEWAY_SIGNATURE || process.env.API_SIGNATURE || '').trim();
const QQ_MINIAPP_APP_ID = '1112386029';
const TASK_TTL_MS = 180_000;
const REQUEST_TIMEOUT_MS = 15_000;

let cachedWebUiCredential = '';
let cachedWebUiToken = '';
const tasks = new Map();
let activeTaskId = '';
let lastLoggedInUin = '';

function readNapCatToken() {
    if (EXPLICIT_NAPCAT_TOKEN)
        return EXPLICIT_NAPCAT_TOKEN;
    if (NAPCAT_TOKEN_FILE) {
        try {
            const token = fs.readFileSync(NAPCAT_TOKEN_FILE, 'utf8').trim();
            if (token)
                return token;
        }
        catch {}
    }
    return '';
}

function getExpectedSignature() {
    return EXPLICIT_GATEWAY_SIGNATURE || readNapCatToken();
}

function safeEqual(a, b) {
    const bufA = Buffer.from(String(a || ''), 'utf8');
    const bufB = Buffer.from(String(b || ''), 'utf8');
    if (bufA.length === 0 || bufA.length !== bufB.length)
        return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function normalizePayload(value) {
    if (!value || typeof value !== 'object')
        return value;
    return {
        ...value,
        ...(value.data && typeof value.data === 'object' ? value.data : {}),
        ...(value.result && typeof value.result === 'object' ? value.result : {}),
        ...(value.data?.result && typeof value.data.result === 'object' ? value.data.result : {}),
    };
}

async function requestJson(url, { method = 'POST', body, token = '', timeout = REQUEST_TIMEOUT_MS } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const res = await fetch(url, {
            method,
            signal: controller.signal,
            headers: {
                Accept: 'application/json',
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const text = await res.text();
        let payload = {};
        if (text) {
            try {
                payload = JSON.parse(text);
            }
            catch {
                payload = { raw: text };
            }
        }
        if (!res.ok) {
            throw new Error(String(payload?.error || payload?.message || `NapCat HTTP ${res.status}`));
        }
        return payload;
    }
    catch (error) {
        if (error?.name === 'AbortError')
            throw new Error('NapCat 请求超时');
        throw error;
    }
    finally {
        clearTimeout(timer);
    }
}

async function webUi(action, body = {}) {
    const token = readNapCatToken();
    if (!token)
        throw new Error('未读取到 NapCat Token，请检查共享卷或 NAPCAT_TOKEN');

    if (!cachedWebUiCredential || cachedWebUiToken !== token) {
        const hash = crypto.createHash('sha256').update(`${token}.napcat`).digest('hex');
        const login = await requestJson(`${NAPCAT_WEBUI_URL}/api/auth/login`, { body: { hash } });
        const cred = String(login?.data?.Credential || '').trim();
        if (!cred)
            throw new Error('NapCat WebUI 登录失败，请检查 Token');
        cachedWebUiCredential = cred;
        cachedWebUiToken = token;
    }

    try {
        const payload = await requestJson(`${NAPCAT_WEBUI_URL}/api${action}`, {
            body,
            token: cachedWebUiCredential,
        });
        if (payload.code !== undefined && Number(payload.code) !== 0)
            throw new Error(String(payload.message || 'NapCat WebUI 请求失败'));
        return normalizePayload(payload);
    }
    catch (error) {
        if (/unauthorized|credential|凭证|认证/i.test(String(error?.message || ''))) {
            cachedWebUiCredential = '';
            cachedWebUiToken = '';
        }
        throw error;
    }
}

async function pluginRequest(path, { method = 'POST', body, timeout = REQUEST_TIMEOUT_MS } = {}) {
    const token = readNapCatToken();
    return requestJson(`${NAPCAT_WEBUI_URL}/plugin/qq-miniapp-openauth/api${path}`, {
        method,
        body,
        token,
        timeout,
    });
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function hasQqSession(state) {
    return state?.isLogin === true || state?.isOffline === true;
}

async function logoutNapCat() {
    await webUi('/QQLogin/SetQuickLoginQQ', { uin: '' }).catch(() => {});
    const payload = await pluginRequest('/logout', { body: {} }).catch(() => null);
    if (payload?.ok === true && payload?.loggedOut === true) {
        await sleep(250);
        try {
            const state = await webUi('/QQLogin/CheckLoginStatus');
            if (!hasQqSession(state))
                return;
        }
        catch {}
    }
    await webUi('/QQLogin/RestartNapCat');
    for (let i = 0; i < 24; i += 1) {
        await sleep(i ? 250 : 1000);
        try {
            const state = await webUi('/QQLogin/CheckLoginStatus');
            if (!hasQqSession(state))
                return;
        }
        catch {}
    }
}

function toPublicTask(task) {
    return {
        id: task.id,
        status: task.status,
        qrImage: task.qrImage,
        expiresAt: task.expiresAt,
    };
}

async function ensureQrReadyState() {
    for (let i = 0; i < 20; i += 1) {
        try {
            const state = await webUi('/QQLogin/CheckLoginStatus');
            if (state?.loginPhase === 'waiting_qrcode' || state?.qrcodeurl)
                return;
        }
        catch {}
        await sleep(500);
    }
}

async function handleCreateQrCode({ refresh = false } = {}) {
    const current = tasks.get(activeTaskId);
    const hadPrevious = Boolean(current);
    if (current) {
        tasks.delete(current.id);
        activeTaskId = '';
    }

    let needRestartForOffline = false;
    try {
        const state = await webUi('/QQLogin/CheckLoginStatus');
        if (hasQqSession(state))
            await logoutNapCat();
        else if (state?.loginPhase === 'offline')
            needRestartForOffline = true;
    }
    catch (error) {
        if (/QQ Is Logined/i.test(String(error?.message || '')))
            await logoutNapCat();
    }

    if (needRestartForOffline) {
        await webUi('/QQLogin/RestartNapCat').catch(() => {});
        await ensureQrReadyState();
    }
    else if (refresh || hadPrevious) {
        await webUi('/QQLogin/RefreshQRcode').catch(() => {});
        await sleep(300);
    }

    let result;
    try {
        result = await webUi('/QQLogin/GetQQLoginQrcode');
    }
    catch (error) {
        if (/QQ Is Logined/i.test(String(error?.message || ''))) {
            await logoutNapCat();
            await webUi('/QQLogin/RefreshQRcode').catch(() => {});
            await sleep(300);
            result = await webUi('/QQLogin/GetQQLoginQrcode');
        }
        else {
            throw error;
        }
    }

    const qrImage = String(
        result?.qrcode || result?.qrCode || result?.qrUrl || result?.qr_url || result?.image || result?.base64 || '',
    ).trim();
    if (!qrImage)
        throw new Error('NapCat 未返回登录二维码');

    const id = crypto.randomBytes(16).toString('hex');
    const task = {
        id,
        status: 'waiting_scan',
        qrImage,
        expiresAt: Date.now() + TASK_TTL_MS,
        user: null,
        result: null,
    };
    tasks.set(id, task);
    activeTaskId = id;
    return { ok: true, task: toPublicTask(task) };
}

async function handleQueryStatus({ taskId } = {}) {
    const id = String(taskId || '').trim();
    const task = tasks.get(id);
    if (!task)
        return { ok: false, code: 'TASK_EXPIRED', error: 'QQ 登录任务已过期，请重新获取二维码' };
    if (task.result)
        return { ok: true, task: toPublicTask(task) };
    if (task.expiresAt <= Date.now()) {
        tasks.delete(id);
        return { ok: false, code: 'TASK_EXPIRED', error: 'QQ 登录任务已过期，请重新获取二维码' };
    }

    const state = await webUi('/QQLogin/CheckLoginStatus');
    const text = `${state?.status || ''} ${state?.message || ''}`.toLowerCase();
    if (state?.isLogin === true) {
        try {
            const info = await webUi('/QQLogin/GetQQLoginInfo');
            const uin = String(info?.uin || info?.user_id || info?.qq || '').trim();
            const nickname = String(info?.nickname || info?.nick || info?.name || '').trim();
            if (uin) {
                lastLoggedInUin = uin;
                task.user = { uin, nickname };
                task.status = 'confirmed';
            }
        }
        catch {}
    }
    else if (/scanned|待确认|等待确认/.test(text)) {
        task.status = 'scanned';
    }
    else if (/expired|timeout|过期|失效/.test(text)) {
        task.status = 'expired';
    }
    return { ok: true, task: toPublicTask(task) };
}

async function waitForPluginReady(maxAttempts = 40) {
    for (let i = 0; i < maxAttempts; i += 1) {
        try {
            const health = await pluginRequest('/status', { method: 'GET', timeout: 5000 });
            if (health?.ok === true && health?.ready === true)
                return true;
        }
        catch {}
        await sleep(500);
    }
    return false;
}

async function tryQuickLogin(requestedUin, maxWaitAttempts = 75, pollIntervalMs = 1000) {
    let targetUin = String(requestedUin || lastLoggedInUin || '').trim();
    if (!targetUin) {
        try {
            const listRes = await webUi('/QQLogin/GetQuickLoginList');
            const arr = Array.isArray(listRes?.list)
                ? listRes.list
                : (Array.isArray(listRes?.data) ? listRes.data : []);
            const first = arr.find((item) => item && (item.uin || item.qq));
            if (first)
                targetUin = String(first.uin || first.qq || '').trim();
        }
        catch {}
    }
    if (!targetUin)
        return { ok: false, reason: '未找到可用的快速登录 QQ 号，请先扫码登录一次' };

    try {
        await webUi('/QQLogin/SetQuickLoginQQ', { uin: targetUin });
        // Restart NapCat so it reads autoLoginAccount and initiates quick-login
        await webUi('/QQLogin/RestartNapCat').catch(() => {});

        for (let i = 0; i < maxWaitAttempts; i += 1) {
            await sleep(pollIntervalMs);
            try {
                const state = await webUi('/QQLogin/CheckLoginStatus');
                if (state?.isLogin === true) {
                    lastLoggedInUin = targetUin;
                    return { ok: true, uin: targetUin };
                }
            }
            catch {}
        }
        return { ok: false, reason: '等待手机 QQ 确认快速登录超时，请重试或重新扫码' };
    }
    catch (error) {
        return { ok: false, reason: `发起快速登录失败: ${String(error?.message || error || 'unknown')}` };
    }
    finally {
        await webUi('/QQLogin/SetQuickLoginQQ', { uin: '' }).catch(() => {});
    }
}

async function handleMiniappCode({ taskId, uin, appId, quickLoginPollMs } = {}) {
    const targetAppId = String(appId || QQ_MINIAPP_APP_ID).trim() || QQ_MINIAPP_APP_ID;
    const id = String(taskId || '').trim();

    if (id) {
        const task = tasks.get(id);
        if (!task)
            return { ok: false, code: 'TASK_EXPIRED', error: 'QQ 登录任务已过期，请重新获取二维码' };
        if (task.result)
            return { ok: true, ...task.result };
        if (task.status !== 'confirmed')
            return { ok: false, code: 'LOGIN_REQUIRED', error: 'QQ 登录尚未确认，请先完成扫码确认' };

        const ready = await waitForPluginReady(40);
        if (!ready)
            return { ok: false, code: 'WORKFLOW_BUSY', error: 'QQ 已确认登录，但 NapCat 上下文尚未就绪，请稍后重试' };

        const data = await pluginRequest('/miniapp', {
            body: { appId: targetAppId, interactive: true },
            timeout: TASK_TTL_MS,
        });
        const code = String(data?.code || (data?.operation === 'loginWithAppId' ? data?.result : '') || '').trim();
        if (!data?.ok || !code)
            return { ok: false, code: 'MINIAPP_CODE_FAILED', error: String(data?.error || 'NapCat 未返回小程序授权 Code') };

        const resolvedUin = String(data?.uin || task.user?.uin || '').trim();
        if (resolvedUin)
            lastLoggedInUin = resolvedUin;
        const nickname = String(data?.nickname || task.user?.nickname || '').trim();
        task.result = { code, ...(resolvedUin ? { uin: resolvedUin } : {}), ...(nickname ? { nickname } : {}) };
        // Clear autoLoginAccount set by QR login so NapCat won't auto-relogin on its own when Mac QQ kicks it
        await webUi('/QQLogin/SetQuickLoginQQ', { uin: '' }).catch(() => {});
        // Keep NapCat QQ session logged in so kickout recovery can re-issue miniapp code later.
        return { ok: true, ...task.result };
    }

    // Kickout recovery path (no taskId): reuse persistent NapCat session, or trigger quick-login popup on Phone QQ
    const requestedUin = String(uin || '').trim();
    let state = await webUi('/QQLogin/CheckLoginStatus');
    let usedQuickLogin = false;
    if (state?.isLogin !== true) {
        const pollMs = Number.isFinite(Number(quickLoginPollMs)) && Number(quickLoginPollMs) > 0 ? Number(quickLoginPollMs) : 1000;
        const quick = await tryQuickLogin(requestedUin, 75, pollMs);
        if (!quick.ok)
            return { ok: false, code: 'LOGIN_REQUIRED', error: quick.reason || '常驻 NapCat QQ 当前未在线，无法自动取码' };
        usedQuickLogin = true;
    }

    const info = await webUi('/QQLogin/GetQQLoginInfo').catch(() => ({}));
    const currentUin = String(info?.uin || info?.user_id || info?.qq || '').trim();
    const nickname = String(info?.nickname || info?.nick || info?.name || '').trim();
    if (currentUin)
        lastLoggedInUin = currentUin;
    if (requestedUin && currentUin && requestedUin !== currentUin)
        return { ok: false, code: 'UIN_MISMATCH', error: `常驻 NapCat 当前登录 QQ (${currentUin}) 与目标账号 (${requestedUin}) 不一致` };

    const ready = await waitForPluginReady(usedQuickLogin ? 40 : 10);
    if (!ready)
        return { ok: false, code: 'WORKFLOW_BUSY', error: 'NapCat 小程序插件尚未就绪' };

    const data = await pluginRequest('/miniapp', {
        body: { appId: targetAppId, interactive: true },
        timeout: 30_000,
    });
    const code = String(data?.code || (data?.operation === 'loginWithAppId' ? data?.result : '') || '').trim();
    if (!data?.ok || !code)
        return { ok: false, code: 'MINIAPP_CODE_FAILED', error: String(data?.error || 'NapCat 未返回小程序授权 Code') };

    const resolvedUin = String(data?.uin || currentUin || requestedUin || '').trim();
    const resolvedNick = String(data?.nickname || nickname || '').trim();
    if (usedQuickLogin) {
        // Clear autoLoginAccount in NapCat webui.json so NapCat won't auto-relogin on its own when Mac QQ kicks it
        await webUi('/QQLogin/SetQuickLoginQQ', { uin: '' }).catch(() => {});
    }
    return {
        ok: true,
        code,
        ...(resolvedUin ? { uin: resolvedUin } : {}),
        ...(resolvedNick ? { nickname: resolvedNick } : {}),
    };
}

async function handleLogout({ taskId } = {}) {
    const id = String(taskId || '').trim();
    if (id) {
        const task = tasks.get(id);
        tasks.delete(id);
        if (activeTaskId === id)
            activeTaskId = '';
        if (task && task.status !== 'confirmed') {
            await webUi('/QQLogin/RestartNapCat').catch(() => {});
            return { ok: true, loggedOut: true };
        }
        // When user cancels after confirmation, keep persistent session unless explicitly requested without taskId
        return { ok: true, loggedOut: false };
    }
    await logoutNapCat();
    return { ok: true, loggedOut: true };
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > 1024 * 1024) {
                reject(new Error('Payload too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw)
                return resolve({});
            try {
                resolve(JSON.parse(raw));
            }
            catch {
                reject(new Error('Invalid JSON'));
            }
        });
        req.on('error', reject);
    });
}

function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

export async function handleGatewayRequest(req, res) {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && urlPath === '/health')
        return sendJson(res, 200, { ok: true });

    if (req.method !== 'POST')
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });

    const expectedSig = getExpectedSignature();
    const providedSig = String(req.headers['x-api-signature'] || '').trim();
    if (!providedSig)
        return sendJson(res, 200, { ok: false, code: 'SIGNATURE_REQUIRED' });
    if (!expectedSig || !safeEqual(providedSig, expectedSig))
        return sendJson(res, 200, { ok: false, code: 'INVALID_SIGNATURE' });

    try {
        const body = await readJsonBody(req);
        console.log(`[napcat-gateway] ${urlPath} uin=${body?.uin || ''} taskId=${body?.taskId ? 'yes' : 'no'}`);
        if (urlPath === '/api/qq/login/qrcode')
            return sendJson(res, 200, await handleCreateQrCode(body));
        if (urlPath === '/api/qq/login/status')
            return sendJson(res, 200, await handleQueryStatus(body));
        if (urlPath === '/api/qq/miniapp/code')
            return sendJson(res, 200, await handleMiniappCode(body));
        if (urlPath === '/api/qq/logout')
            return sendJson(res, 200, await handleLogout(body));
        return sendJson(res, 404, { ok: false, error: 'Not Found' });
    }
    catch (error) {
        console.error(`[napcat-gateway] ${urlPath} failed:`, error?.message || error);
        return sendJson(res, 200, { ok: false, code: 'GATEWAY_ERROR', error: String(error?.message || error || 'Gateway Error') });
    }
}

export function createGatewayServer() {
    return http.createServer(handleGatewayRequest);
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const server = createGatewayServer();
    server.listen(PORT, '0.0.0.0', () => {
        console.log(`[napcat-gateway] listening on 0.0.0.0:${PORT}, upstream=${NAPCAT_WEBUI_URL}`);
    });
}
