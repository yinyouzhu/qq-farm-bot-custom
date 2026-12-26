const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const test = require('node:test');

process.env.NAPCAT_TOKEN = 'test-napcat-token';
process.env.GATEWAY_SIGNATURE = 'test-gateway-secret';

async function invoke(handler, method, url, headers = {}, bodyObj) {
    const raw = bodyObj === undefined ? '' : JSON.stringify(bodyObj);
    const req = Readable.from(raw ? [Buffer.from(raw)] : []);
    req.method = method;
    req.url = url;
    req.headers = headers;

    let statusCode = 200;
    let payloadText = '';
    const res = {
        writeHead(code) {
            statusCode = code;
        },
        end(chunk) {
            payloadText = String(chunk || '');
        },
    };
    await handler(req, res);
    return { status: statusCode, data: JSON.parse(payloadText) };
}

test('napcat-gateway handles signature auth, QR login, and kickout code reissue', async () => {
    const { handleGatewayRequest } = await import('../../napcat-gateway/server.mjs');
    const originalFetch = globalThis.fetch;
    let isLoggedIn = false;
    let logoutCalled = false;

    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const body = init.body ? JSON.parse(init.body) : {};
        const okJson = (data) => ({
            ok: true,
            status: 200,
            text: async () => JSON.stringify(data),
        });

        if (u.endsWith('/api/auth/login')) {
            return okJson({ code: 0, data: { Credential: 'cred-123' } });
        }
        if (u.endsWith('/api/QQLogin/CheckLoginStatus')) {
            return okJson({ code: 0, data: { isLogin: isLoggedIn, isOffline: false } });
        }
        if (u.endsWith('/api/QQLogin/RefreshQRcode')) {
            return okJson({ code: 0, data: {} });
        }
        if (u.endsWith('/api/QQLogin/GetQQLoginQrcode')) {
            return okJson({ code: 0, data: { qrcode: 'https://xui.ptlogin2.qq.com/qr/test' } });
        }
        if (u.endsWith('/api/QQLogin/GetQQLoginInfo')) {
            return okJson({ code: 0, data: { uin: '10086', nickname: '测试QQ' } });
        }
        if (u.endsWith('/plugin/qq-miniapp-openauth/api/status')) {
            return okJson({ ok: true, ready: true });
        }
        if (u.endsWith('/plugin/qq-miniapp-openauth/api/miniapp')) {
            return okJson({ ok: true, code: `code-${body.appId}`, uin: '10086', nickname: '测试QQ' });
        }
        if (u.endsWith('/plugin/qq-miniapp-openauth/api/logout')) {
            logoutCalled = true;
            isLoggedIn = false;
            return okJson({ ok: true, loggedOut: true });
        }
        throw new Error(`Unexpected fetch URL: ${u}`);
    };

    try {
        const health = await invoke(handleGatewayRequest, 'GET', '/health');
        assert.equal(health.status, 200);
        assert.equal(health.data.ok, true);

        const noSig = await invoke(handleGatewayRequest, 'POST', '/api/qq/login/qrcode', {}, {});
        assert.equal(noSig.data.ok, false);
        assert.equal(noSig.data.code, 'SIGNATURE_REQUIRED');

        const badSig = await invoke(handleGatewayRequest, 'POST', '/api/qq/login/qrcode', { 'x-api-signature': 'wrong' }, {});
        assert.equal(badSig.data.ok, false);
        assert.equal(badSig.data.code, 'INVALID_SIGNATURE');

        const sigHeader = { 'x-api-signature': 'test-gateway-secret' };
        const qr = await invoke(handleGatewayRequest, 'POST', '/api/qq/login/qrcode', sigHeader, { refresh: false });
        assert.equal(qr.data.ok, true);
        assert.equal(qr.data.task.status, 'waiting_scan');
        assert.equal(qr.data.task.qrImage, 'https://xui.ptlogin2.qq.com/qr/test');

        isLoggedIn = true;
        const st = await invoke(handleGatewayRequest, 'POST', '/api/qq/login/status', sigHeader, { taskId: qr.data.task.id });
        assert.equal(st.data.ok, true);
        assert.equal(st.data.task.status, 'confirmed');

        const codeRes = await invoke(handleGatewayRequest, 'POST', '/api/qq/miniapp/code', sigHeader, { taskId: qr.data.task.id, appId: '1112386029' });
        assert.equal(codeRes.data.ok, true);
        assert.equal(codeRes.data.code, 'code-1112386029');
        assert.equal(codeRes.data.uin, '10086');
        assert.equal(logoutCalled, false);

        // Kickout recovery path (no taskId)
        const reissue = await invoke(handleGatewayRequest, 'POST', '/api/qq/miniapp/code', sigHeader, { uin: '10086', appId: '1112386029' });
        assert.equal(reissue.data.ok, true);
        assert.equal(reissue.data.code, 'code-1112386029');

        const mismatch = await invoke(handleGatewayRequest, 'POST', '/api/qq/miniapp/code', sigHeader, { uin: '99999', appId: '1112386029' });
        assert.equal(mismatch.data.ok, false);
        assert.equal(mismatch.data.code, 'UIN_MISMATCH');

        // Quick-login fallback when NapCat was kicked offline (isLoggedIn = false)
        isLoggedIn = false;
        const quickLoginCalls = [];
        let restartCalled = false;
        const prevFetch = globalThis.fetch;
        globalThis.fetch = async (url, init = {}) => {
            if (String(url).endsWith('/api/QQLogin/SetQuickLoginQQ')) {
                const body = JSON.parse(init.body || '{}');
                quickLoginCalls.push(body.uin);
                return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: {} }) };
            }
            if (String(url).endsWith('/api/QQLogin/RestartNapCat')) {
                restartCalled = true;
                setTimeout(() => { isLoggedIn = true; }, 5);
                return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: {} }) };
            }
            return prevFetch(url, init);
        };
        const quickReissue = await invoke(handleGatewayRequest, 'POST', '/api/qq/miniapp/code', sigHeader, {
            uin: '10086',
            appId: '1112386029',
            quickLoginPollMs: 10,
        });
        assert.equal(restartCalled, true);
        assert.deepEqual(quickLoginCalls, ['10086', '', '']);
        assert.equal(quickReissue.data.ok, true);
        assert.equal(quickReissue.data.code, 'code-1112386029');

        // loginPhase === 'offline' recovery when fetching QR code
        let loginPhase = 'offline';
        let offlineRestartCount = 0;
        const prevFetch2 = globalThis.fetch;
        globalThis.fetch = async (url, init = {}) => {
            if (String(url).endsWith('/api/QQLogin/CheckLoginStatus')) {
                return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { isLogin: false, isOffline: false, loginPhase } }) };
            }
            if (String(url).endsWith('/api/QQLogin/RestartNapCat')) {
                offlineRestartCount += 1;
                loginPhase = 'waiting_qrcode';
                return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: {} }) };
            }
            return prevFetch2(url, init);
        };
        const qrAfterOffline = await invoke(handleGatewayRequest, 'POST', '/api/qq/login/qrcode', sigHeader, { refresh: false });
        assert.equal(offlineRestartCount, 1);
        assert.equal(qrAfterOffline.data.ok, true);
        assert.equal(qrAfterOffline.data.task.status, 'waiting_scan');
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});
