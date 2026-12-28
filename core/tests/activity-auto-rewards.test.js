const assert = require('node:assert/strict');
const test = require('node:test');

const { loadProto, types } = require('../dist/utils/proto');
const network = require('../dist/utils/network');
const activityAutoRewards = require('../dist/services/activity-auto-rewards');

test('performActivityAutoRewards claims daily signin, task, and annual report rewards', async () => {
    await loadProto();
    activityAutoRewards._resetForTest();

    const ops = [];
    const origSendMsgAsync = network.sendMsgAsync;
    network.sendMsgAsync = async (service, method, body) => {
        if (method === 'List') {
            const signinBuf = types.DailySigninActivityListReply.encode(types.DailySigninActivityListReply.create({
                activities: [{
                    activity: { activity_id: 301, name: '餐厅七日签到' },
                    daily_signin: { claimed_today: false },
                }],
            })).finish();
            const restBuf = types.ActivityListReply.encode(types.ActivityListReply.create({
                activities: [
                    {
                        activity: { activity_id: 222, name: '爆单任务' },
                        task: {
                            tasks: [{ task_id: 11, status: 1 }, { task_id: 12, status: 2 }],
                            tiers: [{ tier_id: 5, status: 1 }],
                        },
                        invite_friend: { tiers: [{ tier_id: 7, status: 1 }] },
                        global_count: { tiers: [{ tier_id: 9, status: 1 }] },
                    },
                    {
                        activity: { activity_id: 311, name: '餐厅重逢' },
                        invite_gift: {
                            tiers: [{ tier_id: 1, status: 1 }],
                            my_invitee_type: 1,
                            buff_expire_at: 0,
                        },
                    },
                    {
                        activity: { activity_id: 214, name: '年度报告' },
                        report: { rewards: [{ reward_id: 99, claimed: false }] },
                    },
                    {
                        activity: { activity_id: 910, type: 91, name: '大事件' },
                    },
                    {
                        activity: { activity_id: 610, type: 61, name: '故友重逢' },
                    },
                    {
                        activity: { activity_id: 3010, type: 301, name: '开业大吉-餐厅七日签到' },
                        newbie_open: {
                            signin_days: [{ day: 1, state: 2 }, { day: 2, state: 1 }],
                            month_card_granted: false,
                        },
                    },
                ],
            })).finish();
            return { body: Buffer.concat([Buffer.from(signinBuf), Buffer.from(restBuf)]) };
        }
        if (method === 'Operate') {
            const base = types.DailySigninOperateRequest.decode(body);
            ops.push({ activityId: Number(base.activity_id), operateType: Number(base.operate_type) });
            return { body: Buffer.alloc(0) };
        }
        throw new Error(`Unexpected RPC: ${service}.${method}`);
    };

    try {
        const count = await activityAutoRewards.performActivityAutoRewards(true);
        assert.equal(count, 13);
        assert.deepEqual(ops, [
            { activityId: 301, operateType: 4 },
            { activityId: 222, operateType: 82 },
            { activityId: 222, operateType: 83 },
            { activityId: 222, operateType: 84 },
            { activityId: 222, operateType: 85 },
            { activityId: 311, operateType: 110 },
            { activityId: 311, operateType: 112 },
            { activityId: 214, operateType: 124 },
            { activityId: 910, operateType: 21 },
            { activityId: 610, operateType: 19 },
            { activityId: 610, operateType: 20 },
            { activityId: 3010, operateType: 77 },
            { activityId: 3010, operateType: 78 },
        ]);
    } finally {
        network.sendMsgAsync = origSendMsgAsync;
        activityAutoRewards._resetForTest();
    }
});
