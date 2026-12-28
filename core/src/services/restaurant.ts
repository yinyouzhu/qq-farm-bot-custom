import type { RestaurantAutomationConfig } from '../config/restaurant-automation';
export {};

const { getAutomation, getKnownFriendGids } = require('../models/store');
const network = require('../utils/network');
const { types } = require('../utils/proto');
const { log, toNum, toLong } = require('../utils/utils');
const { runExclusiveAutomationTask } = require('./automation-lock');
const { runWithSendContext } = require('./ranch/context');

const GLOBAL_SCENE_RESTAURANT = 3;
const RESTAURANT_DAY_SHARE_ID = 204;
const RESTAURANT_DAY_SHARE_DOC_ID = 2101;
const GROWTH_FUND_PASS_TYPE_RESTAURANT = 3;
const SCENE_REENTRY_MS = 20_000;

let nextCheckAt = 0;
let starvedSince = 0;
let nextFriendIndex = 0;

function isUnlocked(): boolean {
    return network.getUserState().unlockedSceneIds.includes(GLOBAL_SCENE_RESTAURANT);
}

function getRoutineState(): { doneToday: boolean; nextCheckAt: number } {
    const auto: RestaurantAutomationConfig = getAutomation();
    if (!auto || auto.restaurant_enabled !== true || !isUnlocked()) {
        return { doneToday: true, nextCheckAt: Infinity };
    }
    const anySubOn = auto.restaurant_restock === true
        || auto.restaurant_process_orders === true
        || auto.restaurant_clean_trash === true
        || auto.restaurant_claim_wage === true
        || auto.restaurant_share === true
        || auto.restaurant_task === true
        || auto.restaurant_growth_fund === true
        || auto.restaurant_study_recall === true
        || auto.restaurant_study_dispatch === true
        || auto.restaurant_evict_learners === true
        || (auto.restaurant_friend_enabled === true && (auto.restaurant_friend_clean === true || auto.restaurant_friend_mooch === true));
    if (!anySubOn) {
        return { doneToday: true, nextCheckAt: Infinity };
    }
    return { doneToday: false, nextCheckAt };
}

async function rpc(service: string, method: string, reqType: string, replyType: string, payload: Record<string, any> = {}): Promise<any> {
    const body = types[reqType].encode(types[reqType].create(payload)).finish();
    const reply = await network.sendMsgAsync(service, method, body);
    return types[replyType].decode(reply.body);
}

async function inRestaurantScene<T>(fn: (initialRestaurant: any) => Promise<T>): Promise<T> {
    return runExclusiveAutomationTask('restaurant.scene', async () => {
        if (!isUnlocked()) {
            const err: any = new Error('餐厅尚未解锁，请先在游戏中开启餐厅');
            err.code = 'RESTAURANT_LOCKED';
            throw err;
        }
        const previous = network.getUserState().globalSceneId;
        const socket = network.getWs();
        try {
            let initialRestaurant: any = null;
            if (previous !== GLOBAL_SCENE_RESTAURANT) {
                const scene = await network.loginGameScene(GLOBAL_SCENE_RESTAURANT);
                if (scene?.restaurant_scene_ext_data?.length) {
                    const ext = types.RestaurantRestaurantSceneExtData.decode(scene.restaurant_scene_ext_data);
                    initialRestaurant = ext?.restaurant || null;
                }
            }
            return await fn(initialRestaurant);
        } finally {
            if (previous !== GLOBAL_SCENE_RESTAURANT && network.getWs() === socket) {
                try {
                    await runWithSendContext({ check: () => null, onSent: () => {} }, () => network.loginGameScene(previous));
                } catch {
                    // Do not destroy session on scene restore failure; next task will sync scene.
                }
            }
        }
    });
}

function collectRestockableSlots(dishSlots: any): any[] {
    const all = [
        ...(Array.isArray(dishSlots?.main_slot) ? dishSlots.main_slot : []),
        ...(Array.isArray(dishSlots?.side_slot) ? dishSlots.side_slot : []),
    ];
    return all.filter((slot: any) => {
        const unlocked = slot?.unlocked === true;
        const dishId = toNum(slot?.dish_id);
        const remaining = toNum(slot?.remaining);
        const capacity = toNum(slot?.capacity);
        return unlocked && dishId > 0 && capacity > 0 && remaining < capacity;
    });
}

function mapSlotDto(slot: any, kind: 'main' | 'side') {
    return {
        slotId: toNum(slot?.slot_id),
        kind,
        unlocked: slot?.unlocked === true,
        slotType: toNum(slot?.slot_type),
        dishId: toNum(slot?.dish_id),
        remaining: toNum(slot?.remaining),
        capacity: toNum(slot?.capacity),
    };
}

async function fetchGrowthFundEntry(): Promise<any | null> {
    if (!types.ActivityListRequest || !types.ActivityListReply) return null;
    for (const sceneId of [GLOBAL_SCENE_RESTAURANT, 1]) {
        try {
            const req = types.ActivityListRequest.encode(types.ActivityListRequest.fromObject({ game_scene_id: sceneId })).finish();
            const { body } = await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'List', Buffer.from(req));
            const reply = types.ActivityListReply.decode(body);
            const activities = Array.isArray(reply?.activities) ? reply.activities : [];
            const match = activities.find((entry: any) => toNum(entry?.data?.growth_fund?.pass_type) === GROWTH_FUND_PASS_TYPE_RESTAURANT);
            if (match) return match;
        } catch {
            // Try fallback sceneId if scene 3 isn't accepted by List.
        }
    }
    return null;
}

