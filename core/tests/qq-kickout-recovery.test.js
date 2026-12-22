const assert = require('node:assert/strict');
const test = require('node:test');

const { createQqKickoutRecoveryService } = require('../dist/runtime/qq-kickout-recovery');

test('qqKickoutRecovery schedules and restarts QQ account via external gateway on kickout', async () => {
    const accounts = [{ id: '1', name: '大熊', platform: 'qq', uin: '365225174', code: 'old-code' }];
    const started = [];
    let scheduledCb = null;

    const mockStore = {
        getLoginSettings: () => ({
            qqQrLogin: true,
            napCatMode: 'gateway',
            napCatEndpoint: 'http://127.0.0.1:8080',
            napCatSignature: 'sig-1',
            qqKickoutRelogin: { enabled: true, delayMinutes: 1, dailyLimit: 5, validUntil: '' },
        }),
        getAccounts: () => ({ accounts }),
        addOrUpdateAccount: (patch) => {
            const idx = accounts.findIndex(a => a.id === patch.id);
            if (idx >= 0) accounts[idx] = { ...accounts[idx], ...patch };
            return { accounts };
        },
    };

    const recovery = createQqKickoutRecoveryService({
        store: mockStore,
        startWorker: (acc) => {
            started.push(acc);
            return true;
        },
        isAccountRunning: () => false,
        issueCodeViaGateway: async ({ uin }) => {
            assert.equal(uin, '365225174');
            return { code: 'fresh-code-999', uin: '365225174', nickname: '大熊' };
        },
        scheduler: {
            setTimeoutTask: (_name, _delay, fn) => { scheduledCb = fn; },
            clear: () => { scheduledCb = null; },
        },
        now: () => 1_700_000_000_000,
    });

    const scheduled = recovery.onTerminalEvent('1', 'kickout');
    assert.equal(scheduled, true);
    assert.equal(typeof scheduledCb, 'function');
    assert.equal(recovery.getStatus('1').pending, true);

    await scheduledCb();
    assert.equal(started.length, 1);
    assert.equal(started[0].code, 'fresh-code-999');
    assert.equal(recovery.getStatus('1').pending, false);
});

test('qqKickoutRecovery skips when not in gateway mode or disabled', () => {
    const recovery = createQqKickoutRecoveryService({
        store: {
            getLoginSettings: () => ({
                napCatMode: 'napcat',
                qqKickoutRelogin: { enabled: true, delayMinutes: 0, dailyLimit: 5, validUntil: '' },
            }),
            getAccounts: () => ({ accounts: [{ id: '1', platform: 'qq' }] }),
        },
        startWorker: () => true,
        issueCodeViaGateway: async () => ({ code: 'x' }),
    });

    assert.equal(recovery.onTerminalEvent('1', 'kickout'), false);
    assert.equal(recovery.getStatus('1').gatewayReady, false);
});
