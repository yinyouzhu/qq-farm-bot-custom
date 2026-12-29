export {};

const store = require('../../models/store');
const network = require('../../utils/network');
const { types } = require('../../utils/proto');
const { log, toNum } = require('../../utils/utils');
const { getAllFriends } = require('../friend/api');
const model = require('./model');
const { rpc, isUnlocked, inScene } = require('./transport');

const DEFAULT_CHECK_SECONDS = 300;
let nextCheckAt = 0;
let starvedSince = 0;
let lastRunDay = '';

function todayKey(): string {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
}

function getAutoConfig() {
    return store.getAutomation ? (store.getAutomation() || {}) : {};
}

function getCheckIntervalMs(auto: any): number {
    const secs = Math.trunc(Number(auto?.restaurant_check_seconds) || DEFAULT_CHECK_SECONDS);
    return Math.max(5, Math.min(7200, secs)) * 1000;
}

function getRoutineState(): { doneToday: boolean; nextCheckAt: number } {
    const auto = getAutoConfig();
    if (auto.restaurant_enabled !== true) {
        return { doneToday: true, nextCheckAt: Infinity };
    }
    const anySubOn = auto.restaurant_restock === true
        || auto.restaurant_process_orders === true
        || auto.restaurant_clean_trash === true
        || auto.restaurant_auto_hire === true
        || auto.restaurant_task === true
        || auto.restaurant_growth_fund === true
        || auto.restaurant_study_recall === true
        || auto.restaurant_study_dispatch === true
        || auto.restaurant_auto_research === true
        || auto.restaurant_auto_replace_dish === true
        || (auto.restaurant_friend_enabled === true && (auto.restaurant_friend_clean === true || auto.restaurant_friend_mooch === true));
    if (!anySubOn) {
        return { doneToday: true, nextCheckAt: Infinity };
    }
    return { doneToday: false, nextCheckAt };
}

function setStarvedSince(ts: number): void {
    starvedSince = Number(ts) || 0;
}

function getStarvedSince(): number {
    return starvedSince;
}

function resetSchedule(): void {
    nextCheckAt = 0;
    starvedSince = 0;
}

async function inFriendRestaurant<T>(hostGid: number, fn: () => Promise<T>): Promise<T> {
    await rpc('enterFriend', { host_gid: hostGid, global_scene_id: 3, reason: 2, host_type: 0 }, false);
    try {
        return await fn();
    } finally {
        await rpc('leaveFriend', { host_gid: hostGid, global_scene_id: 3, host_type: 0 }, false).catch(() => {});
    }
}

function collectFriendGids(selfGid: number): number[] {
    const set = new Set<number>();
    for (const f of model.mapFriends()) {
        const g = toNum(f?.gid);
        if (g > 0 && g !== selfGid) set.add(g);
    }
    return [...set];
}

