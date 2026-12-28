export {};
/**
 * 通用活动自动领奖（七日签到含餐厅七日签到 301 / 通用活动任务 / 年度报告奖励 214）
 */

const network = require('../utils/network');
const { types } = require('../utils/proto');
const { log, toNum, getSystemDateKey } = require('../utils/utils');

const DAILY_KEY = 'activity_auto_rewards';
const CHECK_COOLDOWN_MS = 10 * 60 * 1000;

const OP_DAILY_SIGNIN_CLAIM = 4;
const OP_FRIEND_RECALL_CLAIM_RECALL_REWARD = 19;
const OP_FRIEND_RECALL_CLAIM_RETURN_GIFT = 20;
const OP_MEGA_EVENT_CLAIM_ALL = 21;
const OP_NEWBIE_OPEN_SIGNIN_CLAIM = 77;
const OP_NEWBIE_OPEN_MONTH_CARD_GRANT = 78;
const OP_TASK_CLAIM = 82;
const OP_TASK_TIER_CLAIM = 83;
const OP_INVITE_FRIEND_TIER_CLAIM = 84;
const OP_GLOBAL_COUNT_CLAIM_TIER = 85;
const OP_INVITE_GIFT_CLAIM_ALL = 110;
const OP_INVITE_GIFT_CLAIM_SELF = 112;
const OP_REPORT_CLAIM_REWARD = 124;

let doneDateKey = '';
let lastCheckAt = 0;
let lastClaimAt = 0;
let lastResult = '';
let lastError = '';

function markDoneToday(): void {
    doneDateKey = getSystemDateKey();
}

function isDoneToday(): boolean {
    return doneDateKey === getSystemDateKey();
}

function collectNodes(nodes: any[], out: any[] = []): any[] {
    for (const node of (Array.isArray(nodes) ? nodes : [])) {
        if (!node) continue;
        out.push(node);
        if (Array.isArray(node.children) && node.children.length > 0) {
            collectNodes(node.children, out);
        }
    }
    return out;
}

