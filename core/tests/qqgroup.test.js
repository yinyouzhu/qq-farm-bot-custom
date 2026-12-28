const assert = require('node:assert/strict');
const test = require('node:test');

const { loadProto, types } = require('../dist/utils/proto');
const { CONFIG } = require('../dist/config/config');
const network = require('../dist/utils/network');
const qqgroup = require('../dist/services/qqgroup');

test('performQQGroupReward claims reward when bound on qq and skips on wx', async () => {
    await loadProto();
    qqgroup._resetForTest();
    const origPlatform = CONFIG.platform;
    const origSendMsgAsync = network.sendMsgAsync;

    try {
        CONFIG.platform = 'wx';
        const wxResult = await qqgroup.performQQGroupReward(true);
        assert.equal(wxResult, false);

        CONFIG.platform = 'qq';
        const calls = [];
        network.sendMsgAsync = async (service, method) => {
            calls.push({ service, method });
            if (method === 'GetBindInfo') {
                return {
                    body: types.QQGroupGetBindInfoReply.encode(types.QQGroupGetBindInfoReply.create({
                        community: { openid: 'group_001', name: '测试农场群' },
                        binded_at: 1700000000,
                        reward_claimed: false,
                    })).finish(),
                };
            }
            if (method === 'ClaimCommunityReward') {
                return {
                    body: types.QQGroupClaimCommunityRewardReply.encode(types.QQGroupClaimCommunityRewardReply.create({
                        rewards: [{ id: 1001, count: 888 }],
                    })).finish(),
                };
            }
            throw new Error(`Unexpected RPC: ${service}.${method}`);
        };

        const claimed = await qqgroup.performQQGroupReward(true);
        assert.equal(claimed, true);
        assert.deepEqual(calls.map(c => c.method), ['GetBindInfo', 'ClaimCommunityReward']);
        const state = qqgroup.getQQGroupDailyState();
        assert.equal(state.doneToday, true);
        assert.equal(state.bound, true);
        assert.equal(state.communityName, '测试农场群');
    } finally {
        CONFIG.platform = origPlatform;
        network.sendMsgAsync = origSendMsgAsync;
        qqgroup._resetForTest();
    }
});
