export {};

const store = require('../../models/store');
const network = require('../../utils/network');
const { types } = require('../../utils/proto');
const { getResourcePath } = require('../../config/runtime-paths');
const { log, toNum } = require('../../utils/utils');
const { getAllFriends } = require('../friend/api');
const model = require('./model');
const { rpc, isUnlocked, inScene } = require('./transport');

const DEFAULT_CHECK_SECONDS = 300;
let nextCheckAt = 0;
let starvedSince = 0;
let lastRunDay = '';
let lastStudySkipMsg = '';
let lastStudySkipAt = 0;
let lastReplaceErrMsg = '';
let lastReplaceErrAt = 0;
let lastResearchErrMsg = '';
let lastResearchErrAt = 0;

function logResearchErr(msg: string): void {
    const now = Date.now();
    if (msg === lastResearchErrMsg && now - lastResearchErrAt < 10 * 60 * 1000) return;
    lastResearchErrMsg = msg;
    lastResearchErrAt = now;
    log('餐厅', msg, { module: 'restaurant', event: 'restaurant_research', result: 'error' });
}

function logStudySkip(msg: string, result: 'skip' | 'error' = 'skip'): void {
    const now = Date.now();
    if (msg === lastStudySkipMsg && now - lastStudySkipAt < 10 * 60 * 1000) return;
    lastStudySkipMsg = msg;
    lastStudySkipAt = now;
    log('餐厅', msg, { module: 'restaurant', event: 'restaurant_study_dispatch', result });
}

function logReplaceErr(msg: string): void {
    const now = Date.now();
    if (msg === lastReplaceErrMsg && now - lastReplaceErrAt < 10 * 60 * 1000) return;
    lastReplaceErrMsg = msg;
    lastReplaceErrAt = now;
    log('餐厅', msg, { module: 'restaurant', event: 'restaurant_replace_dish', result: 'error' });
}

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
        || auto.restaurant_auto_furniture === true
        || auto.restaurant_auto_task_line === true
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

function gidStr(value: any): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object' && typeof value.toString === 'function') {
        const s = String(value.toString()).trim();
        return /^\d{1,20}$/.test(s) && s !== '0' ? s : '';
    }
    const s = String(value).trim();
    return /^\d{1,20}$/.test(s) && s !== '0' ? s : '';
}

async function inFriendRestaurant<T>(hostGid: string | number, fn: () => Promise<T>): Promise<T> {
    const gid = gidStr(hostGid);
    if (!gid) throw new Error('无效好友 GID');
    await rpc('enterFriend', { host_gid: gid, global_scene_id: 3, reason: 2 }, false);
    try {
        return await fn();
    } finally {
        await rpc('leaveFriend', { host_gid: gid, global_scene_id: 3 }, false).catch(() => {});
    }
}

