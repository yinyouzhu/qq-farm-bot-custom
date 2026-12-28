const assert = require('node:assert/strict');
const test = require('node:test');

const { loadProto, types } = require('../dist/utils/proto');
const {
    RESTAURANT_AUTOMATION_DEFAULTS,
    isRestaurantActionActive,
    normalizeRestaurantSetting,
} = require('../dist/config/restaurant-automation');
const restaurant = require('../dist/services/restaurant');

test('restaurantpb proto types load and round-trip scene ext data', async () => {
    await loadProto();
    assert.ok(types.RestaurantRestaurantSceneExtData);
    assert.ok(types.RestaurantGetRestaurantRequest);
    assert.ok(types.RestaurantProcessOrdersRequest);
    assert.ok(types.RestaurantRestockDishRequest);
    assert.ok(types.RestaurantCleanTrashRequest);
    assert.ok(types.RestaurantClaimWageRequest);

    const extBytes = types.RestaurantRestaurantSceneExtData.encode(types.RestaurantRestaurantSceneExtData.create({
        restaurant: {
            status: 1,
            dish_slots: {
                main_slot: [{ slot_id: 1, unlocked: true, slot_type: 1, dish_id: 101, remaining: 2, capacity: 10 }],
                side_slot: [],
            },
            open_orders: [{ order_id: 5001, place_id: 1, main_dish_id: 101, checkout_at_ms: 1700000000000 }],
            social: { trashes: [{ trash_id: 9001, placer_gid: 10002 }] },
        },
    })).finish();

    const loginBytes = types.PlayerSceneLoginReply.encode(types.PlayerSceneLoginReply.create({
        global_scene_id: 3,
        server_time: 1700000000,
        restaurant_scene_ext_data: extBytes,
    })).finish();

    const decodedLogin = types.PlayerSceneLoginReply.decode(loginBytes);
    assert.equal(decodedLogin.global_scene_id, 3);
    assert.ok(decodedLogin.restaurant_scene_ext_data.length > 0);

    const decodedExt = types.RestaurantRestaurantSceneExtData.decode(decodedLogin.restaurant_scene_ext_data);
    assert.equal(decodedExt.restaurant.open_orders.length, 1);
    assert.equal(Number(decodedExt.restaurant.open_orders[0].order_id), 5001);
    assert.equal(decodedExt.restaurant.social.trashes.length, 1);

    const studyBytes = types.RestaurantGetStudyDispatchesReply.encode(types.RestaurantGetStudyDispatchesReply.create({
        records: [{ dispatch_id: 7001, host_gid: 10002, dish_id: 101, plan_study_sec: 3600, learned_sec: 3600 }],
        has_red_dot: true,
    })).finish();
    const decodedStudy = types.RestaurantGetStudyDispatchesReply.decode(studyBytes);
    assert.equal(decodedStudy.records.length, 1);
    assert.equal(Number(decodedStudy.records[0].dispatch_id), 7001);

    const learnersBytes = types.RestaurantGetHostLearnersReply.encode(types.RestaurantGetHostLearnersReply.create({
        learners: [{ learner: { profile: { gid: 20001 }, dispatch_id: 8001, dish_id: 105, protection_end_at: 1700003600 } }],
    })).finish();
    const decodedLearners = types.RestaurantGetHostLearnersReply.decode(learnersBytes);
    assert.equal(decodedLearners.learners.length, 1);
    assert.equal(Number(decodedLearners.learners[0].learner.profile.gid), 20001);

    const visitorBytes = types.RestaurantGetRestaurantVisitorViewReply.encode(types.RestaurantGetRestaurantVisitorViewReply.create({
        restaurant: {
            brief: { name: '好友餐厅', level: 8 },
            learners: [{ profile: { gid: 20002 }, dispatch_id: 8002, dish_id: 1901001 }],
            social: { mooch_status: { enabled: true, can_mooch: true }, can_clean_trash: true },
        },
    })).finish();
    const decodedVisitor = types.RestaurantGetRestaurantVisitorViewReply.decode(visitorBytes);
    assert.equal(decodedVisitor.restaurant.brief.name, '好友餐厅');
    assert.equal(Number(decodedVisitor.restaurant.learners[0].profile.gid), 20002);

    const decorBytes = types.RestaurantGetDecorLevelRewardsReply.encode(types.RestaurantGetDecorLevelRewardsReply.create({
        levels: [{ level: 3, required_score: 1200, buffs: [{ buff_type: 1, value: 50 }] }],
    })).finish();
    const decodedDecor = types.RestaurantGetDecorLevelRewardsReply.decode(decorBytes);
    assert.equal(decodedDecor.levels.length, 1);
    assert.equal(Number(decodedDecor.levels[0].required_score), 1200);

    assert.ok(types.RestaurantCreateRestaurantRequest);
    assert.ok(types.RestaurantHireStaffRequest);
    assert.ok(types.RestaurantBuyLayoutRequest);
    assert.ok(types.RestaurantExposeLearnerRequest);
    const socialExt = types.RestaurantRestaurantSceneExtData.decode(types.RestaurantRestaurantSceneExtData.encode(
        types.RestaurantRestaurantSceneExtData.create({
            restaurant: {
                social: {
                    trashes: [{ trash_id: 9001, placer_gid: 10002 }],
                    social_items: [{ instance_id: 3001, item_id: 4001, placer_gid: 10003 }],
                    can_clean_trash: true,
                },
            },
        }),
    ).finish());
    assert.equal(socialExt.restaurant.social.social_items.length, 1);
    assert.equal(Number(socialExt.restaurant.social.social_items[0].instance_id), 3001);
    assert.equal(socialExt.restaurant.social.can_clean_trash, true);

    const recipeOverviewBytes = types.RestaurantRecipeProgressOverview.encode(types.RestaurantRecipeProgressOverview.create({
        cuisine_id: 2,
        recipes: {
            1903007: { dish_id: 1903007, recipe_state: 1, proficiency: 0 },
            1903004: { dish_id: 1903004, recipe_state: 2, proficiency: 3 },
        },
        settings: { restock_threshold_permyriad: 5000, low_stock_threshold_permyriad: 2000 },
    })).finish();
    const decodedRecipeOverview = types.RestaurantRecipeProgressOverview.decode(recipeOverviewBytes);
    assert.equal(Number(decodedRecipeOverview.cuisine_id), 2);
    const decodedRecipes = Object.values(decodedRecipeOverview.recipes || {});
    assert.equal(decodedRecipes.length, 2);
    assert.equal(Number(decodedRecipes.find(r => Number(r.dish_id) === 1903007).recipe_state), 1);
    assert.equal(Number(decodedRecipes.find(r => Number(r.dish_id) === 1903004).recipe_state), 2);
});

