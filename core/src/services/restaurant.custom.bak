import type { RestaurantAutomationConfig } from '../config/restaurant-automation';
export {};

const { getAutomation, getKnownFriendGids } = require('../models/store');
const network = require('../utils/network');
const { types } = require('../utils/proto');
const { log, toNum, toLong } = require('../utils/utils');
const { runExclusiveAutomationTask } = require('./automation-lock');
const { runWithSendContext } = require('./ranch/context');
const { recordRestaurantOperation } = require('./operation-ledger');
const { getAllFriends } = require('./friend/api');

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
        || auto.restaurant_auto_hire === true
        || auto.restaurant_trust_check === true
        || auto.restaurant_auto_research === true
        || auto.restaurant_auto_replace_dish === true
        || auto.restaurant_auto_task_line === true
        || auto.restaurant_auto_furniture === true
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
    const dishId = toNum(slot?.dish_id);
    const staticCfg = loadRestaurantStaticConfigs();
    return {
        slotId: toNum(slot?.slot_id),
        kind,
        unlocked: slot?.unlocked === true,
        slotType: toNum(slot?.slot_type),
        dishId,
        dishName: dishId > 0 ? String(staticCfg.dishesById.get(dishId)?.name || '') : '',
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

function collectGrowthFundChildTasks(entry: any) {
    const children = Array.isArray(entry?.children) ? entry.children : [];
    const tasks: Array<{ activityId: number; taskId: number; desc: string }> = [];
    const tiers: Array<{ activityId: number; tierId: number }> = [];
    for (const child of children) {
        const actId = toNum(child?.activity?.id ?? child?.activity?.activity_id);
        if (actId <= 0) continue;
        const body = child?.data?.task || child?.task;
        if (!body) continue;
        for (const t of Array.isArray(body.tasks) ? body.tasks : []) {
            const taskId = toNum(t?.task_id);
            if (taskId > 0 && toNum(t?.status) === 1) {
                tasks.push({ activityId: actId, taskId, desc: String(t?.desc || `任务#${taskId}`) });
            }
        }
        for (const tier of Array.isArray(body.tiers) ? body.tiers : []) {
            const tierId = toNum(tier?.tier_id);
            if (tierId > 0 && toNum(tier?.status) === 1) {
                tiers.push({ activityId: actId, tierId });
            }
        }
    }
    return { tasks, tiers };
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
    const childTasks = collectGrowthFundChildTasks(entry);
    const claimableTierCount = tiers.filter((t: any) => t.claimable).length;
    const claimableTaskCount = childTasks.tasks.length + childTasks.tiers.length;
    return {
        activityId: String(entry?.activity?.id || ''),
        title: String(entry?.activity?.name || '爆单计划'),
        unlocked: !!fund.unlocked,
        totalTiers: tiers.length,
        claimedCount: tiers.filter((t: any) => t.claimed).length,
        claimableTierCount,
        claimableTaskCount,
        claimableCount: claimableTierCount + claimableTaskCount,
        tiers,
    };
}

async function executeClaimGrowthFund(): Promise<{ claimedCount: number; claimedTiers: number; claimedTasks: number; title: string }> {
    let entry = await fetchGrowthFundEntry();
    if (!entry) return { claimedCount: 0, claimedTiers: 0, claimedTasks: 0, title: '爆单计划' };
    const title = String(entry?.activity?.name || '爆单计划');

    // 1. 先领取爆单计划子活动中的已完成任务与阶段奖励（领取后可能推高战令进度并解锁新档位）
    let claimedTasks = 0;
    const childTasks = collectGrowthFundChildTasks(entry);
    if (types.ActivityTaskClaimRequest) {
        for (const t of childTasks.tasks) {
            try {
                const opBody = types.ActivityTaskClaimRequest.encode(
                    types.ActivityTaskClaimRequest.create({
                        activity_id: t.activityId,
                        operate_type: 82,
                        task_claim: { task_id: t.taskId },
                    }),
                ).finish();
                await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', Buffer.from(opBody));
                claimedTasks += 1;
                log('餐厅', `领取「${title}」任务「${t.desc}」奖励（标准领取）`, {
                    module: 'restaurant', event: 'restaurant_growth_fund', result: 'ok', claimMode: 'standard', taskId: t.taskId,
                });
            } catch {
                // Ignore unclaimable child task errors.
            }
        }
    }
    if (types.ActivityTaskTierClaimRequest) {
        for (const tier of childTasks.tiers) {
            try {
                const opBody = types.ActivityTaskTierClaimRequest.encode(
                    types.ActivityTaskTierClaimRequest.create({
                        activity_id: tier.activityId,
                        operate_type: 83,
                        task_tier_claim: { tier_id: tier.tierId },
                    }),
                ).finish();
                await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', Buffer.from(opBody));
                claimedTasks += 1;
                log('餐厅', `领取「${title}」任务阶段 #${tier.tierId} 奖励（标准领取）`, {
                    module: 'restaurant', event: 'restaurant_growth_fund', result: 'ok', claimMode: 'standard', tierId: tier.tierId,
                });
            } catch {
                // Ignore unclaimable child tier errors.
            }
        }
    }

    if (claimedTasks > 0) {
        entry = (await fetchGrowthFundEntry()) || entry;
    }

    // 2. 领取爆单计划战令可领档位（operate_type 76 一次领取所有可领档）
    const normalized = normalizeGrowthFund(entry);
    let claimedTiers = 0;
    if (normalized && normalized.activityId && normalized.claimableTierCount > 0 && types.TravelGrowthFundOperateRequest && types.ActivityOperateReply) {
        const req = types.TravelGrowthFundOperateRequest.encode(types.TravelGrowthFundOperateRequest.fromObject({
            activity_id: normalized.activityId,
            operate_type: 76,
        })).finish();
        const { body, meta } = await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', Buffer.from(req));
        if (Number(meta?.error_code ?? 0) !== 0) {
            throw new Error(String(meta?.error_message || `爆单计划领取失败 code=${meta?.error_code}`));
        }
        types.ActivityOperateReply.decode(body);
        claimedTiers = normalized.claimableTierCount;
        log('餐厅', `领取「${normalized.title}」档位奖励 ${claimedTiers} 档（标准领取）`, {
            module: 'restaurant', event: 'restaurant_growth_fund', result: 'ok', claimMode: 'standard', count: claimedTiers,
        });
    }

    return { claimedCount: claimedTiers + claimedTasks, claimedTiers, claimedTasks, title: normalized?.title || title };
}

async function executeClaimRestaurantTasks(): Promise<number> {
    if (!types.TaskInfoRequest || !types.TaskInfoReply) return 0;
    const taskReq = types.TaskInfoRequest.encode(types.TaskInfoRequest.create({ global_scene_id: 3 })).finish();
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
        const taskLabel = String(task?.desc || `任务#${taskId}`);
        const shareMult = Math.max(1, toNum(task.share_multiple) || 1);
        try {
            let actualDoubled = shareMult > 1;
            try {
                const req = types.ClaimTaskRewardRequest.encode(types.ClaimTaskRewardRequest.create({
                    id: toLong(taskId),
                    do_shared: actualDoubled,
                })).finish();
                await network.sendMsgAsync('gamepb.taskpb.TaskService', 'ClaimTaskReward', req);
            } catch (err) {
                if (!actualDoubled) throw err;
                actualDoubled = false;
                const fallbackReq = types.ClaimTaskRewardRequest.encode(types.ClaimTaskRewardRequest.create({
                    id: toLong(taskId),
                    do_shared: false,
                })).finish();
                await network.sendMsgAsync('gamepb.taskpb.TaskService', 'ClaimTaskReward', fallbackReq);
            }
            claimedCount += 1;
            log('餐厅', `领取餐厅任务「${taskLabel}」奖励（${actualDoubled ? `分享翻倍领取 x${shareMult}倍` : '标准领取'}）`, {
                module: 'restaurant',
                event: 'restaurant_task',
                result: 'ok',
                taskId,
                claimMode: actualDoubled ? 'double' : 'standard',
                shareMultiple: actualDoubled ? shareMult : 1,
            });
        } catch {
            // Skip single task failure so others still claim.
        }
    }

    const actives = Array.isArray(info.actives) ? info.actives : [];
    for (const active of actives) {
        const activeType = toNum(active?.type);
        const curPoint = toNum(active?.progress ?? active?.cur_point);
        const rewards = Array.isArray(active?.rewards) ? active.rewards : [];
        const pointIds = rewards
            .filter((r: any) => toNum(r?.status) === 2 || (toNum(r?.status) === 0 && toNum(r?.need_progress ?? r?.need_point) > 0 && curPoint >= toNum(r?.need_progress ?? r?.need_point)))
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
                log('餐厅', `领取餐厅活跃度奖励 ${pointIds.length} 档（标准领取）`, {
                    module: 'restaurant',
                    event: 'restaurant_task',
                    result: 'ok',
                    count: pointIds.length,
                    claimMode: 'standard',
                });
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
    const staticCfg = loadRestaurantStaticConfigs();
    const openOrders = (Array.isArray(restaurant?.open_orders) ? restaurant.open_orders : []).map((o: any) => {
        const checkoutAtMs = toNum(o?.checkout_at_ms);
        const mainDishId = toNum(o?.main_dish_id);
        const sideDishId = toNum(o?.side_dish_id);
        return {
            orderId: toNum(o?.order_id),
            placeId: toNum(o?.place_id),
            mainDishId,
            mainDishName: mainDishId > 0 ? String(staticCfg.dishesById.get(mainDishId)?.name || '') : '',
            sideDishId,
            sideDishName: sideDishId > 0 ? String(staticCfg.dishesById.get(sideDishId)?.name || '') : '',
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
        const dishId = toNum(r?.dish_id);
        const dishCfg = dishId > 0 ? staticCfg.dishesById.get(dishId) : null;
        return {
            dispatchId: toNum(r?.dispatch_id),
            state: toNum(r?.state),
            hostGid: toNum(r?.host_gid),
            dishId,
            dishName: dishCfg ? String(dishCfg.name || '') : '',
            dishType: dishCfg ? String(dishCfg.dish_type || '') : '',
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
    const hostLearners = (Array.isArray(hostLearnersReply?.learners) ? hostLearnersReply.learners : []).map((hl: any) => {
        const l = hl?.learner || hl;
        return {
            learnerGid: toNum(l?.profile?.gid ?? l?.learner_gid),
            dispatchId: toNum(l?.dispatch_id),
            dishId: toNum(l?.dish_id),
            startAt: toNum(l?.start_at),
            endAt: toNum(l?.protection_end_at ?? l?.end_at),
        };
    });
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
            furnitures: (() => {
                const staticCfg = loadRestaurantStaticConfigs();
                const list = Array.isArray(restaurant.layout.furnitures) ? restaurant.layout.furnitures : [];
                return list.map((f: any) => {
                    const itemId = toNum(f?.item_id);
                    const meta = staticCfg.furnitures.find((x: any) => toNum(x?.id) === itemId);
                    const item = staticCfg.items.get(itemId);
                    const typeCode = itemId >= 18000000 ? Math.floor((itemId % 1000000) / 10000) : 0;
                    return {
                        instanceId: toNum(f?.instance_id),
                        itemId,
                        name: String(item?.name || meta?.furniture_type || `家具#${itemId}`),
                        furnitureType: String(meta?.furniture_type || ''),
                        typeCode,
                        level: Math.max(1, toNum(f?.level) || 1),
                        zoneId: toNum(f?.placement?.zone_id),
                        x: toNum(f?.placement?.position_x),
                        y: toNum(f?.placement?.position_y),
                    };
                });
            })(),
            tables: (() => {
                const staticCfg = loadRestaurantStaticConfigs();
                const list = Array.isArray(restaurant.layout.furnitures) ? restaurant.layout.furnitures : [];
                return list
                    .filter((f: any) => {
                        const itemId = toNum(f?.item_id);
                        const meta = staticCfg.furnitures.find((x: any) => toNum(x?.id) === itemId);
                        return meta?.furniture_type === '桌椅' || (itemId >= 18000000 && Math.floor((itemId % 1000000) / 10000) === 1);
                    })
                    .map((f: any) => {
                        const itemId = toNum(f?.item_id);
                        const item = staticCfg.items.get(itemId);
                        return {
                            instanceId: toNum(f?.instance_id),
                            itemId,
                            name: String(item?.name || '桌椅'),
                            level: Math.max(1, toNum(f?.level) || 1),
                            zoneId: toNum(f?.placement?.zone_id),
                            x: toNum(f?.placement?.position_x),
                            y: toNum(f?.placement?.position_y),
                        };
                    })
                    .sort((a: any, b: any) => a.instanceId - b.instanceId);
            })(),
        } : null,
        expansion: restaurant?.expansion ? {
            x: toNum(restaurant.expansion.x),
            y: toNum(restaurant.expansion.y),
            count: toNum(restaurant.expansion.count),
        } : null,
        layoutSet: layoutSetReply ? {
            activeLayoutId: toNum(layoutSetReply?.layout_set?.active_layout_id),
        } : null,
        recipeOverview: recipeOverviewReply ? (() => {
            const staticCfg = loadRestaurantStaticConfigs();
            const progressMap = new Map<number, any>();
            for (const r of Object.values(recipeOverviewReply?.recipes || {}) as any[]) {
                const did = toNum(r?.dish_id);
                if (did > 0) progressMap.set(did, r);
            }
            const parseCost = (raw: any) => {
                const parts = String(raw || '').split(':');
                return parts.length >= 2 ? toNum(parts[1]) : 0;
            };
            const mergedIds = new Set<number>([
                ...progressMap.keys(),
                ...staticCfg.dishesById.keys(),
            ]);
            const restLevel = Math.max(1, toNum(profile?.level) || 1);
            const equippedDishIds = new Set<number>([
                ...mainSlots.map((s: any) => s.dishId),
                ...sideSlots.map((s: any) => s.dishId),
            ].filter((id: number) => id > 0));
            const parseCondLevel = (condRaw: any) => {
                const m = String(condRaw || '').match(/(\d+)/);
                return m ? toNum(m[1]) : 0;
            };
            const recipes = [...mergedIds].sort((a, b) => a - b).map((dishId) => {
                const r = progressMap.get(dishId);
                const cfg = staticCfg.dishesById.get(dishId);
                const candidates = String(cfg?.candidate_ingredients || '')
                    .split(';')
                    .map(v => toNum(v))
                    .filter((id: number) => id > 0)
                    .map((id: number) => ({
                        id,
                        name: String(staticCfg.ingredientsById.get(id)?.name || `原料#${id}`),
                    }));
                const cuisineId = toNum(cfg?.cuisine_id);
                let recipeState = r ? toNum(r?.recipe_state) : 3;
                if (equippedDishIds.has(dishId)) {
                    recipeState = 2;
                } else if (!r && cuisineId === 0) {
                    const needLv = parseCondLevel(cfg?.cond);
                    if (needLv <= 0 || restLevel >= needLv) {
                        recipeState = 2;
                    }
                }
                return {
                    dishId,
                    name: String(cfg?.name || `菜品#${dishId}`),
                    dishType: String(cfg?.dish_type || ''),
                    cuisineId,
                    cond: String(cfg?.cond || ''),
                    sellPrice: parseCost(cfg?.sell_price),
                    researchCost: parseCost(cfg?.research_cost),
                    exp: toNum(cfg?.exp),
                    cookTimeSec: Math.round(toNum(cfg?.cook_time) / 1000),
                    diningTimeSec: Math.round(toNum(cfg?.dining_time) / 1000),
                    proficiencyCap: toNum(cfg?.proficiency_cap),
                    description: String(cfg?.description || ''),
                    ingredientCount: toNum(cfg?.ingredient_count),
                    candidateIngredients: candidates,
                    recipeState,
                    proficiency: toNum(r?.proficiency),
                    learnSource: toNum(r?.learn_source),
                    canReveal: r?.trial_progress?.can_reveal === true,
                    trialFailCount: toNum(r?.trial_progress?.fail_count),
                    trialIngredientIds: Array.isArray(r?.trial_progress?.ingredient_ids) ? r.trial_progress.ingredient_ids.map((x: any) => toNum(x)) : [],
                    endAtMs: toNum(r?.research_progress?.end_at_ms),
                };
            });
            return {
                cuisineId: toNum(recipeOverviewReply?.cuisine_id),
                cuisineChangesUsed: toNum(recipeOverviewReply?.cuisine_changes_used),
                restockThresholdPermyriad: toNum(recipeOverviewReply?.settings?.restock_threshold_permyriad),
                lowStockThresholdPermyriad: toNum(recipeOverviewReply?.settings?.low_stock_threshold_permyriad),
                recipes,
            };
        })() : null,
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
    const layoutReply = includeExtended && (!Array.isArray(restaurant?.layout?.furnitures) || restaurant.layout.furnitures.length === 0)
        ? await rpc(
            'gamepb.restaurantpb.RestaurantBuildService',
            'GetLayout',
            'RestaurantGetLayoutRequest',
            'RestaurantGetLayoutReply',
            {},
        ).catch(() => null)
        : null;
    if (layoutReply?.layout && restaurant) {
        restaurant.layout = layoutReply.layout;
    }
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

const RESTAURANT_USABLE_ITEM_IDS = new Set([80041, 80042, 80043]);
const RESTAURANT_PROP_ITEM_IDS = new Set([80041, 80042, 80043, 1035, 6020, 6021, 6022, 6023, 390001]);

async function fetchRestaurantBagItems(): Promise<Array<{ id: number; uid: number; name: string; count: number; type: number; desc: string; canUse: boolean }>> {
    if (!types.BagRequest || !types.BagReply) return [];
    try {
        const breq = types.BagRequest.encode(types.BagRequest.create({})).finish();
        const { body: bbody } = await network.sendMsgAsync('gamepb.itempb.ItemService', 'Bag', breq);
        const breply = types.BagReply.decode(bbody);
        const rawItems = Array.isArray(breply?.item_bag?.items) ? breply.item_bag.items : [];
        const staticCfg = loadRestaurantStaticConfigs();
        const merged = new Map<number, { id: number; uid: number; name: string; count: number; type: number; desc: string; canUse: boolean }>();
        for (const it of rawItems) {
            const id = toNum(it?.id);
            const count = toNum(it?.count);
            if (id <= 0 || count <= 0) continue;
            const cfg = staticCfg.items.get(id);
            const type = toNum(cfg?.type);
            if (!RESTAURANT_PROP_ITEM_IDS.has(id) && type !== 201 && type !== 204 && type !== 209) continue;
            const prev = merged.get(id);
            if (prev) {
                prev.count += count;
            } else {
                merged.set(id, {
                    id,
                    uid: toNum(it?.uid),
                    name: String(cfg?.name || `道具#${id}`),
                    count,
                    type,
                    desc: String(cfg?.desc || ''),
                    canUse: RESTAURANT_USABLE_ITEM_IDS.has(id),
                });
            }
        }
        return Array.from(merged.values()).sort((a, b) => {
            if (a.canUse !== b.canUse) return a.canUse ? -1 : 1;
            return a.id - b.id;
        });
    } catch {
        return [];
    }
}

async function getSnapshot(): Promise<any> {
    if (!isUnlocked()) {
        return {
            unlocked: false,
            reason: '餐厅尚未解锁，请先在游戏中开启餐厅（场景 3）',
        };
    }
    return inRestaurantScene(async (initialRestaurant: any) => {
        const [ctx, bagItems] = await Promise.all([
            fetchRestaurantContext(initialRestaurant, true),
            fetchRestaurantBagItems(),
        ]);
        if (!ctx.restaurant) {
            return { unlocked: true, empty: true, reason: '暂未获取到餐厅数据，请确认已在游戏内创建餐厅' };
        }
        const snap = normalizeRestaurantSnapshot(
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
        return { ...snap, bagItems };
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
    const tableCount = (Array.isArray(restaurant?.layout?.furnitures) ? restaurant.layout.furnitures : [])
        .filter((f: any) => {
            const itemId = toNum(f?.item_id);
            return itemId >= 18000000 && Math.floor((itemId % 1000000) / 10000) === 1;
        }).length;
    const seatTotal = Math.max(4, tableCount);
    const candidateSeats = Array.from({ length: seatTotal }, (_, i) => i + 1).filter(id => !occupied.has(id));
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
    recordRestaurantOperation({
        action: 'processOrders',
        label: `结算餐厅订单 ${readyOrderIds.length} 单`,
        completed: readyOrderIds.length,
        costs: [],
        rewards: [],
    });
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

async function inFriendRestaurant<T>(hostGid: number, hostType: number, fn: () => Promise<T>): Promise<T> {
    if (types.VisitEnterSceneRequest) {
        const enterBody = types.VisitEnterSceneRequest.encode(types.VisitEnterSceneRequest.create({
            host_gid: toLong(hostGid),
            global_scene_id: GLOBAL_SCENE_RESTAURANT,
            reason: 2,
            host_type: hostType,
        })).finish();
        await network.sendMsgAsync('gamepb.visitpb.VisitService', 'EnterScene', enterBody);
    }
    try {
        return await fn();
    } finally {
        if (types.VisitLeaveSceneRequest) {
            const leaveBody = types.VisitLeaveSceneRequest.encode(types.VisitLeaveSceneRequest.create({
                host_gid: toLong(hostGid),
                global_scene_id: GLOBAL_SCENE_RESTAURANT,
                host_type: hostType,
            })).finish();
            await network.sendMsgAsync('gamepb.visitpb.VisitService', 'LeaveScene', leaveBody).catch(() => {});
        }
    }
}

async function executeDispatchStudiesToFriends(
    selfGid: number,
    maxCount = 4,
    activeHostGids: Set<number> = new Set(),
    diagnostics?: {
        checkedFriends: number;
        notCreatedFriends: number;
        recentStudiedFriends: number;
        visitedRestaurants: number;
        candidateCount: number;
        learnableCount: number;
        lastError: string;
    },
): Promise<Array<{ hostGid: number; dishId: number }>> {
    const gidSet = new Set<number>(
        (getKnownFriendGids() || []).map((g: any) => toNum(g)).filter((g: number) => g > 0 && g !== selfGid),
    );
    try {
        const allRes = await getAllFriends(false, 'normal');
        for (const f of (Array.isArray(allRes?.game_friends) ? allRes.game_friends : [])) {
            const gid = toNum(f?.gid);
            if (gid > 0 && gid !== selfGid) gidSet.add(gid);
        }
    } catch {
        // Ignore getAllFriends failure.
    }
    if (types.GetGameFriendsRequest && types.GetGameFriendsReply) {
        try {
            const freq = types.GetGameFriendsRequest.encode(types.GetGameFriendsRequest.create({})).finish();
            const { body: fbody } = await network.sendMsgAsync('gamepb.friendpb.FriendService', 'GetGameFriends', freq);
            const freply = types.GetGameFriendsReply.decode(fbody);
            for (const f of (Array.isArray(freply?.game_friends) ? freply.game_friends : [])) {
                const gid = toNum(f?.gid);
                if (gid > 0 && gid !== selfGid) gidSet.add(gid);
            }
        } catch {
            // Ignore friend sync failure.
        }
    }
    if (types.GetAllFriendsRequest && types.GetAllFriendsReply) {
        try {
            const freq = types.GetAllFriendsRequest.encode(types.GetAllFriendsRequest.create({ global_scene_id: GLOBAL_SCENE_RESTAURANT })).finish();
            const { body: fbody } = await network.sendMsgAsync('gamepb.friendpb.FriendService', 'GetAll', freq);
            const freply = types.GetAllFriendsReply.decode(fbody);
            for (const f of (Array.isArray(freply?.game_friends) ? freply.game_friends : [])) {
                const gid = toNum(f?.gid);
                if (gid > 0 && gid !== selfGid) gidSet.add(gid);
            }
        } catch {
            // Ignore scene friend sync failure.
        }
    }
    const syncReq: any = types.SyncAllRequest || types.SyncAllFriendsRequest;
    const syncRep: any = types.SyncAllReply || types.SyncAllFriendsReply;
    if (syncReq && syncRep) {
        for (const sceneId of [GLOBAL_SCENE_RESTAURANT, 1]) {
            try {
                const freq = syncReq.encode(syncReq.create({ open_ids: [], global_scene_id: sceneId })).finish();
                const { body: fbody } = await network.sendMsgAsync('gamepb.friendpb.FriendService', 'SyncAll', freq);
                const freply = syncRep.decode(fbody);
                for (const f of [
                    ...(Array.isArray(freply?.game_friends) ? freply.game_friends : []),
                    ...(Array.isArray(freply?.recommended_friends) ? freply.recommended_friends : []),
                ]) {
                    const gid = toNum(f?.gid);
                    if (gid > 0 && gid !== selfGid) gidSet.add(gid);
                }
            } catch {
                // Ignore SyncAll failure.
            }
        }
    }

    const gids = [...gidSet];
    const globalCandidates: Array<{ hostGid: number; dishId: number; expectedProficiency: number }> = [];

    // 1. 先完整访问一遍所有好友餐厅，收集全部可偷师菜品
    for (const hostGid of gids) {
        if (diagnostics) diagnostics.checkedFriends += 1;
        try {
            const list = await inFriendRestaurant(hostGid, 0, async () => {
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantStudyService',
                    'GetStudyCandidates',
                    'RestaurantGetStudyCandidatesRequest',
                    'RestaurantGetStudyCandidatesReply',
                    { host_gid: toLong(hostGid), host_type: 0 },
                );
                if (diagnostics) diagnostics.visitedRestaurants += 1;
                const candidates = Array.isArray(reply?.candidates) ? reply.candidates : [];
                if (diagnostics) diagnostics.candidateCount += candidates.length;
                return candidates
                    .filter((c: any) => {
                        if (toNum(c?.dish_id) <= 0) return false;
                        const cap = toNum(c?.proficiency_cap);
                        const total = toNum(c?.total_proficiency);
                        return cap <= 0 || total < cap;
                    })
                    .map((c: any) => ({
                        hostGid,
                        dishId: toNum(c.dish_id),
                        expectedProficiency: toNum(c?.preview?.expected_proficiency),
                    }));
            });
            if (diagnostics) diagnostics.learnableCount += list.length;
            globalCandidates.push(...list);
        } catch (err: any) {
            const msg = String(err?.message || '');
            if (/1054003|未创建|RestaurantNotCreated/i.test(msg)) {
                if (diagnostics) diagnostics.notCreatedFriends += 1;
            } else if (/1054108|上次已在该好友处偷师/i.test(msg)) {
                if (diagnostics) diagnostics.recentStudiedFriends += 1;
            } else if (diagnostics && msg) {
                diagnostics.lastError = msg;
            }
        }
    }

    // 2. 全局按预计可学且菜品等级（dishId）从高到低排序，依次派出偷师
    globalCandidates.sort((a, b) => {
        const gainDiff = (b.expectedProficiency > 0 ? 1 : 0) - (a.expectedProficiency > 0 ? 1 : 0);
        if (gainDiff !== 0) return gainDiff;
        if (b.dishId !== a.dishId) return b.dishId - a.dishId;
        const activeDiff = (activeHostGids.has(a.hostGid) ? 1 : 0) - (activeHostGids.has(b.hostGid) ? 1 : 0);
        return activeDiff;
    });

    const dispatched: Array<{ hostGid: number; dishId: number }> = [];
    const triedPairs = new Set<string>();
    for (const item of globalCandidates) {
        if (dispatched.length >= maxCount) break;
        const key = `${item.hostGid}:${item.dishId}`;
        if (triedPairs.has(key)) continue;
        triedPairs.add(key);
        try {
            await inFriendRestaurant(item.hostGid, 0, () => rpc(
                'gamepb.restaurantpb.RestaurantStudyService',
                'DispatchStudy',
                'RestaurantDispatchStudyRequest',
                'RestaurantDispatchStudyReply',
                { host_gid: toLong(item.hostGid), dish_id: toLong(item.dishId), host_type: 0 },
            ));
            dispatched.push({ hostGid: item.hostGid, dishId: item.dishId });
        } catch (err: any) {
            const msg = String(err?.message || '');
            if (diagnostics && msg) diagnostics.lastError = `DispatchStudy(${item.hostGid},#${item.dishId}): ${msg}`;
            if (/上限|已满|slot|max/i.test(msg) && /自己|派遣|self|dispatch/i.test(msg)) break;
        }
    }
    return dispatched;
}

async function executeDispatchStudyToFriends(selfGid: number): Promise<{ hostGid: number; dishId: number } | null> {
    const list = await executeDispatchStudiesToFriends(selfGid, 1);
    return list[0] || null;
}

async function executeEvictLearners(hostLearnersReply: any): Promise<number> {
    const learners = Array.isArray(hostLearnersReply?.learners) ? hostLearnersReply.learners : [];
    let evicted = 0;
    for (const hl of learners) {
        const learner = hl?.learner || hl;
        const learnerGid = toNum(learner?.profile?.gid ?? learner?.learner_gid);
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

interface AutoHireDiagnostics {
    reason?: string;
    error?: string;
    currentStaffs?: number;
    maxStaffs?: number;
    candidateCount?: number;
    availableCount?: number;
}

const lastHireSkipState = new Map<string, number>();

function logHireDiagnostic(prefix: string, diag: AutoHireDiagnostics) {
    const detail = diag.error || diag.reason;
    if (!detail) return;
    const key = `${prefix}:${detail}`;
    const now = Date.now();
    const lastAt = lastHireSkipState.get(key) || 0;
    if (now - lastAt < 5 * 60 * 1000) return;
    lastHireSkipState.set(key, now);
    if (diag.error) {
        log('餐厅', `${prefix}失败：${diag.error}`, {
            module: 'restaurant', event: 'restaurant_hire_staff', result: 'error', ...diag,
        });
    } else {
        log('餐厅', `${prefix}跳过：${detail}`, {
            module: 'restaurant', event: 'restaurant_hire_staff', result: 'skip', ...diag,
        });
    }
}

async function executeAutoHireStaff(employ: any, diagnostics?: AutoHireDiagnostics): Promise<number> {
    const maxStaffs = toNum(employ?.employer_state?.max_staffs);
    const currentStaffs = Array.isArray(employ?.employer_state?.staffs) ? employ.employer_state.staffs.length : 0;
    if (diagnostics) {
        diagnostics.currentStaffs = currentStaffs;
        diagnostics.maxStaffs = maxStaffs;
    }
    if (maxStaffs <= 0 || currentStaffs >= maxStaffs) {
        if (diagnostics) diagnostics.reason = `员工位已满 (${currentStaffs}/${maxStaffs})`;
        return 0;
    }
    let candidatesReply: any = null;
    try {
        candidatesReply = await rpc(
            'gamepb.restaurantpb.RestaurantStaffService',
            'GetStaffCandidates',
            'RestaurantGetStaffCandidatesRequest',
            'RestaurantGetStaffCandidatesResponse',
            { ark_sharer_gid: toLong(0), ark_token: '' },
        );
    } catch (err: any) {
        if (diagnostics) diagnostics.error = `GetStaffCandidates: ${String(err?.message || err || '未知错误')}`;
        return 0;
    }
    const candidates = Array.isArray(candidatesReply?.candidates) ? candidatesReply.candidates : [];
    const available = candidates.filter((c: any) => toNum(c?.cfg_id) > 0 && (toNum(c?.state) === 0 || toNum(c?.state) === 1));
    if (diagnostics) {
        diagnostics.candidateCount = candidates.length;
        diagnostics.availableCount = available.length;
    }
    if (available.length === 0) {
        if (diagnostics) {
            const stateSummary = candidates.slice(0, 5).map((c: any) => `#${toNum(c?.cfg_id)}:state=${toNum(c?.state)}`).join(', ');
            diagnostics.reason = candidates.length === 0
                ? '暂无员工候选人'
                : `无可用候选员工（总候选 ${candidates.length}${stateSummary ? `，${stateSummary}` : ''}）`;
        }
        return 0;
    }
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
    try {
        const reply = await rpc(
            'gamepb.restaurantpb.RestaurantStaffService',
            'HireStaff',
            'RestaurantHireStaffRequest',
            'RestaurantHireStaffResponse',
            { targets },
        );
        const results = Array.isArray(reply?.results) ? reply.results : [];
        const hiredCount = results.filter((r: any) => toNum(r?.code) === 0).length;
        if (hiredCount === 0 && diagnostics) {
            const codes = results.map((r: any) => toNum(r?.code)).join(',');
            diagnostics.error = codes ? `HireStaff 返回错误码: ${codes}` : 'HireStaff 未返回成功结果';
        }
        return hiredCount;
    } catch (err: any) {
        if (diagnostics) diagnostics.error = `HireStaff: ${String(err?.message || err || '未知错误')}`;
        return 0;
    }
}

const triedTrialCombosByDish = new Map<number, Set<string>>();

async function executeAutoTrialForDish(dishId: number, recipe: any, dishCfg: any): Promise<boolean> {
    const needCount = Math.max(0, toNum(dishCfg?.ingredient_count));
    const candidates: number[] = String(dishCfg?.candidate_ingredients || '')
        .split(';')
        .map(v => toNum(v))
        .filter((id: number) => id > 0);
    if (needCount <= 0 || candidates.length < needCount) return false;

    const preset = Array.isArray(recipe?.trial_progress?.ingredient_ids)
        ? recipe.trial_progress.ingredient_ids.map(toNum)
        : [];
    let triedSet = triedTrialCombosByDish.get(dishId);
    if (!triedSet) {
        triedSet = new Set<string>();
        triedTrialCombosByDish.set(dishId, triedSet);
    }

    // 最多每轮尝试 2 次试菜组合，避免短时间频繁请求或消耗过多美食金币
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const picked: number[] = [];
        for (let idx = 0; idx < needCount; idx += 1) {
            const fixed = toNum(preset[idx]);
            if (fixed > 0 && !picked.includes(fixed)) {
                picked.push(fixed);
            } else {
                const avail = candidates.filter((id: number) => !picked.includes(id));
                if (avail.length === 0) break;
                const choice = avail[(triedSet.size + idx + attempt) % avail.length]!;
                picked.push(choice);
            }
        }
        if (picked.length < needCount) break;
        const key = picked.join(',');
        if (triedSet.has(key)) {
            // 换一个偏移组合
            const rotated = [...candidates.slice(attempt + 1), ...candidates.slice(0, attempt + 1)];
            const alt: number[] = [];
            for (let idx = 0; idx < needCount; idx += 1) {
                const fixed = toNum(preset[idx]);
                if (fixed > 0 && !alt.includes(fixed)) alt.push(fixed);
                else {
                    const c = rotated.find((id: number) => !alt.includes(id));
                    if (c) alt.push(c);
                }
            }
            if (alt.length < needCount || triedSet.has(alt.join(','))) break;
            picked.splice(0, picked.length, ...alt);
        }
        triedSet.add(picked.join(','));

        const reply = await rpc(
            'gamepb.restaurantpb.RestaurantRecipeService',
            'TrialRecipe',
            'RestaurantTrialRecipeRequest',
            'RestaurantTrialRecipeReply',
            { dish_id: toLong(dishId), ingredient_ids: picked.map(toLong) },
        );
        const cfgCheck = loadRestaurantStaticConfigs();
        const dishName = String(cfgCheck.dishesById.get(dishId)?.name || `菜品#${dishId}`);
        const ingNames = picked.map((id: number) => String(cfgCheck.ingredientsById.get(id)?.name || `#${id}`)).join(' + ');
        const matched = reply?.matched === true || reply?.trial_progress?.can_reveal === true;
        log('餐厅', `自动试菜「${dishName}」选料 [${ingNames}]：${matched ? '匹配成功' : '已记录试菜反馈'}`, {
            module: 'restaurant', event: 'restaurant_trial_recipe', result: 'ok', dishId, matched,
        });
        if (matched) return true;
    }
    return false;
}

async function executeAutoResearchRecipes(recipeOverview: any): Promise<{ startedDishId: number; revealedDishId: number }> {
    const recipes: any[] = Object.values(recipeOverview?.recipes || {});
    const staticCfg = loadRestaurantStaticConfigs();
    const nowMs = Date.now();
    let revealedDishId = 0;
    let startedDishId = 0;

    // 1. Reveal finished research or revealable trial recipes first.
    const toReveal = recipes.find((r: any) => {
        const state = toNum(r?.recipe_state);
        const endAtMs = toNum(r?.research_progress?.end_at_ms);
        return (state === 4 && endAtMs > 0 && endAtMs <= nowMs) || r?.trial_progress?.can_reveal === true;
    });
    if (toReveal && toNum(toReveal.dish_id) > 0) {
        try {
            const dishId = toNum(toReveal.dish_id);
            await rpc(
                'gamepb.restaurantpb.RestaurantRecipeService',
                'RevealRecipe',
                'RestaurantRevealRecipeRequest',
                'RestaurantRevealRecipeReply',
                { dish_id: toLong(dishId) },
            );
            revealedDishId = dishId;
        } catch {
            // Ignore reveal failures.
        }
    }

    // 2. If nothing is currently researching, try unlocked researchable dishes from highest to lowest until one starts.
    const stillResearching = recipes.some((r: any) => toNum(r?.recipe_state) === 4 && toNum(r?.dish_id) !== revealedDishId);
    if (!stillResearching) {
        const researchable = recipes
            .filter((r: any) => toNum(r?.recipe_state) === 1 && toNum(r?.dish_id) > 0)
            .sort((a: any, b: any) => toNum(b?.dish_id) - toNum(a?.dish_id));
        for (const cand of researchable) {
            const dishId = toNum(cand.dish_id);
            const dishCfg = staticCfg.dishesById.get(dishId);
            try {
                await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'ResearchRecipe',
                    'RestaurantResearchRecipeRequest',
                    'RestaurantResearchRecipeReply',
                    { dish_id: toLong(dishId) },
                );
                startedDishId = dishId;
                break;
            } catch {
                // 若需要先通过试菜选料解锁，则自动挑选原料试菜
                if (dishCfg && toNum(dishCfg.ingredient_count) > 0) {
                    try {
                        const matched = await executeAutoTrialForDish(dishId, cand, dishCfg);
                        if (matched) {
                            await rpc(
                                'gamepb.restaurantpb.RestaurantRecipeService',
                                'RevealRecipe',
                                'RestaurantRevealRecipeRequest',
                                'RestaurantRevealRecipeReply',
                                { dish_id: toLong(dishId) },
                            ).catch(() => null);
                            revealedDishId = dishId;
                            break;
                        }
                    } catch {
                        // Ignore trial failures and continue to next dish.
                    }
                }
            }
        }
    }
    return { startedDishId, revealedDishId };
}

async function executeAutoReplaceDishes(restaurant: any, recipeOverview: any): Promise<number> {
    const recipes: any[] = Object.values(recipeOverview?.recipes || {});
    const masteredIds = recipes
        .filter((r: any) => toNum(r?.recipe_state) === 2 && toNum(r?.dish_id) > 0)
        .map((r: any) => toNum(r.dish_id))
        .sort((a: number, b: number) => b - a);
    if (masteredIds.length === 0) return 0;

    const mainSlots = (Array.isArray(restaurant?.dish_slots?.main_slot) ? restaurant.dish_slots.main_slot : [])
        .filter((s: any) => s?.unlocked === true && toNum(s?.slot_id) > 0);
    const sideSlots = (Array.isArray(restaurant?.dish_slots?.side_slot) ? restaurant.dish_slots.side_slot : [])
        .filter((s: any) => s?.unlocked === true && toNum(s?.slot_id) > 0);
    const allSlots = [...mainSlots, ...sideSlots];

    const inferGroupPrefixes = (slots: any[]) => new Set(
        slots.map((s: any) => toNum(s?.dish_id)).filter((id: number) => id > 0).map((id: number) => Math.floor(id / 1000)),
    );
    const mainPrefixes = inferGroupPrefixes(mainSlots);
    const sidePrefixes = inferGroupPrefixes(sideSlots);

    const usedDishIds = new Set(allSlots.map((s: any) => toNum(s?.dish_id)).filter((id: number) => id > 0));
    let replaced = 0;

    const trySlotList = async (slots: any[], ownPrefixes: Set<number>, otherPrefixes: Set<number>) => {
        for (const slot of slots) {
            const slotId = toNum(slot.slot_id);
            const curDishId = toNum(slot.dish_id);
            let betterDishId = 0;
            if (curDishId > 0) {
                // Match the same dish category prefix (Math.floor(dishId / 1000)) so main/side slots stay compatible.
                const groupPrefix = Math.floor(curDishId / 1000);
                betterDishId = masteredIds.find(id => Math.floor(id / 1000) === groupPrefix && id > curDishId && !usedDishIds.has(id)) || 0;
            } else if (ownPrefixes.size > 0) {
                betterDishId = masteredIds.find(id => ownPrefixes.has(Math.floor(id / 1000)) && !usedDishIds.has(id)) || 0;
            } else {
                betterDishId = masteredIds.find(id => !otherPrefixes.has(Math.floor(id / 1000)) && !usedDishIds.has(id)) || 0;
            }
            if (!betterDishId) continue;
            try {
                await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'ReplaceDish',
                    'RestaurantReplaceDishRequest',
                    'RestaurantReplaceDishReply',
                    { slot_id: toLong(slotId), dish_id: toLong(betterDishId) },
                );
                if (curDishId > 0) usedDishIds.delete(curDishId);
                usedDishIds.add(betterDishId);
                ownPrefixes.add(Math.floor(betterDishId / 1000));
                replaced += 1;
            } catch {
                // Ignore slot replacement errors.
            }
        }
    };

    await trySlotList(mainSlots, mainPrefixes, sidePrefixes);
    await trySlotList(sideSlots, sidePrefixes, mainPrefixes);
    return replaced;
}

let cachedRestaurantStaticConfigs: {
    loaded: boolean;
    furnitures: any[];
    items: Map<number, any>;
    zones: any[];
    dishesById: Map<number, any>;
    ingredientsById: Map<number, any>;
} | null = null;

function loadRestaurantStaticConfigs() {
    if (cachedRestaurantStaticConfigs) return cachedRestaurantStaticConfigs;
    const fs = require('node:fs');
    const path = require('node:path');
    const candidates = [
        path.join(__dirname, '..', 'gameConfig', 'restaurant'),
        path.join(__dirname, '..', '..', 'src', 'gameConfig', 'restaurant'),
    ];
    const dir = candidates.find(d => fs.existsSync(d)) || candidates[0];
    const readJson = (name: string) => {
        const p = path.join(dir, name);
        if (!fs.existsSync(p)) return [];
        try {
            const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
            return Array.isArray(parsed) ? parsed : Object.values(parsed || {});
        } catch {
            return [];
        }
    };
    const furnitures = readJson('RSTRestaurantFurnitureConfig.json');
    const itemList = readJson('RSTItemInfoConfig.json');
    const zones = readJson('RSTRestaurantZoneConfig.json');
    const dishList = readJson('RSTRestaurantDishConfig.json');
    const ingList = readJson('RSTRestaurantIngredientConfig.json');
    const items = new Map<number, any>();
    for (const it of itemList) {
        const id = toNum(it?.id);
        if (id > 0) items.set(id, it);
    }
    const dishesById = new Map<number, any>();
    for (const d of dishList) {
        const id = toNum(d?.dish_id);
        if (id > 0) dishesById.set(id, d);
    }
    const ingredientsById = new Map<number, any>();
    for (const ing of ingList) {
        const id = toNum(ing?.ingredient_id);
        if (id > 0) ingredientsById.set(id, ing);
    }
    cachedRestaurantStaticConfigs = {
        loaded: furnitures.length > 0 && items.size > 0,
        furnitures,
        items,
        zones,
        dishesById,
        ingredientsById,
    };
    return cachedRestaurantStaticConfigs;
}

async function executeAutoBuyAndPlaceFurniture(restaurant: any): Promise<number> {
    const cfg = loadRestaurantStaticConfigs();
    if (!cfg.loaded) return 0;

    const restLevel = Math.max(1, toNum(restaurant?.profile?.level) || 1);
    const [layoutReply, limitsReply] = await Promise.all([
        rpc('gamepb.restaurantpb.RestaurantBuildService', 'GetLayout', 'RestaurantGetLayoutRequest', 'RestaurantGetLayoutReply', {}).catch(() => null),
        rpc('gamepb.restaurantpb.RestaurantBuildService', 'GetFurnitureLimits', 'RestaurantGetFurnitureLimitsRequest', 'RestaurantGetFurnitureLimitsReply', {
            type: 0,
            start_level: toLong(1),
            end_level: toLong(restLevel),
        }).catch(() => null),
    ]);
    const layout = layoutReply?.layout || restaurant?.layout;
    const layoutId = toNum(layout?.layout_id) || 1;
    const placedFurnitures: any[] = Array.isArray(layout?.furnitures) ? layout.furnitures : [];
    const expansionX = Math.max(6, toNum(layoutReply?.expansion?.x ?? restaurant?.expansion?.x) || 8);
    const expansionY = Math.max(6, toNum(layoutReply?.expansion?.y ?? restaurant?.expansion?.y) || 8);

    const furnitureMetaById = new Map<number, any>();
    for (const f of cfg.furnitures) {
        const id = toNum(f?.id);
        if (id > 0) furnitureMetaById.set(id, f);
    }

    const FURNITURE_TYPE_CODE_BY_NAME: Record<string, number> = {
        '桌椅': 1,
        '灶台': 2,
        '出餐台': 3,
        '地板': 4,
        '墙纸': 5,
        '门': 6,
        '学艺台': 7,
        '地毯': 8,
        '摆件': 9,
        '墙饰': 10,
        '招牌': 11,
    };
    const resolveFurnitureTypeCode = (meta: any, itemId: number): number => {
        const raw = meta?.furniture_type;
        if (typeof raw === 'number' && raw > 0) return raw;
        if (typeof raw === 'string' && FURNITURE_TYPE_CODE_BY_NAME[raw]) return FURNITURE_TYPE_CODE_BY_NAME[raw];
        if (itemId >= 18000000) return Math.floor((itemId % 1000000) / 10000);
        return 0;
    };
    const DIRECTION_BY_NAME: Record<string, number> = {
        '右下': 1,
        '左下': 2,
        '左上': 3,
        '右上': 4,
    };

    // 统计当前已摆放的各类型家具数量
    const placedCountByType = new Map<number, number>();
    const occupied = new Set<string>();
    for (const pf of placedFurnitures) {
        const itemId = toNum(pf?.item_id);
        const meta = furnitureMetaById.get(itemId);
        const fType = resolveFurnitureTypeCode(meta, itemId);
        if (fType > 0) placedCountByType.set(fType, (placedCountByType.get(fType) || 0) + 1);
        const px = toNum(pf?.placement?.position_x);
        const py = toNum(pf?.placement?.position_y);
        const pz = toNum(pf?.placement?.zone_id);
        occupied.add(`${pz}:${px}:${py}`);
    }

    // 取当前等级对应的各类型家具上限
    const maxCountByType = new Map<number, number>();
    const limitEntries = Array.isArray(limitsReply?.limits) ? limitsReply.limits : [];
    for (const entry of limitEntries) {
        if (toNum(entry?.level) > restLevel) continue;
        for (const lim of Array.isArray(entry?.limit) ? entry.limit : []) {
            const fType = toNum(lim?.type);
            const cnt = toNum(lim?.count);
            if (fType > 0 && cnt > (maxCountByType.get(fType) || 0)) {
                maxCountByType.set(fType, cnt);
            }
        }
    }

    let placedTotal = 0;
    for (const [fType, maxCount] of maxCountByType.entries()) {
        let curCount = placedCountByType.get(fType) || 0;
        if (curCount >= maxCount) continue;

        // 筛选当前等级可用、可拖放摆件的候选家具（优先选评分/ID 较高的）
        const candidates = cfg.furnitures
            .filter((f: any) => {
                if (resolveFurnitureTypeCode(f, toNum(f?.id)) !== fType) return false;
                if (f?.canDrag === false) return false;
                const item = cfg.items.get(toNum(f?.id));
                if (!item) return false;
                const unlockLv = toNum(item?.level ?? item?.unlock_level ?? item?.level_need);
                if (unlockLv > restLevel) return false;
                return true;
            })
            .sort((a: any, b: any) => toNum(b?.score) - toNum(a?.score) || toNum(b?.id) - toNum(a?.id));
        if (candidates.length === 0) continue;

        const targetZones = cfg.zones.filter((z: any) => {
            const allowed = z?.allowed_furniture_types;
            if (Array.isArray(allowed)) return allowed.map(toNum).includes(fType);
            if (typeof allowed === 'string') return allowed.split(/[;,]/).map(toNum).includes(fType);
            return true;
        });
        const zoneId = toNum(targetZones[0]?.id) || 102;
        const candidateItem = candidates[0];
        const itemId = toNum(candidateItem.id);
        const rawDir = candidateItem.default_direction;
        const dir = typeof rawDir === 'number' ? rawDir : (DIRECTION_BY_NAME[String(rawDir || '')] || 1);

        while (curCount < maxCount) {
            let placedOne = false;
            for (let x = 0; x < expansionX && !placedOne; x += 1) {
                for (let y = 0; y < expansionY && !placedOne; y += 1) {
                    const key = `${zoneId}:${x}:${y}`;
                    if (occupied.has(key)) continue;
                    const change = {
                        added: [{
                            instance_id: toLong(0),
                            item_id: toLong(itemId),
                            placement: { zone_id: toLong(zoneId), position_x: toLong(x), position_y: toLong(y), direction: dir },
                        }],
                    };
                    try {
                        const preview = await rpc(
                            'gamepb.restaurantpb.RestaurantBuildService',
                            'PreviewSaveLayout',
                            'RestaurantPreviewSaveLayoutRequest',
                            'RestaurantPreviewSaveLayoutReply',
                            { layout_id: toLong(layoutId), change },
                        );
                        // 拒绝任何需要消耗钻石(1002/2)的自动摆放
                        const hasDiamondCost = (Array.isArray(preview?.costs) ? preview.costs : []).some((c: any) => {
                            const cid = toNum(c?.id);
                            return (cid === 1002 || cid === 2) && toNum(c?.count) > 0;
                        });
                        if (hasDiamondCost) break;
                        await rpc(
                            'gamepb.restaurantpb.RestaurantBuildService',
                            'SaveLayout',
                            'RestaurantSaveLayoutRequest',
                            'RestaurantSaveLayoutReply',
                            { layout_id: toLong(layoutId), change, name: String(layout?.name || '') },
                        );
                        occupied.add(key);
                        curCount += 1;
                        placedTotal += 1;
                        placedOne = true;
                        const itemName = String(cfg.items.get(itemId)?.name || `家具#${itemId}`);
                        log('餐厅', `自动购买并摆放家具「${itemName}」(#${itemId})`, {
                            module: 'restaurant', event: 'restaurant_auto_furniture', result: 'ok', itemId, zoneId, x, y,
                        });
                    } catch {
                        // Try next coordinate if blocked/overlapping.
                    }
                }
            }
            if (!placedOne) break;
        }
    }
    return placedTotal;
}

async function executeAutoTaskLine(restaurant: any, employ: any, selfGid: number): Promise<number> {
    if (!types.TaskInfoRequest || !types.TaskInfoReply) return 0;
    const taskReq = types.TaskInfoRequest.encode(types.TaskInfoRequest.create({ global_scene_id: 3 })).finish();
    const { body: replyBody } = await network.sendMsgAsync('gamepb.taskpb.TaskService', 'TaskInfo', taskReq);
    const reply = types.TaskInfoReply.decode(bodyOrEmpty(replyBody));
    const info = reply?.task_info;
    if (!info) return 0;

    const pendingTasks = [
        ...(Array.isArray(info.growth_tasks) ? info.growth_tasks : []),
        ...(Array.isArray(info.daily_tasks) ? info.daily_tasks : []),
        ...(Array.isArray(info.tasks) ? info.tasks : []),
    ].filter((t: any) =>
        t?.is_unlocked === true && !t?.is_claimed && toNum(t?.progress) < toNum(t?.total_progress) && toNum(t?.total_progress) > 0,
    );
    if (pendingTasks.length === 0) return 0;

    let executed = 0;
    const handledConds = new Set<number>();
    for (const task of pendingTasks) {
        const condType = toNum(task?.cond_type);
        if (condType <= 0 || handledConds.has(condType)) continue;
        handledConds.add(condType);
        try {
            if (condType === 2001) {
                const placed = await executeAutoBuyAndPlaceFurniture(restaurant);
                if (placed > 0) executed += 1;
            } else if (condType === 2002 || condType === 2003) {
                const settled = await executeProcessOrders(restaurant);
                const placed = await executeAutoPlaceOrders(restaurant);
                const restocked = await executeRestockAll(restaurant);
                if (settled + placed + restocked > 0) {
                    executed += 1;
                    log('餐厅', `任务线驱动：处理订单/补菜（结算 ${settled}，下单 ${placed}，补菜 ${restocked}）`, {
                        module: 'restaurant', event: 'restaurant_auto_task_line', result: 'ok', condType,
                    });
                }
            } else if (condType === 2004 || condType === 2005) {
                const overview = await rpc('gamepb.restaurantpb.RestaurantRecipeService', 'GetAllRecipeProgress', 'RestaurantGetAllRecipeProgressRequest', 'RestaurantRecipeProgressOverview', {}).catch(() => null);
                if (overview) {
                    const res = await executeAutoResearchRecipes(overview);
                    if (res.revealedDishId > 0 || res.startedDishId > 0) {
                        executed += 1;
                        log('餐厅', `任务线驱动：研发菜谱（揭晓 #${res.revealedDishId}，新开研发 #${res.startedDishId}）`, {
                            module: 'restaurant', event: 'restaurant_auto_task_line', result: 'ok', condType,
                        });
                    }
                }
            } else if (condType === 2009 && employ) {
                const hireDiag: AutoHireDiagnostics = {};
                const hired = await executeAutoHireStaff(employ, hireDiag);
                if (hired > 0) {
                    executed += 1;
                    log('餐厅', `任务线驱动：自动雇佣员工 ${hired} 位`, {
                        module: 'restaurant', event: 'restaurant_auto_task_line', result: 'ok', condType, count: hired,
                    });
                } else {
                    logHireDiagnostic('任务线驱动雇佣员工', hireDiag);
                }
            } else if (condType === 2010 || condType === 2011) {
                const selfCleaned = await executeCleanTrash(restaurant, selfGid);
                if (selfCleaned > 0) executed += 1;
                const gids: number[] = (getKnownFriendGids() || []).map(toNum).filter((g: number) => g > 0 && g !== selfGid);
                for (const hostGid of gids.slice(0, 2)) {
                    const view = await rpc('gamepb.restaurantpb.RestaurantService', 'GetRestaurantVisitorView', 'RestaurantGetRestaurantVisitorViewRequest', 'RestaurantGetRestaurantVisitorViewReply', {
                        host_gid: toLong(hostGid), host_type: 0,
                    }).catch(() => null);
                    if (view?.restaurant) {
                        await executeCleanTrash(view.restaurant, hostGid);
                        executed += 1;
                    }
                }
                if (executed > 0) {
                    log('餐厅', `任务线驱动：完成清理垃圾/拜访好友任务`, {
                        module: 'restaurant', event: 'restaurant_auto_task_line', result: 'ok', condType,
                    });
                }
            } else if (condType === 2012) {
                const dispatched = await executeDispatchStudyToFriends(selfGid);
                if (dispatched) {
                    executed += 1;
                    log('餐厅', `任务线驱动：派遣前往好友 ${dispatched.hostGid} 偷师菜品 #${dispatched.dishId}`, {
                        module: 'restaurant', event: 'restaurant_auto_task_line', result: 'ok', condType, ...dispatched,
                    });
                }
            }
        } catch {
            // Ignore single task condition failure so others still run.
        }
    }
    if (executed > 0) {
        await executeClaimRestaurantTasks().catch(() => 0);
    }
    return executed;
}

function bodyOrEmpty(body: any) {
    return body || Buffer.alloc(0);
}

const RESTAURANT_ACTIVITY_TYPES = new Set([222, 301, 311, 312]);

function isRestaurantActivityNode(node: any): boolean {
    const actType = toNum(node?.activity?.type);
    const title = String(node?.activity?.name || '');
    if (RESTAURANT_ACTIVITY_TYPES.has(actType)) return true;
    if (node?.newbie_open || node?.growth_fund) return true;
    if (/餐厅|开业大吉|爆单计划|新手红包/.test(title)) return true;
    return false;
}

function normalizeActivityItems(rawItems: any[], staticCfg: ReturnType<typeof loadRestaurantStaticConfigs>) {
    return (Array.isArray(rawItems) ? rawItems : []).map((it: any) => {
        const iid = toNum(it?.id);
        return {
            id: iid,
            name: String(staticCfg.items.get(iid)?.name || `物品#${iid}`),
            count: toNum(it?.count),
        };
    }).filter((it: any) => it.id > 0 && it.count > 0);
}

function collectNodeTree(node: any, out: any[] = []): any[] {
    if (!node) return out;
    out.push(node);
    for (const c of (Array.isArray(node.children) ? node.children : [])) {
        collectNodeTree(c, out);
    }
    return out;
}

async function fetchRestaurantActivities(): Promise<any[]> {
    if (!types.ActivityListRequest || !types.ActivityListReply) return [];
    const staticCfg = loadRestaurantStaticConfigs();
    const byId = new Map<number, any>();
    for (const sceneId of [1, GLOBAL_SCENE_RESTAURANT]) {
        try {
            const reqBody = types.ActivityListRequest.encode(
                types.ActivityListRequest.create({ game_scene_id: sceneId }),
            ).finish();
            const { body: replyBody } = await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'List', reqBody);
            const listReply = types.ActivityListReply.decode(replyBody);
            const dailyReply = types.DailySigninActivityListReply ? types.DailySigninActivityListReply.decode(replyBody) : null;
            const activities = Array.isArray(listReply?.activities) ? listReply.activities : [];
            const dailyActivities = Array.isArray(dailyReply?.activities) ? dailyReply.activities : [];
            for (let i = 0; i < activities.length; i += 1) {
                const node = activities[i];
                const actId = toNum(node?.activity?.id ?? node?.activity?.activity_id);
                if (actId <= 0 || byId.has(actId)) continue;
                if (!isRestaurantActivityNode(node)) continue;
                const dailyNode = dailyActivities[i];
                byId.set(actId, { node, dailyNode });
            }
        } catch {
            // Ignore single scene list failure.
        }
    }

    const nowMs = Date.now();
    return Array.from(byId.entries()).map(([actId, pair]) => {
        const { node, dailyNode } = pair;
        const act = node?.activity || {};
        const startTimeSec = toNum(act?.start_time);
        const endTimeSec = toNum(act?.end_time);
        const startTimeMs = startTimeSec > 0 ? startTimeSec * 1000 : 0;
        const endTimeMs = endTimeSec > 0 ? endTimeSec * 1000 : 0;
        const status = startTimeMs > 0 && nowMs < startTimeMs
            ? 'upcoming'
            : (endTimeMs > 0 && nowMs > endTimeMs ? 'ended' : 'active');
        const allNodes = collectNodeTree(node);

        const newbieOpen = node?.newbie_open
            ? {
                participateEndAtMs: toNum(node.newbie_open.participate_end_at) * 1000,
                privilegeExpireAtMs: toNum(node.newbie_open.privilege_expire_at) * 1000,
                monthCardGranted: Boolean(node.newbie_open.month_card_granted),
                signinDays: (Array.isArray(node.newbie_open.signin_days) ? node.newbie_open.signin_days : []).map((d: any) => ({
                    day: toNum(d?.day),
                    state: toNum(d?.state), // 1=locked, 2=claimable, 3=claimed
                    rewards: normalizeActivityItems(d?.rewards, staticCfg),
                })),
            }
            : null;

        const growthFund = node?.growth_fund
            ? normalizeGrowthFund({ activity: act, data: node })
            : null;

        const tasks: any[] = [];
        const taskTiers: any[] = [];
        const inviteFriendTiers: any[] = [];
        const globalCountTiers: any[] = [];
        let globalCountTotal = 0;
        let inviteGift: any = null;

        for (const sub of allNodes) {
            const subActId = toNum(sub?.activity?.id ?? sub?.activity?.activity_id) || actId;
            if (sub?.task) {
                for (const t of (Array.isArray(sub.task.tasks) ? sub.task.tasks : [])) {
                    const taskId = toNum(t?.task_id);
                    if (taskId <= 0) continue;
                    const progress = toNum(t?.progress);
                    const target = toNum(t?.target);
                    const claimed = Boolean(t?.claimed);
                    const claimable = !claimed && target > 0 && progress >= target;
                    tasks.push({
                        activityId: subActId,
                        taskId,
                        desc: String(t?.desc || `任务 #${taskId}`),
                        progress,
                        target,
                        claimed,
                        claimable,
                        rewards: normalizeActivityItems(t?.rewards, staticCfg),
                    });
                }
                for (const tier of (Array.isArray(sub.task.tiers) ? sub.task.tiers : [])) {
                    const tierId = toNum(tier?.tier_id);
                    if (tierId <= 0) continue;
                    const st = toNum(tier?.status);
                    taskTiers.push({
                        activityId: subActId,
                        tierId,
                        threshold: toNum(tier?.threshold),
                        status: st,
                        claimable: st === 1,
                        claimed: st === 2,
                        rewards: normalizeActivityItems(tier?.reward, staticCfg),
                    });
                }
            }
            if (sub?.invite_friend) {
                for (const tier of (Array.isArray(sub.invite_friend.tiers) ? sub.invite_friend.tiers : [])) {
                    const tierId = toNum(tier?.tier_id);
                    if (tierId <= 0) continue;
                    const st = toNum(tier?.status);
                    inviteFriendTiers.push({
                        activityId: subActId,
                        tierId,
                        threshold: toNum(tier?.threshold),
                        status: st,
                        claimable: st === 1,
                        claimed: st === 2,
                        rewards: normalizeActivityItems(tier?.reward, staticCfg),
                    });
                }
            }
            if (sub?.global_count) {
                globalCountTotal = Math.max(globalCountTotal, toNum(sub.global_count.total));
                for (const tier of (Array.isArray(sub.global_count.tiers) ? sub.global_count.tiers : [])) {
                    const tierId = toNum(tier?.tier_id);
                    if (tierId <= 0) continue;
                    const st = toNum(tier?.status);
                    globalCountTiers.push({
                        activityId: subActId,
                        tierId,
                        needTotal: toNum(tier?.need_total),
                        status: st,
                        claimable: st === 1,
                        claimed: st === 2,
                        rewards: normalizeActivityItems(tier?.reward, staticCfg),
                    });
                }
            }
            if (sub?.invite_gift && !inviteGift) {
                const ig = sub.invite_gift;
                const tiers = (Array.isArray(ig.tiers) ? ig.tiers : []).map((tier: any) => {
                    const st = toNum(tier?.status);
                    return {
                        tierId: toNum(tier?.tier_id),
                        requiredInvites: toNum(tier?.required_invites),
                        progress: toNum(tier?.progress),
                        status: st,
                        claimable: st === 1,
                        claimed: st === 2,
                        rewards: normalizeActivityItems(tier?.reward, staticCfg),
                    };
                });
                inviteGift = {
                    activityId: subActId,
                    tiers,
                    claimableCount: tiers.filter((t: any) => t.claimable).length,
                };
            }
        }

        const dailySignin = dailyNode?.daily_signin
            ? {
                claimedToday: Boolean(dailyNode.daily_signin.claimed_today),
                canClaim: dailyNode.daily_signin.claimed_today === false,
            }
            : null;

        const claimableCount = (newbieOpen ? newbieOpen.signinDays.filter((d: any) => d.state === 2).length + (!newbieOpen.monthCardGranted ? 1 : 0) : 0)
            + (growthFund ? growthFund.claimableCount : 0)
            + tasks.filter(t => t.claimable).length
            + taskTiers.filter(t => t.claimable).length
            + inviteFriendTiers.filter(t => t.claimable).length
            + globalCountTiers.filter(t => t.claimable).length
            + (inviteGift ? inviteGift.claimableCount : 0)
            + (dailySignin?.canClaim ? 1 : 0);

        const kind = newbieOpen
            ? 'newbie_open'
            : (growthFund
                ? 'growth_fund'
                : (inviteGift
                    ? 'invite_gift'
                    : (inviteFriendTiers.length > 0
                        ? 'invite_friend'
                        : (globalCountTiers.length > 0 ? 'global_count' : 'task'))));

        return {
            activityId: actId,
            type: toNum(act?.type),
            kind,
            title: String(act?.name || `餐厅活动 #${actId}`),
            desc: String(act?.desc || ''),
            startTimeMs,
            endTimeMs,
            status,
            claimableCount,
            newbieOpen,
            growthFund,
            tasks,
            taskTiers,
            inviteFriendTiers,
            globalCount: globalCountTiers.length > 0 ? { total: globalCountTotal, tiers: globalCountTiers } : null,
            inviteGift,
            dailySignin,
        };
    }).sort((a, b) => b.startTimeMs - a.startTimeMs || a.activityId - b.activityId);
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
                if (count > 0) log('餐厅', `手动领取打工工资（${count} 条记录，标准领取）`, { module: 'restaurant', event: 'restaurant_claim_wage', result: 'ok', count, claimMode: 'standard' });
                return { ok: true, count, message: count > 0 ? `已领取 ${count} 条工资记录` : '暂无可领取工资' };
            }
            case 'dailyShare': {
                const claimed = await executeDailyShare();
                if (claimed) log('餐厅', '领取餐厅每日分享奖励（标准领取）', { module: 'restaurant', event: 'restaurant_daily_share', result: 'ok', claimMode: 'standard' });
                return { ok: true, claimed, message: claimed ? '餐厅每日分享奖励已领取' : '今日已领取或暂不可分享' };
            }
            case 'claimGrowthFund': {
                const res = await executeClaimGrowthFund();
                return { ok: true, ...res, message: res.claimedCount > 0 ? `已领取 ${res.title} ${res.claimedCount} 项奖励` : '暂无可领取的爆单计划奖励' };
            }
            case 'claimTasks': {
                const count = await executeClaimRestaurantTasks();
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
                return inFriendRestaurant(hostGid, 0, async () => {
                    const view = await rpc(
                        'gamepb.restaurantpb.RestaurantService',
                        'GetRestaurantVisitorView',
                        'RestaurantGetRestaurantVisitorViewRequest',
                        'RestaurantGetRestaurantVisitorViewReply',
                        { host_gid: toLong(hostGid), host_type: 0 },
                    );
                    const count = view?.restaurant ? await executeCleanTrash(view.restaurant, hostGid) : 0;
                    return { ok: true, count, message: count > 0 ? `已清理好友餐厅垃圾 ${count} 处` : '好友餐厅很干净' };
                });
            }
            case 'friendMooch': {
                const hostGid = toNum(input?.hostGid);
                if (hostGid <= 0) throw new Error('缺少有效的好友 hostGid');
                return inFriendRestaurant(hostGid, 0, async () => {
                    const reply = await rpc(
                        'gamepb.restaurantpb.RestaurantSocialService',
                        'MoochDish',
                        'RestaurantMoochDishRequest',
                        'RestaurantMoochDishReply',
                        { host_gid: toLong(hostGid) },
                    );
                    const coin = toNum(reply?.coin);
                    const exp = toNum(reply?.exp);
                    log('餐厅', `手动去好友 ${hostGid} 餐厅蹭饭获得 美食金币+${coin} 餐厅经验+${exp}`, {
                        module: 'restaurant', event: 'restaurant_friend_mooch', result: 'ok', hostGid, coin, exp,
                    });
                    return { ok: true, coin, exp, message: `蹭饭成功：美食金币 +${coin}，餐厅经验 +${exp}` };
                });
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
                    const reply = await inFriendRestaurant(hostGid, 0, () => rpc(
                        'gamepb.restaurantpb.RestaurantStudyService',
                        'DispatchStudy',
                        'RestaurantDispatchStudyRequest',
                        'RestaurantDispatchStudyReply',
                        { host_gid: toLong(hostGid), dish_id: toLong(dishId), host_type: 0 },
                    ));
                    log('餐厅', `派遣前往好友 ${hostGid} 餐厅偷师菜品 #${dishId}`, { module: 'restaurant', event: 'restaurant_study_dispatch', result: 'ok', hostGid, dishId });
                    return { ok: true, reply, message: `已派往好友 ${hostGid} 偷师菜品 #${dishId}` };
                }
                const activeHostGids = new Set<number>(
                    (Array.isArray(studyDispatches?.records) ? studyDispatches.records : [])
                        .filter((r: any) => toNum(r?.end_reason) === 0 && toNum(r?.host_gid) > 0)
                        .map((r: any) => toNum(r.host_gid)),
                );
                const diag = { checkedFriends: 0, notCreatedFriends: 0, recentStudiedFriends: 0, visitedRestaurants: 0, candidateCount: 0, learnableCount: 0, lastError: '' };
                const list = await executeDispatchStudiesToFriends(toNum(userState.gid), 1, activeHostGids, diag);
                const dispatched = list[0] || null;
                if (dispatched) {
                    log('餐厅', `派遣前往好友 ${dispatched.hostGid} 餐厅偷师菜品 #${dispatched.dishId}`, { module: 'restaurant', event: 'restaurant_study_dispatch', result: 'ok', ...dispatched });
                    return { ok: true, ...dispatched, message: `已派往好友 ${dispatched.hostGid} 偷师菜品 #${dispatched.dishId}` };
                }
                const summary = `扫描 ${diag.checkedFriends} 位好友（可查餐厅 ${diag.visitedRestaurants}，未开 ${diag.notCreatedFriends}，刚偷过 ${diag.recentStudiedFriends}，候选 ${diag.candidateCount}，可学 ${diag.learnableCount}）${diag.lastError ? `，原因：${diag.lastError}` : ''}`;
                log('餐厅', `暂未派出偷师：${summary}`, { module: 'restaurant', event: 'restaurant_study_dispatch', result: 'skip', ...diag });
                return { ok: true, message: `暂未派出偷师：${summary}` };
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
                const ingredientIds = Array.isArray(input?.ingredientIds) ? input.ingredientIds.map((x: any) => toNum(x)).filter((id: number) => id > 0) : [];
                if (dishId <= 0) throw new Error('缺少有效的菜品 dishId');
                const reply = await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'TrialRecipe',
                    'RestaurantTrialRecipeRequest',
                    'RestaurantTrialRecipeReply',
                    { dish_id: toLong(dishId), ingredient_ids: ingredientIds.map(toLong) },
                );
                const matched = reply?.matched === true || reply?.trial_progress?.can_reveal === true;
                log('餐厅', `试菜菜谱 #${dishId}：${matched ? '匹配成功' : '已反馈'}`, { module: 'restaurant', event: 'restaurant_trial_recipe', result: 'ok', dishId, matched });
                return {
                    ok: true,
                    matched,
                    slots: Array.isArray(reply?.slots) ? reply.slots.map((s: any) => ({
                        index: toNum(s?.index),
                        ingredientId: toNum(s?.ingredient_id),
                        status: toNum(s?.status),
                    })) : [],
                    trialProgress: reply?.trial_progress ? {
                        failCount: toNum(reply.trial_progress.fail_count),
                        canReveal: reply.trial_progress.can_reveal === true,
                        ingredientIds: Array.isArray(reply.trial_progress.ingredient_ids) ? reply.trial_progress.ingredient_ids.map((x: any) => toNum(x)) : [],
                    } : null,
                    message: matched ? '试菜匹配成功！可以立即揭晓菜谱' : '已提交试菜，请根据反馈调整原料',
                };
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
            case 'getFriendRestaurant': {
                const hostGid = toNum(input?.hostGid);
                if (hostGid <= 0) throw new Error('缺少有效的 hostGid');
                let viewReply: any = null;
                try {
                    viewReply = await rpc(
                        'gamepb.restaurantpb.RestaurantService',
                        'GetRestaurantVisitorView',
                        'RestaurantGetRestaurantVisitorViewRequest',
                        'RestaurantGetRestaurantVisitorViewReply',
                        { host_gid: toLong(hostGid), host_type: 0 },
                    );
                } catch (err: any) {
                    const msg = String(err?.message || '');
                    if (/未创建|RestaurantNotCreated|未开启|not\s*created/i.test(msg)) {
                        return { ok: true, notCreated: true, hostGid, message: '该好友尚未创建餐厅' };
                    }
                    throw err;
                }
                const candidatesReply = await rpc(
                    'gamepb.restaurantpb.RestaurantStudyService',
                    'GetStudyCandidates',
                    'RestaurantGetStudyCandidatesRequest',
                    'RestaurantGetStudyCandidatesReply',
                    { host_gid: toLong(hostGid), host_type: 0 },
                ).catch(() => null);
                const friendRest = viewReply?.restaurant;
                if (!friendRest) {
                    return { ok: true, notCreated: true, hostGid, message: '该好友尚未创建餐厅' };
                }
                const staticCfg = loadRestaurantStaticConfigs();
                const mapSlot = (s: any, slotGroup: string) => {
                    const dishId = toNum(s?.dish_id);
                    return {
                        slotId: toNum(s?.slot_id),
                        slotGroup,
                        slotType: toNum(s?.slot_type),
                        unlocked: Boolean(s?.unlocked),
                        dishId,
                        dishName: dishId > 0 ? String(staticCfg.dishesById.get(dishId)?.name || '') : '',
                        remaining: toNum(s?.remaining),
                        capacity: toNum(s?.capacity),
                    };
                };
                return {
                    ok: true,
                    notCreated: false,
                    hostGid,
                    profile: {
                        name: String(friendRest?.brief?.name || friendRest?.profile?.name || ''),
                        level: toNum(friendRest?.brief?.level ?? friendRest?.profile?.level),
                        exp: toNum(friendRest?.brief?.exp ?? friendRest?.profile?.exp),
                        characterId: toNum(friendRest?.brief?.character_id ?? friendRest?.profile?.character_id),
                    },
                    status: toNum(friendRest?.status),
                    slots: [
                        ...(Array.isArray(friendRest?.dish_slots?.main_slot) ? friendRest.dish_slots.main_slot.map((s: any) => mapSlot(s, 'main')) : []),
                        ...(Array.isArray(friendRest?.dish_slots?.side_slot) ? friendRest.dish_slots.side_slot.map((s: any) => mapSlot(s, 'side')) : []),
                    ],
                    trashes: (Array.isArray(friendRest?.social?.trashes) ? friendRest.social.trashes : []).map((t: any) => ({
                        trashId: toNum(t?.trash_id),
                        placerGid: toNum(t?.placer_gid),
                        itemId: toNum(t?.item?.id),
                        count: toNum(t?.item?.count),
                    })),
                    socialItems: (Array.isArray(friendRest?.social?.social_items) ? friendRest.social.social_items : []).map((s: any) => ({
                        id: toNum(s?.id),
                        itemId: toNum(s?.item_id),
                        count: toNum(s?.count),
                        placerGid: toNum(s?.placer_gid),
                        expireAt: toNum(s?.expire_at),
                    })),
                    learners: (Array.isArray(friendRest?.learners) ? friendRest.learners : []).map((l: any) => {
                        const dishId = toNum(l?.dish_id);
                        return {
                            learnerGid: toNum(l?.profile?.gid ?? l?.learner_gid),
                            dispatchId: toNum(l?.dispatch_id),
                            dishId,
                            dishName: dishId > 0 ? String(staticCfg.dishesById.get(dishId)?.name || '') : '',
                            startAt: toNum(l?.start_at),
                            protectionEndAt: toNum(l?.protection_end_at),
                        };
                    }),
                    studyCandidates: (Array.isArray(candidatesReply?.candidates) ? [...candidatesReply.candidates] : [])
                        .sort((a: any, b: any) => toNum(b?.dish_id) - toNum(a?.dish_id))
                        .map((c: any) => {
                            const dishId = toNum(c?.dish_id);
                            return {
                                dishId,
                                dishName: dishId > 0 ? String(staticCfg.dishesById.get(dishId)?.name || '') : '',
                                totalProficiency: toNum(c?.total_proficiency),
                                proficiencyCap: toNum(c?.proficiency_cap),
                                expectedProficiency: toNum(c?.preview?.expected_proficiency),
                                planStudySec: toNum(c?.preview?.plan_study_sec),
                            };
                        }),
                };
            }
            case 'getShop': {
                const staticCfg = loadRestaurantStaticConfigs();
                const goodsMap = new Map<number, any>();
                if (types.GetMallListBySlotTypeRequest && types.GetMallListBySlotTypeResponse) {
                    const slots = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
                    for (const slotType of slots) {
                        try {
                            const body = types.GetMallListBySlotTypeRequest.encode(types.GetMallListBySlotTypeRequest.create({
                                slot_type: slotType,
                                is_manual_open: true,
                                global_scene_id: GLOBAL_SCENE_RESTAURANT,
                            })).finish();
                            const { body: rbody } = await network.sendMsgAsync('gamepb.mallpb.MallService', 'GetMallListBySlotType', body, {
                                expectedErrorCodes: [1031002],
                            });
                            const reply = types.GetMallListBySlotTypeResponse.decode(rbody);
                            const rawList = Array.isArray(reply?.goods_list) ? reply.goods_list : [];
                            for (const entry of rawList) {
                                let g: any = entry;
                                if ((Buffer.isBuffer(entry) || entry instanceof Uint8Array) && types.MallGoods) {
                                    try { g = types.MallGoods.decode(entry); } catch { continue; }
                                }
                                const gid = toNum(g?.goods_id);
                                if (gid <= 0 || goodsMap.has(gid)) continue;
                                const priceId = toNum(g?.price?.id);
                                const priceCount = toNum(g?.discount_price) > 0 && toNum(g?.discount_price) < toNum(g?.price?.count)
                                    ? toNum(g?.discount_price)
                                    : toNum(g?.price?.count);
                                const limitType = toNum(g?.purchase_limit?.limit_type);
                                const limitCount = toNum(g?.purchase_limit?.limit_count);
                                const boughtCount = toNum(g?.purchase_limit?.bought_count);
                                const remaining = limitCount > 0 ? Math.max(0, limitCount - boughtCount) : null;
                                const shareOnly = Boolean(g?.share?.share_only);
                                const shareId = toNum(g?.share?.share_id);
                                const shareStatus = toNum(g?.share?.share_status);
                                const discountText = String(g?.discount_text || '');
                                const slotLabel = slotType === 8
                                    ? '特惠商城'
                                    : (slotType === 9
                                        ? '礼包商城'
                                        : (slotType === 6 ? '礼包商城' : ((slotType === 5 || slotType === 7) ? '特惠商城' : `分区 ${slotType}`)));
                                const rewards = (Array.isArray(g?.reward_items) ? g.reward_items : []).map((it: any) => {
                                    const iid = toNum(it?.id);
                                    return {
                                        id: iid,
                                        name: String(staticCfg.items.get(iid)?.name || `物品#${iid}`),
                                        count: toNum(it?.count),
                                    };
                                });
                                goodsMap.set(gid, {
                                    goodsId: gid,
                                    slotType,
                                    slotLabel,
                                    name: String(g?.name || rewards[0]?.name || `商品#${gid}`),
                                    priceId,
                                    priceName: priceId === 1034 ? '美食金币' : (priceId === 1036 ? '厨神券' : (priceId === 1002 ? '钻石' : (priceId === 1001 ? '金币' : String(staticCfg.items.get(priceId)?.name || `货币#${priceId}`)))),
                                    priceCount,
                                    originalPrice: toNum(g?.price?.count),
                                    discountText,
                                    isDiscounted: Boolean(g?.is_discounted),
                                    isFree: Boolean(g?.is_free) && priceCount === 0,
                                    limitType,
                                    limitCount,
                                    boughtCount,
                                    remaining,
                                    shareOnly,
                                    shareId,
                                    shareStatus,
                                    available: !g?.is_owned && !g?.ad_only && (remaining === null || remaining > 0) && (g?.is_available !== false),
                                    rewards,
                                });
                            }
                        } catch {
                            // Skip unavailable mall slot types.
                        }
                    }
                }
                const balances: Record<number, number> = { 1034: 0, 1036: 0, 1002: toNum(userState.diamond), 1001: toNum(userState.gold) };
                if (types.BagRequest && types.BagReply) {
                    try {
                        const breq = types.BagRequest.encode(types.BagRequest.create({ global_scene_id: GLOBAL_SCENE_RESTAURANT })).finish();
                        const { body: bbody } = await network.sendMsgAsync('gamepb.itempb.ItemService', 'Bag', breq);
                        const breply = types.BagReply.decode(bbody);
                        const bagItems = Array.isArray(breply?.item_bag?.items) ? breply.item_bag.items : [];
                        for (const it of bagItems) {
                            const iid = toNum(it?.id);
                            if (iid === 1034 || iid === 1036 || iid === 1002 || iid === 1001) {
                                balances[iid] = toNum(it?.count);
                            }
                        }
                    } catch {
                        // Ignore bag read errors.
                    }
                }
                return {
                    ok: true,
                    balances,
                    goods: Array.from(goodsMap.values()),
                };
            }
            case 'buyShopGoods': {
                const goodsId = toNum(input?.goodsId);
                const count = Math.max(1, toNum(input?.count) || 1);
                const name = String(input?.name || `商品#${goodsId}`);
                const priceId = toNum(input?.priceId);
                const priceCount = Math.max(0, toNum(input?.priceCount));
                const priceName = String(input?.priceName || (priceId === 1034 ? '美食金币' : (priceId === 1036 ? '厨神券' : '货币')));
                const shareOnly = Boolean(input?.shareOnly);
                const shareId = toNum(input?.shareId);
                const shareStatus = toNum(input?.shareStatus);
                if (goodsId <= 0) throw new Error('缺少有效的 goodsId');
                if (!types.PurchaseRequest || !types.PurchaseResponse) throw new Error('商城购买协议未加载');
                if (shareOnly && shareId > 0 && shareStatus !== 2 && types.ReportShareRequest) {
                    try {
                        const sbody = types.ReportShareRequest.encode(types.ReportShareRequest.create({
                            share_id: toLong(shareId),
                            doc_id: toLong(0),
                        })).finish();
                        await network.sendMsgAsync('gamepb.sharepb.ShareService', 'ReportShare', sbody);
                    } catch {
                        // Ignore share report errors; Purchase will validate eligibility.
                    }
                }
                const body = types.PurchaseRequest.encode(types.PurchaseRequest.create({
                    goods_id: goodsId,
                    count,
                })).finish();
                const { body: rbody } = await network.sendMsgAsync('gamepb.mallpb.MallService', 'Purchase', body);
                const reply = types.PurchaseResponse.decode(rbody);
                if (reply?.success !== true) throw new Error('购买未成功，请刷新商品列表核对');
                log('餐厅', `餐厅商店购买「${name}」×${count}`, {
                    module: 'restaurant', event: 'restaurant_buy_shop', result: 'ok', goodsId, count,
                });
                recordRestaurantOperation({
                    action: 'buyShop',
                    label: `购买 ${name} ×${count}`,
                    completed: count,
                    costs: priceId > 0 && priceCount > 0 ? [{ id: priceId, name: priceName, count: priceCount * count }] : [],
                    rewards: [{ id: goodsId, name, count }],
                });
                return { ok: true, message: `已购买 ${name} ×${count}` };
            }
            case 'useRestaurantItem': {
                const itemId = toNum(input?.itemId);
                const useAll = Boolean(input?.useAll);
                const reqCount = Math.max(1, toNum(input?.count) || 1);
                if (itemId <= 0) throw new Error('缺少有效的 itemId');
                if (!RESTAURANT_USABLE_ITEM_IDS.has(itemId)) {
                    throw new Error('该道具暂不支持在此直接使用');
                }
                if (!types.BagRequest || !types.BagReply || !types.UseRequest || !types.UseReply) {
                    throw new Error('背包/使用道具协议未加载');
                }
                const breq = types.BagRequest.encode(types.BagRequest.create({})).finish();
                const { body: bbody } = await network.sendMsgAsync('gamepb.itempb.ItemService', 'Bag', breq);
                const breply = types.BagReply.decode(bbody);
                const bagItems = Array.isArray(breply?.item_bag?.items) ? breply.item_bag.items : [];
                const stacks = bagItems.filter((it: any) => toNum(it?.id) === itemId && toNum(it?.count) > 0);
                const totalAvailable = stacks.reduce((sum: number, it: any) => sum + toNum(it?.count), 0);
                if (totalAvailable <= 0) throw new Error('背包中暂无该道具');
                const targetCount = useAll ? totalAvailable : Math.min(reqCount, totalAvailable);
                const staticCfg = loadRestaurantStaticConfigs();
                const itemName = String(staticCfg.items.get(itemId)?.name || `道具#${itemId}`);
                let replyRewards: any[] = [];
                if (targetCount > 1 && types.BatchUseRequest && types.BatchUseReply) {
                    let remain = targetCount;
                    const payload: any[] = [];
                    for (const st of stacks) {
                        const take = Math.min(remain, toNum(st?.count));
                        if (take <= 0) continue;
                        payload.push({ id: toLong(itemId), count: toLong(take), uid: toLong(toNum(st?.uid)) });
                        remain -= take;
                        if (remain <= 0) break;
                    }
                    const ubody = types.BatchUseRequest.encode(types.BatchUseRequest.create({ items: payload })).finish();
                    const { body: rbody } = await network.sendMsgAsync('gamepb.itempb.ItemService', 'BatchUse', ubody);
                    const ureply = types.BatchUseReply.decode(rbody);
                    replyRewards = Array.isArray(ureply?.items) ? ureply.items : [];
                } else {
                    const first = stacks[0];
                    const ubody = types.UseRequest.encode(types.UseRequest.create({
                        item: { id: toLong(itemId), count: toLong(targetCount), uid: toLong(toNum(first?.uid)) },
                    })).finish();
                    const { body: rbody } = await network.sendMsgAsync('gamepb.itempb.ItemService', 'Use', ubody);
                    const ureply = types.UseReply.decode(rbody);
                    replyRewards = Array.isArray(ureply?.items) ? ureply.items : [];
                }
                const normalizedRewards = replyRewards.map((it: any) => {
                    const iid = toNum(it?.id);
                    return {
                        id: iid,
                        name: String(staticCfg.items.get(iid)?.name || `物品#${iid}`),
                        count: toNum(it?.count),
                    };
                });
                const rewardText = normalizedRewards.map((r: any) => `${r.name}×${r.count}`).join('、');
                log('餐厅', `使用餐厅道具「${itemName}」×${targetCount}${rewardText ? `（获得 ${rewardText}）` : ''}`, {
                    module: 'restaurant', event: 'restaurant_use_item', result: 'ok', itemId, count: targetCount,
                });
                recordRestaurantOperation({
                    action: 'useItem',
                    label: `使用 ${itemName} ×${targetCount}`,
                    completed: targetCount,
                    costs: [{ id: itemId, name: itemName, count: targetCount }],
                    rewards: normalizedRewards,
                });
                return {
                    ok: true,
                    usedCount: targetCount,
                    rewards: normalizedRewards,
                    message: `已使用 ${itemName} ×${targetCount}${rewardText ? `，获得 ${rewardText}` : ''}`,
                };
            }
            case 'getActivities': {
                const activities = await fetchRestaurantActivities();
                return { ok: true, activities };
            }
            case 'operateActivity': {
                const op = String(input?.op || '');
                const actId = toNum(input?.activityId);
                if (!op) throw new Error('缺少操作类型 op');
                if (op === 'claimGrowthFund') {
                    const res = await executeClaimGrowthFund();
                    return { ok: true, ...res, message: res.claimedCount > 0 ? `已领取 ${res.title} ${res.claimedCount} 项奖励` : '暂无可领取的爆单计划奖励' };
                }
                if (actId <= 0) throw new Error('缺少有效的 activityId');
                const sendOp = async (reqTypeName: string, payload: Record<string, any>) => {
                    const Req = types[reqTypeName];
                    if (!Req) throw new Error(`协议类型 ${reqTypeName} 未加载`);
                    const body = Req.encode(Req.create(payload)).finish();
                    await network.sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', body);
                };
                if (op === 'newbieOpenSignin') {
                    await sendOp('ActivityNewbieOpenSigninClaimRequest', {
                        activity_id: actId, operate_type: 77, newbie_open_signin_claim: {},
                    });
                    log('餐厅', `领取开业大吉签到奖励`, { module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', activityId: actId, op });
                    return { ok: true, message: '已领取开业大吉签到奖励' };
                }
                if (op === 'newbieOpenMonthCard') {
                    await sendOp('ActivityNewbieOpenMonthCardGrantRequest', {
                        activity_id: actId, operate_type: 78, newbie_open_month_card_grant: {},
                    });
                    log('餐厅', `领取开业大吉月卡特权`, { module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', activityId: actId, op });
                    return { ok: true, message: '已领取开业大吉月卡特权' };
                }
                if (op === 'claimTask') {
                    const taskId = toNum(input?.taskId);
                    await sendOp('ActivityTaskClaimRequest', {
                        activity_id: actId, operate_type: 82, task_claim: { task_id: taskId },
                    });
                    log('餐厅', `领取餐厅活动任务 #${taskId} 奖励`, { module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', activityId: actId, taskId });
                    return { ok: true, message: '已领取任务奖励' };
                }
                if (op === 'claimTaskTier') {
                    const tierId = toNum(input?.tierId);
                    await sendOp('ActivityTaskTierClaimRequest', {
                        activity_id: actId, operate_type: 83, task_tier_claim: { tier_id: tierId },
                    });
                    log('餐厅', `领取餐厅活动阶段 #${tierId} 奖励`, { module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', activityId: actId, tierId });
                    return { ok: true, message: '已领取阶段奖励' };
                }
                if (op === 'claimInviteFriendTier') {
                    const tierId = toNum(input?.tierId);
                    await sendOp('ActivityInviteFriendTierClaimRequest', {
                        activity_id: actId, operate_type: 84, invite_friend_tier_claim: { tier_id: tierId },
                    });
                    log('餐厅', `领取好友相聚档位 #${tierId} 奖励`, { module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', activityId: actId, tierId });
                    return { ok: true, message: '已领取档位奖励' };
                }
                if (op === 'claimGlobalCountTier') {
                    const tierId = toNum(input?.tierId);
                    await sendOp('ActivityGlobalCountClaimTierRequest', {
                        activity_id: actId, operate_type: 85, global_count_claim_tier: { tier_id: tierId },
                    });
                    log('餐厅', `领取全服累计档位 #${tierId} 奖励`, { module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', activityId: actId, tierId });
                    return { ok: true, message: '已领取累计奖励' };
                }
                if (op === 'claimInviteGiftAll') {
                    await sendOp('ActivityInviteGiftClaimAllRequest', {
                        activity_id: actId, operate_type: 110, invite_gift_claim_all: {},
                    });
                    log('餐厅', `一键领取邀友/相聚奖励`, { module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', activityId: actId });
                    return { ok: true, message: '已领取可领奖励' };
                }
                if (op === 'claimInviteGiftSelf') {
                    await sendOp('ActivityInviteGiftClaimSelfRequest', {
                        activity_id: actId, operate_type: 112, invite_gift_claim_self: {},
                    });
                    log('餐厅', `领取新手红包奖励`, { module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', activityId: actId });
                    return { ok: true, message: '已领取新手红包奖励' };
                }
                if (op === 'claimDailySignin') {
                    await sendOp('DailySigninOperateRequest', {
                        activity_id: actId, operate_type: 4, daily_signin_claim: { reward_id: 1 },
                    });
                    log('餐厅', `领取餐厅每日签到奖励`, { module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', activityId: actId });
                    return { ok: true, message: '已领取签到奖励' };
                }
                throw new Error(`未知活动操作: ${op}`);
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
                const hireDiag: AutoHireDiagnostics = {};
                const count = await executeAutoHireStaff(employ, hireDiag);
                if (count > 0) {
                    log('餐厅', `自动雇佣餐厅员工 ${count} 位`, { module: 'restaurant', event: 'restaurant_hire_staff', result: 'ok', count });
                } else {
                    logHireDiagnostic('自动雇佣餐厅员工', hireDiag);
                }
            }

            if (auto.restaurant_auto_research === true || auto.restaurant_auto_replace_dish === true) {
                let recipeOverview = await rpc(
                    'gamepb.restaurantpb.RestaurantRecipeService',
                    'GetAllRecipeProgress',
                    'RestaurantGetAllRecipeProgressRequest',
                    'RestaurantRecipeProgressOverview',
                    {},
                ).catch(() => null);
                if (recipeOverview && toNum(recipeOverview.cuisine_id) === 0 && auto.restaurant_auto_research === true) {
                    try {
                        await rpc(
                            'gamepb.restaurantpb.RestaurantRecipeService',
                            'SelectCuisine',
                            'RestaurantSelectCuisineRequest',
                            'RestaurantSelectCuisineReply',
                            { cuisine_id: toLong(1) },
                        );
                        log('餐厅', '自动选择初始菜系 #1', { module: 'restaurant', event: 'restaurant_select_cuisine', result: 'ok', cuisineId: 1 });
                        recipeOverview = (await rpc(
                            'gamepb.restaurantpb.RestaurantRecipeService',
                            'GetAllRecipeProgress',
                            'RestaurantGetAllRecipeProgressRequest',
                            'RestaurantRecipeProgressOverview',
                            {},
                        ).catch(() => null)) || recipeOverview;
                    } catch {
                        // Ignore cuisine selection errors.
                    }
                }
                if (recipeOverview) {
                    if (auto.restaurant_auto_research === true) {
                        const res = await executeAutoResearchRecipes(recipeOverview);
                        if (res.revealedDishId > 0) {
                            log('餐厅', `自动揭晓新菜谱 #${res.revealedDishId}`, { module: 'restaurant', event: 'restaurant_reveal_recipe', result: 'ok', dishId: res.revealedDishId });
                            recipeOverview = (await rpc(
                                'gamepb.restaurantpb.RestaurantRecipeService',
                                'GetAllRecipeProgress',
                                'RestaurantGetAllRecipeProgressRequest',
                                'RestaurantRecipeProgressOverview',
                                {},
                            ).catch(() => null)) || recipeOverview;
                        }
                        if (res.startedDishId > 0) {
                            log('餐厅', `自动开始研发新菜谱 #${res.startedDishId}`, { module: 'restaurant', event: 'restaurant_research', result: 'ok', dishId: res.startedDishId });
                        }
                    }
                    if (auto.restaurant_auto_replace_dish === true) {
                        const replaced = await executeAutoReplaceDishes(restaurant, recipeOverview);
                        if (replaced > 0) {
                            log('餐厅', `自动上架/替换更高菜品 ${replaced} 个菜槽`, { module: 'restaurant', event: 'restaurant_replace_dish', result: 'ok', count: replaced });
                        }
                    }
                }
            }

            if (auto.restaurant_share === true) {
                try {
                    const claimed = await executeDailyShare();
                    if (claimed) {
                        log('餐厅', '每日餐厅分享奖励已领取（标准领取）', { module: 'restaurant', event: 'restaurant_daily_share', result: 'ok', claimMode: 'standard' });
                    }
                } catch {
                    // Ignore unavailable daily share.
                }
            }

            if (auto.restaurant_auto_furniture === true) {
                try {
                    await executeAutoBuyAndPlaceFurniture(restaurant);
                } catch {
                    // Ignore furniture placement errors.
                }
            }

            if (auto.restaurant_auto_task_line === true) {
                try {
                    await executeAutoTaskLine(restaurant, employ, toNum(userState.gid));
                } catch {
                    // Ignore task line execution errors.
                }
            }

            if (auto.restaurant_task === true) {
                try {
                    await executeClaimRestaurantTasks();
                } catch {
                    // Ignore task errors.
                }
            }

            if (auto.restaurant_growth_fund === true) {
                try {
                    await executeClaimGrowthFund();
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
                        if (auto.restaurant_auto_replace_dish === true) {
                            const updatedOverview = await rpc(
                                'gamepb.restaurantpb.RestaurantRecipeService',
                                'GetAllRecipeProgress',
                                'RestaurantGetAllRecipeProgressRequest',
                                'RestaurantRecipeProgressOverview',
                                {},
                            ).catch(() => null);
                            if (updatedOverview) {
                                const replaced = await executeAutoReplaceDishes(restaurant, updatedOverview);
                                if (replaced > 0) {
                                    log('餐厅', `偷师召回后自动上架/替换菜品 ${replaced} 个菜槽`, { module: 'restaurant', event: 'restaurant_replace_dish', result: 'ok', count: replaced });
                                }
                            }
                        }
                    }
                } catch {
                    // Ignore recall errors.
                }
            }

            if (auto.restaurant_study_dispatch === true && remainingStudyRecords < 4) {
                try {
                    const activeHostGids = new Set<number>(
                        (Array.isArray(studyDispatches?.records) ? studyDispatches.records : [])
                            .filter((r: any) => toNum(r?.end_reason) === 0 && toNum(r?.host_gid) > 0)
                            .map((r: any) => toNum(r.host_gid)),
                    );
                    const diag = { checkedFriends: 0, notCreatedFriends: 0, recentStudiedFriends: 0, visitedRestaurants: 0, candidateCount: 0, learnableCount: 0, lastError: '' };
                    const dispatchedList = await executeDispatchStudiesToFriends(toNum(userState.gid), Math.max(1, 4 - remainingStudyRecords), activeHostGids, diag);
                    if (dispatchedList.length === 0) {
                        const summary = `扫描 ${diag.checkedFriends} 位好友（可查餐厅 ${diag.visitedRestaurants}，未开 ${diag.notCreatedFriends}，刚偷过 ${diag.recentStudiedFriends}，候选 ${diag.candidateCount}，可学 ${diag.learnableCount}）${diag.lastError ? `，原因：${diag.lastError}` : ''}`;
                        log('餐厅', `自动偷师未派出：${summary}`, { module: 'restaurant', event: 'restaurant_study_dispatch', result: 'skip', ...diag });
                    }
                    const staticCfg = loadRestaurantStaticConfigs();
                    for (const dispatched of dispatchedList) {
                        const dishName = String(staticCfg.dishesById.get(dispatched.dishId)?.name || `#${dispatched.dishId}`);
                        log('餐厅', `自动派遣前往好友 ${dispatched.hostGid} 餐厅偷师「${dishName}」`, {
                            module: 'restaurant', event: 'restaurant_study_dispatch', result: 'ok', ...dispatched,
                        });
                        recordRestaurantOperation({
                            action: 'studyDispatch',
                            label: `派遣偷师好友 ${dispatched.hostGid}「${dishName}」`,
                            completed: 1,
                            costs: [],
                            rewards: [],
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
                        await inFriendRestaurant(hostGid, 0, async () => {
                            const view = await rpc(
                                'gamepb.restaurantpb.RestaurantService',
                                'GetRestaurantVisitorView',
                                'RestaurantGetRestaurantVisitorViewRequest',
                                'RestaurantGetRestaurantVisitorViewReply',
                                { host_gid: toLong(hostGid), host_type: 0 },
                            );
                            const friendRest = view?.restaurant;
                            if (!friendRest) return;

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
                                        recordRestaurantOperation({
                                            action: 'friendMooch',
                                            label: `好友 ${hostGid} 餐厅蹭饭`,
                                            completed: 1,
                                            costs: [],
                                            rewards: [
                                                ...(coin > 0 ? [{ id: 1034, name: '美食金币', count: coin }] : []),
                                                ...(exp > 0 ? [{ id: 1104, name: '餐厅经验', count: exp }] : []),
                                            ],
                                        });
                                    }
                                } catch {
                                    // Mooch limits or guard catches are expected occasionally.
                                }
                            }
                        });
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
