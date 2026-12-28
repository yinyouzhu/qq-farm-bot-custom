export {};
/**
 * 每日红包自动领取
 */

const network = require('../utils/network');
const { types } = require('../utils/proto');
const { log, toNum, getSystemDateKey } = require('../utils/utils');

const DAILY_KEY = 'red_packet_gift';
const CHECK_COOLDOWN_MS = 10 * 60 * 1000;

let doneDateKey = '';
let lastCheckAt = 0;
let lastClaimAt = 0;
let lastResult = '';
let lastError = '';
let lastCanClaim: boolean | null = null;

function markDoneToday(): void {
    doneDateKey = getSystemDateKey();
}

function isDoneToday(): boolean {
    return doneDateKey === getSystemDateKey();
}

function formatReward(item: any): string {
    const id = toNum(item?.id);
    const count = toNum(item?.count);
    if (count <= 0) return '';
    if (id === 1 || id === 1001) return `金币${count}`;
    if (id === 2 || id === 1101) return `经验${count}`;
    if (id === 1002) return `点券${count}`;
    return `物品#${id}x${count}`;
}

async function getTodayClaimStatus(): Promise<any> {
    const body: Uint8Array = types.GetTodayClaimStatusRequest.encode(
        types.GetTodayClaimStatusRequest.create({}),
    ).finish();
    const { body: replyBody } = await network.sendMsgAsync(
        'gamepb.redpacketpb.RedPacketService',
        'GetTodayClaimStatus',
        body,
    );
    return types.GetTodayClaimStatusReply.decode(replyBody);
}

async function claimRedPacket(id: number): Promise<any> {
    const body: Uint8Array = types.ClaimRedPacketRequest.encode(
        types.ClaimRedPacketRequest.create({ id }),
    ).finish();
    const { body: replyBody } = await network.sendMsgAsync(
        'gamepb.redpacketpb.RedPacketService',
        'ClaimRedPacket',
        body,
    );
    return types.ClaimRedPacketReply.decode(replyBody);
}

async function performDailyRedPackets(force: boolean = false): Promise<boolean> {
    const now = Date.now();
    if (!force && isDoneToday()) return false;
    if (!force && now - lastCheckAt < CHECK_COOLDOWN_MS) return false;
    lastCheckAt = now;

    try {
        const status = await getTodayClaimStatus();
        const infos = Array.isArray(status?.infos) ? status.infos : [];
        const claimable = infos.filter((info: any) => info?.can_claim === true && toNum(info?.id) > 0);
        lastCanClaim = claimable.length > 0;

        if (claimable.length === 0) {
            markDoneToday();
            lastResult = 'none';
            lastError = '';
            return false;
        }

        const rewards: string[] = [];
        let claimedCount = 0;
        for (const info of claimable) {
            const id = toNum(info.id);
            const reply = await claimRedPacket(id);
            claimedCount += 1;
            const summary = formatReward(reply?.item);
            if (summary) rewards.push(summary);
        }

        lastClaimAt = Date.now();
        lastCanClaim = false;
        markDoneToday();
        lastResult = 'ok';
        lastError = '';
        log('红包', rewards.length ? `每日红包领取成功 (${claimedCount}) → ${rewards.join(' / ')}` : `每日红包领取成功 (${claimedCount})`, {
            module: 'task', event: DAILY_KEY, result: 'ok', count: claimedCount,
        });
        return true;
    } catch (e: any) {
        lastResult = 'error';
        lastError = String(e?.message || e).slice(0, 500);
        log('红包', `每日红包领取失败: ${lastError}`, {
            module: 'task', event: DAILY_KEY, result: 'error',
        });
        return false;
    }
}

module.exports = {
    getTodayClaimStatus,
    claimRedPacket,
    performDailyRedPackets,
    getRedPacketDailyState: () => ({
        key: DAILY_KEY,
        doneToday: isDoneToday(),
        lastCheckAt,
        lastClaimAt,
        result: lastResult,
        lastError,
        canClaim: lastCanClaim,
    }),
    _resetForTest: () => {
        doneDateKey = '';
        lastCheckAt = 0;
        lastClaimAt = 0;
        lastResult = '';
        lastError = '';
        lastCanClaim = null;
    },
};