async function run(options: { canContinue?: () => boolean } = {}): Promise<void> {
    const state = getRoutineState();
    if (state.doneToday) return;

    const auto = getAutoConfig();
    const intervalMs = getCheckIntervalMs(auto);
    nextCheckAt = Date.now() + intervalMs;
    lastRunDay = todayKey();

    if (!isUnlocked()) return;
    if (options.canContinue && !options.canContinue()) return;

    const userState = network.getUserState ? network.getUserState() : {};
    const selfGid = toNum(userState?.gid);

    try {
        await inScene(async () => {
            const raw = await rpc('get');
            const restaurant = raw?.restaurant;
            if (!restaurant?.profile) return;

            // 1. 结算到期订单
            if (auto.restaurant_process_orders === true) {
                try {
                    const orders = model.mapOrders(restaurant?.open_orders);
                    const readyIds = orders.filter((o: any) => o.ready).map((o: any) => o.orderId).filter((id: number) => id > 0);
                    if (readyIds.length > 0) {
                        await rpc('orders', { complete_order_ids: readyIds }, true);
                        log('餐厅', `自动结算餐厅订单 ${readyIds.length} 单`, {
                            module: 'restaurant', event: 'restaurant_process_orders', result: 'ok', count: readyIds.length,
                        });
                    }
                } catch {
                    // Ignore order settlement error.
                }
            }

            // 2. 自动补货
            if (auto.restaurant_restock === true) {
                try {
                    const slots = model.mapSlots(restaurant?.dish_slots);
                    const needRestock = slots.filter((s: any) => s.active && s.dishId > 0 && s.maxStock > 0 && s.stock < s.maxStock);
                    if (needRestock.length > 0) {
                        await rpc('restock', { all: {} }, true);
                        log('餐厅', `自动一键补货 ${needRestock.length} 个菜品槽位`, {
                            module: 'restaurant', event: 'restaurant_restock', result: 'ok', count: needRestock.length,
                        });
                    }
                } catch {
                    // Ignore restock error.
                }
            }

            // 3. 自动清理自家垃圾
            if (auto.restaurant_clean_trash === true) {
                try {
                    const trashes = Array.isArray(restaurant?.social?.trashes) ? restaurant.social.trashes : [];
                    const trashIds = trashes.map((t: any) => toNum(t?.trash_id)).filter((id: number) => id > 0);
                    if (trashIds.length > 0 && selfGid > 0) {
                        await rpc('cleanTrash', { host_gid: selfGid, host_type: 0, trash_ids: trashIds }, true);
                        log('餐厅', `自动清理自家餐厅垃圾 ${trashIds.length} 处`, {
                            module: 'restaurant', event: 'restaurant_clean_trash', result: 'ok', count: trashIds.length,
                        });
                    }
                } catch {
                    // Ignore trash clean error.
                }
            }

            // 4. 自动雇佣员工（有几个炉灶雇几个厨师，其余均雇为服务员）
            if (auto.restaurant_auto_hire === true) {
                try {
                    const employ = await rpc('employOverview').catch(() => null);
                    const maxStaffs = toNum(employ?.employer_state?.max_staffs);
                    const currentStaffList = Array.isArray(employ?.employer_state?.staffs) ? employ.employer_state.staffs : [];
                    const currentStaffs = currentStaffList.length;
                    if (maxStaffs > 0 && currentStaffs < maxStaffs) {
                        const furnitures = Array.isArray(restaurant?.layout?.furnitures) ? restaurant.layout.furnitures : [];
                        const stoveCount = Math.max(
                            1,
                            furnitures.filter((f: any) => {
                                const fid = toNum(f?.item_id ?? f?.cfg_id);
                                return model.furnitureInfo(fid).typeCode === 2 || String(fid).startsWith('1802');
                            }).length,
                        );
                        let currentChefs = currentStaffList.filter((s: any) => toNum(s?.job) === 1).length;
                        const candReply = await rpc('candidates', { ark_sharer_gid: 0, ark_token: '' }).catch(() => null);
                        const cands = (Array.isArray(candReply?.candidates) ? candReply.candidates : [])
                            .filter((c: any) => toNum(c?.cfg_id) > 0 && (toNum(c?.state) === 0 || toNum(c?.state) === 1));
                        if (cands.length > 0) {
                            const targets = cands.slice(0, maxStaffs - currentStaffs).map((c: any) => {
                                const assignJob = currentChefs < stoveCount ? 1 : 2;
                                if (assignJob === 1) currentChefs += 1;
                                return {
                                    source: 1,
                                    target_id: 0,
                                    tier_id: toNum(c?.hire_costs?.[0]?.tier_id) || 1,
                                    job: assignJob,
                                    ark_token: '',
                                    cfg_id: toNum(c.cfg_id),
                                };
                            });
                            const hReply = await rpc('hire', { targets }, true);
                            const hired = (Array.isArray(hReply?.results) ? hReply.results : []).filter((r: any) => toNum(r?.code) === 0).length;
                            if (hired > 0) {
                                log('餐厅', `自动雇佣餐厅员工 ${hired} 位（炉灶 ${stoveCount} 个）`, {
                                    module: 'restaurant', event: 'restaurant_hire', result: 'ok', count: hired, stoveCount,
                                });
                            }
                        }
                    }
                } catch {
                    // Ignore auto hire error.
                }
            }

            // 5. 自动研发菜谱与自动替换高利润菜品
            if (auto.restaurant_auto_research === true || auto.restaurant_auto_replace_dish === true) {
                try {
                    let overview = await rpc('recipeAll').catch(() => null);
                    if (overview && auto.restaurant_auto_research === true) {
                        const mapped = model.mapRecipes(overview);
                        const nowMs = Date.now();
                        for (const r of mapped) {
                            if (r.status === 4 && (!r.researchEndAtMs || r.researchEndAtMs <= nowMs)) {
                                await rpc('revealRecipe', { dish_id: r.recipeId }, true).catch(() => {});
                                log('餐厅', `自动揭晓新菜谱「${r.name}」`, {
                                    module: 'restaurant', event: 'restaurant_reveal', result: 'ok', recipeId: r.recipeId,
                                });
                            }
                        }
                        const researchingCount = mapped.filter((r: any) => r.status === 4 && r.researchEndAtMs > nowMs).length;
                        if (researchingCount === 0) {
                            const researchable = mapped.filter((r: any) => r.status === 1);
                            if (researchable.length > 0) {
                                const pick = researchable[0];
                                await rpc('research', { dish_id: pick.recipeId }, true).catch(() => {});
                                log('餐厅', `自动开始研发新菜谱「${pick.name}」`, {
                                    module: 'restaurant', event: 'restaurant_research', result: 'ok', recipeId: pick.recipeId,
                                });
                            }
                        }
                        overview = await rpc('recipeAll').catch(() => overview);
                    }
                    if (overview && auto.restaurant_auto_replace_dish === true) {
                        const mapped = model.mapRecipes(overview);
                        const mastered = mapped.filter((r: any) => r.status === 2);
                        const slots = model.mapSlots(restaurant?.dish_slots);
                        const usedIds = new Set(slots.filter((s: any) => s.dishId > 0).map((s: any) => s.dishId));
                        for (const slot of slots) {
                            if (!slot.unlocked) continue;
                            const targetKind = slot.kindName === '配餐' ? 'side' : 'main';
                            const candidates = mastered
                                .filter((r: any) => r.type === targetKind && !usedIds.has(r.recipeId))
                                .sort((a: any, b: any) => (b.profit - a.profit) || (b.recipeId - a.recipeId));
                            const best = candidates[0];
                            if (!best) continue;
                            const currentRecipe = mastered.find((r: any) => r.recipeId === slot.dishId);
                            const currentProfit = currentRecipe ? currentRecipe.profit : -1;
                            if (slot.dishId <= 0 || best.profit > currentProfit) {
                                await rpc('replaceDish', { slot_id: slot.slotId, dish_id: best.recipeId }, true).catch(() => {});
                                usedIds.delete(slot.dishId);
                                usedIds.add(best.recipeId);
                                log('餐厅', `自动上架/替换菜槽 #${slot.slotId} 为「${best.name}」`, {
                                    module: 'restaurant', event: 'restaurant_replace_dish', result: 'ok', slotId: slot.slotId, recipeId: best.recipeId,
                                });
                            }
                        }
                    }
                } catch {
                    // Ignore recipe automation error.
                }
            }

            // 6. 自动召回与派遣偷师
            if (auto.restaurant_study_recall === true || auto.restaurant_study_dispatch === true) {
                try {
                    const dispatchesReply = await rpc('studyDispatches').catch(() => null);
                    const dispatches = model.mapStudyDispatches(dispatchesReply);
                    let activeCount = 0;
                    for (const d of dispatches) {
                        if (d.endReason === 0) activeCount += 1;
                        if (auto.restaurant_study_recall === true && d.canRecall) {
                            await rpc('recallStudy', { dispatch_id: d.dispatchId }, true).catch(() => {});
                            activeCount = Math.max(0, activeCount - 1);
                            log('餐厅', `自动召回偷师「${d.dish?.name || `#${d.recipeId}`}」`, {
                                module: 'restaurant', event: 'restaurant_study_recall', result: 'ok', dispatchId: d.dispatchId,
                            });
                        }
                    }
                    if (auto.restaurant_study_dispatch === true && activeCount < 4) {
                        const gidSet = new Set<number>(collectFriendGids(selfGid));
                        try {
                            const allRes = await getAllFriends(false, 'normal');
                            for (const f of (Array.isArray(allRes?.game_friends) ? allRes.game_friends : [])) {
                                const g = toNum(f?.gid);
                                if (g > 0 && g !== selfGid) gidSet.add(g);
                            }
                        } catch { /* ignore */ }
                        const candidates: Array<{ hostGid: number; dishId: number; gain: number }> = [];
                        for (const hostGid of gidSet) {
                            if (options.canContinue && !options.canContinue()) break;
                            try {
                                const list = await inFriendRestaurant(hostGid, async () => {
                                    const rep = await rpc('studyCandidates', { host_gid: hostGid, host_type: 0 });
                                    return model.mapStudyCandidates(rep);
                                });
                                for (const c of list) {
                                    if (c.recipeId > 0 && (c.proficiencyCap <= 0 || c.totalProficiency < c.proficiencyCap)) {
                                        candidates.push({ hostGid, dishId: c.recipeId, gain: c.expectedProficiency });
                                    }
                                }
                            } catch {
                                // Skip unreachable/cooldown friends.
                            }
                        }
                        candidates.sort((a, b) => (b.gain > 0 ? 1 : 0) - (a.gain > 0 ? 1 : 0) || b.dishId - a.dishId);
                        for (const item of candidates) {
                            if (activeCount >= 4) break;
                            try {
                                await inFriendRestaurant(item.hostGid, () => rpc('dispatchStudy', { host_gid: item.hostGid, dish_id: item.dishId, host_type: 0 }, true));
                                activeCount += 1;
                                log('餐厅', `自动派遣前往好友 ${item.hostGid} 偷师菜品 #${item.dishId}`, {
                                    module: 'restaurant', event: 'restaurant_study_dispatch', result: 'ok', hostGid: item.hostGid, dishId: item.dishId,
                                });
                            } catch {
                                // Ignore single dispatch failure.
                            }
                        }
                    }
                } catch {
                    // Ignore study automation error.
                }
            }

            // 7. 自动领取餐厅任务与活动（开业大吉 / 爆单计划）
            if (auto.restaurant_task === true) {
                try {
                    const taskReply = await rpc('tasks', { global_scene_id: 3 }).catch(() => null);
                    const tasks = model.mapTasks(taskReply);
                    const claimable = tasks.filter((t: any) => t.canClaim);
                    for (const t of claimable) {
                        await rpc('claimTask', { id: t.taskId, is_share: false }, true).catch(() => {});
                        log('餐厅', `自动领取餐厅任务「${t.desc}」`, {
                            module: 'restaurant', event: 'restaurant_claim_task', result: 'ok', taskId: t.taskId,
                        });
                    }
                } catch {
                    // Ignore task claim error.
                }
            }

            if (auto.restaurant_growth_fund === true) {
                try {
                    const actReply = await rpc('activityList', { game_scene_id: 3 }).catch(() => null);
                    const acts = model.mapRestaurantActivities(actReply);
                    if (acts.opening && (acts.opening.claimableTaskCount > 0 || acts.opening.claimableTierCount > 0)) {
                        for (const t of (acts.opening.tasks || []).filter((x: any) => x.canClaim)) {
                            await rpc('activityOperate', { activity_id: t.activityId, operate_type: 82, task_claim: { task_id: t.taskId } }, true).catch(() => {});
                        }
                        for (const tier of (acts.opening.tiers || []).filter((x: any) => x.canClaim)) {
                            await rpc('activityOperate', { activity_id: acts.opening.activityId, operate_type: 83, task_tier_claim: { tier_id: tier.tierId } }, true).catch(() => {});
                        }
                        log('餐厅', '自动领取开业大吉奖励', {
                            module: 'restaurant', event: 'restaurant_claim_opening', result: 'ok',
                        });
                    }
                    if (acts.battlePass && acts.battlePass.claimableCount > 0) {
                        await rpc('activityOperate', { activity_id: acts.battlePass.activityId, operate_type: 76, growth_fund_claim: { tier_id: 0 } }, true).catch(() => {});
                        log('餐厅', `自动领取爆单计划奖励 ${acts.battlePass.claimableCount} 档`, {
                            module: 'restaurant', event: 'restaurant_claim_battle_pass', result: 'ok', count: acts.battlePass.claimableCount,
                        });
                    }
                } catch {
                    // Ignore activity claim error.
                }
            }

            // 8. 好友餐厅互动（清垃圾 / 蹭饭）
            if (auto.restaurant_friend_enabled === true && (auto.restaurant_friend_clean === true || auto.restaurant_friend_mooch === true)) {
                try {
                    const gids = collectFriendGids(selfGid);
                    for (const hostGid of gids) {
                        if (options.canContinue && !options.canContinue()) break;
                        try {
                            const vReply = await rpc('visitorView', { host_gid: hostGid, host_type: 0 });
                            const friendRest = vReply?.restaurant;
                            if (!friendRest) continue;
                            if (auto.restaurant_friend_clean === true) {
                                const trashes = Array.isArray(friendRest?.social?.trashes) ? friendRest.social.trashes : [];
                                const trashIds = trashes.map((t: any) => toNum(t?.trash_id)).filter((id: number) => id > 0);
                                if (trashIds.length > 0) {
                                    await rpc('cleanTrash', { host_gid: hostGid, host_type: 0, trash_ids: trashIds }, true).catch(() => {});
                                    log('餐厅', `帮好友 ${hostGid} 清理餐厅垃圾 ${trashIds.length} 处`, {
                                        module: 'restaurant', event: 'restaurant_friend_clean', result: 'ok', hostGid, count: trashIds.length,
                                    });
                                }
                            }
                            if (auto.restaurant_friend_mooch === true && friendRest?.social?.mooch_status?.can_mooch && types.RestaurantMoochDishRequest && types.RestaurantMoochDishReply) {
                                await inFriendRestaurant(hostGid, async () => {
                                    const req = types.RestaurantMoochDishRequest.encode(types.RestaurantMoochDishRequest.create({ host_gid: hostGid })).finish();
                                    const { body } = await network.sendMsgAsync('gamepb.restaurantpb.RestaurantSocialService', 'MoochDish', req);
                                    const mRep = types.RestaurantMoochDishReply.decode(body);
                                    log('餐厅', `去好友 ${hostGid} 餐厅蹭饭（金币+${toNum(mRep?.coin)} 经验+${toNum(mRep?.exp)}）`, {
                                        module: 'restaurant', event: 'restaurant_friend_mooch', result: 'ok', hostGid,
                                    });
                                });
                            }
                        } catch {
                            // Ignore single friend error.
                        }
                    }
                } catch {
                    // Ignore friend loop error.
                }
            }
        });
    } catch {
        // Ignore outer automation error.
    }
}

module.exports = {
    getRoutineState,
    setStarvedSince,
    getStarvedSince,
    resetSchedule,
    run,
    getLastRunDay: () => lastRunDay,
};
