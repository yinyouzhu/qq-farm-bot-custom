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
            try {
                const req = types.ClaimTaskRewardRequest.encode(types.ClaimTaskRewardRequest.create({
                    id: toLong(taskId),
                    do_shared: doShared,
                })).finish();
                await network.sendMsgAsync('gamepb.taskpb.TaskService', 'ClaimTaskReward', req);
            } catch (err) {
                if (!doShared) throw err;
                const fallbackReq = types.ClaimTaskRewardRequest.encode(types.ClaimTaskRewardRequest.create({
                    id: toLong(taskId),
                    do_shared: false,
                })).finish();
                await network.sendMsgAsync('gamepb.taskpb.TaskService', 'ClaimTaskReward', fallbackReq);
            }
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
    recipeOverviewReply: any = null,
    staffCandidatesReply: any = null,
    employmentRecordsReply: any = null,
    layoutSetReply: any = null,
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
    const socialItems = (Array.isArray(restaurant?.social?.social_items) ? restaurant.social.social_items : []).map((item: any) => ({
        instanceId: toNum(item?.instance_id),
        itemId: toNum(item?.item_id),
        placerGid: toNum(item?.placer_gid),
        expiresAt: toNum(item?.expires_at),
        x: toNum(item?.x),
        y: toNum(item?.y),
    }));
    const employerStaffList = Array.isArray(employ?.employer_state?.staffs) ? employ.employer_state.staffs : [];
    const employerEmpByStaff = new Map<number, number>();
    for (const es of employerStaffList) {
        const sid = toNum(es?.staff_id);
        const eid = toNum(es?.employment_id);
        if (sid > 0 && eid > 0) employerEmpByStaff.set(sid, eid);
    }
    const staffs = (Array.isArray(restaurant?.staffs) ? restaurant.staffs : []).map((s: any) => {
        const staffId = toNum(s?.staff_id);
        const employmentId = toNum(s?.employment_id) || employerEmpByStaff.get(staffId) || 0;
        return {
            staffId,
            job: toNum(s?.job),
            endAt: toNum(s?.end_at),
            canChangeJob: s?.can_change_job === true,
            cfgId: toNum(s?.cfg_id),
            employmentId,
        };
    });
    const trustChecks: any[] = [];
    for (const s of [...(Array.isArray(restaurant?.staffs) ? restaurant.staffs : []), ...employerStaffList]) {
        const empId = toNum(s?.employment_id) || employerEmpByStaff.get(toNum(s?.staff_id)) || 0;
        for (const tc of (Array.isArray(s?.trust_checks) ? s.trust_checks : [])) {
            trustChecks.push({
                employmentId: empId,
                checkId: toNum(tc?.check_id),
                nextAction: toNum(tc?.next_action),
                deadlineAt: toNum(tc?.deadline_at),
                hasUnreadResult: tc?.has_unread_result === true,
            });
        }
    }
    const history = (Array.isArray(employ?.employee_state?.history) ? employ.employee_state.history : []).map((e: any) => ({
        employmentId: toNum(e?.employment_id),
        actualWage: toNum(e?.actual_wage),
        settledWage: toNum(e?.settled_wage),
        endAt: toNum(e?.end_at),
        status: toNum(e?.status),
    }));
    const activeEmploy = (Array.isArray(employ?.employee_state?.active) ? employ.employee_state.active : []).map((e: any) => {
        const empId = toNum(e?.employment_id);
        for (const tc of (Array.isArray(e?.trust_checks) ? e.trust_checks : [])) {
            trustChecks.push({
                employmentId: empId,
                checkId: toNum(tc?.check_id),
                nextAction: toNum(tc?.next_action),
                deadlineAt: toNum(tc?.deadline_at),
                hasUnreadResult: tc?.has_unread_result === true,
            });
        }
        return {
            employmentId: empId,
            expectWage: toNum(e?.expect_wage),
            endAt: toNum(e?.end_at),
            status: toNum(e?.status),
            job: toNum(e?.job),
        };
    });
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
            tuitionCount: toNum(r?.tuition?.count),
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
    const staffCandidates = (Array.isArray(staffCandidatesReply?.candidates) ? staffCandidatesReply.candidates : []).map((c: any) => ({
        cfgId: toNum(c?.cfg_id),
        state: toNum(c?.state),
        workingJob: toNum(c?.working_job),
        endAt: toNum(c?.end_at),
        hireCosts: (Array.isArray(c?.hire_costs) ? c.hire_costs : []).map((h: any) => ({
            tierId: toNum(h?.tier_id),
            wage: toNum(h?.wage),
            hireSec: toNum(h?.hire_sec),
        })),
    }));
    const pendingRewards = (Array.isArray(employmentRecordsReply?.pending_rewards) ? employmentRecordsReply.pending_rewards : []).map((r: any) => ({
        id: toNum(r?.id),
        count: toNum(r?.count),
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
        socialItems,
        canCleanTrash: restaurant?.social?.can_clean_trash === true,
        staffs,
        employerState: employ?.employer_state ? {
            maxStaffs: toNum(employ.employer_state.max_staffs),
            staffCount: (Array.isArray(employ.employer_state.staffs) ? employ.employer_state.staffs : []).length,
        } : null,
        staffCandidates,
        trustChecks,
        pendingRewards,
        employeeState: {
            hireState: toNum(employ?.employee_state?.hire_state),
            active: activeEmploy,
            claimableWageIds: history.filter((e: any) => e.employmentId > 0 && e.actualWage > 0 && e.settledWage <= 0).map((e: any) => e.employmentId),
        },
        layout: restaurant?.layout ? {
            layoutId: toNum(restaurant.layout.layout_id),
            name: String(restaurant.layout.name || ''),
            active: restaurant.layout.active === true,
            hasSavedLayout: restaurant.layout.has_saved_layout === true,
            version: toNum(restaurant.layout.version),
        } : null,
        expansion: restaurant?.expansion ? {
            x: toNum(restaurant.expansion.x),
            y: toNum(restaurant.expansion.y),
            count: toNum(restaurant.expansion.count),
        } : null,
        layoutSet: layoutSetReply ? {
            activeLayoutId: toNum(layoutSetReply?.layout_set?.active_layout_id),
        } : null,
        recipeOverview: recipeOverviewReply ? {
            restockThresholdPermyriad: toNum(recipeOverviewReply?.restock_threshold_permyriad),
            lowStockThresholdPermyriad: toNum(recipeOverviewReply?.low_stock_threshold_permyriad),
        } : null,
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
    const recipeOverview = includeExtended
        ? await rpc(
            'gamepb.restaurantpb.RestaurantRecipeService',
            'GetAllRecipeProgress',
            'RestaurantGetAllRecipeProgressRequest',
            'RestaurantRecipeProgressOverview',
            {},
        ).catch(() => null)
        : null;
    const staffCandidates = includeExtended
        ? await rpc(
            'gamepb.restaurantpb.RestaurantStaffService',
            'GetStaffCandidates',
            'RestaurantGetStaffCandidatesRequest',
            'RestaurantGetStaffCandidatesResponse',
            { ark_sharer_gid: toLong(0), ark_token: '' },
        ).catch(() => null)
        : null;
    const employmentRecords = includeExtended
        ? await rpc(
            'gamepb.restaurantpb.RestaurantStaffService',
            'GetEmploymentRecords',
            'RestaurantGetEmploymentRecordsRequest',
            'RestaurantGetEmploymentRecordsResponse',
            {},
        ).catch(() => null)
        : null;
    const layoutSet = includeExtended
        ? await rpc(
            'gamepb.restaurantpb.RestaurantBuildService',
            'GetLayoutSet',
            'RestaurantGetLayoutSetRequest',
            'RestaurantGetLayoutSetReply',
            {},
        ).catch(() => null)
        : null;
    return {
        restaurant,
        employ,
        studyDispatches,
        hostLearners,
        growthFundEntry,
        decorRewards,
        recipeOverview,
        staffCandidates,
        employmentRecords,
        layoutSet,
    };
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
        return normalizeRestaurantSnapshot(
            ctx.restaurant,
            ctx.employ,
            ctx.studyDispatches,
            ctx.hostLearners,
            ctx.growthFundEntry,
            ctx.decorRewards,
            ctx.recipeOverview,
            ctx.staffCandidates,
            ctx.employmentRecords,
            ctx.layoutSet,
        );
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

async function executeAutoPlaceOrders(restaurant: any): Promise<number> {
    const mainSlots = Array.isArray(restaurant?.dish_slots?.main_slot) ? restaurant.dish_slots.main_slot : [];
    const hasStock = mainSlots.some((s: any) => s?.unlocked === true && toNum(s?.dish_id) > 0 && toNum(s?.remaining) > 0);
    if (!hasStock) return 0;

    const occupied = new Set(
        (Array.isArray(restaurant?.open_orders) ? restaurant.open_orders : [])
            .map((o: any) => toNum(o?.place_id))
            .filter((id: number) => id > 0),
    );
    const candidateSeats = [1, 2, 3, 4].filter(id => !occupied.has(id));
    if (candidateSeats.length === 0) return 0;

    const nowMs = Date.now();
    const orders = candidateSeats.map((id, idx) => ({
        place_id: toLong(id),
        client_order_id: toLong(nowMs + idx),
    }));
    try {
        const reply = await rpc(
            'gamepb.restaurantpb.RestaurantOrderService',
            'ProcessOrders',
            'RestaurantProcessOrdersRequest',
            'RestaurantProcessOrdersReply',
            { orders, checkout_order_ids: [], timestamp: toLong(nowMs) },
        );
        return Array.isArray(reply?.accepted_orders) ? reply.accepted_orders.length : 0;
    } catch {
        return 0;
    }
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
        // Already ended/settled records (end_reason > 0) do not need RecallStudy again.
        if (toNum(record?.end_reason) > 0) continue;
        if (!(await isStudyCompleted(record, nowSec))) continue;
        try {
            await rpc(
                'gamepb.restaurantpb.RestaurantStudyService',
                'RecallStudy',
                'RestaurantRecallStudyRequest',
                'RestaurantRecallStudyReply',
                { dispatch_id: toLong(dispatchId) },
            );
            recalled += 1;
        } catch {
            // Ignore single recall failure.
        }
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

async function executeCleanSocialItems(restaurant: any): Promise<number> {
    const items = Array.isArray(restaurant?.social?.social_items) ? restaurant.social.social_items : [];
    const instanceIds = items.map((item: any) => toNum(item?.instance_id)).filter((id: number) => id > 0);
    if (instanceIds.length === 0) return 0;
    await rpc(
        'gamepb.restaurantpb.RestaurantSocialService',
        'CleanSocialItems',
        'RestaurantCleanSocialItemsRequest',
        'RestaurantCleanSocialItemsReply',
        { instance_ids: instanceIds.map(toLong) },
    );
    return instanceIds.length;
}

async function executeClaimEmploymentReward(employ: any): Promise<number> {
    const history = Array.isArray(employ?.employee_state?.history) ? employ.employee_state.history : [];
    const active = Array.isArray(employ?.employee_state?.active) ? employ.employee_state.active : [];
    const ids = [...history, ...active]
        .map((item: any) => toNum(item?.employment_id))
        .filter((id: number) => id > 0);
    if (ids.length === 0) return 0;
    const reply = await rpc(
        'gamepb.restaurantpb.RestaurantStaffService',
        'ClaimEmploymentReward',
        'RestaurantClaimEmploymentRewardRequest',
        'RestaurantClaimEmploymentRewardResponse',
        { employment_ids: [...new Set(ids)].map(toLong) },
    );
    return Array.isArray(reply?.rewards) ? reply.rewards.length : 0;
}

async function executePayPendingTuitions(studyDispatches: any): Promise<number> {
    const records = Array.isArray(studyDispatches?.records) ? studyDispatches.records : [];
    let paid = 0;
    for (const r of records) {
        const dispatchId = toNum(r?.dispatch_id);
        const tuitionCount = toNum(r?.tuition?.count);
        if (dispatchId <= 0 || tuitionCount <= 0) continue;
        try {
            await rpc(
                'gamepb.restaurantpb.RestaurantStudyService',
                'PayStudyTuition',
                'RestaurantPayStudyTuitionRequest',
                'RestaurantPayStudyTuitionReply',
                { dispatch_id: toLong(dispatchId) },
            );
            paid += 1;
        } catch {
            // Ignore unpayable or already paid tuition errors.
        }
    }
    return paid;
}

async function executeAutoTrustChecks(restaurant: any, employ: any): Promise<number> {
    const checks: Array<{ employmentId: number; checkId: number }> = [];
    for (const s of (Array.isArray(restaurant?.staffs) ? restaurant.staffs : [])) {
        const empId = toNum(s?.employment_id);
        for (const tc of (Array.isArray(s?.trust_checks) ? s.trust_checks : [])) {
            const checkId = toNum(tc?.check_id);
            const nextAction = toNum(tc?.next_action);
            if (empId > 0 && checkId > 0 && nextAction > 0) {
                checks.push({ employmentId: empId, checkId });
            }
        }
    }
    for (const e of (Array.isArray(employ?.employee_state?.active) ? employ.employee_state.active : [])) {
        const empId = toNum(e?.employment_id);
        for (const tc of (Array.isArray(e?.trust_checks) ? e.trust_checks : [])) {
            const checkId = toNum(tc?.check_id);
            const nextAction = toNum(tc?.next_action);
            if (empId > 0 && checkId > 0 && nextAction > 0) {
                checks.push({ employmentId: empId, checkId });
            }
        }
    }
    let handled = 0;
    for (const item of checks) {
        try {
            await rpc(
                'gamepb.restaurantpb.RestaurantSocialService',
                'TrustCheckDecide',
                'RestaurantTrustCheckDecideRequest',
                'RestaurantTrustCheckDecideReply',
                { employment_id: toLong(item.employmentId), check_id: toLong(item.checkId), option: 1 },
            );
            handled += 1;
        } catch {
            // Ignore trust check state errors.
        }
    }
    return handled;
}

async function executeAutoHireStaff(employ: any): Promise<number> {
    const maxStaffs = toNum(employ?.employer_state?.max_staffs);
    const currentStaffs = Array.isArray(employ?.employer_state?.staffs) ? employ.employer_state.staffs.length : 0;
    if (maxStaffs <= 0 || currentStaffs >= maxStaffs) return 0;
    const candidatesReply = await rpc(
        'gamepb.restaurantpb.RestaurantStaffService',
        'GetStaffCandidates',
        'RestaurantGetStaffCandidatesRequest',
        'RestaurantGetStaffCandidatesResponse',
        { ark_sharer_gid: toLong(0), ark_token: '' },
    ).catch(() => null);
    const candidates = Array.isArray(candidatesReply?.candidates) ? candidatesReply.candidates : [];
    const available = candidates.filter((c: any) => toNum(c?.cfg_id) > 0 && (toNum(c?.state) === 0 || toNum(c?.state) === 1));
    if (available.length === 0) return 0;
    const slotsLeft = maxStaffs - currentStaffs;
    const targets = available.slice(0, slotsLeft).map((c: any) => {
        const tierId = toNum(c?.hire_costs?.[0]?.tier_id) || 1;
        return {
            source: 1,
            target_id: toLong(0),
            tier_id: toLong(tierId),
            job: 1,
            ark_token: '',
            cfg_id: toLong(toNum(c.cfg_id)),
        };
    });
    const reply = await rpc(
        'gamepb.restaurantpb.RestaurantStaffService',
        'HireStaff',
        'RestaurantHireStaffRequest',
        'RestaurantHireStaffResponse',
        { targets },
    );
    return (Array.isArray(reply?.results) ? reply.results : []).filter((r: any) => toNum(r?.code) === 0).length;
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
            case 'placeOrders': {
                const placeIds = Array.isArray(input?.placeIds) ? input.placeIds.map(toNum).filter((id: number) => id > 0) : [];
                if (placeIds.length === 0) throw new Error('请提供座位 placeIds');
                const nowMs = Date.now();
                const orders = placeIds.map((id: number, idx: number) => ({
                    place_id: toLong(id),
                    client_order_id: toLong(nowMs + idx),
                }));
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantOrderService',
                    'ProcessOrders',
                    'RestaurantProcessOrdersRequest',
                    'RestaurantProcessOrdersReply',
                    { orders, checkout_order_ids: [], timestamp: toLong(nowMs) },
                );
                const count = Array.isArray(reply?.accepted_orders) ? reply.accepted_orders.length : orders.length;
                log('餐厅', `接待客人下单 ${count} 桌`, { module: 'restaurant', event: 'restaurant_place_orders', result: 'ok', count });
                return { ok: true, count, reply, message: `已接待 ${count} 桌客人` };
            }
            case 'restockSlot': {
                const slotId = toNum(input?.slotId);
                const dishId = toNum(input?.dishId);
                const count = Math.max(1, toNum(input?.count) || 1);
                if (slotId <= 0) throw new Error('缺少有效的菜槽 slotId');
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'RestockDish',
                    'RestaurantRestockDishRequest',
                    'RestaurantRestockDishReply',
                    { slot: { slot_id: toLong(slotId), dish_id: toLong(dishId), count: toLong(count) } },
                );
                log('餐厅', `补充菜槽 #${slotId} 菜品 #${dishId} x${count}`, { module: 'restaurant', event: 'restaurant_restock_slot', result: 'ok', slotId, dishId, count });
                return { ok: true, reply, message: `菜槽 #${slotId} 补菜完成` };
            }
            case 'selectCuisine': {
                const cuisineId = toNum(input?.cuisineId);
                if (cuisineId <= 0) throw new Error('缺少有效的菜系 cuisineId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'SelectCuisine',
                    'RestaurantSelectCuisineRequest',
                    'RestaurantSelectCuisineReply',
                    { cuisine_id: toLong(cuisineId) },
                );
                log('餐厅', `已切换餐厅菜系 #${cuisineId}`, { module: 'restaurant', event: 'restaurant_select_cuisine', result: 'ok', cuisineId });
                return { ok: true, message: `已选择菜系 #${cuisineId}` };
            }
            case 'trialRecipe': {
                const dishId = toNum(input?.dishId);
                const ingredientIds = Array.isArray(input?.ingredientIds) ? input.ingredientIds.map(toNum).filter((id: number) => id > 0) : [];
                if (dishId <= 0) throw new Error('缺少有效的菜品 dishId');
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'TrialRecipe',
                    'RestaurantTrialRecipeRequest',
                    'RestaurantTrialRecipeReply',
                    { dish_id: toLong(dishId), ingredient_ids: ingredientIds.map(toLong) },
                );
                log('餐厅', `试做菜谱 #${dishId}`, { module: 'restaurant', event: 'restaurant_trial_recipe', result: 'ok', dishId });
                return { ok: true, reply, message: `已试做菜谱 #${dishId}` };
            }
            case 'replaceDish': {
                const slotId = toNum(input?.slotId);
                const dishId = toNum(input?.dishId);
                if (slotId <= 0 || dishId <= 0) throw new Error('缺少有效的 slotId 或 dishId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'ReplaceDish',
                    'RestaurantReplaceDishRequest',
                    'RestaurantReplaceDishReply',
                    { slot_id: toLong(slotId), dish_id: toLong(dishId) },
                );
                log('餐厅', `菜槽 #${slotId} 更换菜品为 #${dishId}`, { module: 'restaurant', event: 'restaurant_replace_dish', result: 'ok', slotId, dishId });
                return { ok: true, message: `菜槽 #${slotId} 已更换为菜品 #${dishId}` };
            }
            case 'recycleDish': {
                const slotId = toNum(input?.slotId);
                const dishId = toNum(input?.dishId);
                const count = Math.max(1, toNum(input?.count) || 1);
                if (slotId <= 0 || dishId <= 0) throw new Error('缺少有效的 slotId 或 dishId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'RecycleDish',
                    'RestaurantRecycleDishRequest',
                    'RestaurantRecycleDishReply',
                    { slot_id: toLong(slotId), dish_id: toLong(dishId), count: toLong(count) },
                );
                log('餐厅', `回收菜槽 #${slotId} 菜品 #${dishId} x${count}`, { module: 'restaurant', event: 'restaurant_recycle_dish', result: 'ok', slotId, dishId, count });
                return { ok: true, message: `已回收菜品 #${dishId} x${count}` };
            }
            case 'createRestaurant': {
                const name = String(input?.name || '').trim();
                if (!name) throw new Error('请输入餐厅名称');
                const cuisineId = toNum(input?.cuisineId) || 1;
                const characterId = toNum(input?.characterId) || 1;
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantService',
                    'CreateRestaurant',
                    'RestaurantCreateRestaurantRequest',
                    'RestaurantCreateRestaurantReply',
                    { name, cuisine_id: toLong(cuisineId), character_id: toLong(characterId) },
                );
                log('餐厅', `创建餐厅「${name}」`, { module: 'restaurant', event: 'restaurant_create', result: 'ok', name });
                return { ok: true, reply, message: `餐厅「${name}」创建成功` };
            }
            case 'renameRestaurant': {
                const name = String(input?.name || '').trim();
                if (!name) throw new Error('请输入新的餐厅名称');
                await rpc(
                    'gamepb.restaurantpb.RestaurantService',
                    'RenameRestaurant',
                    'RestaurantRenameRestaurantRequest',
                    'RestaurantRenameRestaurantReply',
                    { name },
                );
                log('餐厅', `餐厅已改名为「${name}」`, { module: 'restaurant', event: 'restaurant_rename', result: 'ok', name });
                return { ok: true, message: `餐厅已改名为「${name}」` };
            }
            case 'setCharacter': {
                const characterId = toNum(input?.characterId);
                if (characterId <= 0) throw new Error('缺少有效的角色 characterId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantService',
                    'SetRestaurantCharacter',
                    'RestaurantSetRestaurantCharacterRequest',
                    'RestaurantSetRestaurantCharacterReply',
                    { character_id: toLong(characterId) },
                );
                log('餐厅', `设置餐厅形象角色 #${characterId}`, { module: 'restaurant', event: 'restaurant_set_character', result: 'ok', characterId });
                return { ok: true, message: `已切换餐厅形象 #${characterId}` };
            }
            case 'buyLayout': {
                const layoutId = toNum(input?.layoutId);
                if (layoutId <= 0) throw new Error('缺少有效的布局 layoutId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantBuildService',
                    'BuyLayout',
                    'RestaurantBuyLayoutRequest',
                    'RestaurantBuyLayoutReply',
                    { layout_id: toLong(layoutId), expected_costs: [] },
                );
                log('餐厅', `购买餐厅布局 #${layoutId}`, { module: 'restaurant', event: 'restaurant_buy_layout', result: 'ok', layoutId });
                return { ok: true, message: `已购买布局 #${layoutId}` };
            }
            case 'switchLayout': {
                const layoutId = toNum(input?.layoutId);
                if (layoutId <= 0) throw new Error('缺少有效的布局 layoutId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantBuildService',
                    'SwitchLayout',
                    'RestaurantSwitchLayoutRequest',
                    'RestaurantSwitchLayoutReply',
                    { layout_id: toLong(layoutId) },
                );
                log('餐厅', `切换餐厅布局为 #${layoutId}`, { module: 'restaurant', event: 'restaurant_switch_layout', result: 'ok', layoutId });
                return { ok: true, message: `已切换布局 #${layoutId}` };
            }
            case 'expandLayout': {
                const xCells = toNum(input?.xCells);
                const yCells = toNum(input?.yCells);
                if (xCells <= 0 && yCells <= 0) throw new Error('请指定扩建格数 xCells 或 yCells');
                await rpc(
                    'gamepb.restaurantpb.RestaurantBuildService',
                    'ExpandLayout',
                    'RestaurantExpandLayoutRequest',
                    'RestaurantExpandLayoutReply',
                    { x_cells: toLong(xCells), y_cells: toLong(yCells) },
                );
                log('餐厅', `扩建餐厅场地 (${xCells}x${yCells})`, { module: 'restaurant', event: 'restaurant_expand_layout', result: 'ok', xCells, yCells });
                return { ok: true, message: '餐厅扩建完成' };
            }
            case 'hireStaff': {
                const rawTargets = Array.isArray(input?.targets)
                    ? input.targets
                    : [{
                        source: toNum(input?.source) || 1,
                        target_id: toLong(toNum(input?.targetId)),
                        tier_id: toLong(toNum(input?.tierId) || 1),
                        job: toNum(input?.job) || 1,
                        ark_token: String(input?.arkToken || ''),
                        cfg_id: toLong(toNum(input?.cfgId)),
                    }];
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantStaffService',
                    'HireStaff',
                    'RestaurantHireStaffRequest',
                    'RestaurantHireStaffResponse',
                    { targets: rawTargets },
                );
                const count = (Array.isArray(reply?.results) ? reply.results : []).filter((r: any) => toNum(r?.code) === 0).length;
                log('餐厅', `雇佣员工完成（成功 ${count} 位）`, { module: 'restaurant', event: 'restaurant_hire_staff', result: 'ok', count });
                return { ok: true, count, reply, message: count > 0 ? `成功雇佣 ${count} 位员工` : '未能雇佣员工' };
            }
            case 'changeStaffJob': {
                const employmentId = toNum(input?.employmentId);
                const job = toNum(input?.job);
                if (employmentId <= 0 || job <= 0) throw new Error('缺少有效的 employmentId 或 job');
                await rpc(
                    'gamepb.restaurantpb.RestaurantStaffService',
                    'ChangeStaffJob',
                    'RestaurantChangeStaffJobRequest',
                    'RestaurantChangeStaffJobReply',
                    { employment_id: toLong(employmentId), job },
                );
                log('餐厅', `调整员工 #${employmentId} 岗位为 ${job}`, { module: 'restaurant', event: 'restaurant_change_staff_job', result: 'ok', employmentId, job });
                return { ok: true, message: `已调整员工 #${employmentId} 岗位` };
            }
            case 'dismissStaff': {
                const employmentId = toNum(input?.employmentId);
                if (employmentId <= 0) throw new Error('缺少有效的 employmentId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantStaffService',
                    'DismissStaff',
                    'RestaurantDismissStaffRequest',
                    'RestaurantDismissStaffReply',
                    { employment_id: toLong(employmentId) },
                );
                log('餐厅', `解雇员工 #${employmentId}`, { module: 'restaurant', event: 'restaurant_dismiss_staff', result: 'ok', employmentId });
                return { ok: true, message: `已解雇员工 #${employmentId}` };
            }
            case 'claimEmploymentReward': {
                const count = employ ? await executeClaimEmploymentReward(employ) : 0;
                if (count > 0) log('餐厅', `领取雇佣奖励（${count} 项）`, { module: 'restaurant', event: 'restaurant_claim_employment_reward', result: 'ok', count });
                return { ok: true, count, message: count > 0 ? `已领取雇佣奖励 ${count} 项` : '暂无可领取的雇佣奖励' };
            }
            case 'trustCheckStart': {
                const employmentId = toNum(input?.employmentId);
                const option = toNum(input?.option) || 1;
                if (employmentId <= 0) throw new Error('缺少有效的 employmentId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantSocialService',
                    'TrustCheckStart',
                    'RestaurantTrustCheckStartRequest',
                    'RestaurantTrustCheckStartReply',
                    { employment_id: toLong(employmentId), option },
                );
                log('餐厅', `发起员工 #${employmentId} 信任检查`, { module: 'restaurant', event: 'restaurant_trust_check_start', result: 'ok', employmentId });
                return { ok: true, message: `已发起信任检查 #${employmentId}` };
            }
            case 'trustCheckDecide': {
                const employmentId = toNum(input?.employmentId);
                const checkId = toNum(input?.checkId);
                const option = toNum(input?.option) || 1;
                if (employmentId <= 0 || checkId <= 0) throw new Error('缺少有效的 employmentId 或 checkId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantSocialService',
                    'TrustCheckDecide',
                    'RestaurantTrustCheckDecideRequest',
                    'RestaurantTrustCheckDecideReply',
                    { employment_id: toLong(employmentId), check_id: toLong(checkId), option },
                );
                log('餐厅', `完成员工 #${employmentId} 信任检查决策`, { module: 'restaurant', event: 'restaurant_trust_check_decide', result: 'ok', employmentId, checkId });
                return { ok: true, message: '已完成信任检查决策' };
            }
            case 'cleanSocialItems': {
                const count = restaurant ? await executeCleanSocialItems(restaurant) : 0;
                if (count > 0) log('餐厅', `清理餐厅捣乱道具 ${count} 个`, { module: 'restaurant', event: 'restaurant_clean_social_items', result: 'ok', count });
                return { ok: true, count, message: count > 0 ? `已清理 ${count} 个捣乱道具` : '餐厅暂无捣乱道具' };
            }
            case 'exposeLearner': {
                const hostGid = toNum(input?.hostGid) || toNum(userState.gid);
                const learnerGid = toNum(input?.learnerGid);
                const dispatchId = toNum(input?.dispatchId);
                if (learnerGid <= 0 || dispatchId <= 0) throw new Error('缺少有效的 learnerGid 或 dispatchId');
                await rpc(
                    'gamepb.restaurantpb.RestaurantStudyService',
                    'ExposeLearner',
                    'RestaurantExposeLearnerRequest',
                    'RestaurantExposeLearnerReply',
                    { host_gid: toLong(hostGid), learner_gid: toLong(learnerGid), dispatch_id: toLong(dispatchId) },
                );
                log('餐厅', `揭发好友 ${learnerGid} 偷师`, { module: 'restaurant', event: 'restaurant_expose_learner', result: 'ok', learnerGid, dispatchId });
                return { ok: true, message: `已揭发偷师者 ${learnerGid}` };
            }
            case 'payStudyTuition': {
                const dispatchId = toNum(input?.dispatchId);
                if (dispatchId <= 0) throw new Error('缺少有效的 dispatchId');
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantStudyService',
                    'PayStudyTuition',
                    'RestaurantPayStudyTuitionRequest',
                    'RestaurantPayStudyTuitionReply',
                    { dispatch_id: toLong(dispatchId) },
                );
                log('餐厅', `支付偷师学费 #${dispatchId}`, { module: 'restaurant', event: 'restaurant_pay_tuition', result: 'ok', dispatchId });
                return { ok: true, reply, message: '已支付偷师学费' };
            }
            default:
                throw new Error(`未知的餐厅操作: ${action}`);
        }
    });
}