function normalizeGrowthFund(entry: any) {
    if (!entry?.data?.growth_fund) return null;
    const fund = entry.data.growth_fund;
    const tiers = (Array.isArray(fund.tiers) ? fund.tiers : []).map((tier: any) => ({
        id: toNum(tier?.tier_id),
        state: toNum(tier?.state),
        claimed: toNum(tier?.state) === 3,
        claimable: toNum(tier?.state) === 2,
    }));
    const claimableCount = tiers.filter((t: any) => t.claimable).length;
    return {
        activityId: String(entry?.activity?.id || ''),
        title: String(entry?.activity?.name || '爆单计划'),
        unlocked: !!fund.unlocked,
        totalTiers: tiers.length,
        claimedCount: tiers.filter((t: any) => t.claimed).length,
        claimableCount,
        tiers,
    };
}

async function executeClaimGrowthFund(): Promise<{ claimedCount: number; title: string }> {
    const entry = await fetchGrowthFundEntry();
    const normalized = normalizeGrowthFund(entry);
    if (!normalized || !normalized.activityId || normalized.claimableCount <= 0) {
        return { claimedCount: 0, title: normalized?.title || '爆单计划' };
    }
    if (!types.TravelGrowthFundOperateRequest || !types.ActivityOperateReply) {
        return { claimedCount: 0, title: normalized.title };
    }
    const req = types.TravelGrowthFundOperateRequest.encode(types.TravelGrowthFundOperateRequest.fromObject({
        activity_id: normalized.activityId,
        operate_type: 76,
    })).finish();
    const { body, meta } = await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', Buffer.from(req));
    if (Number(meta?.error_code ?? 0) !== 0) {
        throw new Error(String(meta?.error_message || `爆单计划领取失败 code=${meta?.error_code}`));
    }
    types.ActivityOperateReply.decode(body);
    return { claimedCount: normalized.claimableCount, title: normalized.title };
}

async function executeClaimRestaurantTasks(): Promise<number> {
    if (!types.TaskInfoRequest || !types.TaskInfoReply) return 0;
    const taskReq = types.TaskInfoRequest.encode(types.TaskInfoRequest.create({})).finish();
    const { body: replyBody } = await network.sendMsgAsync('gamepb.taskpb.TaskService', 'TaskInfo', taskReq);
    const reply = types.TaskInfoReply.decode(replyBody);
    const info = reply?.task_info;
    if (!info) return 0;

    const allTasks = [
        ...(Array.isArray(info.daily_tasks) ? info.daily_tasks : []),
        ...(Array.isArray(info.growth_tasks) ? info.growth_tasks : []),
        ...(Array.isArray(info.tasks) ? info.tasks : []),
    ];
    const claimableTasks = allTasks.filter((t: any) =>
        t?.is_unlocked === true && !t?.is_claimed && toNum(t?.progress) >= toNum(t?.total_progress) && toNum(t?.total_progress) > 0,
    );

    let claimedCount = 0;
    for (const task of claimableTasks) {
        const taskId = toNum(task.id);
        if (taskId <= 0) continue;
        try {
            const doShared = toNum(task.share_multiple) > 1;
            const req = types.ClaimTaskRewardRequest.encode(types.ClaimTaskRewardRequest.create({
                id: toLong(taskId),
                do_shared: doShared,
            })).finish();
            await network.sendMsgAsync('gamepb.taskpb.TaskService', 'ClaimTaskReward', req);
            claimedCount += 1;
        } catch {
            // Skip single task failure so others still claim.
        }
    }

    const actives = Array.isArray(info.actives) ? info.actives : [];
    for (const active of actives) {
        const activeType = toNum(active?.type);
        const curPoint = toNum(active?.cur_point);
        const rewards = Array.isArray(active?.rewards) ? active.rewards : [];
        const pointIds = rewards
            .filter((r: any) => toNum(r?.status) === 2 || (toNum(r?.status) === 0 && toNum(r?.need_point) > 0 && curPoint >= toNum(r?.need_point)))
            .map((r: any) => toNum(r?.point_id))
            .filter((id: number) => id > 0);
        if (pointIds.length > 0 && types.ClaimDailyRewardRequest) {
            try {
                const req = types.ClaimDailyRewardRequest.encode(types.ClaimDailyRewardRequest.create({
                    type: activeType,
                    point_ids: pointIds.map(toLong),
                })).finish();
                await network.sendMsgAsync('gamepb.taskpb.TaskService', 'ClaimDailyReward', req);
                claimedCount += pointIds.length;
            } catch {
                // Ignore daily point claim failure.
            }
        }
    }
    return claimedCount;
}