test('restaurant automation defaults and setting normalization', () => {
    assert.equal(RESTAURANT_AUTOMATION_DEFAULTS.restaurant_enabled, false);
    assert.equal(isRestaurantActionActive(RESTAURANT_AUTOMATION_DEFAULTS, 'restaurant_restock'), false);
    assert.equal(isRestaurantActionActive({ ...RESTAURANT_AUTOMATION_DEFAULTS, restaurant_enabled: true }, 'restaurant_restock'), true);
    assert.equal(isRestaurantActionActive({ ...RESTAURANT_AUTOMATION_DEFAULTS, restaurant_enabled: true }, 'restaurant_clean_social_items'), true);
    assert.equal(isRestaurantActionActive({ ...RESTAURANT_AUTOMATION_DEFAULTS, restaurant_enabled: true }, 'restaurant_claim_employment_reward'), true);
    assert.equal(isRestaurantActionActive({ ...RESTAURANT_AUTOMATION_DEFAULTS, restaurant_enabled: true }, 'restaurant_pay_tuition'), true);
    assert.equal(normalizeRestaurantSetting('restaurant_auto_hire', true), true);
    assert.equal(normalizeRestaurantSetting('restaurant_trust_check', true), true);
    assert.equal(normalizeRestaurantSetting('restaurant_auto_research', true), true);
    assert.equal(normalizeRestaurantSetting('restaurant_auto_replace_dish', true), true);
    assert.equal(normalizeRestaurantSetting('restaurant_check_seconds', 0), 5);
    assert.equal(normalizeRestaurantSetting('restaurant_check_seconds', 99999), 7200);
    assert.equal(normalizeRestaurantSetting('restaurant_restock', 'yes'), false);
});

test('collectRestockableSlots filters unlocked non-full dish slots', () => {
    const restockable = restaurant.collectRestockableSlots({
        main_slot: [
            { slot_id: 1, unlocked: true, dish_id: 101, remaining: 3, capacity: 10 },
            { slot_id: 2, unlocked: true, dish_id: 102, remaining: 10, capacity: 10 },
            { slot_id: 3, unlocked: false, dish_id: 103, remaining: 0, capacity: 10 },
            { slot_id: 4, unlocked: true, dish_id: 0, remaining: 0, capacity: 10 },
        ],
        side_slot: [
            { slot_id: 5, unlocked: true, dish_id: 201, remaining: 0, capacity: 5 },
        ],
    });
    assert.deepEqual(restockable.map(s => s.slot_id), [1, 5]);
});
