const assert = require('node:assert/strict');
const test = require('node:test');

const { loadProto, types } = require('../dist/utils/proto');
const network = require('../dist/utils/network');
const redpacket = require('../dist/services/redpacket');

test('performDailyRedPackets claims only claimable packets and marks done', async () => {
    await loadProto();
    redpacket._resetForTest();

    const calls = [];
    const origSendMsgAsync = network.sendMsgAsync;
    network.sendMsgAsync = async (service, method, body) => {
        calls.push({ service, method });
        if (method === 'GetTodayClaimStatus') {
            return {
                body: types.GetTodayClaimStatusReply.encode(types.GetTodayClaimStatusReply.create({
                    infos: [
                        { id: 1, can_claim: false },
                        { id: 2, can_claim: true },
                    ],
                })).finish(),
            };
        }
        if (method === 'ClaimRedPacket') {
            const req = types.ClaimRedPacketRequest.decode(body);
            assert.equal(req.id, 2);
            return {
                body: types.ClaimRedPacketReply.encode(types.ClaimRedPacketReply.create({
                    status: 1,
                    item: { id: 1001, count: 500 },
                })).finish(),
            };
        }
        throw new Error(`Unexpected RPC: ${service}.${method}`);
    };

    try {
        const claimed = await redpacket.performDailyRedPackets(true);
        assert.equal(claimed, true);
        assert.deepEqual(calls.map(c => c.method), ['GetTodayClaimStatus', 'ClaimRedPacket']);
        const state = redpacket.getRedPacketDailyState();
        assert.equal(state.doneToday, true);
        assert.equal(state.result, 'ok');

        // Repeated non-forced run today should be skipped
        const second = await redpacket.performDailyRedPackets(false);
        assert.equal(second, false);
        assert.equal(calls.length, 2);
    } finally {
        network.sendMsgAsync = origSendMsgAsync;
        redpacket._resetForTest();
    }
});
