const assert = require('node:assert/strict');
const test = require('node:test');

const { createLogReminderService } = require('../dist/runtime/log-reminder');

test('logReminder pushes log entries sequentially when enabled and skips skipLogPush entries', async () => {
    const sent = [];
    const logged = [];
    const mockStore = {
        getLogReminder: () => ({
            enabled: true,
            channel: 'feishu',
            endpoint: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook',
            token: '',
            secret: 'sec-1',
            title: '运行日志提醒',
        }),
    };

    const service = createLogReminderService({
        store: mockStore,
        sendPushooMessage: async (payload) => {
            sent.push(payload);
            return { ok: true, code: '0', msg: 'ok' };
        },
        log: (tag, msg, extra) => logged.push({ tag, msg, extra }),
    });

    service.pushLogEntry({ tag: '农场', msg: '收获了 3 块地', ts: 1_700_000_000_000 }, '1', '大熊');
    service.pushLogEntry({ tag: '错误', msg: '内部日志推送失败', meta: { skipLogPush: true } }, '1', '大熊');

    await new Promise(resolve => setTimeout(resolve, 30));

    assert.equal(sent.length, 1);
    assert.equal(sent[0].channel, 'feishu');
    assert.equal(sent[0].title, '运行日志提醒 · 大熊');
    assert.match(sent[0].content, /\[农场\] \[大熊\] 收获了 3 块地/);
    assert.equal(logged.length, 0);
});

test('logReminder does not push when disabled', async () => {
    const sent = [];
    const service = createLogReminderService({
        store: {
            getLogReminder: () => ({ enabled: false, channel: 'feishu', endpoint: 'https://open.feishu.cn/open-apis/bot/v2/hook/test' }),
        },
        sendPushooMessage: async (payload) => {
            sent.push(payload);
            return { ok: true };
        },
    });

    service.pushLogEntry({ tag: '系统', msg: 'hello' }, '1', '大熊');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(sent.length, 0);
});
