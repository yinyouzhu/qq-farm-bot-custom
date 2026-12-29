export {};

const { getState } = require('./state');
const { operate, LABELS } = require('./actions');
const { isUnlocked, inScene } = require('./transport');
const automation = require('./automation');

module.exports = {
    getRestaurantState: getState,
    operateRestaurant: operate,
    isRestaurantUnlocked: isUnlocked,
    inRestaurantScene: inScene,
    RESTAURANT_ACTIONS: LABELS,
    getRoutineState: automation.getRoutineState,
    setStarvedSince: automation.setStarvedSince,
    getStarvedSince: automation.getStarvedSince,
    resetSchedule: automation.resetSchedule,
    run: automation.run,
};