function normalizeRestaurantSnapshot(
    restaurant: any,
    employ: any,
    studyDispatchesReply: any = null,
    hostLearnersReply: any = null,
    growthFundEntry: any = null,
    decorRewardsReply: any = null,
) {
    const nowMs = Date.now();
    const profile = restaurant?.profile || {};
    const mainSlots = (Array.isArray(restaurant?.dish_slots?.main_slot) ? restaurant.dish_slots.main_slot : []).map((s: any) => mapSlotDto(s, 'main'));
    const sideSlots = (Array.isArray(restaurant?.dish_slots?.side_slot) ? restaurant.dish_slots.side_slot : []).map((s: any) => mapSlotDto(s, 'side'));
    const openOrders = (Array.isArray(restaurant?.open_orders) ? restaurant.open_orders : []).map((o: any) => {
        const checkoutAtMs = toNum(o?.checkout_at_ms);
        return {
            orderId: toNum(o?.order_id),
            placeId: toNum(o?.place_id),
            mainDishId: toNum(o?.main_dish_id),
            sideDishId: toNum(o?.side_dish_id),
            createdAtMs: toNum(o?.created_at_ms),
            checkoutAtMs,
            ready: checkoutAtMs > 0 && checkoutAtMs <= nowMs,
        };
    });
    const trashes = (Array.isArray(restaurant?.social?.trashes) ? restaurant.social.trashes : []).map((t: any) => ({
        trashId: toNum(t?.trash_id),
        placerGid: toNum(t?.placer_gid),
    }));
    const staffs = (Array.isArray(restaurant?.staffs) ? restaurant.staffs : []).map((s: any) => ({
        staffId: toNum(s?.staff_id),
        job: toNum(s?.job),
        endAt: toNum(s?.end_at),
        cfgId: toNum(s?.cfg_id),
        employmentId: toNum(s?.employment_id),
    }));
    const history = (Array.isArray(employ?.employee_state?.history) ? employ.employee_state.history : []).map((e: any) => ({
        employmentId: toNum(e?.employment_id),
        actualWage: toNum(e?.actual_wage),
        settledWage: toNum(e?.settled_wage),
        endAt: toNum(e?.end_at),
        status: toNum(e?.status),
    }));
    const activeEmploy = (Array.isArray(employ?.employee_state?.active) ? employ.employee_state.active : []).map((e: any) => ({
        employmentId: toNum(e?.employment_id),
        expectWage: toNum(e?.expect_wage),
        endAt: toNum(e?.end_at),
        status: toNum(e?.status),
    }));
    const shareInfo = network.getDailyShareInfo(RESTAURANT_DAY_SHARE_ID);
    const offline = restaurant?.offline_settlement || null;
    const nowSec = Math.floor(nowMs / 1000);
    const studyDispatches = (Array.isArray(studyDispatchesReply?.records) ? studyDispatchesReply.records : []).map((r: any) => {
        const startAt = toNum(r?.start_at);
        const planSec = toNum(r?.plan_study_sec);
        const learnedSec = toNum(r?.learned_sec);
        const endReason = toNum(r?.end_reason);
        const recallReadyAt = toNum(r?.recall_ready_at);
        const completed = endReason > 0 || (planSec > 0 && (learnedSec >= planSec || (startAt > 0 && nowSec >= startAt + planSec)));
        const canRecall = completed || (recallReadyAt > 0 && nowSec >= recallReadyAt);
        return {
            dispatchId: toNum(r?.dispatch_id),
            state: toNum(r?.state),
            hostGid: toNum(r?.host_gid),
            dishId: toNum(r?.dish_id),
            startAt,
            learnedSec,
            planStudySec: planSec,
            expectedProficiency: toNum(r?.expected_proficiency),
            gainedProficiency: toNum(r?.gained_proficiency),
            recallReadyAt,
            endReason,
            completed,
            canRecall,
        };
    });
    const hostLearners = (Array.isArray(hostLearnersReply?.learners) ? hostLearnersReply.learners : []).map((l: any) => ({
        learnerGid: toNum(l?.learner_gid),
        dispatchId: toNum(l?.dispatch_id),
        dishId: toNum(l?.dish_id),
        startAt: toNum(l?.start_at),
        endAt: toNum(l?.end_at),
    }));
    const decorLevels = (Array.isArray(decorRewardsReply?.levels) ? decorRewardsReply.levels : []).map((d: any) => ({
        level: toNum(d?.level),
        requiredScore: toNum(d?.required_score),
    }));

    return {
        unlocked: true,
        profile: {
            name: String(profile?.name || '我的餐厅'),
            level: toNum(profile?.level),
            exp: toNum(profile?.exp),
            characterId: toNum(profile?.character_id),
        },
        status: toNum(restaurant?.status),
        slots: [...mainSlots, ...sideSlots],
        openOrders,
        trashes,
        staffs,
        employeeState: {
            hireState: toNum(employ?.employee_state?.hire_state),
            active: activeEmploy,
            claimableWageIds: history.filter((e: any) => e.employmentId > 0 && e.actualWage > 0 && e.settledWage <= 0).map((e: any) => e.employmentId),
        },
        offlineSettlement: offline ? {
            offlineSeconds: toNum(offline.offline_seconds),
            mainSoldCount: toNum(offline.main_sold_count),
            sideSoldCount: toNum(offline.side_sold_count),
            coin: toNum(offline.coin),
            exp: toNum(offline.exp),
        } : null,
        dailyShare: {
            shareId: RESTAURANT_DAY_SHARE_ID,
            claimed: shareInfo.claimed === true,
            shared: BigInt(shareInfo.shareCount || 0) > 0n,
        },
        growthFund: normalizeGrowthFund(growthFundEntry),
        studyDispatches,
        hostLearners,
        decorLevels,
    };
}

async function fetchRestaurantContext(initialRestaurant: any = null, includeExtended = false) {
    let restaurant = initialRestaurant;
    if (!restaurant) {
        const reply = await rpc(
            'gamepb.restaurantpb.RestaurantService',
            'GetRestaurant',
            'RestaurantGetRestaurantRequest',
            'RestaurantGetRestaurantReply',
            {},
        );
        restaurant = reply?.restaurant || null;
    }
    const employ = await rpc(
        'gamepb.restaurantpb.RestaurantStaffService',
        'GetEmployOverview',
        'RestaurantGetEmployOverviewRequest',
        'RestaurantGetEmployOverviewResponse',
        {},
    ).catch(() => null);
    const studyDispatches = await rpc(
        'gamepb.restaurantpb.RestaurantStudyService',
        'GetStudyDispatches',
        'RestaurantGetStudyDispatchesRequest',
        'RestaurantGetStudyDispatchesReply',
        {},
    ).catch(() => null);
    const hostLearners = await rpc(
        'gamepb.restaurantpb.RestaurantStudyService',
        'GetHostLearners',
        'RestaurantGetHostLearnersRequest',
        'RestaurantGetHostLearnersReply',
        {},
    ).catch(() => null);
    const growthFundEntry = includeExtended ? await fetchGrowthFundEntry().catch(() => null) : null;
    const decorRewards = includeExtended
        ? await rpc(
            'gamepb.restaurantpb.RestaurantBuildService',
            'GetDecorLevelRewards',
            'RestaurantGetDecorLevelRewardsRequest',
            'RestaurantGetDecorLevelRewardsReply',
            {},
        ).catch(() => null)
        : null;
    return { restaurant, employ, studyDispatches, hostLearners, growthFundEntry, decorRewards };
}