async function performActivityAutoRewards(force: boolean = false): Promise<number> {
    const now = Date.now();
    if (!force && isDoneToday()) return 0;
    if (!force && now - lastCheckAt < CHECK_COOLDOWN_MS) return 0;
    lastCheckAt = now;

    try {
        const listReq = types.ActivityListRequest.encode(
            types.ActivityListRequest.create({ game_scene_id: 1 }),
        ).finish();
        const { body: listBody } = await network.sendMsgAsync(
            'gamepb.activitypb.ActivityService',
            'List',
            listBodyOrReq(listReq),
        );

        const listReply = types.ActivityListReply.decode(listBody);
        const signinReply = types.DailySigninActivityListReply.decode(listBody);

        const allNodes = collectNodes(listReply?.activities || []);
        const signinNodes = collectNodes(signinReply?.activities || []);

        let claimedCount = 0;

        // 1. 通用七日签到（含餐厅七日签到 RT_SEVEN_DAY_SIGNIN = 301）
        for (const node of signinNodes) {
            const actId = toNum(node?.activity?.activity_id);
            const title = String(node?.activity?.name || `活动#${actId}`);
            if (actId <= 0 || /青梅/.test(title)) continue;
            if (node?.daily_signin && node.daily_signin.claimed_today === false) {
                try {
                    const opBody = types.DailySigninOperateRequest.encode(
                        types.DailySigninOperateRequest.create({
                            activity_id: actId,
                            operate_type: OP_DAILY_SIGNIN_CLAIM,
                            daily_signin_claim: { reward_id: 1 },
                        }),
                    ).finish();
                    await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                    claimedCount += 1;
                    log('活动', `自动完成「${title}」每日签到`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId });
                } catch {
                    // Ignore activities whose 103 field is non-signin (e.g. qingmei_daily_seed).
                }
            }
        }

        // 2. 通用活动任务（ActivityBodyTask, status === 1 可领）
        for (const node of allNodes) {
            const actId = toNum(node?.activity?.activity_id);
            const title = String(node?.activity?.name || `活动#${actId}`);
            const tasks = Array.isArray(node?.task?.tasks) ? node.task.tasks : [];
            for (const task of tasks) {
                const taskId = toNum(task?.task_id);
                const status = toNum(task?.status);
                if (actId > 0 && taskId > 0 && status === 1) {
                    try {
                        const opBody = types.ActivityTaskClaimRequest.encode(
                            types.ActivityTaskClaimRequest.create({
                                activity_id: actId,
                                operate_type: OP_TASK_CLAIM,
                                task_claim: { task_id: taskId },
                            }),
                        ).finish();
                        await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                        claimedCount += 1;
                        log('活动', `自动领取「${title}」任务奖励 #${taskId}`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId, taskId });
                    } catch {
                        // Ignore unclaimable task errors.
                    }
                }
            }

            // 2b. 通用活动任务阶梯奖励（TaskTierInfo, status === 1 可领）
            const taskTiers = Array.isArray(node?.task?.tiers) ? node.task.tiers : [];
            for (const tier of taskTiers) {
                const tierId = toNum(tier?.tier_id);
                const status = toNum(tier?.status);
                if (actId > 0 && tierId > 0 && status === 1) {
                    try {
                        const opBody = types.ActivityTaskTierClaimRequest.encode(
                            types.ActivityTaskTierClaimRequest.create({
                                activity_id: actId,
                                operate_type: OP_TASK_TIER_CLAIM,
                                task_tier_claim: { tier_id: tierId },
                            }),
                        ).finish();
                        await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                        claimedCount += 1;
                        log('活动', `自动领取「${title}」阶段奖励 #${tierId}`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId, tierId });
                    } catch {
                        // Ignore unclaimable tier errors.
                    }
                }
            }

            // 2c. 邀友阶段奖励（ActivityBodyInviteFriend, status === 1 可领）
            const inviteFriendTiers = Array.isArray(node?.invite_friend?.tiers) ? node.invite_friend.tiers : [];
            for (const tier of inviteFriendTiers) {
                const tierId = toNum(tier?.tier_id);
                if (actId > 0 && tierId > 0 && toNum(tier?.status) === 1) {
                    try {
                        const opBody = types.ActivityInviteFriendTierClaimRequest.encode(
                            types.ActivityInviteFriendTierClaimRequest.create({
                                activity_id: actId,
                                operate_type: OP_INVITE_FRIEND_TIER_CLAIM,
                                invite_friend_tier_claim: { tier_id: tierId },
                            }),
                        ).finish();
                        await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                        claimedCount += 1;
                        log('活动', `自动领取「${title}」邀友阶段奖励 #${tierId}`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId, tierId });
                    } catch {
                        // Ignore unclaimable invite friend tier errors.
                    }
                }
            }

            // 2d. 全服计数阶段奖励（ActivityBodyGlobalCount, status === 1 可领）
            const globalCountTiers = Array.isArray(node?.global_count?.tiers) ? node.global_count.tiers : [];
            for (const tier of globalCountTiers) {
                const tierId = toNum(tier?.tier_id);
                if (actId > 0 && tierId > 0 && toNum(tier?.status) === 1) {
                    try {
                        const opBody = types.ActivityGlobalCountClaimTierRequest.encode(
                            types.ActivityGlobalCountClaimTierRequest.create({
                                activity_id: actId,
                                operate_type: OP_GLOBAL_COUNT_CLAIM_TIER,
                                global_count_claim_tier: { tier_id: tierId },
                            }),
                        ).finish();
                        await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                        claimedCount += 1;
                        log('活动', `自动领取「${title}」全服进度奖励 #${tierId}`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId, tierId });
                    } catch {
                        // Ignore unclaimable global count tier errors.
                    }
                }
            }

            // 3. 餐厅重逢 / 邀请有礼（ActivityBodyInviteGift）
            const inviteGiftTiers = Array.isArray(node?.invite_gift?.tiers) ? node.invite_gift.tiers : [];
            if (actId > 0 && inviteGiftTiers.some((t: any) => toNum(t?.status) === 1)) {
                try {
                    const opBody = types.ActivityInviteGiftClaimAllRequest.encode(
                        types.ActivityInviteGiftClaimAllRequest.create({
                            activity_id: actId,
                            operate_type: OP_INVITE_GIFT_CLAIM_ALL,
                            invite_gift_claim_all: {},
                        }),
                    ).finish();
                    await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                    claimedCount += 1;
                    log('活动', `自动领取「${title}」邀友/重逢阶段奖励`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId });
                } catch {
                    // Ignore unclaimable invite gift tier errors.
                }
            }
            if (actId > 0 && toNum(node?.invite_gift?.my_invitee_type) > 0 && toNum(node?.invite_gift?.buff_expire_at) === 0) {
                try {
                    const opBody = types.ActivityInviteGiftClaimSelfRequest.encode(
                        types.ActivityInviteGiftClaimSelfRequest.create({
                            activity_id: actId,
                            operate_type: OP_INVITE_GIFT_CLAIM_SELF,
                            invite_gift_claim_self: {},
                        }),
                    ).finish();
                    await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                    claimedCount += 1;
                    log('活动', `自动领取「${title}」受邀/回归自领奖励`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId });
                } catch {
                    // Ignore already claimed or ineligible self gift errors.
                }
            }

            // 4. 年度报告奖励（ActivityBodyAnnualReport）
            const reportRewards = Array.isArray(node?.report?.rewards) ? node.report.rewards : [];
            for (const rw of reportRewards) {
                const rewardId = toNum(rw?.reward_id);
                if (actId > 0 && rewardId > 0 && rw?.claimed === false) {
                    try {
                        const opBody = types.ActivityReportClaimRequest.encode(
                            types.ActivityReportClaimRequest.create({
                                activity_id: actId,
                                operate_type: OP_REPORT_CLAIM_REWARD,
                                report_claim_reward: { reward_id: rewardId },
                            }),
                        ).finish();
                        await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                        claimedCount += 1;
                        log('活动', `自动领取「${title}」年度报告奖励 #${rewardId}`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId, rewardId });
                    } catch {
                        // Ignore unclaimable report reward errors.
                    }
                }
            }

            // 4b. 开业大吉 / 餐厅七日签到（ActivityBodyNewbieOpen: 77=签到领奖, 78=领月卡特权）
            if (actId > 0 && node?.newbie_open) {
                const days = Array.isArray(node.newbie_open.signin_days) ? node.newbie_open.signin_days : [];
                if (days.some((d: any) => toNum(d?.state) === 2)) {
                    try {
                        const opBody = types.ActivityNewbieOpenSigninClaimRequest.encode(
                            types.ActivityNewbieOpenSigninClaimRequest.create({
                                activity_id: actId,
                                operate_type: OP_NEWBIE_OPEN_SIGNIN_CLAIM,
                                newbie_open_signin_claim: {},
                            }),
                        ).finish();
                        await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                        claimedCount += 1;
                        log('活动', `自动领取「${title}」开业大吉签到奖励`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId });
                    } catch {
                        // Ignore unclaimable newbie open signin errors.
                    }
                }
                if (node.newbie_open.month_card_granted === false) {
                    try {
                        const opBody = types.ActivityNewbieOpenMonthCardGrantRequest.encode(
                            types.ActivityNewbieOpenMonthCardGrantRequest.create({
                                activity_id: actId,
                                operate_type: OP_NEWBIE_OPEN_MONTH_CARD_GRANT,
                                newbie_open_month_card_grant: {},
                            }),
                        ).finish();
                        await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                        claimedCount += 1;
                        log('活动', `自动领取「${title}」开业大吉月卡特权`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId });
                    } catch {
                        // Ignore ineligible month card grant errors.
                    }
                }
            }

            // 5. 大事件 (type=91) 一键领奖 & 故友重逢 (type=61) 自动领奖
            const actType = toNum(node?.activity?.type);
            if (actId > 0 && actType === 91) {
                try {
                    const opBody = types.ActivityMegaEventClaimAllRequest.encode(
                        types.ActivityMegaEventClaimAllRequest.create({
                            activity_id: actId,
                            operate_type: OP_MEGA_EVENT_CLAIM_ALL,
                            mega_event_claim_all: {},
                        }),
                    ).finish();
                    await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                    claimedCount += 1;
                    log('活动', `自动领取「${title}」大事件奖励`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId });
                } catch {
                    // Ignore when nothing to claim.
                }
            }
            if (actId > 0 && actType === 61) {
                for (const [opType, reqType] of [
                    [OP_FRIEND_RECALL_CLAIM_RECALL_REWARD, 'ActivityFriendRecallClaimRecallRewardRequest'],
                    [OP_FRIEND_RECALL_CLAIM_RETURN_GIFT, 'ActivityFriendRecallClaimReturnGiftRequest'],
                ] as const) {
                    try {
                        const fieldKey = opType === OP_FRIEND_RECALL_CLAIM_RECALL_REWARD
                            ? 'friend_recall_claim_recall_reward'
                            : 'friend_recall_claim_return_gift';
                        const opBody = types[reqType].encode(
                            types[reqType].create({
                                activity_id: actId,
                                operate_type: opType,
                                [fieldKey]: {},
                            }),
                        ).finish();
                        await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', opBody);
                        claimedCount += 1;
                        log('活动', `自动领取「${title}」故友重逢奖励`, { module: 'task', event: DAILY_KEY, result: 'ok', activityId: actId, opType });
                    } catch {
                        // Ignore when nothing to claim.
                    }
                }
            }
        }

        if (claimedCount > 0) {
            lastClaimAt = Date.now();
            lastResult = 'ok';
        } else {
            lastResult = 'none';
        }
        lastError = '';
        markDoneToday();
        return claimedCount;
    } catch (e: any) {
        lastResult = 'error';
        lastError = String(e?.message || e).slice(0, 500);
        return 0;
    }
}

function listBodyOrReq(req: Uint8Array): Uint8Array {
    return req;
}

module.exports = {
    performActivityAutoRewards,
    getActivityAutoRewardsState: () => ({
        key: DAILY_KEY,
        doneToday: isDoneToday(),
        lastCheckAt,
        lastClaimAt,
        result: lastResult,
        lastError,
    }),
    _resetForTest: () => {
        doneDateKey = '';
        lastCheckAt = 0;
        lastClaimAt = 0;
        lastResult = '';
        lastError = '';
    },
};
