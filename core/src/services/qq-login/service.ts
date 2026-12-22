import type { LoginSettings } from '../../types/config';
import { qrToSvgDataUrl } from '../../utils/qr-svg';
export {};

const crypto = require('node:crypto');
const fs = require('node:fs');
const axios = require('axios').default;
const store = require('../../models/store');

const QQ_MINIAPP_APP_ID = '1112386029';
const REQUEST_TIMEOUT_MS = 120_000;
const DIRECT_TASK_TTL_MS = 120_000;

export type QqLoginTaskStatus
    = 'waiting_scan'
    | 'scanned'
    | 'confirmed'
    | 'cancelled'
    | 'expired'
    | 'failed';

export interface QqLoginTask {
    taskId: string;
    status: QqLoginTaskStatus;
    qrImage: string;
    expiresAt: number;
}

export interface QqMiniappLoginResult {
    code: string;
    nickname?: string;
    /** NapCat 插件返回的当前登录 QQ 号，用于新增账号身份判重。 */
    uin?: string;
}

interface DirectTaskRecord {
    id: string;
    status: QqLoginTaskStatus;
    qrImage: string;
    expiresAt: number;
    user?: { uin: string; nickname: string };
    result?: QqMiniappLoginResult;
    codePromise?: Promise<QqMiniappLoginResult>;
    cleaning?: boolean;
    cleanupFailed?: boolean;
    timer?: ReturnType<typeof setTimeout>;
}

const directTasks = new Map<string, DirectTaskRecord>();
let activeDirectTaskId = '';
let cachedWebUiCredential = '';
let cachedWebUiKey = '';

function readLocalTokenFile(): string {
    const tokenFile = process.env.NAPCAT_TOKEN_FILE || '/app/napcat-auth/token';
    try {
        return String(fs.readFileSync(tokenFile, 'utf8') || '').trim();
    } catch {
        return '';
    }
}

function resolveMode(settings: LoginSettings): 'napcat' | 'gateway' {
    return settings.napCatMode === 'gateway' ? 'gateway' : 'napcat';
}

function loginSettings(): LoginSettings {
    const settings = store.getLoginSettings();
    if (!settings?.qqQrLogin)
        throw new Error('QQ扫码登录未开启');

    const mode = resolveMode(settings);
    if (mode === 'gateway') {
        if (!settings.napCatEndpoint || !settings.napCatSignature)
            throw new Error('请先配置 NapCat 网关地址和接口签名');
        return settings;
    }

    const endpoint = String(settings.napCatEndpoint || process.env.NAPCAT_WEBUI_URL || '').trim();
    const token = String(settings.napCatSignature || readLocalTokenFile() || process.env.NAPCAT_TOKEN || '').trim();
    if (!endpoint || !token)
        throw new Error('请先配置 NapCat WebUI 地址和访问 Token');
    return {
        ...settings,
        napCatEndpoint: endpoint,
        napCatSignature: token,
    };
}

function apiUrl(endpoint: string, path: string): string {
    return `${endpoint.replace(/\/+$/, '')}${path}`;
}

function napCatErrorMessage(data: any): string {
    const errorCode = String(data?.code || '').trim().toUpperCase();
    switch (errorCode) {
        case 'SIGNATURE_REQUIRED':
            return 'NapCat 接口签名缺失，请检查配置';
        case 'INVALID_SIGNATURE':
            return 'NapCat 接口签名无效，请检查配置';
        case 'WORKFLOW_BUSY':
            return 'NapCat 登录工作流繁忙，请稍后重试';
        case 'LOGIN_REQUIRED':
            return 'QQ 登录尚未确认，请先完成扫码确认';
        case 'LOGOUT_REQUIRED':
            return '上一位 QQ 登录尚未注销，请稍后重试';
        case 'TASK_EXPIRED':
            return 'QQ 登录任务已过期，请重新获取二维码';
        default:
            if (data?.error)
                return String(data.error);
            return `NapCat 接口返回失败${errorCode ? `（${errorCode}）` : ''}`;
    }
}

