export {};

const { createScheduler } = require('../services/scheduler');
const {
    DEFAULT_WX_KICKOUT_RELOGIN,
    normalizeWxKickoutRelogin,
    resolveKickoutDelayMs,
    isReloginBudgetExhausted,
} = require('../services/wx-login/reconnect-config');

interface QqRecoveryDeps {
    store: any;
    startWorker: (account: any) => boolean;
    isAccountRunning?: (accountId: string) => boolean;
    issueCodeViaGateway: (opts?: { uin?: string }) => Promise<{ code: string; uin?: string; nickname?: string }>;
    scheduler?: any;
    log?: (tag: string, msg: string, extra?: any) => void;
    addAccountLog?: (action: string, msg: string, accountId?: string, accountName?: string, extra?: any) => void;
    now?: () => number;
    random?: () => number;
}

function createQqKickoutRecoveryService(deps: QqRecoveryDeps) {
    const { store, startWorker, isAccountRunning, issueCodeViaGateway } = deps;
    const scheduler = deps.scheduler || createScheduler('qq_kickout_recovery');
    const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
    const random = typeof deps.random === 'function' ? deps.random : () => Math.random();
    const log = typeof deps.log === 'function' ? deps.log : () => {};
    const addAccountLog = typeof deps.addAccountLog === 'function' ? deps.addAccountLog : () => {};

    const recoveryState = new Map<string, { date: string; attempts: number; failures: number }>();
    const generations = new Map<string, number>();
    const pending = new Map<string, { reason: string; nextRunAt: number }>();
    const inFlight = new Map<string, Promise<boolean>>();
    let reloginEpoch = 0;

    function keyOf(accountId: unknown): string {
        return String(accountId || '').trim();
    }

    function getLoginSettings(): any {
        try {
            return store.getLoginSettings ? store.getLoginSettings() : {};
        } catch {
            return {};
        }
    }

    function getConfig(): any {
        const loginSettings = getLoginSettings();
        return normalizeWxKickoutRelogin({
            ...DEFAULT_WX_KICKOUT_RELOGIN,
            enabled: false,
            ...(loginSettings?.qqKickoutRelogin || {}),
        });
    }

    function isGatewayConfigured(): boolean {
        const s = getLoginSettings();
        return s?.napCatMode === 'gateway' && Boolean(String(s?.napCatEndpoint || '').trim()) && Boolean(String(s?.napCatSignature || '').trim());
    }

    function findAccount(accountId: string): any | null {
        const data = store.getAccounts ? store.getAccounts() : { accounts: [] };
        const list = Array.isArray(data?.accounts) ? data.accounts : [];
        return list.find((a: any) => String(a?.id || '') === accountId) || null;
    }

    function dateKey(): string {
        const d = new Date(now());
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function getCounters(accountId: string): { date: string; attempts: number; failures: number } {
        const today = dateKey();
        const current = recoveryState.get(accountId);
        if (!current || current.date !== today) {
            const fresh = { date: today, attempts: 0, failures: 0 };
            recoveryState.set(accountId, fresh);
            return fresh;
        }
        return current;
    }

    function clearPending(accountId: string, reason = ''): void {
        const id = keyOf(accountId);
        if (!id) return;
        scheduler.clear(`qq_relogin_${id}`);
        pending.delete(id);
        generations.set(id, (generations.get(id) || 0) + 1);
        if (reason) {
            const acc = findAccount(id);
            const name = String(acc?.name || id);
            log('系统', `取消 QQ 自动连回 (${name}): ${reason}`, { accountId: id, accountName: name });
        }
    }

    async function executeRecovery(accountId: string, reason: string, gen: number, epoch: number): Promise<boolean> {
        const id = keyOf(accountId);
        if (!id || gen !== (generations.get(id) || 0) || epoch !== reloginEpoch) return false;
        if (inFlight.has(id)) return inFlight.get(id)!;

        const job = (async () => {
            pending.delete(id);
            const cfg = getConfig();
            if (cfg.enabled !== true || !isGatewayConfigured()) return false;
            const acc = findAccount(id);
            if (!acc || String(acc.platform || '').toLowerCase() !== 'qq') return false;
            if (typeof isAccountRunning === 'function' && isAccountRunning(id)) return false;

            const counters = getCounters(id);
            if (isReloginBudgetExhausted(cfg, counters)) {
                log('警告', `QQ 自动连回达到当日上限或连续失败熔断，已停止自动重试 (${acc.name || id})`, { accountId: id });
                return false;
            }

            counters.attempts += 1;
            const uin = String(acc.uin || acc.qq || '').trim();
            try {
                const issued = await issueCodeViaGateway({ uin });
                if (gen !== (generations.get(id) || 0) || epoch !== reloginEpoch) return false;
                if (typeof isAccountRunning === 'function' && isAccountRunning(id)) return false;

                const updated = store.addOrUpdateAccount({
                    id: acc.id,
                    name: acc.name || issued.nickname || (uin ? `QQ${uin}` : undefined),
                    code: issued.code,
                    platform: 'qq',
                    loginType: 'qq_napcat',
                    ...(issued.uin || uin ? { uin: issued.uin || uin } : {}),
                });
                const savedAcc = updated?.accounts?.find((item: any) => String(item.id) === id) || { ...acc, code: issued.code };
                const started = startWorker(savedAcc);
                counters.failures = 0;
                log('系统', `QQ 被踢自动连回已重新取码并启动 (${savedAcc.name || id}, reason=${reason}, started=${started})`, {
                    accountId: id,
                    accountName: savedAcc.name || id,
                });
                addAccountLog('auto_relogin', `QQ 被踢自动连回已启动 (${reason})`, id, savedAcc.name || id);
                return started;
            } catch (error: any) {
                counters.failures += 1;
                const msg = String(error?.message || error || 'unknown');
                log('错误', `QQ 自动连回取码失败 (${acc.name || id}): ${msg}`, { accountId: id, accountName: acc.name || id });
                addAccountLog('auto_relogin_error', `QQ 自动连回取码失败: ${msg}`, id, acc.name || id);
                return false;
            }
        })().finally(() => {
            inFlight.delete(id);
        });

        inFlight.set(id, job);
        return job;
    }

    function onTerminalEvent(accountId: string, kind: 'kickout' | 'ws_400' | 'disconnect', _payload: any = {}): boolean {
        if (kind !== 'kickout' && kind !== 'ws_400') return false;
        const id = keyOf(accountId);
        if (!id) return false;
        const acc = findAccount(id);
        if (!acc || String(acc.platform || '').toLowerCase() !== 'qq') return false;

        const cfg = getConfig();
        if (cfg.enabled !== true || !isGatewayConfigured()) return false;

        const counters = getCounters(id);
        if (isReloginBudgetExhausted(cfg, counters)) {
            log('警告', `QQ 自动连回已达到今日上限或连续失败熔断 (${acc.name || id})`, { accountId: id });
            return false;
        }

        const delayMs = resolveKickoutDelayMs(cfg, counters.failures, now(), random());
        const nextRunAt = now() + delayMs;
        const gen = (generations.get(id) || 0) + 1;
        generations.set(id, gen);
        const epoch = reloginEpoch;
        pending.set(id, { reason: kind, nextRunAt });

        scheduler.setTimeoutTask(`qq_relogin_${id}`, delayMs, () => {
            void executeRecovery(id, kind, gen, epoch);
        });

        const delayMin = Math.round((delayMs / 60_000) * 10) / 10;
        log('系统', `检测到 QQ 账号被踢/失效 (${kind})，已排程 ${delayMin} 分钟后通过外部桥接网关自动连回 (${acc.name || id})`, {
            accountId: id,
            accountName: acc.name || id,
            nextRunAt,
        });
        addAccountLog('auto_relogin_scheduled', `已排程 ${delayMin} 分钟后自动连回`, id, acc.name || id);
        return true;
    }

    function onManualStart(accountId: string): void {
        clearPending(accountId);
    }

    function onManualStop(accountId: string): void {
        clearPending(accountId, '账号已手动停止');
    }

    function forgetAccount(accountId: string): void {
        const id = keyOf(accountId);
        clearPending(id);
        recoveryState.delete(id);
    }

    function onConfigChanged(): void {
        const cfg = getConfig();
        if (cfg.enabled !== true || !isGatewayConfigured()) {
            reloginEpoch += 1;
            for (const id of [...pending.keys()]) {
                clearPending(id, cfg.enabled !== true ? '自动连回已关闭' : '外部桥接网关未配置');
            }
        }
    }

    function getStatus(accountId: string): any {
        const id = keyOf(accountId);
        const cfg = getConfig();
        const gatewayReady = isGatewayConfigured();
        const p = id ? pending.get(id) : undefined;
        const counters = id ? getCounters(id) : { attempts: 0, failures: 0 };
        const acc = id ? findAccount(id) : null;
        return {
            enabled: cfg.enabled === true,
            gatewayReady,
            isQqAccount: Boolean(acc && String(acc.platform || '').toLowerCase() === 'qq'),
            pending: Boolean(p),
            nextRunAt: p?.nextRunAt || 0,
            attemptsToday: counters.attempts,
            failures: counters.failures,
            blocked: isReloginBudgetExhausted(cfg, counters),
        };
    }

    return {
        onTerminalEvent,
        onManualStart,
        onManualStop,
        forgetAccount,
        onConfigChanged,
        getStatus,
    };
}

module.exports = { createQqKickoutRecoveryService };