function collectFriendGids(selfGid: string): string[] {
    const set = new Set<string>();
    for (const f of model.mapFriends()) {
        const g = gidStr(f?.gid);
        if (g && g !== selfGid) set.add(g);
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
    const selfGidStr = gidStr(userState?.gid);

    try {
        await inScene(async () => {
            const raw = await rpc('get');
            const restaurant = raw?.restaurant;
            if (!restaurant?.profile) return;

            // 1. 结算到期订单
            if (auto.restaurant_process_orders === true) {
                try {
                    const orders = (Array.isArray(restaurant?.open_orders) ? restaurant.open_orders : []).map(model.mapOrder);
                    const readyIds = orders.filter((o: any) => o.ready).map((o: any) => o.orderId).filter((id: number) => id > 0);
                    if (readyIds.length > 0) {
                        await rpc('orders', { complete_order_ids: readyIds }, true);
                        log('餐厅', `自动结算餐厅订单 ${readyIds.length} 单`, {
                            module: 'restaurant', event: 'restaurant_process_orders', result: 'ok', count: readyIds.length,
                        });
                    }
                } catch (err: any) {
                    log('餐厅', `自动结算订单失败，原因：${err?.message || err}`, {
                        module: 'restaurant', event: 'restaurant_process_orders', result: 'error',
                    });
                }
            }

            // 1.5 自动研发菜谱与自动替换高利润菜品（先于补货执行，避免旧菜补满后无法替换）
            let latestSlotsRaw = restaurant?.dish_slots;
            const pendingReplaceSlotIds = new Set<number>();
            if (auto.restaurant_auto_research === true || auto.restaurant_auto_replace_dish === true) {
                try {
                    let overview = await rpc('recipeAll').catch(() => null);
                    const restLv = Math.max(1, toNum(restaurant?.profile?.level));
                    if (overview && auto.restaurant_auto_research === true) {
                        let mapped = model.mapRecipeOverview(overview, restLv).recipes;
                        const nowMs = Date.now();
                        let viewedFinished = false;
                        for (const r of mapped) {
                            if (r.status === 4 && r.researchEndMs > 0 && r.researchEndMs <= nowMs) {
                                await rpc('researchPopupViewed', { dish_id: r.recipeId }, true).catch(() => null);
                                viewedFinished = true;
                            }
                        }
                        if (viewedFinished) {
                            overview = await rpc('recipeAll').catch(() => overview);
                            if (overview) mapped = model.mapRecipeOverview(overview, restLv).recipes;
                        }
                        const researchingCount = mapped.filter((r: any) => r.status === 4 && r.researchEndMs > nowMs).length;
                        if (researchingCount === 0) {
                            // 多个菜可研发时，优先按菜品等级从高到低排序
                            const researchable = mapped
                                .filter((r: any) => r.status === 1)
                                .sort((a: any, b: any) => (toNum(b.level) - toNum(a.level)) || (b.recipeId - a.recipeId));
                            if (researchable.length > 0) {
                                const dishCfgList: any[] = (() => {
                                    try { return require(getResourcePath('gameConfig', 'restaurant', 'RSTRestaurantDishConfig.json')); } catch { return []; }
                                })();
                                const dishCfgMap = new Map<number, any>(dishCfgList.map((d: any) => [toNum(d?.dish_id), d]));
                                for (const pick of researchable) {
                                    try {
                                        const cfg = dishCfgMap.get(pick.recipeId);
                                        const ingPool: number[] = String(cfg?.candidate_ingredients || '').split(/[;,]/).map((s: string) => toNum(s)).filter((id: number) => id > 0);
                                        const needCnt = toNum(cfg?.ingredient_count);
                                        let canReveal = !!pick.trialProgress?.canReveal;
                                        let trialMatched = false;

                                        // 1) 若尚未匹配且需要试做，先进行智能试做（最多 3 轮，锁定已匹配槽位）
                                        if (!canReveal && needCnt > 0 && ingPool.length >= needCnt) {
                                            const locked = new Map<number, number>();
                                            const badIds = new Set<number>();
                                            for (let round = 0; round < 3; round += 1) {
                                                const picked: number[] = [];
                                                for (let idx = 0; idx < needCnt; idx += 1) {
                                                    const fixed = locked.get(idx);
                                                    if (fixed && !picked.includes(fixed)) picked.push(fixed);
                                                    else {
                                                        const cand = ingPool.find((id: number) => !picked.includes(id) && !badIds.has(id))
                                                            || ingPool.find((id: number) => !picked.includes(id));
                                                        if (cand) picked.push(cand);
                                                    }
                                                }
                                                if (picked.length < needCnt) break;
                                                const tRep = await rpc('trial', { dish_id: pick.recipeId, ingredient_ids: picked }, true).catch(() => null);
                                                if (!tRep) break;
                                                trialMatched = !!tRep?.matched;
                                                canReveal = !!tRep?.trial_progress?.can_reveal;
                                                const slotsArr = Array.isArray(tRep?.slots) ? tRep.slots : [];
                                                slotsArr.forEach((s: any, idx: number) => {
                                                    const iid = toNum(s?.ingredient_id);
                                                    if (iid > 0) {
                                                        if (s?.match) locked.set(idx, iid);
                                                        else badIds.add(iid);
                                                    }
                                                });
                                                log('餐厅', `自动试做「${pick.name}」：${trialMatched ? '配方匹配' : canReveal ? '已解锁查看正确配方' : '已记录试做反馈'}`, {
                                                    module: 'restaurant', event: 'restaurant_trial_recipe', result: 'ok', recipeId: pick.recipeId,
                                                });
                                                if (trialMatched || canReveal) break;
                                            }
                                        }

                                        // 2) 若可查看正确配方，先运行查看正确配方，再研发
                                        if (canReveal) {
                                            await rpc('revealRecipe', { dish_id: pick.recipeId }, true).catch(() => null);
                                            log('餐厅', `自动查看「${pick.name}」正确配方`, {
                                                module: 'restaurant', event: 'restaurant_reveal_recipe', result: 'ok', recipeId: pick.recipeId,
                                            });
                                        }

                                        // 3) 开始研发
                                        await rpc('research', { dish_id: pick.recipeId }, true);
                                        lastResearchErrMsg = '';
                                        log('餐厅', `自动开始研发新菜谱「${pick.name}」（Lv.${pick.level || 1}）`, {
                                            module: 'restaurant', event: 'restaurant_research', result: 'ok', recipeId: pick.recipeId,
                                        });
                                        break;
                                    } catch (err: any) {
                                        const errMsg = String(err?.message || err || '');
                                        logResearchErr(`自动研发菜谱「${pick.name}」失败，原因：${errMsg}`);
                                        if (/研发中|进行中/.test(errMsg)) break;
                                    }
                                }
                            }
                        }
                        overview = await rpc('recipeAll').catch(() => overview);
                    }
                    if (overview && auto.restaurant_auto_replace_dish === true) {
                        const mapped = model.mapRecipeOverview(overview, restLv).recipes;
                        const mastered = mapped.filter((r: any) => r.status === 2);
                        const slots = model.mapSlots(latestSlotsRaw);
                        const usedIds = new Set(slots.filter((s: any) => s.dishId > 0).map((s: any) => s.dishId));
                        let replacedAny = false;
                        for (const slot of slots) {
                            if (!slot.unlocked) continue;
                            const targetKind = slot.kindName === '配餐' ? 'side' : 'main';
                            const candidates = mastered
                                .filter((r: any) => r.type === targetKind && !usedIds.has(r.recipeId))
                                .sort((a: any, b: any) => (b.profit - a.profit) || (toNum(b.level) - toNum(a.level)) || (b.recipeId - a.recipeId));
                            const best = candidates[0];
                            if (!best) continue;
                            const currentRecipe = mastered.find((r: any) => r.recipeId === slot.dishId);
                            const currentProfit = currentRecipe ? currentRecipe.profit : -1;
                            const shouldReplace = slot.dishId <= 0
                                || best.profit > currentProfit
                                || (best.profit === currentProfit && toNum(best.level) > toNum(currentRecipe?.level));
                            if (shouldReplace) {
                                try {
                                    await rpc('replaceDish', { slot_id: slot.slotId, dish_id: best.recipeId }, true);
                                    usedIds.delete(slot.dishId);
                                    usedIds.add(best.recipeId);
                                    replacedAny = true;
                                    log('餐厅', `自动上架/替换菜槽 #${slot.slotId} 为「${best.name}」`, {
                                        module: 'restaurant', event: 'restaurant_replace_dish', result: 'ok', slotId: slot.slotId, recipeId: best.recipeId,
                                    });
                                } catch (err: any) {
                                    if (slot.stock > 0) pendingReplaceSlotIds.add(slot.slotId);
                                    logReplaceErr(`自动替换菜槽 #${slot.slotId} 为「${best.name}」失败，原因：${err?.message || err}`);
                                }
                            }
                        }
                        if (replacedAny) {
                            const refreshed = await rpc('get').catch(() => null);
                            if (refreshed?.restaurant?.dish_slots) latestSlotsRaw = refreshed.restaurant.dish_slots;
                        }
                    }
                } catch {
                    // Ignore recipe automation error.
                }
            }

            // 2. 自动补货
            if (auto.restaurant_restock === true) {
                try {
                    const slots = model.mapSlots(latestSlotsRaw);
                    const needRestock = slots.filter((s: any) =>
                        s.active && s.dishId > 0 && s.maxStock > 0 && s.stock < s.maxStock && !pendingReplaceSlotIds.has(s.slotId));
                    if (needRestock.length > 0) {
                        const dishList = needRestock.map((s: any) => s.dishName || model.dishName(s.dishId)).filter(Boolean).join('、');
                        if (pendingReplaceSlotIds.size > 0) {
                            for (const s of needRestock) {
                                await rpc('restock', { slot: { slot_id: s.slotId, dish_id: s.dishId, count: s.maxStock - s.stock } }, true);
                            }
                        } else {
                            await rpc('restock', { all: {} }, true);
                        }
                        log('餐厅', `自动一键补货 ${needRestock.length} 个菜槽${dishList ? `（${dishList}）` : ''}`, {
                            module: 'restaurant', event: 'restaurant_restock', result: 'ok', count: needRestock.length,
                        });
                    }
                } catch (err: any) {
                    log('餐厅', `自动补货失败，原因：${err?.message || err}`, {
                        module: 'restaurant', event: 'restaurant_restock', result: 'error',
                    });
                }
            }

            // 3. 自动清理自家垃圾
            if (auto.restaurant_clean_trash === true) {
                try {
                    const trashes = Array.isArray(restaurant?.social?.trashes) ? restaurant.social.trashes : [];
                    const trashIds = trashes.map((t: any) => toNum(t?.trash_id)).filter((id: number) => id > 0);
                    if (trashIds.length > 0) {
                        await rpc('cleanTrash', { trash_ids: Buffer.alloc(0) }, true);
                        log('餐厅', `自动清理自家餐厅垃圾 ${trashIds.length} 处`, {
                            module: 'restaurant', event: 'restaurant_clean_trash', result: 'ok', count: trashIds.length,
                        });
                    }
                } catch (err: any) {
                    log('餐厅', `自动清理垃圾失败，原因：${err?.message || err}`, {
                        module: 'restaurant', event: 'restaurant_clean_trash', result: 'error',
                    });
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

            // 6. 自动召回与派遣偷师
            const friendNames = new Map<string, string>();
            for (const f of model.mapFriends()) {
                const g = gidStr(f?.gid);
                if (g && f?.name) friendNames.set(g, String(f.name));
            }
            if (auto.restaurant_study_recall === true || auto.restaurant_study_dispatch === true) {
                try {
                    const dispatchesReply = await rpc('studyDispatches').catch(() => null);
                    const friendsList = model.mapFriends();
                    const dispatches = (Array.isArray(dispatchesReply?.records) ? dispatchesReply.records : [])
                        .filter((d: any) => toNum(d?.dispatch_id) > 0)
                        .map((d: any) => model.mapStudyDispatch(d, friendsList));
                    let activeCount = 0;
                    const nowMs = Date.now();
                    for (const d of dispatches) {
                        if (d.active) activeCount += 1;
                        const readyToRecall = d.status === 2 || (d.status === 1 && (
                            (d.durationSec > 0 && d.remainingSec <= 0)
                            || (d.recallReadyAt > 0 && d.recallReadyAt * 1000 <= nowMs)
                            || (d.expectedMastery > 0 && d.pendingMastery >= d.expectedMastery)
                        ));
                        if (auto.restaurant_study_recall === true && readyToRecall) {
                            const dishTitle = d.dish?.name || model.dishName(d.recipeId);
                            const hostLabel = friendNames.get(gidStr(d.hostGid)) || d.hostName || `好友 ${d.hostGid}`;
                            try {
                                let rRep: any;
                                try {
                                    if (d.tuition && toNum(d.tuition.amount) > 0 && auto.restaurant_pay_tuition !== false) {
                                        await rpc('payStudyTuition', { dispatch_id: d.dispatchId }, true);
                                        log('餐厅', `自动结清偷师学费「${dishTitle}」（${d.tuition.name}×${d.tuition.amount}）`, {
                                            module: 'restaurant', event: 'restaurant_pay_tuition', result: 'ok', dispatchId: d.dispatchId,
                                        });
                                    }
                                    rRep = await rpc('recallStudy', { dispatch_id: d.dispatchId }, true);
                                } catch (err: any) {
                                    const errMsg = String(err?.message || err || '');
                                    if ((errMsg.includes('1054111') || errMsg.includes('学费')) && auto.restaurant_pay_tuition !== false) {
                                        const pRep = await rpc('payStudyTuition', { dispatch_id: d.dispatchId }, true);
                                        const paid = pRep?.tuition ? model.mapItemChanges([pRep.tuition])[0] : null;
                                        log('餐厅', `自动结清偷师学费「${dishTitle}」${paid ? `（${paid.name}×${paid.amount}）` : ''}`, {
                                            module: 'restaurant', event: 'restaurant_pay_tuition', result: 'ok', dispatchId: d.dispatchId,
                                        });
                                        rRep = await rpc('recallStudy', { dispatch_id: d.dispatchId }, true);
                                    } else {
                                        throw err;
                                    }
                                }
                                if (d.active) activeCount = Math.max(0, activeCount - 1);
                                const gained = toNum(rRep?.gain_result?.gained_proficiency) || toNum(d.pendingMastery);
                                log('餐厅', `自动召回偷师「${dishTitle}」（${hostLabel}，熟练度 +${gained}）`, {
                                    module: 'restaurant', event: 'restaurant_study_recall', result: 'ok', dispatchId: d.dispatchId,
                                });
                            } catch (err: any) {
                                log('餐厅', `自动召回偷师「${dishTitle}」失败，原因：${err?.message || err}`, {
                                    module: 'restaurant', event: 'restaurant_study_recall', result: 'error', dispatchId: d.dispatchId,
                                });
                            }
                        }
                    }
                    if (auto.restaurant_study_dispatch === true && activeCount < 4) {
                        const gidSet = new Set<string>(collectFriendGids(selfGidStr));
                        try {
                            const allRes = await getAllFriends(false, 'normal');
                            for (const f of (Array.isArray(allRes?.game_friends) ? allRes.game_friends : [])) {
                                if (f?.is_bot === true || toNum(f?.host_type) > 0) continue;
                                const g = gidStr(f?.gid);
                                if (g && g !== selfGidStr) {
                                    gidSet.add(g);
                                    const fname = String(f?.name || f?.remark || f?.nick || '').trim();
                                    if (fname && !friendNames.has(g)) friendNames.set(g, fname);
                                }
                            }
                        } catch { /* ignore */ }
                        const candidates: Array<{ hostGid: string; dishId: number; level: number; gain: number }> = [];
                        let scannedFriends = 0;
                        let openedCount = 0;
                        let notOpenedCount = 0;
                        let cooldownCount = 0;
                        let otherErrCount = 0;
                        let lastErr = '';
                        for (const hostGid of gidSet) {
                            if (options.canContinue && !options.canContinue()) break;
                            scannedFriends += 1;
                            try {
                                const list = await inFriendRestaurant(hostGid, async () => {
                                    const rep = await rpc('studyCandidates', { host_gid: hostGid });
                                    return model.mapStudyCandidates(rep);
                                });
                                openedCount += 1;
                                for (const c of list) {
                                    if (c.recipeId > 0 && (c.proficiencyCap <= 0 || c.totalProficiency < c.proficiencyCap)) {
                                        const info = model.dishInfo(c.recipeId);
                                        candidates.push({ hostGid, dishId: c.recipeId, level: toNum(info?.unlockLevel), gain: c.expectedProficiency });
                                    }
                                }
                            } catch (err: any) {
                                const msg = String(err?.message || err || '');
                                if (msg.includes('1054003') || msg.includes('未创建')) notOpenedCount += 1;
                                else if (msg.includes('1054108') || msg.includes('偷师') || msg.includes('冷却')) {
                                    openedCount += 1;
                                    cooldownCount += 1;
                                } else {
                                    otherErrCount += 1;
                                    lastErr = msg;
                                }
                            }
                        }
                        candidates.sort((a, b) => (b.level - a.level) || (b.gain > 0 ? 1 : 0) - (a.gain > 0 ? 1 : 0) || b.dishId - a.dishId);
                        let dispatched = 0;
                        for (const item of candidates) {
                            if (activeCount >= 4) break;
                            try {
                                await inFriendRestaurant(item.hostGid, () => rpc('dispatchStudy', { host_gid: item.hostGid, dish_id: item.dishId }, true));
                                activeCount += 1;
                                dispatched += 1;
                                lastStudySkipMsg = '';
                                const hostLabel = friendNames.get(item.hostGid) || `好友 ${item.hostGid}`;
                                const dishLabel = model.dishName(item.dishId);
                                log('餐厅', `自动派遣前往「${hostLabel}」偷师「${dishLabel}」（Lv.${item.level || 1}，扫描 ${scannedFriends} 位好友，候选 ${candidates.length} 项）`, {
                                    module: 'restaurant', event: 'restaurant_study_dispatch', result: 'ok', hostGid: item.hostGid, dishId: item.dishId,
                                });
                            } catch (err: any) {
                                lastErr = String(err?.message || err || '');
                            }
                        }
                        if (dispatched === 0 && activeCount === 0) {
                            const detail = `已开 ${openedCount}，未开 ${notOpenedCount}${cooldownCount ? `，冷却 ${cooldownCount}` : ''}${otherErrCount ? `，异常 ${otherErrCount}` : ''}，可学候选 ${candidates.length} 项`;
                            logStudySkip(
                                `自动偷师未派出：扫描 ${scannedFriends} 位好友（${detail}）${lastErr ? `，原因：${lastErr}` : ''}`,
                                lastErr ? 'error' : 'skip',
                            );
                        }
                    }
                } catch (err: any) {
                    log('餐厅', `自动偷师执行异常，原因：${err?.message || err}`, {
                        module: 'restaurant', event: 'restaurant_study_dispatch', result: 'error',
                    });
                }
            }

            // 7. 自动购摆与升级家具（先于任务领取执行，以便同一轮内直接领取刚完成的成长任务）
            if (auto.restaurant_auto_furniture === true || auto.restaurant_auto_task_line === true) {
                try {
                    const FURNITURE_TYPE_BY_NAME: Record<string, number> = {
                        '桌椅': 1, '灶台': 2, '出餐台': 3, '地板': 4, '墙纸': 5,
                        '门': 6, '学艺台': 7, '地毯': 8, '摆件': 9, '墙饰': 10, '招牌': 11,
                    };
                    const DIRECTION_BY_NAME: Record<string, number> = { '右下': 1, '左下': 2, '左上': 3, '右上': 4 };
                    const taskNeedByType = new Map<number, { count: number; level: number }>();
                    if (auto.restaurant_auto_task_line === true) {
                        const tRep = await rpc('tasks', { global_scene_id: 3 }).catch(() => null);
                        const tasks = model.mapTasks(tRep).filter((t: any) => !t.completed && !t.isClaimed);
                        for (const t of tasks) {
                            const m = String(t.desc || '').match(/(?:摆放|拥有|升级).*?(\d+)\s*[张个台把块套]?\s*(\d+)\s*级\s*(桌椅|灶台|出餐台|学艺台|摆件|地毯|门|招牌|墙饰)/);
                            if (m) {
                                const fType = FURNITURE_TYPE_BY_NAME[m[3]] || 0;
                                if (fType > 0) {
                                    const prev = taskNeedByType.get(fType) || { count: 0, level: 1 };
                                    taskNeedByType.set(fType, {
                                        count: Math.max(prev.count, toNum(m[1]) || 1),
                                        level: Math.max(prev.level, toNum(m[2]) || 1),
                                    });
                                }
                            }
                        }
                    }

                    const layout = restaurant?.layout || {};
                    const layoutId = toNum(layout.layout_id);
                    const placedFurnitures = Array.isArray(layout.furnitures) ? layout.furnitures : [];
                    const restLevel = Math.max(1, toNum(restaurant?.profile?.level));
                    const expansionX = Math.max(6, toNum(restaurant?.expansion?.x) || 12);
                    const expansionY = Math.max(6, toNum(restaurant?.expansion?.y) || 12);

                    // 先升级已摆放但等级低于成长任务目标的家具
                    for (const pf of placedFurnitures) {
                        const instId = toNum(pf?.instance_id);
                        const itemId = toNum(pf?.item_id);
                        const curLv = Math.max(1, toNum(pf?.level));
                        const info = model.furnitureInfo(itemId);
                        const fType = toNum(info?.typeCode);
                        const need = taskNeedByType.get(fType);
                        if (!need || instId <= 0 || curLv >= need.level) continue;
                        try {
                            await rpc('upgradeFurniture', { instance_id: instId }, true);
                            log('餐厅', `自动升级家具「${info.name}」（Lv.${curLv} → Lv.${curLv + 1}）`, {
                                module: 'restaurant', event: 'restaurant_auto_furniture', result: 'ok', instanceId: instId, itemId,
                            });
                        } catch (err: any) {
                            log('餐厅', `自动升级家具「${info.name}」失败，原因：${err?.message || err}`, {
                                module: 'restaurant', event: 'restaurant_auto_furniture', result: 'error', instanceId: instId,
                            });
                        }
                    }

                    // 统计当前已摆放数量与占用坐标，必要时自动购买并摆放新家具
                    const [limitsReply, buildReply] = await Promise.all([
                        rpc('furnitureLimits').catch(() => null),
                        rpc('buildInventory').catch(() => null),
                    ]);
                    if (limitsReply && buildReply) {
                        const furnCfg: any[] = require(getResourcePath('gameConfig', 'restaurant', 'RSTRestaurantFurnitureConfig.json'));
                        const zoneCfg: any[] = require(getResourcePath('gameConfig', 'restaurant', 'RSTRestaurantZoneConfig.json'));
                        const furnMetaMap = new Map<number, any>(furnCfg.map((f: any) => [toNum(f?.id), f]));
                        const placedCountByType = new Map<number, number>();
                        const occupied = new Set<string>();
                        for (const pf of placedFurnitures) {
                            const itemId = toNum(pf?.item_id);
                            const fType = toNum(model.furnitureInfo(itemId)?.typeCode);
                            if (fType > 0) placedCountByType.set(fType, (placedCountByType.get(fType) || 0) + 1);
                            occupied.add(`${toNum(pf?.placement?.zone_id)}:${toNum(pf?.placement?.position_x)}:${toNum(pf?.placement?.position_y)}`);
                        }
                        const maxCountByType = new Map<number, number>();
                        for (const entry of (Array.isArray(limitsReply?.limits) ? limitsReply.limits : [])) {
                            if (toNum(entry?.level) > restLevel) continue;
                            for (const lim of (Array.isArray(entry?.limit) ? entry.limit : [])) {
                                const fType = toNum(lim?.type);
                                const cnt = toNum(lim?.count);
                                if (fType > 0 && cnt > (maxCountByType.get(fType) || 0)) {
                                    maxCountByType.set(fType, cnt);
                                }
                            }
                        }
                        const inv = model.mapBuildInventory(buildReply);
                        const goodsList = (Array.isArray(inv?.items) ? inv.items : []).filter((it: any) => !it.isSkin && it.unlocked);
                        for (const [fType, maxCount] of maxCountByType.entries()) {
                            if (auto.restaurant_auto_furniture !== true && !taskNeedByType.has(fType)) continue;
                            let curCount = placedCountByType.get(fType) || 0;
                            if (curCount >= maxCount) continue;
                            const candidates = goodsList
                                .filter((g: any) => toNum(g.furnitureTypeCode) === fType && furnMetaMap.get(toNum(g.furnitureCfgId))?.canDrag !== false)
                                .sort((a: any, b: any) => toNum(furnMetaMap.get(toNum(b.furnitureCfgId))?.score) - toNum(furnMetaMap.get(toNum(a.furnitureCfgId))?.score));
                            if (!candidates.length) continue;
                            const pick = candidates[0];
                            const itemId = toNum(pick.furnitureCfgId);
                            const meta = furnMetaMap.get(itemId);
                            const dir = typeof meta?.default_direction === 'number'
                                ? meta.default_direction
                                : (DIRECTION_BY_NAME[String(meta?.default_direction || '')] || 1);
                            const targetZone = zoneCfg.find((z: any) => String(z?.allowed_furniture_types || '').split(/[;,]/).map(toNum).includes(fType));
                            const zoneId = toNum(targetZone?.id) || 102;

                            while (curCount < maxCount) {
                                let placedOne = false;
                                for (let x = 0; x < expansionX && !placedOne; x += 1) {
                                    for (let y = 0; y < expansionY && !placedOne; y += 1) {
                                        const key = `${zoneId}:${x}:${y}`;
                                        if (occupied.has(key)) continue;
                                        const change = {
                                            added: [{
                                                instance_id: 0,
                                                item_id: itemId,
                                                placement: { zone_id: zoneId, position_x: x, position_y: y, direction: dir },
                                            }],
                                            removed_instance_ids: Buffer.alloc(0),
                                        };
                                        try {
                                            const preview = await rpc('previewLayout', { layout_id: layoutId, change });
                                            const hasDiamondCost = (Array.isArray(preview?.costs) ? preview.costs : []).some((c: any) => {
                                                const cid = toNum(c?.id);
                                                return (cid === 1002 || cid === 2) && toNum(c?.count) > 0;
                                            });
                                            if (hasDiamondCost) break;
                                            const saved = await rpc('saveLayout', { layout_id: layoutId, change, name: String(layout?.name || '') }, true);
                                            occupied.add(key);
                                            curCount += 1;
                                            placedOne = true;
                                            log('餐厅', `自动购买并摆放家具「${pick.name}」`, {
                                                module: 'restaurant', event: 'restaurant_auto_furniture', result: 'ok', itemId, zoneId, x, y,
                                            });
                                            const need = taskNeedByType.get(fType);
                                            if (need && need.level > 1) {
                                                const newFurn = (Array.isArray(saved?.layout?.furnitures) ? saved.layout.furnitures : [])
                                                    .find((f: any) => toNum(f?.item_id) === itemId && toNum(f?.placement?.zone_id) === zoneId && toNum(f?.placement?.position_x) === x && toNum(f?.placement?.position_y) === y);
                                                const newInstId = toNum(newFurn?.instance_id);
                                                if (newInstId > 0 && toNum(newFurn?.level) < need.level) {
                                                    await rpc('upgradeFurniture', { instance_id: newInstId }, true).then(() => {
                                                        log('餐厅', `自动升级新家具「${pick.name}」至 Lv.${toNum(newFurn?.level) + 1}`, {
                                                            module: 'restaurant', event: 'restaurant_auto_furniture', result: 'ok', instanceId: newInstId,
                                                        });
                                                    }).catch(() => {});
                                                }
                                            }
                                        } catch {
                                            // 坐标被占用或不可摆放，继续尝试下一格
                                        }
                                    }
                                }
                                if (!placedOne) break;
                            }
                        }
                    }
                } catch (err: any) {
                    log('餐厅', `自动购摆家具执行失败，原因：${err?.message || err}`, {
                        module: 'restaurant', event: 'restaurant_auto_furniture', result: 'error',
                    });
                }
            }

            // 8. 自动领取餐厅任务、分享翻倍、商城免费礼包与活动（开业大吉 / 爆单计划）
            if (auto.restaurant_task === true || auto.restaurant_auto_task_line === true) {
                try {
                    const taskReply = await rpc('tasks', { global_scene_id: 3 }).catch(() => null);
                    const tasks = model.mapTasks(taskReply);
                    const claimable = tasks.filter((t: any) => t.canClaim);
                    for (const t of claimable) {
                        let canShareDouble = toNum(t.shareMultiple) > 1;
                        let cRep: any = null;
                        try {
                            cRep = await rpc('claimTask', { id: t.taskId, do_shared: canShareDouble }, true);
                        } catch (err: any) {
                            if (canShareDouble) {
                                canShareDouble = false;
                                cRep = await rpc('claimTask', { id: t.taskId, do_shared: false }, true).catch((err2: any) => {
                                    log('餐厅', `自动领取${t.groupName}「${t.desc}」失败，原因：${err2?.message || err2}`, {
                                        module: 'restaurant', event: 'restaurant_task', result: 'error', taskId: t.taskId,
                                    });
                                    return null;
                                });
                            } else {
                                log('餐厅', `自动领取${t.groupName}「${t.desc}」失败，原因：${err?.message || err}`, {
                                    module: 'restaurant', event: 'restaurant_task', result: 'error', taskId: t.taskId,
                                });
                            }
                        }
                        if (!cRep) continue;
                        const got = model.mapItemChanges(cRep?.items || t.rewards || []);
                        const gotText = got.map((r: any) => `${r.name}×${r.amount}`).join('、');
                        log('餐厅', `自动领取${t.groupName}「${t.desc}」${canShareDouble ? `（分享翻倍 ×${t.shareMultiple}）` : ''}${gotText ? `：${gotText}` : ''}`, {
                            module: 'restaurant', event: canShareDouble ? 'restaurant_daily_share' : 'restaurant_task', result: 'ok', taskId: t.taskId,
                        });
                    }
                    if (auto.restaurant_task === true) {
                        // 餐厅商城每日免费礼包（8=礼包商城, 9=特惠商城）
                        for (const slotType of [8, 9]) {
                            const mRep = await rpc('mallList', { slot_type: slotType, is_manual_open: true, global_scene_id: 3 }).catch(() => null);
                            if (!mRep) continue;
                            const mList = model.mapMallList(mRep, slotType);
                            for (const p of (mList.products || [])) {
                                if (p.isFree && p.canBuy && p.priceCount === 0) {
                                    const bRep = await rpc('mallBuy', { goods_id: p.productId, count: 1 }, true).catch(() => null);
                                    if (bRep?.success) {
                                        const got = model.mapItemChanges(bRep.reward_items || p.rewards || []);
                                        const gotText = got.map((r: any) => `${r.name}×${r.amount}`).join('、');
                                        log('餐厅', `自动领取每日免费礼包「${p.name}」${gotText ? `：${gotText}` : ''}`, {
                                            module: 'restaurant', event: 'restaurant_daily_share', result: 'ok', productId: p.productId,
                                        });
                                    }
                                }
                            }
                        }
                    }
                } catch (err: any) {
                    log('餐厅', `自动领取餐厅任务失败，原因：${err?.message || err}`, {
                        module: 'restaurant', event: 'restaurant_task', result: 'error',
                    });
                }
            }

            if (auto.restaurant_growth_fund === true) {
                try {
                    const actReply = await rpc('activityList', { game_scene_id: 3 }).catch(() => null);
                    const acts = model.mapRestaurantActivities(actReply);
                    if (acts.opening && (acts.opening.claimableTaskCount > 0 || acts.opening.claimableTierCount > 0)) {
                        const openingAwards: any[] = [];
                        let openingClaimed = 0;
                        for (const t of (acts.opening.tasks || []).filter((x: any) => x.canClaim)) {
                            const rep = await rpc('activityOperate', { activity_id: t.activityId, operate_type: 82, task_claim: { task_id: t.taskId } }, true).catch(() => null);
                            if (rep) {
                                openingClaimed += 1;
                                openingAwards.push(...model.mapItemChanges(rep?.task_claim?.awards || []));
                            }
                        }
                        for (const tier of (acts.opening.tiers || []).filter((x: any) => x.canClaim)) {
                            const rep = await rpc('activityOperate', { activity_id: acts.opening.activityId, operate_type: 83, task_tier_claim: { tier_id: tier.tierId } }, true).catch(() => null);
                            if (rep) {
                                openingClaimed += 1;
                                openingAwards.push(...model.mapItemChanges(rep?.task_tier_claim?.awards || []));
                            }
                        }
                        if (openingClaimed > 0) {
                            const awardText = openingAwards.map((r: any) => `${r.name}×${r.amount}`).join('、');
                            log('餐厅', `自动领取开业大吉奖励 ${openingClaimed} 项${awardText ? `：${awardText}` : ''}`, {
                                module: 'restaurant', event: 'restaurant_activity_claim', result: 'ok', count: openingClaimed,
                            });
                        }
                    }
                    if (acts.battlePass && acts.battlePass.claimableCount > 0) {
                        const claimedTiers: number[] = [];
                        const bpAwards: any[] = [];
                        for (const tierId of (acts.battlePass.claimableTierIds || [])) {
                            const rep = await rpc('activityOperate', {
                                activity_id: acts.battlePass.activityId,
                                operate_type: 76,
                                growth_fund_claim: { tier_id: tierId },
                            }, true).catch(() => null);
                            if (rep) {
                                claimedTiers.push(tierId);
                                bpAwards.push(...model.mapItemChanges(rep?.growth_fund_claim?.awards || []));
                            }
                        }
                        if (claimedTiers.length > 0) {
                            const awardText = bpAwards.map((r: any) => `${r.name}×${r.amount}`).join('、');
                            log('餐厅', `自动领取爆单计划奖励 ${claimedTiers.length} 档（Lv.${claimedTiers.join('/')}）${awardText ? `：${awardText}` : ''}`, {
                                module: 'restaurant', event: 'restaurant_growth_fund', result: 'ok', count: claimedTiers.length,
                            });
                        }
                    }
                } catch (err: any) {
                    log('餐厅', `自动领取活动奖励失败，原因：${err?.message || err}`, {
                        module: 'restaurant', event: 'restaurant_growth_fund', result: 'error',
                    });
                }
            }

            // 9. 好友餐厅互动（清垃圾 / 蹭饭）
            if (auto.restaurant_friend_enabled === true && (auto.restaurant_friend_clean === true || auto.restaurant_friend_mooch === true)) {
                try {
                    const gids = collectFriendGids(selfGidStr);
                    for (const hostGid of gids) {
                        if (options.canContinue && !options.canContinue()) break;
                        try {
                            const vReply = await rpc('visitorView', { host_gid: hostGid });
                            const friendRest = vReply?.restaurant;
                            if (!friendRest) continue;
                            if (auto.restaurant_friend_clean === true) {
                                const trashes = Array.isArray(friendRest?.social?.trashes) ? friendRest.social.trashes : [];
                                const trashIds = trashes.map((t: any) => toNum(t?.trash_id)).filter((id: number) => id > 0);
                                if (trashIds.length > 0) {
                                    const hostLabel = friendNames.get(hostGid) || `好友 ${hostGid}`;
                                    try {
                                        await inFriendRestaurant(hostGid, () => rpc('cleanTrash', { host_gid: hostGid, trash_ids: Buffer.alloc(0) }, true));
                                        log('餐厅', `帮「${hostLabel}」清理餐厅垃圾 ${trashIds.length} 处`, {
                                            module: 'restaurant', event: 'restaurant_friend_clean', result: 'ok', hostGid, count: trashIds.length,
                                        });
                                    } catch { /* ignore single friend clean failure */ }
                                }
                            }
                            if (auto.restaurant_friend_mooch === true && friendRest?.social?.mooch_status?.can_mooch && types.RestaurantMoochDishRequest && types.RestaurantMoochDishReply) {
                                await inFriendRestaurant(hostGid, async () => {
                                    const req = types.RestaurantMoochDishRequest.encode(types.RestaurantMoochDishRequest.fromObject({ host_gid: hostGid })).finish();
                                    const { body } = await network.sendMsgAsync('gamepb.restaurantpb.RestaurantSocialService', 'MoochDish', req);
                                    const mRep = types.RestaurantMoochDishReply.decode(body);
                                    const hostLabel = friendNames.get(hostGid) || `好友 ${hostGid}`;
                                    log('餐厅', `去「${hostLabel}」餐厅蹭饭（金币+${toNum(mRep?.coin)} 经验+${toNum(mRep?.exp)}）`, {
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