async function getSnapshot(): Promise<any> {
    if (!isUnlocked()) {
        return {
            unlocked: false,
            reason: '餐厅尚未解锁，请先在游戏中开启餐厅（场景 3）',
        };
    }
    return inRestaurantScene(async (initialRestaurant: any) => {
        const ctx = await fetchRestaurantContext(initialRestaurant, true);
        if (!ctx.restaurant) {
            return { unlocked: true, empty: true, reason: '暂未获取到餐厅数据，请确认已在游戏内创建餐厅' };
        }
        return normalizeRestaurantSnapshot(ctx.restaurant, ctx.employ, ctx.studyDispatches, ctx.hostLearners, ctx.growthFundEntry, ctx.decorRewards);
    });
}

async function executeCleanTrash(restaurant: any, hostGid: number | string): Promise<number> {
    const trashes = Array.isArray(restaurant?.social?.trashes) ? restaurant.social.trashes : [];
    const trashIds = trashes.map((t: any) => toNum(t?.trash_id)).filter((id: number) => id > 0);
    if (trashIds.length === 0) return 0;
    await rpc(
        'gamepb.restaurantpb.RestaurantSocialService',
        'CleanTrash',
        'RestaurantCleanTrashRequest',
        'RestaurantCleanTrashReply',
        { host_gid: toLong(hostGid), trash_ids: trashIds.map(toLong) },
    );
    return trashIds.length;
}

async function executeProcessOrders(restaurant: any): Promise<number> {
    const nowMs = Date.now();
    const openOrders = Array.isArray(restaurant?.open_orders) ? restaurant.open_orders : [];
    const readyOrderIds = openOrders
        .filter((o: any) => {
            const orderId = toNum(o?.order_id);
            const checkoutAt = toNum(o?.checkout_at_ms);
            return orderId > 0 && checkoutAt > 0 && checkoutAt <= nowMs;
        })
        .map((o: any) => toNum(o.order_id));
    if (readyOrderIds.length === 0) return 0;
    const orderReply = await rpc(
        'gamepb.restaurantpb.RestaurantOrderService',
        'ProcessOrders',
        'RestaurantProcessOrdersRequest',
        'RestaurantProcessOrdersReply',
        {
            orders: [],
            checkout_order_ids: readyOrderIds.map(toLong),
            timestamp: toLong(nowMs),
        },
    );
    if (orderReply?.dish_slots) {
        restaurant.dish_slots = orderReply.dish_slots;
    }
    return readyOrderIds.length;
}

async function executeRestockAll(restaurant: any): Promise<number> {
    const needRestock = collectRestockableSlots(restaurant?.dish_slots);
    if (needRestock.length === 0) return 0;
    await rpc(
        'gamepb.restaurantpb.RestaurantRecipeService',
        'RestockDish',
        'RestaurantRestockDishRequest',
        'RestaurantRestockDishReply',
        { all: {} },
    );
    return needRestock.length;
}

async function executeClaimWage(employ: any): Promise<number> {
    const history = Array.isArray(employ?.employee_state?.history) ? employ.employee_state.history : [];
    const claimableIds = history
        .filter((e: any) => toNum(e?.employment_id) > 0 && toNum(e?.actual_wage) > 0 && toNum(e?.settled_wage) <= 0)
        .map((e: any) => toNum(e.employment_id));
    if (claimableIds.length === 0) return 0;
    await rpc(
        'gamepb.restaurantpb.RestaurantStaffService',
        'ClaimWage',
        'RestaurantClaimWageRequest',
        'RestaurantClaimWageResponse',
        { employment_ids: claimableIds.map(toLong) },
    ).catch(() => {});
    await rpc(
        'gamepb.restaurantpb.RestaurantStaffService',
        'ClaimEmploymentReward',
        'RestaurantClaimEmploymentRewardRequest',
        'RestaurantClaimEmploymentRewardResponse',
        { employment_ids: claimableIds.map(toLong) },
    ).catch(() => {});
    return claimableIds.length;
}

async function executeDailyShare(): Promise<boolean> {
    const info = network.getDailyShareInfo(RESTAURANT_DAY_SHARE_ID);
    if (info.claimed) return false;
    if (BigInt(info.shareCount || 0) <= 0n) {
        const canReply = await rpc('gamepb.sharepb.ShareService', 'CheckCanShare', 'CheckCanShareRequest', 'CheckCanShareReply', {});
        if (!canReply?.can_share) return false;
        const rep = await rpc('gamepb.sharepb.ShareService', 'ReportShare', 'RanchReportShareRequest', 'RanchReportShareReply', {
            share_id: RESTAURANT_DAY_SHARE_ID,
            doc_id: RESTAURANT_DAY_SHARE_DOC_ID,
        });
        network.applyShareInfos(rep?.share_infos);
    }
    const afterReport = network.getDailyShareInfo(RESTAURANT_DAY_SHARE_ID);
    if (afterReport.claimed || BigInt(afterReport.shareCount || 0) <= 0n) return false;
    const claimReply = await rpc('gamepb.sharepb.ShareService', 'ClaimShareReward', 'RanchClaimShareRewardRequest', 'RanchClaimShareRewardReply', {
        share_id: RESTAURANT_DAY_SHARE_ID,
    });
    network.applyShareInfos(claimReply?.share_infos);
    return true;
}