async function run(options: { canContinue?: () => boolean } = {}): Promise<void> {
    const state = getRoutineState();
    if (state.doneToday) return;

    const auto: any = getAutomation();
    const checkSeconds = Math.max(5, toNum(auto.restaurant_check_seconds) || (toNum(auto.restaurant_check_minutes) ? toNum(auto.restaurant_check_minutes) * 60 : 300));
    nextCheckAt = Date.now() + checkSeconds * 1000;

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

            if (auto.restaurant_clean_social_items === true) {
                try {
                    const count = await executeCleanSocialItems(restaurant);
                    if (count > 0) {
                        log('餐厅', `清理餐厅捣乱道具 ${count} 个`, { module: 'restaurant', event: 'restaurant_clean_social_items', result: 'ok', count });
                    }
                } catch {
                    // Ignore clean social item errors.
                }
            }

            if (auto.restaurant_process_orders === true) {
                const count = await executeProcessOrders(restaurant);
                if (count > 0) {
                    log('餐厅', `结算餐厅订单 ${count} 单`, { module: 'restaurant', event: 'restaurant_process_orders', result: 'ok', count });
                }
            }

            if (auto.restaurant_place_orders === true) {
                const placed = await executeAutoPlaceOrders(restaurant);
                if (placed > 0) {
                    log('餐厅', `自动接待客人下单 ${placed} 桌`, { module: 'restaurant', event: 'restaurant_place_orders', result: 'ok', count: placed });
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

            if (auto.restaurant_claim_employment_reward === true && employ) {
                try {
                    const count = await executeClaimEmploymentReward(employ);
                    if (count > 0) {
                        log('餐厅', `自动领取雇佣奖励 ${count} 项`, { module: 'restaurant', event: 'restaurant_claim_employment_reward', result: 'ok', count });
                    }
                } catch {
                    // Ignore unclaimable employment reward errors.
                }
            }

            if (auto.restaurant_trust_check === true) {
                try {
                    const count = await executeAutoTrustChecks(restaurant, employ);
                    if (count > 0) {
                        log('餐厅', `自动处理信任检查 ${count} 项`, { module: 'restaurant', event: 'restaurant_trust_check_decide', result: 'ok', count });
                    }
                } catch {
                    // Ignore trust check errors.
                }
            }

            if (auto.restaurant_auto_hire === true && employ) {
                try {
                    const count = await executeAutoHireStaff(employ);
                    if (count > 0) {
                        log('餐厅', `自动雇佣餐厅员工 ${count} 位`, { module: 'restaurant', event: 'restaurant_hire_staff', result: 'ok', count });
                    }
                } catch {
                    // Ignore auto hire errors.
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

            let remainingStudyRecords = (Array.isArray(studyDispatches?.records) ? studyDispatches.records : [])
                .filter((r: any) => toNum(r?.end_reason) === 0).length;
            if (auto.restaurant_pay_tuition === true && remainingStudyRecords > 0) {
                try {
                    const paid = await executePayPendingTuitions(studyDispatches);
                    if (paid > 0) {
                        log('餐厅', `自动支付偷师学费 ${paid} 项`, { module: 'restaurant', event: 'restaurant_pay_tuition', result: 'ok', count: paid });
                    }
                } catch {
                    // Ignore tuition payment errors.
                }
            }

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
        nextCheckAt = Date.now() + Math.max(checkSeconds, 600) * 1000;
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