function normalizeTask(raw: any): QqLoginTask {
    const task = (raw?.task && typeof raw.task === 'object') ? raw.task : {};
    const taskId = String(task.id || '').trim();
    const status = String(task.status || '').trim() as QqLoginTaskStatus;
    const rawQrImage = String(task.qrImage || '').trim();
    const expiresAt = Number(task.expiresAt);
    if (!taskId)
        throw new Error('NapCat 返回的登录任务无效');
    if (!rawQrImage)
        throw new Error('NapCat 未返回登录二维码');
    return {
        taskId,
        status,
        qrImage: formatQrImage(rawQrImage),
        expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0,
    };
}

async function requestNapCatGateway(settings: LoginSettings, path: string, body: Record<string, unknown>, requireOk = true): Promise<any> {
    let response;
    try {
        response = await axios.post(apiUrl(settings.napCatEndpoint, path), body, {
            timeout: REQUEST_TIMEOUT_MS,
            validateStatus: (status: number) => status === 200,
            headers: {
                'Content-Type': 'application/json',
                'X-API-Signature': settings.napCatSignature,
            },
        });
    }
    catch (error: any) {
        if (error?.code === 'ECONNABORTED' || error?.message?.includes('timeout'))
            throw new Error('NapCat 接口请求超时，请检查服务状态');
        throw new Error('无法连接 NapCat 接口，请检查地址和服务状态');
    }

    const data = response?.data;
    if (requireOk && (!data || typeof data !== 'object' || data.ok !== true)) {
        throw new Error(napCatErrorMessage(data));
    }
    return data;
}

// ============ NapCat Direct Mode (WebUI + qq-miniapp-openauth plugin) ============

function normalizeDirectBase(endpoint: string): { webui: string; plugin: string } {
    const clean = endpoint.replace(/\/+$/, '').replace(/\/api$/i, '');
    return {
        webui: `${clean}/api`,
        plugin: `${clean}/plugin/qq-miniapp-openauth/api`,
    };
}

function normalizePayload(value: any): any {
    if (!value || typeof value !== 'object') return value;
    return {
        ...value,
        ...(value.data && typeof value.data === 'object' ? value.data : {}),
        ...(value.result && typeof value.result === 'object' ? value.result : {}),
        ...(value.data?.result && typeof value.data.result === 'object' ? value.data.result : {}),
    };
}

async function requestDirectJson(
    url: string,
    {
        method = 'POST',
        body,
        token = '',
        timeout = 15_000,
    }: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; token?: string; timeout?: number } = {},
): Promise<any> {
    let response;
    try {
        response = await axios.request({
            url,
            method,
            data: body,
            timeout,
            validateStatus: () => true,
            headers: {
                Accept: 'application/json',
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
        });
    } catch (error: any) {
        if (error?.code === 'ECONNABORTED' || error?.message?.includes('timeout'))
            throw new Error('NapCat 接口请求超时，请检查服务状态');
        throw new Error(`无法连接 NapCat: ${error?.message || '请检查地址和服务状态'}`);
    }

    const payload = (response?.data && typeof response.data === 'object') ? response.data : {};
    if (response.status < 200 || response.status >= 300) {
        throw new Error(String(payload.error || payload.message || `NapCat HTTP ${response.status}`));
    }
    return payload;
}

async function directWebUi(settings: LoginSettings, action: string, body: Record<string, unknown> = {}): Promise<any> {
    const { webui } = normalizeDirectBase(settings.napCatEndpoint);
    const token = settings.napCatSignature;
    const key = `${webui}|${token}`;

    if (!cachedWebUiCredential || cachedWebUiKey !== key) {
        const hash = crypto.createHash('sha256').update(`${token}.napcat`).digest('hex');
        const login = await requestDirectJson(`${webui}/auth/login`, { body: { hash } });
        const cred = String(login?.data?.Credential || '').trim();
        if (!cred)
            throw new Error('NapCat WebUI 登录失败，请检查 Token 或关闭 2FA');
        cachedWebUiCredential = cred;
        cachedWebUiKey = key;
    }

    try {
        const payload = await requestDirectJson(`${webui}${action}`, { body, token: cachedWebUiCredential });
        if (payload.code !== undefined && Number(payload.code) !== 0) {
            throw new Error(String(payload.message || 'NapCat WebUI 请求失败'));
        }
        return normalizePayload(payload);
    } catch (error: any) {
        if (/unauthorized|credential|凭证|认证/i.test(String(error?.message || ''))) {
            cachedWebUiCredential = '';
            cachedWebUiKey = '';
        }
        throw error;
    }
}

function hasQqSession(state: any): boolean {
    return state?.isLogin === true || state?.isOffline === true;
}

async function sleep(ms: number): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, ms));
}

