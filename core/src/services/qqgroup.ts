export {};
/**
 * QQ 群绑定与社群福利自动领取
 */

const { CONFIG } = require('../config/config');
const network = require('../utils/network');
const { types } = require('../utils/proto');
const { log, toNum, getSystemDateKey } = require('../utils/utils');

const DAILY_KEY = 'qq_group_gift';
const CHECK_COOLDOWN_MS = 10 * 60 * 1000;

let doneDateKey = '';
let lastCheckAt = 0;
let lastClaimAt = 0;
let lastResult = '';
let lastError = '';
let lastBound: boolean | null = null;
let lastCommunityName = '';

function markDoneToday(): void {
    doneDateKey = getSystemDateKey();
}

function isDoneToday(): boolean {
    return doneDateKey === getSystemDateKey();
}

function formatRewards(items: any[]): string {
    const list = Array.isArray(items) ? items : [];
    const parts: string[] = [];
    for (const it of list) {
        const id = toNum(it?.id);
        const count = toNum(it?.count);
        if (count <= 0) continue;
        if (id === 1 || id === 1001) parts.push(`金币${count}`);
        else if (id === 2 || id === 1101) parts.push(`经验${count}`);
        else if (id === 1002) parts.push(`点券${count}`);
        else parts.push(`物品#${id}x${count}`);
    }
    return parts.join('/');
}

async function getBindInfo(): Promise<any> {
    const body: Uint8Array = types.QQGroupGetBindInfoRequest.encode(
        types.QQGroupGetBindInfoRequest.create({}),
    ).finish();
    const { body: replyBody } = await network.sendMsgAsync(
        'gamepb.qqgrouppb.QQGroupService',
        'GetBindInfo',
        body,
    );
    return types.QQGroupGetBindInfoReply.decode(replyBody);
}

async function claimCommunityReward(): Promise<any> {
    const body: Uint8Array = types.QQGroupClaimCommunityRewardRequest.encode(
        types.QQGroupClaimCommunityRewardRequest.create({}),
    ).finish();
    const { body: replyBody } = await network.sendMsgAsync(
        'gamepb.qqgrouppb.QQGroupService',
        'ClaimCommunityReward',
        body,
    );
    return types.QQGroupClaimCommunityRewardReply.decode(replyBody);
}

async function performQQGroupReward(force: boolean = false): Promise<boolean> {
    if (CONFIG.platform !== 'qq') {
        lastResult = 'none';
        lastError = '';
        return false;
    }
    const now = Date.now();
    if (!force && isDoneToday()) return false;
    if (!force && now - lastCheckAt < CHECK_COOLDOWN_MS) return false;
    lastCheckAt = now;

    try {
        const info = await getBindInfo();
        const openid = String(info?.community?.openid || '').trim();
        lastBound = openid.length > 0;
        lastCommunityName = String(info?.community?.name || '');

        if (!openid) {
            markDoneToday();
            lastResult = 'none';
            lastError = '';
            return false;
        }
        if (info?.reward_claimed === true) {
            markDoneToday();
            lastResult = 'ok';
            lastError = '';
            return false;
        }

        const reply = await claimCommunityReward();
        const rewards = Array.isArray(reply?.rewards) ? reply.rewards : [];
        const summary = formatRewards(rewards);
        lastClaimAt = Date.now();
        markDoneToday();
        lastResult = 'ok';
        lastError = '';
        log('QQ群', summary ? `QQ群「${lastCommunityName || openid}」绑定奖励领取成功 → ${summary}` : `QQ群「${lastCommunityName || openid}」绑定奖励领取成功`, {
            module: 'task', event: DAILY_KEY, result: 'ok', count: rewards.length,
        });
        return true;
    } catch (e: any) {
        lastResult = 'error';
        lastError = String(e?.message || e).slice(0, 500);
        log('QQ群', `QQ群福利领取失败: ${lastError}`, {
            module: 'task', event: DAILY_KEY, result: 'error',
        });
        return false;
    }
}

module.exports = {
    getBindInfo,
    claimCommunityReward,
    performQQGroupReward,
    getQQGroupDailyState: () => ({
        key: DAILY_KEY,
        doneToday: isDoneToday(),
        lastCheckAt,
        lastClaimAt,
        result: lastResult,
        lastError,
        bound: lastBound,
        communityName: lastCommunityName,
    }),
    _resetForTest: () => {
        doneDateKey = '';
        lastCheckAt = 0;
        lastClaimAt = 0;
        lastResult = '';
        lastError = '';
        lastBound = null;
        lastCommunityName = '';
    },
};