async function isStudyCompleted(record: any, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
    const endReason = toNum(record?.end_reason);
    const planSec = toNum(record?.plan_study_sec);
    const learnedSec = toNum(record?.learned_sec);
    const startAt = toNum(record?.start_at);
    return endReason > 0 || (planSec > 0 && (learnedSec >= planSec || (startAt > 0 && nowSec >= startAt + planSec)));
}

async function executeRecallCompletedStudies(studyDispatches: any): Promise<number> {
    const records = Array.isArray(studyDispatches?.records) ? studyDispatches.records : [];
    const nowSec = Math.floor(Date.now() / 1000);
    let recalled = 0;
    for (const record of records) {
        const dispatchId = toNum(record?.dispatch_id);
        if (dispatchId <= 0) continue;
        if (!(await isStudyCompleted(record, nowSec))) continue;
        await rpc(
            'gamepb.restaurantpb.RestaurantStudyService',
            'RecallStudy',
            'RestaurantRecallStudyRequest',
            'RestaurantRecallStudyReply',
            { dispatch_id: toLong(dispatchId) },
        );
        recalled += 1;
    }
    return recalled;
}

async function executeDispatchStudyToFriends(selfGid: number): Promise<{ hostGid: number; dishId: number } | null> {
    const gids: number[] = (getKnownFriendGids() || []).map(toNum).filter((g: number) => g > 0 && g !== selfGid);
    for (const hostGid of gids.slice(0, 10)) {
        try {
            const reply = await rpc(
                'gamepb.restaurantpb.RestaurantStudyService',
                'GetStudyCandidates',
                'RestaurantGetStudyCandidatesRequest',
                'RestaurantGetStudyCandidatesReply',
                { host_gid: toLong(hostGid), host_type: 1 },
            );
            const candidates = Array.isArray(reply?.candidates) ? reply.candidates : [];
            const target = candidates.find((c: any) => toNum(c?.dish_id) > 0 && toNum(c?.total_proficiency) < toNum(c?.proficiency_cap) && toNum(c?.preview?.expected_proficiency) > 0)
                || candidates.find((c: any) => toNum(c?.dish_id) > 0 && toNum(c?.total_proficiency) < toNum(c?.proficiency_cap));
            if (!target) continue;
            const dishId = toNum(target.dish_id);
            await rpc(
                'gamepb.restaurantpb.RestaurantStudyService',
                'DispatchStudy',
                'RestaurantDispatchStudyRequest',
                'RestaurantDispatchStudyReply',
                { host_gid: toLong(hostGid), dish_id: toLong(dishId), host_type: 1 },
            );
            return { hostGid, dishId };
        } catch {
            // Try next friend if current host is full/unavailable.
        }
    }
    return null;
}

async function executeEvictLearners(hostLearnersReply: any): Promise<number> {
    const learners = Array.isArray(hostLearnersReply?.learners) ? hostLearnersReply.learners : [];
    let evicted = 0;
    for (const learner of learners) {
        const learnerGid = toNum(learner?.learner_gid);
        const dispatchId = toNum(learner?.dispatch_id);
        if (learnerGid <= 0 || dispatchId <= 0) continue;
        try {
            await rpc(
                'gamepb.restaurantpb.RestaurantStudyService',
                'EvictLearner',
                'RestaurantEvictLearnerRequest',
                'RestaurantEvictLearnerReply',
                { learner_gid: toLong(learnerGid), dispatch_id: toLong(dispatchId), preview_token: '' },
            );
            evicted += 1;
        } catch {
            // Ignore eviction protection window errors.
        }
    }
    return evicted;
}