async function directResetNapcat(settings: LoginSettings): Promise<void> {
    await directWebUi(settings, '/QQLogin/RestartNapCat');
    for (let i = 0; i < 24; i += 1) {
        await sleep(i ? 250 : 1000);
        try {
            const state = await directWebUi(settings, '/QQLogin/CheckLoginStatus');
            if (!hasQqSession(state)) return;
        } catch {}
    }
    throw new Error('NapCat 重启后仍未确认退出登录');
}

async function directLogout(settings: LoginSettings): Promise<void> {
    const { plugin } = normalizeDirectBase(settings.napCatEndpoint);
    await directWebUi(settings, '/QQLogin/SetQuickLoginQQ', { uin: '' }).catch(() => {});
    const payload = await requestDirectJson(`${plugin}/logout`, { token: settings.napCatSignature });
    if (payload.ok !== true || payload.loggedOut !== true) {
        throw new Error(String(payload.error || 'NapCat 注销失败'));
    }
    await sleep(250);
    try {
        const state = await directWebUi(settings, '/QQLogin/CheckLoginStatus');
        if (!hasQqSession(state)) return;
    } catch {}
    await directResetNapcat(settings);
}

async function directClearStaleSession(settings: LoginSettings): Promise<void> {
    try {
        const state = await directWebUi(settings, '/QQLogin/CheckLoginStatus');
        if (hasQqSession(state)) await directLogout(settings);
    } catch (error: any) {
        if (!/QQ Is Logined/i.test(String(error?.message || ''))) return;
        await directLogout(settings);
    }
}

async function releaseDirectTask(settings: LoginSettings, task: DirectTaskRecord, cleanup: '' | 'logout' | 'restart' = ''): Promise<void> {
    if (task.timer) {
        clearTimeout(task.timer);
        task.timer = undefined;
    }
    if (cleanup === 'logout') await directLogout(settings);
    else if (cleanup === 'restart') await directResetNapcat(settings);
    directTasks.delete(task.id);
    if (activeDirectTaskId === task.id) activeDirectTaskId = '';
}

function toPublicDirectTask(task: DirectTaskRecord): QqLoginTask {
    return {
        taskId: task.id,
        status: task.status,
        qrImage: task.qrImage,
        expiresAt: task.expiresAt,
    };
}

