export const RESTAURANT_AUTOMATION_DEFAULTS = {
    restaurant_enabled: false,
    restaurant_restock: true,
    restaurant_process_orders: true,
    restaurant_place_orders: true,
    restaurant_clean_trash: true,
    restaurant_clean_social_items: true,
    restaurant_claim_wage: true,
    restaurant_claim_employment_reward: true,
    restaurant_auto_hire: false,
    restaurant_trust_check: false,
    restaurant_share: true,
    restaurant_task: true,
    restaurant_growth_fund: true,
    restaurant_friend_enabled: false,
    restaurant_friend_clean: true,
    restaurant_friend_mooch: false,
    restaurant_study_recall: true,
    restaurant_study_dispatch: false,
    restaurant_pay_tuition: true,
    restaurant_evict_learners: false,
    restaurant_auto_research: false,
    restaurant_auto_replace_dish: false,
    restaurant_auto_task_line: false,
    restaurant_auto_furniture: false,
    restaurant_check_seconds: 300,
};

export type RestaurantAutomationConfig = typeof RESTAURANT_AUTOMATION_DEFAULTS;
export const RESTAURANT_SWITCH_KEYS = Object.keys(RESTAURANT_AUTOMATION_DEFAULTS).filter(
    key => typeof RESTAURANT_AUTOMATION_DEFAULTS[key as keyof RestaurantAutomationConfig] === 'boolean',
);

export function isRestaurantActionActive(input: Partial<RestaurantAutomationConfig> | null | undefined, key: string): boolean {
    if (!input || input.restaurant_enabled !== true) return false;
    return input[key as keyof RestaurantAutomationConfig] === true;
}

export function normalizeRestaurantSetting(key: string, value: unknown): boolean | number | undefined {
    if (RESTAURANT_SWITCH_KEYS.includes(key))
        return value === true;
    if (key === 'restaurant_check_seconds') {
        const n = Math.trunc(Number(value));
        if (!Number.isFinite(n)) return RESTAURANT_AUTOMATION_DEFAULTS.restaurant_check_seconds;
        return Math.max(5, Math.min(7200, n));
    }
    return undefined;
}