async function operate(action: string, input: any = {}): Promise<any> {
    if (!isUnlocked()) {
        throw new Error('餐厅尚未解锁，请先在游戏中开启餐厅');
    }
    return inRestaurantScene(async (initialRestaurant: any) => {
        const { restaurant, employ, studyDispatches, hostLearners } = await fetchRestaurantContext(initialRestaurant, false);
        const userState = network.getUserState();

        switch (action) {
            case 'restock': {
                const count = restaurant ? await executeRestockAll(restaurant) : 0;
                if (count > 0) log('餐厅', `手动一键补菜完成（${count} 个菜槽）`, { module: 'restaurant', event: 'restaurant_restock', result: 'ok', count });
                return { ok: true, count, message: count > 0 ? `已补满 ${count} 个菜槽` : '当前无需补菜' };
            }
            case 'processOrders': {
                const count = restaurant ? await executeProcessOrders(restaurant) : 0;
                if (count > 0) log('餐厅', `手动结算订单 ${count} 单`, { module: 'restaurant', event: 'restaurant_process_orders', result: 'ok', count });
                return { ok: true, count, message: count > 0 ? `已结算 ${count} 单` : '暂无可结算订单' };
            }
            case 'cleanTrash': {
                const count = restaurant ? await executeCleanTrash(restaurant, userState.gid) : 0;
                if (count > 0) log('餐厅', `手动清理垃圾 ${count} 处`, { module: 'restaurant', event: 'restaurant_clean_trash', result: 'ok', count });
                return { ok: true, count, message: count > 0 ? `已清理 ${count} 处垃圾` : '餐厅很干净，无需清理' };
            }
            case 'claimWage': {
                const count = employ ? await executeClaimWage(employ) : 0;
                if (count > 0) log('餐厅', `手动领取打工工资（${count} 条记录）`, { module: 'restaurant', event: 'restaurant_claim_wage', result: 'ok', count });
                return { ok: true, count, message: count > 0 ? `已领取 ${count} 条工资记录` : '暂无可领取工资' };
            }
            case 'dailyShare': {
                const claimed = await executeDailyShare();
                if (claimed) log('餐厅', '餐厅每日分享奖励已领取', { module: 'restaurant', event: 'restaurant_daily_share', result: 'ok' });
                return { ok: true, claimed, message: claimed ? '餐厅每日分享奖励已领取' : '今日已领取或暂不可分享' };
            }
            case 'claimGrowthFund': {
                const res = await executeClaimGrowthFund();
                if (res.claimedCount > 0) log('餐厅', `领取「${res.title}」奖励 ${res.claimedCount} 档`, { module: 'restaurant', event: 'restaurant_growth_fund', result: 'ok', count: res.claimedCount });
                return { ok: true, ...res, message: res.claimedCount > 0 ? `已领取 ${res.title} ${res.claimedCount} 档奖励` : '暂无可领取的爆单计划奖励' };
            }
            case 'claimTasks': {
                const count = await executeClaimRestaurantTasks();
                if (count > 0) log('餐厅', `领取餐厅任务奖励 ${count} 项`, { module: 'restaurant', event: 'restaurant_task', result: 'ok', count });
                return { ok: true, count, message: count > 0 ? `已领取餐厅任务奖励 ${count} 项` : '暂无可领取的餐厅任务' };
            }
            case 'evictLearner': {
                const learnerGid = toNum(input?.learnerGid);
                const dispatchId = toNum(input?.dispatchId);
                if (learnerGid > 0 && dispatchId > 0) {
                    await rpc(
                        'gamepb.restaurantpb.RestaurantStudyService',
                        'EvictLearner',
                        'RestaurantEvictLearnerRequest',
                        'RestaurantEvictLearnerReply',
                        { learner_gid: toLong(learnerGid), dispatch_id: toLong(dispatchId), preview_token: '' },
                    );
                    log('餐厅', `已驱赶偷师好友 ${learnerGid}`, { module: 'restaurant', event: 'restaurant_evict_learner', result: 'ok', learnerGid });
                    return { ok: true, count: 1, message: `已驱赶好友 ${learnerGid}` };
                }
                const count = hostLearners ? await executeEvictLearners(hostLearners) : 0;
                return { ok: true, count, message: count > 0 ? `已驱赶 ${count} 位偷师者` : '当前无可驱赶的偷师者' };
            }
            case 'researchRecipe': {
                const dishId = toNum(input?.dishId);
                if (dishId <= 0) throw new Error('缺少有效的菜品 dishId');
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'ResearchRecipe',
                    'RestaurantResearchRecipeRequest',
                    'RestaurantResearchRecipeReply',
                    { dish_id: toLong(dishId) },
                );
                log('餐厅', `研发菜谱 #${dishId} 完成`, { module: 'restaurant', event: 'restaurant_research', result: 'ok', dishId });
                return { ok: true, reply };
            }
            case 'revealRecipe': {
                const dishId = toNum(input?.dishId);
                if (dishId <= 0) throw new Error('缺少有效的菜品 dishId');
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'RevealRecipe',
                    'RestaurantRevealRecipeRequest',
                    'RestaurantRevealRecipeReply',
                    { dish_id: toLong(dishId) },
                );
                return { ok: true, reply };
            }
            case 'speedUpRecipe': {
                const dishId = toNum(input?.dishId);
                const count = Math.max(1, toNum(input?.count) || 1);
                if (dishId <= 0) throw new Error('缺少有效的菜品 dishId');
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'SpeedUpRecipeResearch',
                    'RestaurantSpeedUpRecipeResearchRequest',
                    'RestaurantSpeedUpRecipeResearchReply',
                    { dish_id: toLong(dishId), count: toLong(count) },
                );
                return { ok: true, reply };
            }
            case 'upgradeFurniture': {
                const instanceId = toNum(input?.instanceId);
                if (instanceId <= 0) throw new Error('缺少有效的家具 instanceId');
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantBuildService',
                    'UpgradeFurniture',
                    'RestaurantUpgradeFurnitureRequest',
                    'RestaurantUpgradeFurnitureReply',
                    { instance_id: toLong(instanceId) },
                );
                return { ok: true, reply };
            }
            case 'friendCleanTrash': {
                const hostGid = toNum(input?.hostGid);
                if (hostGid <= 0) throw new Error('缺少有效的好友 hostGid');
                const view = await rpc(
                    'gamepb.restaurantpb.RestaurantService',
                    'GetRestaurantVisitorView',
                    'RestaurantGetRestaurantVisitorViewRequest',
                    'RestaurantGetRestaurantVisitorViewReply',
                    { host_gid: toLong(hostGid), host_type: 1 },
                );
                const count = view?.restaurant ? await executeCleanTrash(view.restaurant, hostGid) : 0;
                return { ok: true, count };
            }
            case 'friendMooch': {
                const hostGid = toNum(input?.hostGid);
                if (hostGid <= 0) throw new Error('缺少有效的好友 hostGid');
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantSocialService',
                    'MoochDish',
                    'RestaurantMoochDishRequest',
                    'RestaurantMoochDishReply',
                    { host_gid: toLong(hostGid) },
                );
                return { ok: true, coin: toNum(reply?.coin), exp: toNum(reply?.exp) };
            }
            case 'recallStudy': {
                const dispatchId = toNum(input?.dispatchId);
                if (dispatchId > 0) {
                    const reply = await rpc(
                        'gamepb.restaurantpb.RestaurantStudyService',
                        'RecallStudy',
                        'RestaurantRecallStudyRequest',
                        'RestaurantRecallStudyReply',
                        { dispatch_id: toLong(dispatchId) },
                    );
                    log('餐厅', `手动召回偷师派遣 #${dispatchId}`, { module: 'restaurant', event: 'restaurant_study_recall', result: 'ok', dispatchId });
                    return { ok: true, count: 1, reply, message: `已召回偷师派遣 #${dispatchId}` };
                }
                const count = studyDispatches ? await executeRecallCompletedStudies(studyDispatches) : 0;
                if (count > 0) log('餐厅', `召回已完成偷师 ${count} 项`, { module: 'restaurant', event: 'restaurant_study_recall', result: 'ok', count });
                return { ok: true, count, message: count > 0 ? `已召回 ${count} 项已完成偷师` : '暂无已完成的偷师派遣' };
            }
            case 'dispatchStudy': {
                const hostGid = toNum(input?.hostGid);
                const dishId = toNum(input?.dishId);
                if (hostGid > 0 && dishId > 0) {
                    const reply = await rpc(
                        'gamepb.restaurantpb.RestaurantStudyService',
                        'DispatchStudy',
                        'RestaurantDispatchStudyRequest',
                        'RestaurantDispatchStudyReply',
                        { host_gid: toLong(hostGid), dish_id: toLong(dishId), host_type: 1 },
                    );
                    log('餐厅', `派遣前往好友 ${hostGid} 餐厅偷师菜品 #${dishId}`, { module: 'restaurant', event: 'restaurant_study_dispatch', result: 'ok', hostGid, dishId });
                    return { ok: true, reply, message: `已派往好友 ${hostGid} 偷师菜品 #${dishId}` };
                }
                const activeCount = Array.isArray(studyDispatches?.records) ? studyDispatches.records.length : 0;
                if (activeCount > 0) {
                    return { ok: true, message: '当前已有进行中的偷师派遣，请等待完成或先召回' };
                }
                const dispatched = await executeDispatchStudyToFriends(toNum(userState.gid));
                if (dispatched) {
                    log('餐厅', `派遣前往好友 ${dispatched.hostGid} 餐厅偷师菜品 #${dispatched.dishId}`, { module: 'restaurant', event: 'restaurant_study_dispatch', result: 'ok', ...dispatched });
                    return { ok: true, ...dispatched, message: `已派往好友 ${dispatched.hostGid} 偷师菜品 #${dispatched.dishId}` };
                }
                return { ok: true, message: '暂无可偷师的好友菜品' };
            }
            default:
                throw new Error(`未知的餐厅操作: ${action}`);
        }
    });
}