function formatQrImage(raw: string): string {
    const trimmed = String(raw || '').trim();
    if (!trimmed) throw new Error('NapCat 未返回登录二维码');
    if (/^data:image\//i.test(trimmed)) return trimmed;
    if (/^[a-z0-9+/]+={0,2}$/i.test(trimmed) && trimmed.length > 128)
        return `data:image/png;base64,${trimmed}`;
    return qrToSvgDataUrl(trimmed);
}

async function createDirectLoginTask(settings: LoginSettings, refresh = false): Promise<QqLoginTask> {
    const current = directTasks.get(activeDirectTaskId);
    const hadPreviousTask = Boolean(current);
    if (current) {
        if (current.expiresAt > Date.now()) {
            if (current.cleaning)
                throw new Error('上一账号正在清理 QQ 会话，请稍候');
            if (current.cleanupFailed) {
                await releaseDirectTask(settings, current, 'restart');
            } else {
                await releaseDirectTask(settings, current, current.status === 'confirmed' ? 'logout' : '').catch(() => {});
            }
        } else {
            await releaseDirectTask(settings, current, current.status === 'confirmed' ? 'logout' : '').catch(() => {});
        }
    }

    await directClearStaleSession(settings);

    if (refresh || hadPreviousTask) {
        await directWebUi(settings, '/QQLogin/RefreshQRcode').catch(() => {});
        await sleep(300);
    }

    let result: any;
    try {
        result = await directWebUi(settings, '/QQLogin/GetQQLoginQrcode');
    } catch (error: any) {
        if (/QQ Is Logined/i.test(String(error?.message || ''))) {
            await directLogout(settings);
            await directWebUi(settings, '/QQLogin/RefreshQRcode').catch(() => {});
            await sleep(300);
            result = await directWebUi(settings, '/QQLogin/GetQQLoginQrcode');
        } else {
            throw error;
        }
    }

    const raw = String(
        result?.qrcode || result?.qrCode || result?.qrUrl || result?.qr_url || result?.image || result?.base64 || '',
    ).trim();
    const qrImage = formatQrImage(raw);
    const id = crypto.randomBytes(18).toString('hex');
    const expiresAt = Date.now() + DIRECT_TASK_TTL_MS;
    const task: DirectTaskRecord = {
        id,
        status: 'waiting_scan',
        qrImage,
        expiresAt,
    };
    task.timer = setTimeout(() => {
        void releaseDirectTask(settings, task, task.status === 'confirmed' ? 'logout' : '').catch(() => {});
    }, DIRECT_TASK_TTL_MS + 10);
    task.timer.unref?.();
    directTasks.set(id, task);
    activeDirectTaskId = id;
    return toPublicDirectTask(task);
}

async function queryDirectLoginStatus(settings: LoginSettings, taskId: string): Promise<QqLoginTask> {
    const task = directTasks.get(taskId);
    if (!task)
        throw new Error('QQ 登录任务已过期，请重新获取二维码');
    if (task.result)
        return toPublicDirectTask(task);
    if (task.expiresAt <= Date.now()) {
        await releaseDirectTask(settings, task, task.status === 'confirmed' ? 'logout' : '').catch(() => {});
        throw new Error('QQ 登录任务已过期，请重新获取二维码');
    }

    const state = await directWebUi(settings, '/QQLogin/CheckLoginStatus');
    const text = `${state?.status || ''} ${state?.message || ''}`.toLowerCase();
    if (state?.isLogin === true) {
        try {
            const info = await directWebUi(settings, '/QQLogin/GetQQLoginInfo');
            const uin = String(info?.uin || info?.user_id || info?.qq || '').trim();
            const nickname = String(info?.nickname || info?.nick || info?.name || '').trim();
            if (uin) {
                task.user = { uin, nickname };
                task.status = 'confirmed';
            }
        } catch {}
    } else if (/scanned|待确认|等待确认/.test(text)) {
        task.status = 'scanned';
    } else if (/expired|timeout|过期|失效/.test(text)) {
        task.status = 'expired';
    }
    return toPublicDirectTask(task);
}

async function getDirectMiniappCode(settings: LoginSettings, taskId: string): Promise<QqMiniappLoginResult> {
    const task = directTasks.get(taskId);
    if (!task)
        throw new Error('QQ 登录任务已过期，请重新获取二维码');
    if (task.result)
        return task.result;
    if (task.status !== 'confirmed')
        throw new Error('QQ 登录尚未确认，请先完成扫码确认');

    if (!task.codePromise) {
        task.codePromise = (async () => {
            const { plugin } = normalizeDirectBase(settings.napCatEndpoint);
            let ready = false;
            for (let i = 0; i < 40; i += 1) {
                try {
                    const health = await requestDirectJson(`${plugin}/status`, {
                        method: 'GET',
                        token: settings.napCatSignature,
                        timeout: 5000,
                    });
                    if (health?.ok === true && health?.ready === true) {
                        ready = true;
                        break;
                    }
                } catch {}
                await sleep(500);
            }
            if (!ready)
                throw new Error('QQ 已确认登录，但 NapCat 上下文尚未就绪，请稍后重试');

            const data = await requestDirectJson(`${plugin}/miniapp`, {
                body: { appId: QQ_MINIAPP_APP_ID, interactive: true },
                token: settings.napCatSignature,
                timeout: DIRECT_TASK_TTL_MS,
            });
            const code = String(data?.code || (data?.operation === 'loginWithAppId' ? data?.result : '') || '').trim();
            if (!data?.ok || !code)
                throw new Error(String(data?.error || 'NapCat 未返回小程序授权 Code'));

            const uin = String(data?.uin || task.user?.uin || '').trim();
            const nickname = String(data?.nickname || task.user?.nickname || '').trim();
            const result: QqMiniappLoginResult = { code };
            if (nickname) result.nickname = nickname;
            if (uin) result.uin = uin;

            task.result = result;
            task.cleaning = true;
            if (task.timer) {
                clearTimeout(task.timer);
                task.timer = undefined;
            }
            void directLogout(settings)
                .then(() => releaseDirectTask(settings, task))
                .catch(() => {
                    task.cleaning = false;
                    task.cleanupFailed = true;
                    task.expiresAt = Date.now() + DIRECT_TASK_TTL_MS;
                    task.timer = setTimeout(() => {
                        void releaseDirectTask(settings, task, 'restart').catch(() => {});
                    }, DIRECT_TASK_TTL_MS);
                    task.timer.unref?.();
                });

            return result;
        })().catch((err) => {
            task.codePromise = undefined;
            throw err;
        });
    }

    return task.codePromise;
}

async function cancelDirectLoginTask(settings: LoginSettings, taskId: string): Promise<void> {
    const task = directTasks.get(taskId);
    if (!task) return;
    const cleanup = task.status === 'confirmed' ? 'logout' : (task.status === 'scanned' ? 'restart' : '');
    await releaseDirectTask(settings, task, cleanup).catch(() => {});
}

// ============ Public API ============

async function createLoginTask(refresh = false): Promise<QqLoginTask> {
    const settings = loginSettings();
    if (resolveMode(settings) === 'gateway') {
        return normalizeTask(await requestNapCatGateway(settings, '/api/qq/login/qrcode', { refresh }));
    }
    return createDirectLoginTask(settings, refresh);
}

async function queryLoginStatus(taskId: string): Promise<QqLoginTask> {
    const id = String(taskId || '').trim();
    if (!id)
        throw new Error('登录任务 ID 不能为空');
    const settings = loginSettings();
    if (resolveMode(settings) === 'gateway') {
        return normalizeTask(await requestNapCatGateway(settings, '/api/qq/login/status', {
            taskId: id,
            refresh: false,
        }));
    }
    return queryDirectLoginStatus(settings, id);
}

async function getMiniappCode(taskId: string): Promise<QqMiniappLoginResult> {
    const id = String(taskId || '').trim();
    if (!id)
        throw new Error('登录任务 ID 不能为空');
    const settings = loginSettings();
    if (resolveMode(settings) === 'gateway') {
        const data = await requestNapCatGateway(settings, '/api/qq/miniapp/code', {
            taskId: id,
            appId: QQ_MINIAPP_APP_ID,
        });
        const code = String(data?.code || '').trim();
        if (!code)
            throw new Error('NapCat 未返回小程序授权 Code');
        const nickname = typeof data?.nickname === 'string' ? data.nickname.trim() : '';
        const uin = String(data?.uin || data?.self_id || data?.user_id || '').trim();
        const result: QqMiniappLoginResult = { code };
        if (nickname) result.nickname = nickname;
        if (uin) result.uin = uin;
        return result;
    }
    return getDirectMiniappCode(settings, id);
}

async function cancelLoginTask(taskId: string): Promise<void> {
    const id = String(taskId || '').trim();
    if (!id)
        throw new Error('登录任务 ID 不能为空');
    const settings = loginSettings();
    if (resolveMode(settings) === 'gateway') {
        await requestNapCatGateway(settings, '/api/qq/logout', {
            taskId: id,
        }, false);
        return;
    }
    await cancelDirectLoginTask(settings, id);
}

async function issueCodeViaGateway(opts: { uin?: string } = {}): Promise<QqMiniappLoginResult> {
    const settings = store.getLoginSettings ? store.getLoginSettings() : null;
    if (!settings || resolveMode(settings) !== 'gateway')
        throw new Error('QQ 自动连回仅支持外部桥接网关模式');
    if (!settings.napCatEndpoint || !settings.napCatSignature)
        throw new Error('请先配置外部桥接网关地址和接口签名');

    const uin = String(opts.uin || '').trim();
    const data = await requestNapCatGateway(settings, '/api/qq/miniapp/code', {
        appId: QQ_MINIAPP_APP_ID,
        ...(uin ? { uin } : {}),
    });
    const code = String(data?.code || '').trim();
    if (!code)
        throw new Error('外部桥接网关未返回小程序授权 Code');
    const nickname = typeof data?.nickname === 'string' ? data.nickname.trim() : '';
    const returnedUin = String(data?.uin || data?.self_id || data?.user_id || uin).trim();
    const result: QqMiniappLoginResult = { code };
    if (nickname) result.nickname = nickname;
    if (returnedUin) result.uin = returnedUin;
    return result;
}

export {
    cancelLoginTask,
    createLoginTask,
    getMiniappCode,
    issueCodeViaGateway,
    QQ_MINIAPP_APP_ID,
    queryLoginStatus,
};
