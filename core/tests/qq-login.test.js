const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const axios = require('axios').default;
const store = require('../dist/models/store');
const { qrToSvgDataUrl } = require('../dist/utils/qr-svg');
const {
    createLoginTask,
    queryLoginStatus,
    getMiniappCode,
    cancelLoginTask,
    QQ_MINIAPP_APP_ID,
} = require('../dist/services/qq-login/service');

describe('qrToSvgDataUrl', () => {
    it('encodes a URL into a base64 SVG data URL', () => {
        const dataUrl = qrToSvgDataUrl('https://xui.ptlogin2.qq.com/ssl/qrshow?appid=12345&t=0.5');
        assert.ok(dataUrl.startsWith('data:image/svg+xml;base64,'));
        const svg = Buffer.from(dataUrl.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
        assert.ok(svg.startsWith('<svg '));
        assert.ok(svg.endsWith('</svg>'));
    });
});

describe('qq-login service', () => {
    const origGetLoginSettings = store.getLoginSettings;
    const origRequest = axios.request;
    const origPost = axios.post;

    beforeEach(() => {
        store.getLoginSettings = () => ({
            wechatQrLogin: true,
            qqQrLogin: true,
            napCatMode: 'napcat',
            napCatEndpoint: 'http://127.0.0.1:6099',
            napCatSignature: 'secret-token',
            wxKickoutRelogin: { enabled: true, delayMinutes: 0, dailyLimit: 5, validUntil: '' },
        });
    });

    afterEach(() => {
        store.getLoginSettings = origGetLoginSettings;
        axios.request = origRequest;
        axios.post = origPost;
    });

    it('completes full NapCat direct QR login flow', async () => {
        const calls = [];
        let loggedIn = false;
        axios.request = async (opts) => {
            calls.push({ method: opts.method, url: opts.url, headers: opts.headers, data: opts.data });
            if (opts.url.endsWith('/api/auth/login')) {
                const expectedHash = crypto.createHash('sha256').update('secret-token.napcat').digest('hex');
                assert.equal(opts.data.hash, expectedHash);
                return { status: 200, data: { code: 0, data: { Credential: 'cred-1' } } };
            }
            if (opts.url.endsWith('/api/QQLogin/CheckLoginStatus')) {
                return { status: 200, data: { code: 0, data: { isLogin: loggedIn, isOffline: false, status: loggedIn ? '' : 'waiting' } } };
            }
            if (opts.url.endsWith('/api/QQLogin/GetQQLoginQrcode')) {
                return { status: 200, data: { code: 0, data: { qrcode: 'https://xui.ptlogin2.qq.com/ssl/qrshow?id=test' } } };
            }
            if (opts.url.endsWith('/api/QQLogin/GetQQLoginInfo')) {
                return { status: 200, data: { code: 0, data: { uin: '10001', nickname: '测试农友' } } };
            }
            if (opts.url.endsWith('/plugin/qq-miniapp-openauth/api/status')) {
                assert.equal(opts.headers.Authorization, 'Bearer secret-token');
                return { status: 200, data: { ok: true, ready: true } };
            }
            if (opts.url.endsWith('/plugin/qq-miniapp-openauth/api/miniapp')) {
                assert.equal(opts.data.appId, QQ_MINIAPP_APP_ID);
                return { status: 200, data: { ok: true, code: 'miniapp-code-123', uin: '10001', nickname: '测试农友' } };
            }
            if (opts.url.endsWith('/api/QQLogin/SetQuickLoginQQ')) {
                return { status: 200, data: { code: 0 } };
            }
            if (opts.url.endsWith('/plugin/qq-miniapp-openauth/api/logout')) {
                loggedIn = false;
                return { status: 200, data: { ok: true, loggedOut: true } };
            }
            return { status: 404, data: {} };
        };

        const task = await createLoginTask();
        assert.ok(task.taskId);
        assert.equal(task.status, 'waiting_scan');
        assert.ok(task.qrImage.startsWith('data:image/svg+xml;base64,'));

        const waiting = await queryLoginStatus(task.taskId);
        assert.equal(waiting.status, 'waiting_scan');

        loggedIn = true;
        const confirmed = await queryLoginStatus(task.taskId);
        assert.equal(confirmed.status, 'confirmed');

        const codeRes = await getMiniappCode(task.taskId);
        assert.equal(codeRes.code, 'miniapp-code-123');
        assert.equal(codeRes.uin, '10001');
        assert.equal(codeRes.nickname, '测试农友');

        await new Promise(resolve => setTimeout(resolve, 350));
        assert.ok(calls.some(c => c.url.endsWith('/plugin/qq-miniapp-openauth/api/logout')));

        const refreshed = await createLoginTask(true);
        assert.ok(refreshed.taskId);
        assert.ok(calls.some(c => c.url.endsWith('/api/QQLogin/RefreshQRcode')));
    });

    it('supports legacy gateway mode when napCatMode is gateway', async () => {
        store.getLoginSettings = () => ({
            wechatQrLogin: true,
            qqQrLogin: true,
            napCatMode: 'gateway',
            napCatEndpoint: 'http://127.0.0.1:8080',
            napCatSignature: 'gw-sig',
            wxKickoutRelogin: { enabled: true, delayMinutes: 0, dailyLimit: 5, validUntil: '' },
        });

        axios.post = async (url, body, opts) => {
            assert.equal(opts.headers['X-API-Signature'], 'gw-sig');
            if (url.endsWith('/api/qq/login/qrcode')) {
                return { data: { ok: true, task: { id: 'gw-1', status: 'waiting_scan', qrImage: 'data:image/png;base64,abc', expiresAt: 9999999999999 } } };
            }
            if (url.endsWith('/api/qq/login/status')) {
                return { data: { ok: true, task: { id: 'gw-1', status: 'confirmed', qrImage: 'data:image/png;base64,abc', expiresAt: 9999999999999 } } };
            }
            if (url.endsWith('/api/qq/miniapp/code')) {
                assert.equal(body.appId, QQ_MINIAPP_APP_ID);
                return { data: { ok: true, code: 'gw-code', uin: '20002', nickname: '网关用户' } };
            }
            if (url.endsWith('/api/qq/logout')) {
                return { data: { ok: true } };
            }
            throw new Error(`Unexpected URL: ${url}`);
        };

        const task = await createLoginTask();
        assert.equal(task.taskId, 'gw-1');
        const status = await queryLoginStatus('gw-1');
        assert.equal(status.status, 'confirmed');
        const res = await getMiniappCode('gw-1');
        assert.equal(res.code, 'gw-code');
        await cancelLoginTask('gw-1');
    });
});