async function run(options: { canContinue?: () => boolean } = {}): Promise<void> {
    const state = getRoutineState();
    if (state.doneToday) return;

    const auto: RestaurantAutomationConfig = getAutomation();
    const checkMinutes = Math.max(1, toNum(auto.restaurant_check_minutes) || 5);
    nextCheckAt = Date.now() + checkMinutes * 60_000;

    if (options.canContinue?.() === false) {
        nextCheckAt = Date.now() + SCENE_REENTRY_MS;
        return;
    }

    try {
        await inRestaurantScene(async (initialRestaurant: any) => {
            const { restaurant, employ, studyDispatches, hostLearners } = await fetchRestaurantContext(initialRestaurant, false);
            if (!restaurant) return;

            const userState = network.getUserState();

            if (auto.restaurant_clean_trash === true) {
                const count = await executeCleanTrash(restaurant, userState.gid);
                if (count > 0) {
                    log('餐厅', `清理餐厅垃圾 ${count} 处`, { module: 'restaurant', event: 'restaurant_clean_trash', result: 'ok', count });
                }
            }

            if (auto.restaurant_process_orders === true) {
                const count = await executeProcessOrders(restaurant);
                if (count > 0) {
                    log('餐厅', `结算餐厅订单 ${count} 单`, { module: 'restaurant', event: 'restaurant_process_orders', result: 'ok', count });
                }
            }

            if (auto.restaurant_restock === true) {
                const count = await executeRestockAll(restaurant);
                if (count > 0) {
                    log('餐厅', `一键补菜完成（${count} 个菜槽）`, { module: 'restaurant', event: 'restaurant_restock', result: 'ok', count });
                }
            }

            if (auto.restaurant_claim_wage === true && employ) {
                try {
                    const count = await executeClaimWage(employ);
                    if (count > 0) {
                        log('餐厅', `领取打工工资/雇佣奖励（${count} 条记录）`, { module: 'restaurant', event: 'restaurant_claim_wage', result: 'ok', count });
                    }
                } catch {
                    // Ignore unclaimable wage errors.
                }
            }

            if (auto.restaurant_share === true) {
                try {
                    const claimed = await executeDailyShare();
                    if (claimed) {
                        log('餐厅', '每日餐厅分享奖励已领取', { module: 'restaurant', event: 'restaurant_daily_share', result: 'ok' });
                    }
                } catch {
                    // Ignore unavailable daily share.
                }
            }

            if (auto.restaurant_task === true) {
                try {
                    const count = await executeClaimRestaurantTasks();
                    if (count > 0) {
                        log('餐厅', `自动领取餐厅任务奖励 ${count} 项`, { module: 'restaurant', event: 'restaurant_task', result: 'ok', count });
                    }
                } catch {
                    // Ignore task errors.
                }
            }

            if (auto.restaurant_growth_fund === true) {
                try {
                    const res = await executeClaimGrowthFund();
                    if (res.claimedCount > 0) {
                        log('餐厅', `自动领取「${res.title}」奖励 ${res.claimedCount} 档`, { module: 'restaurant', event: 'restaurant_growth_fund', result: 'ok', count: res.claimedCount });
                    }
                } catch {
                    // Ignore growth fund errors.
                }
            }

            if (auto.restaurant_evict_learners === true && hostLearners) {
                try {
                    const evicted = await executeEvictLearners(hostLearners);
                    if (evicted > 0) {
                        log('餐厅', `自动驱赶自家餐厅偷师者 ${evicted} 位`, { module: 'restaurant', event: 'restaurant_evict_learner', result: 'ok', count: evicted });
                    }
                } catch {
                    // Ignore eviction protection errors.
                }
            }

            let remainingStudyRecords = Array.isArray(studyDispatches?.records) ? studyDispatches.records.length : 0;
            if (auto.restaurant_study_recall === true && remainingStudyRecords > 0) {
                try {
                    const recalled = await executeRecallCompletedStudies(studyDispatches);
                    if (recalled > 0) {
                        remainingStudyRecords = Math.max(0, remainingStudyRecords - recalled);
                        log('餐厅', `自动召回已完成偷师 ${recalled} 项`, { module: 'restaurant', event: 'restaurant_study_recall', result: 'ok', count: recalled });
                    }
                } catch {
                    // Ignore recall errors.
                }
            }

            if (auto.restaurant_study_dispatch === true && remainingStudyRecords === 0) {
                try {
                    const dispatched = await executeDispatchStudyToFriends(toNum(userState.gid));
                    if (dispatched) {
                        log('餐厅', `自动派遣前往好友 ${dispatched.hostGid} 餐厅偷师菜品 #${dispatched.dishId}`, {
                            module: 'restaurant', event: 'restaurant_study_dispatch', result: 'ok', ...dispatched,
                        });
                    }
                } catch {
                    // Ignore dispatch errors.
                }
            }

            // 好友餐厅巡查（每轮最多拜访 3 位好友，避免长时间占用共用连接）
            if (auto.restaurant_friend_enabled === true && (auto.restaurant_friend_clean === true || auto.restaurant_friend_mooch === true)) {
                const selfGid = toNum(userState.gid);
                const gids: number[] = (getKnownFriendGids() || []).map(toNum).filter((g: number) => g > 0 && g !== selfGid);
                const maxVisits = Math.min(3, gids.length);
                for (let i = 0; i < maxVisits; i += 1) {
                    if (options.canContinue?.() === false) break;
                    const hostGid = gids[nextFriendIndex % gids.length];
                    nextFriendIndex += 1;
                    try {
                        const view = await rpc(
                            'gamepb.restaurantpb.RestaurantService',
                            'GetRestaurantVisitorView',
                            'RestaurantGetRestaurantVisitorViewRequest',
                            'RestaurantGetRestaurantVisitorViewReply',
                            { host_gid: toLong(hostGid), host_type: 1 },
                        );
                        const friendRest = view?.restaurant;
                        if (!friendRest) continue;

                        if (auto.restaurant_friend_clean === true) {
                            const cleaned = await executeCleanTrash(friendRest, hostGid);
                            if (cleaned > 0) {
                                log('餐厅', `帮好友 ${hostGid} 清理餐厅垃圾 ${cleaned} 处`, { module: 'restaurant', event: 'restaurant_friend_clean', result: 'ok', hostGid, count: cleaned });
                            }
                        }
                        if (auto.restaurant_friend_mooch === true) {
                            try {
                                const mooch = await rpc(
                                    'gamepb.restaurantpb.RestaurantSocialService',
                                    'MoochDish',
                                    'RestaurantMoochDishRequest',
                                    'RestaurantMoochDishReply',
                                    { host_gid: toLong(hostGid) },
                                );
                                const coin = toNum(mooch?.coin);
                                const exp = toNum(mooch?.exp);
                                if (coin > 0 || exp > 0) {
                                    log('餐厅', `在好友 ${hostGid} 餐厅蹭饭获得 金币+${coin} 经验+${exp}`, { module: 'restaurant', event: 'restaurant_friend_mooch', result: 'ok', hostGid, coin, exp });
                                }
                            } catch {
                                // Mooch limits or guard catches are expected occasionally.
                            }
                        }
                    } catch {
                        // Skip inaccessible friend restaurants.
                    }
                }
            }
        });
    } catch (error: any) {
        nextCheckAt = Date.now() + Math.max(checkMinutes, 10) * 60_000;
        log('餐厅', `餐厅巡查失败：${error?.message || error}`, {
            module: 'restaurant', event: 'restaurant_automation', result: 'error',
        });
    }
}

function resetSchedule(): void {
    nextCheckAt = 0;
    starvedSince = 0;
}

function getStarvedSince(): number {
    return starvedSince;
}

function setStarvedSince(ts: number): void {
    starvedSince = ts;
}

module.exports = {
    GLOBAL_SCENE_RESTAURANT,
    RESTAURANT_DAY_SHARE_ID,
    GROWTH_FUND_PASS_TYPE_RESTAURANT,
    isUnlocked,
    getRoutineState,
    getSnapshot,
    operate,
    run,
    resetSchedule,
    getStarvedSince,
    setStarvedSince,
    collectRestockableSlots,
};
