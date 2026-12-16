export {};

const { formatSystemDateTime24 } = require('../utils/utils');

const MAX_QUEUE_SIZE = 100;

interface LogReminderOptions {
    store: any;
    sendPushooMessage: (payload: any) => Promise<any>;
    log?: (tag: string, msg: string, extra?: any) => void;
}

function createLogReminderService(options: LogReminderOptions) {
    const { store, sendPushooMessage, log } = options;
    const queue: Array<{ title: string; content: string }> = [];
    let draining = false;

    function resolveConfig(): any | null {
        const cfg = store.getLogReminder ? store.getLogReminder() : null;
        if (!cfg || cfg.enabled !== true) return null;

        const channel = String(cfg.channel || '').trim().toLowerCase();
        const endpoint = String(cfg.endpoint || '').trim();
        const token = String(cfg.token || '').trim();
        const secret = String(cfg.secret || '').trim();
        if (!channel) return null;
        if (channel === 'webhook' && !endpoint) return null;
        if (channel === 'dingtalk' && !endpoint && !token) return null;
        if (channel === 'feishu' && !endpoint && !token) return null;
        if (channel !== 'webhook' && channel !== 'dingtalk' && channel !== 'feishu' && !token) return null;

        return {
            channel,
            endpoint,
            token,
            secret,
            title: String(cfg.title || '运行日志提醒').trim() || '运行日志提醒',
        };
    }

    async function drain(): Promise<void> {
        if (draining) return;
        draining = true;
        try {
            while (queue.length > 0) {
                const item = queue.shift()!;
                const cfg = resolveConfig();
                if (!cfg) {
                    queue.length = 0;
                    break;
                }
                try {
                    const ret = await sendPushooMessage({
                        channel: cfg.channel,
                        endpoint: cfg.endpoint,
                        token: cfg.token,
                        secret: cfg.secret,
                        title: item.title,
                        content: item.content,
                    });
                    if (!ret?.ok && typeof log === 'function') {
                        log('错误', `日志提醒发送失败: ${ret?.msg || 'unknown'}`, { skipLogPush: true });
                    }
                } catch (error: any) {
                    if (typeof log === 'function') {
                        log('错误', `日志提醒发送异常: ${error?.message || String(error)}`, { skipLogPush: true });
                    }
                }
            }
        } finally {
            draining = false;
        }
    }

    function pushLogEntry(entry: any, accountId = '', accountName = ''): void {
        if (!entry || entry?.meta?.skipLogPush === true || entry?.skipLogPush === true) return;
        const cfg = resolveConfig();
        if (!cfg) return;

        const msg = String(entry.msg || entry.message || '').trim();
        if (!msg) return;

        const tag = String(entry.tag || '系统').trim() || '系统';
        const acc = String(accountName || entry.accountName || accountId || entry.accountId || '').trim();
        const ts = Number.isFinite(Number(entry.ts)) ? formatSystemDateTime24(Number(entry.ts)) : formatSystemDateTime24();
        const title = acc ? `${cfg.title} · ${acc}` : cfg.title;
        const content = `[${ts}] [${tag}] ${acc ? `[${acc}] ` : ''}${msg}`;

        if (queue.length >= MAX_QUEUE_SIZE) {
            queue.shift();
        }
        queue.push({ title, content });
        void drain();
    }

    return { pushLogEntry };
}

module.exports = { createLogReminderService };
