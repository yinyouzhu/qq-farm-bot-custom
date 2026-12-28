import type { RestaurantAutomationConfig } from '../config/restaurant-automation';
export {};

const { getAutomation } = require('../models/store');
const network = require('../utils/network');
const { types } = require('../utils/proto');
const { log, toNum, toLong } = require('../utils/utils');
const { runExclusiveAutomationTask } = require('./automation-lock');
const { runWithSendContext } = require('./ranch/context');

const GLOBAL_SCENE_RESTAURANT = 3;
const SCENE_REENTRY_MS = 20_000;

let nextCheckAt = 0;
let starvedSince = 0;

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
        || auto.restaurant_claim_wage === true;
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

async function inRestaurantScene(fn: (initialRestaurant: any) => Promise<void>): Promise<void> {
    await runExclusiveAutomationTask('restaurant.scene', async () => {
        if (!isUnlocked()) return;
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
            await fn(initialRestaurant);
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
            if (!restaurant) return;

            const userState = network.getUserState();
            const nowMs = Date.now();

            // 1. 清理自家餐厅垃圾
            if (auto.restaurant_clean_trash === true) {
                const trashes = Array.isArray(restaurant?.social?.trashes) ? restaurant.social.trashes : [];
                const trashIds = trashes.map((t: any) => toNum(t?.trash_id)).filter((id: number) => id > 0);
                if (trashIds.length > 0) {
                    await rpc(
                        'gamepb.restaurantpb.RestaurantSocialService',
                        'CleanTrash',
                        'RestaurantCleanTrashRequest',
                        'RestaurantCleanTrashReply',
                        { host_gid: toLong(userState.gid), trash_ids: trashIds.map(toLong) },
                    );
                    log('餐厅', `清理餐厅垃圾 ${trashIds.length} 处`, {
                        module: 'restaurant', event: 'restaurant_clean_trash', result: 'ok', count: trashIds.length,
                    });
                }
            }

            // 2. 结算已到期的订单
            if (auto.restaurant_process_orders === true) {
                const openOrders = Array.isArray(restaurant?.open_orders) ? restaurant.open_orders : [];
                const readyOrderIds = openOrders
                    .filter((o: any) => {
                        const orderId = toNum(o?.order_id);
                        const checkoutAt = toNum(o?.checkout_at_ms);
                        return orderId > 0 && checkoutAt > 0 && checkoutAt <= nowMs;
                    })
                    .map((o: any) => toNum(o.order_id));

                if (readyOrderIds.length > 0) {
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
                    log('餐厅', `结算餐厅订单 ${readyOrderIds.length} 单`, {
                        module: 'restaurant', event: 'restaurant_process_orders', result: 'ok', count: readyOrderIds.length,
                    });
                }
            }

            // 3. 自动一键补菜
            if (auto.restaurant_restock === true) {
                const needRestock = collectRestockableSlots(restaurant?.dish_slots);
                if (needRestock.length > 0) {
                    await rpc(
                        'gamepb.restaurantpb.RestaurantRecipeService',
                        'RestockDish',
                        'RestaurantRestockDishRequest',
                        'RestaurantRestockDishReply',
                        { all: {} },
                    );
                    log('餐厅', `一键补菜完成（${needRestock.length} 个菜槽）`, {
                        module: 'restaurant', event: 'restaurant_restock', result: 'ok', count: needRestock.length,
                    });
                }
            }

            // 4. 自动领取打工工资 / 雇佣奖励
            if (auto.restaurant_claim_wage === true) {
                try {
                    const employ = await rpc(
                        'gamepb.restaurantpb.RestaurantStaffService',
                        'GetEmployOverview',
                        'RestaurantGetEmployOverviewRequest',
                        'RestaurantGetEmployOverviewResponse',
                        {},
                    );
                    const history = Array.isArray(employ?.employee_state?.history) ? employ.employee_state.history : [];
                    const claimableIds = history
                        .filter((e: any) => toNum(e?.employment_id) > 0 && toNum(e?.actual_wage) > 0 && toNum(e?.settled_wage) <= 0)
                        .map((e: any) => toNum(e.employment_id));
                    if (claimableIds.length > 0) {
                        await rpc(
                            'gamepb.restaurantpb.RestaurantStaffService',
                            'ClaimWage',
                            'RestaurantClaimWageRequest',
                            'RestaurantClaimWageResponse',
                            { employment_ids: claimableIds.map(toLong) },
                        ).catch(() => {});
                        log('餐厅', `尝试领取打工工资（${claimableIds.length} 条记录）`, {
                            module: 'restaurant', event: 'restaurant_claim_wage', result: 'ok', count: claimableIds.length,
                        });
                    }
                } catch {
                    // Staff overview failure should not fail the rest of restaurant routine.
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
    isUnlocked,
    getRoutineState,
    run,
    resetSchedule,
    getStarvedSince,
    setStarvedSince,
    collectRestockableSlots,
};
