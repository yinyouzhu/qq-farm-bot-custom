<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import RestaurantScene from '@/components/RestaurantScene.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'
import { useStatusStore } from '@/stores/status'
import { normalizeRuntimeLog } from '@/utils/runtime-log'

const props = withDefaults(defineProps<{
  section?: 'all' | 'overview' | 'staff' | 'decor' | 'tasks'
}>(), {
  section: 'all',
})

interface DishSlotItem {
  slotId: number
  kind: 'main' | 'side'
  unlocked: boolean
  slotType: number
  dishId: number
  dishName?: string
  remaining: number
  capacity: number
}

interface OrderItem {
  orderId: number
  placeId: number
  mainDishId: number
  sideDishId: number
  createdAtMs: number
  checkoutAtMs: number
  ready: boolean
}

interface RestaurantSnapshot {
  unlocked: boolean
  empty?: boolean
  reason?: string
  profile?: {
    name: string
    level: number
    exp: number
    characterId: number
  }
  status?: number
  slots?: DishSlotItem[]
  openOrders?: OrderItem[]
  trashes?: Array<{ trashId: number, placerGid: number }>
  staffs?: Array<{ staffId: number, job: number, endAt: number, canChangeJob?: boolean, cfgId: number, employmentId: number }>
  employeeState?: {
    hireState: number
    active: Array<{ employmentId: number, expectWage: number, endAt: number, status: number }>
    claimableWageIds: number[]
  }
  offlineSettlement?: {
    offlineSeconds: number
    mainSoldCount: number
    sideSoldCount: number
    coin: number
    exp: number
  } | null
  dailyShare?: {
    shareId: number
    claimed: boolean
    shared: boolean
  }
  growthFund?: {
    activityId: string
    title: string
    unlocked: boolean
    totalTiers: number
    claimedCount: number
    claimableCount: number
  } | null
  studyDispatches?: Array<{
    dispatchId: number
    state: number
    hostGid: number
    dishId: number
    startAt: number
    learnedSec: number
    planStudySec: number
    expectedProficiency: number
    gainedProficiency: number
    recallReadyAt: number
    endReason: number
    tuitionCount?: number
    completed: boolean
    canRecall: boolean
  }>
  hostLearners?: Array<{
    learnerGid: number
    dispatchId: number
    dishId: number
    startAt: number
    endAt: number
  }>
  socialItems?: Array<{
    instanceId: number
    itemId: number
    placerGid: number
  }>
  employerState?: {
    maxStaffs: number
    staffCount: number
  } | null
  staffCandidates?: Array<{
    cfgId: number
    state: number
    workingJob: number
    endAt: number
    hireCosts: Array<{ tierId: number, wage: number, hireSec: number }>
  }>
  trustChecks?: Array<{
    employmentId: number
    checkId: number
    nextAction: number
    deadlineAt: number
  }>
  pendingRewards?: Array<{ id: number, count: number }>
  layout?: {
    layoutId: number
    name: string
    active: boolean
  } | null
  expansion?: {
    x: number
    y: number
    count: number
  } | null
  decorLevels?: Array<{ level: number, requiredScore: number }>
  recipeOverview?: {
    cuisineId: number
    recipes: Array<{ dishId: number, recipeState: number, proficiency: number, canReveal: boolean, endAtMs: number }>
  } | null
}

const accountStore = useAccountStore()
const statusStore = useStatusStore()
const { currentAccountId } = storeToRefs(accountStore)
const { logs: statusLogs } = storeToRefs(statusStore)

const logsLoading = ref(false)
const logCategory = ref<'all' | 'reward' | 'order' | 'study' | 'friend' | 'error'>('all')
const logKeyword = ref('')
const logFilterOptions = [
  { id: 'all', label: '全部' },
  { id: 'reward', label: '奖励领取' },
  { id: 'order', label: '经营菜品' },
  { id: 'study', label: '员工偷师' },
  { id: 'friend', label: '好友互动' },
  { id: 'error', label: '失败告警' },
] as const

const restaurantLogs = computed(() => {
  return (statusLogs.value || [])
    .map((log: any) => normalizeRuntimeLog(log))
    .filter((log: any) => log.module === 'restaurant' || String(log.event || '').startsWith('restaurant_'))
    .slice(-120)
})

const filteredRestaurantLogs = computed(() => {
  const kw = logKeyword.value.trim().toLowerCase()
  return restaurantLogs.value.filter((entry: any) => {
    const evt = String(entry.meta?.event || '')
    const msg = String(entry.msg || '')
    if (logCategory.value === 'error' && entry.meta?.result !== 'error')
      return false
    if (logCategory.value === 'reward' && !['restaurant_task', 'restaurant_growth_fund', 'restaurant_daily_share', 'restaurant_claim_wage', 'restaurant_claim_employment_reward'].includes(evt) && !msg.includes('领取'))
      return false
    if (logCategory.value === 'order' && !['restaurant_process_orders', 'restaurant_place_orders', 'restaurant_restock', 'restaurant_research', 'restaurant_reveal_recipe', 'restaurant_replace_dish', 'restaurant_trial_recipe'].includes(evt))
      return false
    if (logCategory.value === 'study' && !['restaurant_study_dispatch', 'restaurant_study_recall', 'restaurant_pay_tuition', 'restaurant_evict_learner', 'restaurant_hire_staff', 'restaurant_trust_check_decide', 'restaurant_trust_check_start'].includes(evt))
      return false
    if (logCategory.value === 'friend' && !evt.startsWith('restaurant_friend_') && evt !== 'restaurant_expose_learner')
      return false
    if (kw && !msg.toLowerCase().includes(kw) && !evt.toLowerCase().includes(kw))
      return false
    return true
  })
})

function logStatusMeta(entry: any) {
  const res = entry.meta?.result
  if (res === 'error')
    return { text: '失败', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300' }
  if (res === 'skip')
    return { text: '未派出', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' }
  return { text: '完成', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' }
}

function logCategoryMeta(entry: any) {
  const evt = String(entry.meta?.event || '')
  const msg = String(entry.msg || '')
  if (['restaurant_task', 'restaurant_growth_fund', 'restaurant_daily_share', 'restaurant_claim_wage', 'restaurant_claim_employment_reward'].includes(evt) || msg.includes('领取'))
    return { text: '奖励领取', cls: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300' }
  if (['restaurant_study_dispatch', 'restaurant_study_recall', 'restaurant_pay_tuition', 'restaurant_evict_learner', 'restaurant_hire_staff', 'restaurant_trust_check_decide', 'restaurant_trust_check_start'].includes(evt))
    return { text: '员工偷师', cls: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300' }
  if (evt.startsWith('restaurant_friend_') || evt === 'restaurant_expose_learner')
    return { text: '好友互动', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300' }
  if (['restaurant_process_orders', 'restaurant_place_orders', 'restaurant_restock', 'restaurant_research', 'restaurant_reveal_recipe', 'restaurant_replace_dish', 'restaurant_trial_recipe'].includes(evt))
    return { text: '经营菜品', cls: 'bg-teal-100 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300' }
  return { text: '系统', cls: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300' }
}

function splitLogDetail(msg: string) {
  const raw = String(msg || '')
  const idx = raw.indexOf('，原因：')
  if (idx !== -1) {
    return { main: raw.slice(0, idx), reason: raw.slice(idx + 4) }
  }
  const idx2 = raw.indexOf('（原因：')
  if (idx2 !== -1) {
    return { main: raw.slice(0, idx2), reason: raw.slice(idx2 + 4).replace(/）$/, '') }
  }
  return { main: raw, reason: '' }
}

async function refreshLogs() {
  if (!currentAccountId.value || logsLoading.value)
    return
  logsLoading.value = true
  try {
    await statusStore.fetchLogs(currentAccountId.value, { module: 'restaurant', limit: 80 })
  }
  finally {
    logsLoading.value = false
  }
}

const loading = ref(false)
const actionBusy = ref<string | null>(null)
const errorMsg = ref('')
const actionNotice = ref('')
const snapshot = ref<RestaurantSnapshot | null>(null)

const renameInput = ref('')
const characterIdInput = ref(1)
const cuisineIdInput = ref(1)
const dishIdInput = ref(0)
const layoutIdInput = ref(1)
const expandX = ref(1)
const expandY = ref(0)
const furnitureIdInput = ref(0)
const placeIdsInput = ref('1,2')

const unlockedSlots = computed(() => (snapshot.value?.slots || []).filter(s => s.unlocked))
const lowStockCount = computed(() => unlockedSlots.value.filter(s => s.dishId > 0 && s.remaining < s.capacity).length)
const readyOrderCount = computed(() => (snapshot.value?.openOrders || []).filter(o => o.ready).length)
const trashCount = computed(() => (snapshot.value?.trashes || []).length)
const socialItemCount = computed(() => (snapshot.value?.socialItems || []).length)
const claimableWageCount = computed(() => (snapshot.value?.employeeState?.claimableWageIds || []).length)
const activeStudyCount = computed(() => (snapshot.value?.studyDispatches || []).filter(d => d.endReason === 0 && !d.completed).length)
const completedStudyCount = computed(() => (snapshot.value?.studyDispatches || []).filter(d => d.endReason === 0 && d.completed).length)
const endedStudyCount = computed(() => (snapshot.value?.studyDispatches || []).filter(d => d.endReason > 0).length)

const pendingTodos = computed(() => {
  const s = snapshot.value
  if (!s) return []
  const list: Array<{ key: string, label: string, countText: string, action: string }> = []
  if (readyOrderCount.value > 0)
    list.push({ key: 'orders', label: '可结算订单', countText: `${readyOrderCount.value} 单`, action: 'processOrders' })
  if (lowStockCount.value > 0)
    list.push({ key: 'restock', label: '缺菜菜槽', countText: `${lowStockCount.value} 槽`, action: 'restock' })
  if (trashCount.value > 0)
    list.push({ key: 'trash', label: '待清理垃圾', countText: `${trashCount.value} 处`, action: 'cleanTrash' })
  if (socialItemCount.value > 0)
    list.push({ key: 'social', label: '捣乱道具', countText: `${socialItemCount.value} 个`, action: 'cleanSocialItems' })
  if (claimableWageCount.value > 0)
    list.push({ key: 'wage', label: '待领工资', countText: `${claimableWageCount.value} 条`, action: 'claimWage' })
  if (completedStudyCount.value > 0)
    list.push({ key: 'study', label: '已完成偷师', countText: `${completedStudyCount.value} 项`, action: 'recallStudy' })
  if (s.dailyShare && !s.dailyShare.claimed)
    list.push({ key: 'share', label: '每日分享奖励', countText: '待领取', action: 'dailyShare' })
  if (s.growthFund && s.growthFund.claimableCount > 0)
    list.push({ key: 'fund', label: '爆单计划奖励', countText: `${s.growthFund.claimableCount} 档`, action: 'claimGrowthFund' })
  return list
})

function formatDateTime(ms: number) {
  if (!ms)
    return '-'
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

async function fetchSnapshot() {
  if (!currentAccountId.value || loading.value)
    return
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await api.get('/api/restaurant')
    if (res.data?.ok) {
      snapshot.value = res.data.data
    }
    else {
      errorMsg.value = res.data?.error || '读取餐厅状态失败'
    }
  }
  catch (e: any) {
    errorMsg.value = e?.response?.data?.error || e?.message || '读取餐厅状态失败'
  }
  finally {
    loading.value = false
  }
}

async function runAction(action: string, payload: Record<string, any> = {}) {
  if (!currentAccountId.value || actionBusy.value)
    return
  actionBusy.value = action
  actionNotice.value = ''
  errorMsg.value = ''
  try {
    const res = await api.post(`/api/restaurant/${action}`, payload)
    if (res.data?.ok) {
      actionNotice.value = res.data?.data?.message || '操作已完成'
      await fetchSnapshot()
    }
    else {
      errorMsg.value = res.data?.error || '操作失败'
    }
  }
  catch (e: any) {
    errorMsg.value = e?.response?.data?.error || e?.message || '操作失败'
  }
  finally {
    actionBusy.value = null
  }
}

watch(currentAccountId, () => {
  snapshot.value = null
  actionNotice.value = ''
  void fetchSnapshot()
  if (props.section === 'all')
    void refreshLogs()
})

onMounted(() => {
  if (currentAccountId.value) {
    void fetchSnapshot()
    if (props.section === 'all')
      void refreshLogs()
  }
})
</script>

<template>
  <div class="space-y-4">
    <div v-if="props.section !== 'all'" class="flex flex-wrap items-center justify-between gap-3 border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 shadow-[var(--shadow-1)]">
      <div>
        <h2 class="text-base text-gray-900 font-semibold dark:text-gray-100">
          {{ snapshot?.profile?.name || '我的餐厅' }}
        </h2>
        <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
          <template v-if="snapshot?.unlocked && snapshot.profile">
            Lv.{{ snapshot.profile.level }} · 经验 {{ snapshot.profile.exp }} · 菜槽 {{ unlockedSlots.length }} 个 · 进行中订单 {{ snapshot.openOrders?.length || 0 }} 单
          </template>
          <template v-else>
            管理餐厅菜槽、员工、偷师、装修与日常操作。
          </template>
        </p>
      </div>
      <BaseButton
        variant="secondary"
        size="sm"
        :loading="loading"
        :disabled="!currentAccountId || loading"
        @click="fetchSnapshot"
      >
        刷新状态
      </BaseButton>
    </div>

    <div v-if="!currentAccountId" class="ui-card rounded-xl p-8 text-center text-sm text-gray-500 dark:text-gray-400">
      请先在右上角选择或登录一个账号。
    </div>

    <div v-else-if="loading && !snapshot" class="ui-card rounded-xl p-8 text-center text-sm text-gray-500 dark:text-gray-400">
      正在加载餐厅数据...
    </div>

    <div v-else-if="errorMsg && !snapshot" class="border border-red-200 rounded-xl bg-red-50 p-6 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300">
      {{ errorMsg }}
    </div>

    <div v-else-if="snapshot && (!snapshot.unlocked || snapshot.empty)" class="border border-amber-200 rounded-xl bg-amber-50 p-6 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300">
      {{ snapshot.reason || '当前账号暂未解锁或未创建餐厅。' }}
    </div>

    <template v-else-if="snapshot">
      <div v-if="props.section === 'all'" class="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="flex items-center gap-1 rounded bg-amber-50 px-2 py-1 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
            <div class="i-carbon-restaurant" />
            餐厅 Lv.{{ snapshot.profile?.level ?? 0 }}
          </span>
          <span class="flex items-center gap-1 rounded bg-gray-100 px-2 py-1 text-gray-600 dark:bg-gray-800 dark:text-gray-300">
            <div class="i-carbon-box" />
            菜槽 {{ unlockedSlots.length }} · 订单 {{ snapshot.openOrders?.length || 0 }}
          </span>
          <span v-if="loading" class="flex items-center gap-1 text-gray-400">
            <div class="i-carbon-renew animate-spin" />
            读取中
          </span>
        </div>
        <BaseButton variant="secondary" size="sm" :loading="loading" :disabled="loading" @click="fetchSnapshot(); refreshLogs()">
          <div class="i-carbon-renew mr-1" />
          刷新
        </BaseButton>
      </div>

      <div v-if="errorMsg" class="border border-red-200 rounded-xl bg-red-50 px-4 py-3 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300">
        {{ errorMsg }}
      </div>
      <div v-if="actionNotice" class="border border-emerald-200 rounded-xl bg-emerald-50 px-4 py-3 text-xs text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-900/20 dark:text-emerald-300">
        {{ actionNotice }}
      </div>

      <template v-if="props.section === 'all'">
        <div class="grid grid-cols-1 shrink-0 gap-4 lg:grid-cols-3 sm:grid-cols-2">
          <div class="ui-card metric-card min-h-[140px] flex flex-col justify-between rounded-lg p-4">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="truncate text-base font-bold">
                  {{ snapshot.profile?.name || '我的餐厅' }}
                </div>
                <div class="mt-1 flex items-center gap-1 text-xs text-gray-400">
                  <div class="h-1.5 w-1.5 rounded-full bg-green-500" />
                  餐厅 Lv.{{ snapshot.profile?.level ?? 0 }}
                </div>
              </div>
              <div class="shrink-0 rounded-lg bg-amber-100 px-2 py-0.5 text-xs text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                {{ snapshot.expansion ? `${snapshot.expansion.x}x${snapshot.expansion.y}` : '营业中' }}
              </div>
            </div>
            <div class="mt-4 flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>餐厅经验</span>
              <span class="font-medium text-gray-700 dark:text-gray-200">{{ snapshot.profile?.exp ?? 0 }}</span>
            </div>
          </div>

          <div class="ui-card metric-card min-h-[140px] flex flex-col justify-between rounded-lg p-4">
            <div class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>菜槽与订单</span>
              <span>已解锁 {{ unlockedSlots.length }} 槽</span>
            </div>
            <div class="my-2 flex items-baseline gap-3">
              <div>
                <span class="text-2xl font-bold text-gray-900 dark:text-gray-100">{{ readyOrderCount }}</span>
                <span class="ml-1 text-xs text-gray-400">/ {{ snapshot.openOrders?.length || 0 }} 可结算</span>
              </div>
            </div>
            <div class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>缺菜 {{ lowStockCount }} 槽</span>
              <span>垃圾 {{ trashCount }} · 道具 {{ socialItemCount }}</span>
            </div>
          </div>

          <div class="ui-card metric-card min-h-[140px] flex flex-col justify-between rounded-lg p-4">
            <div class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>员工与偷师</span>
              <span>员工 {{ snapshot.staffs?.length || 0 }}/{{ snapshot.employerState?.maxStaffs || 0 }}</span>
            </div>
            <div class="my-2 flex items-baseline gap-3">
              <div v-if="activeStudyCount > 0">
                <span class="text-2xl font-bold text-blue-600 dark:text-blue-400">{{ activeStudyCount }}</span>
                <span class="ml-1 text-xs text-gray-400">项正在偷师</span>
              </div>
              <div v-else-if="completedStudyCount > 0">
                <span class="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{{ completedStudyCount }}</span>
                <span class="ml-1 text-xs text-gray-400">项偷师待召回</span>
              </div>
              <div v-else>
                <span class="text-xl font-bold text-gray-900 dark:text-gray-100">空闲</span>
                <span class="ml-1.5 text-xs text-gray-400">历史记录 {{ endedStudyCount }} 条</span>
              </div>
            </div>
            <div class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>每日分享：{{ snapshot.dailyShare?.claimed ? '已领' : '待领' }}</span>
              <span>爆单计划：{{ snapshot.growthFund ? `${snapshot.growthFund.claimableCount} 档待领` : '未开启' }}</span>
            </div>
          </div>
        </div>

        <div class="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(280px,1fr)]">
          <div class="min-w-0">
            <div class="ui-card-elevated rounded-xl p-3 sm:p-4">
              <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 class="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-gray-100">
                  <div class="i-carbon-document text-gray-500" />
                  <span>餐厅日志</span>
                  <span class="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-500 font-normal dark:bg-gray-800 dark:text-gray-400">
                    {{ filteredRestaurantLogs.length }} / {{ restaurantLogs.length }} 条
                  </span>
                </h3>
                <div class="flex flex-wrap items-center gap-2">
                  <BaseInput
                    v-model="logKeyword"
                    placeholder="搜索日志或错误码..."
                    class="w-44 sm:w-56"
                  />
                  <BaseButton variant="secondary" size="sm" :loading="logsLoading" :disabled="logsLoading" @click="refreshLogs">
                    <div class="i-carbon-renew mr-1" />
                    刷新
                  </BaseButton>
                </div>
              </div>
              <div class="mb-3 inline-flex flex-wrap items-center gap-1 rounded-lg bg-gray-100 p-1 dark:bg-gray-800/80">
                <button
                  v-for="opt in logFilterOptions"
                  :key="opt.id"
                  type="button"
                  class="rounded-md px-2.5 py-1 text-xs transition"
                  :class="logCategory === opt.id ? 'bg-gray-900 text-white font-medium shadow-sm dark:bg-white dark:text-gray-900' : 'text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white'"
                  @click="logCategory = opt.id"
                >
                  {{ opt.label }}
                </button>
              </div>
              <div class="overflow-hidden border border-gray-200 rounded-xl bg-white dark:border-gray-800 dark:bg-gray-900/60">
                <div class="hidden border-b border-gray-200 bg-gray-50/80 px-4 py-2 text-xs text-gray-500 font-medium sm:grid sm:grid-cols-[118px_68px_82px_minmax(0,1fr)] sm:gap-3 dark:border-gray-800 dark:bg-gray-800/50 dark:text-gray-400">
                  <span>时间</span>
                  <span>状态</span>
                  <span>分类</span>
                  <span>日志详情</span>
                </div>
                <div class="max-h-[380px] min-h-[180px] divide-y divide-gray-100 overflow-y-auto dark:divide-gray-800/80">
                  <div v-if="!filteredRestaurantLogs.length" class="py-10 text-center">
                    <div class="i-carbon-document-blank mx-auto mb-3 text-3xl text-gray-300" />
                    <div class="text-sm text-gray-500 dark:text-gray-400">
                      {{ restaurantLogs.length ? '当前筛选条件下暂无匹配日志' : '暂无餐厅日志' }}
                    </div>
                    <div class="mt-1 text-xs text-gray-400">
                      {{ restaurantLogs.length ? '尝试切换分类或清空关键词筛选。' : '开启餐厅自动化或执行操作后，会在这里追加记录。' }}
                    </div>
                  </div>
                  <div
                    v-for="entry in filteredRestaurantLogs"
                    :key="entry.id"
                    class="grid grid-cols-1 gap-2 px-4 py-2.5 text-xs transition-colors sm:grid-cols-[118px_68px_82px_minmax(0,1fr)] sm:items-start sm:gap-3 hover:bg-gray-50/70 dark:hover:bg-gray-800/40"
                  >
                    <span class="select-none whitespace-nowrap pt-0.5 text-gray-400 font-mono">
                      {{ formatDateTime(entry.ts || 0) }}
                    </span>
                    <div>
                      <span
                        class="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium"
                        :class="logStatusMeta(entry).cls"
                      >
                        {{ logStatusMeta(entry).text }}
                      </span>
                    </div>
                    <div>
                      <span
                        class="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium"
                        :class="logCategoryMeta(entry).cls"
                      >
                        {{ logCategoryMeta(entry).text }}
                      </span>
                    </div>
                    <div class="min-w-0 space-y-1.5">
                      <div
                        class="break-words leading-5 font-medium"
                        :class="entry.meta?.result === 'error' ? 'text-rose-600 dark:text-rose-400' : 'text-gray-800 dark:text-gray-200'"
                      >
                        {{ splitLogDetail(entry.msg).main }}
                      </div>
                      <div
                        v-if="splitLogDetail(entry.msg).reason"
                        class="inline-flex max-w-full items-center gap-1.5 border border-gray-200 rounded-md bg-gray-50 px-2.5 py-1 text-[11px] text-gray-500 font-mono dark:border-gray-700 dark:bg-gray-800/70 dark:text-gray-400"
                      >
                        <div class="i-carbon-tag shrink-0 text-gray-400" />
                        <span class="break-all">{{ splitLogDetail(entry.msg).reason }}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="min-w-0 space-y-4">
            <div class="ui-card flex shrink-0 flex-col rounded-lg p-3.5">
              <h3 class="mb-3 flex items-center gap-2 text-base font-medium 2xl:text-lg">
                <div class="i-carbon-task-complete" />
                <span>待处理</span>
              </h3>
              <div v-if="!pendingTodos.length" class="ui-subtle-panel flex flex-col items-center justify-center gap-1 rounded-lg p-4 text-center">
                <div class="i-carbon-checkmark-filled text-2xl text-emerald-400" />
                <div class="text-xs text-gray-500 dark:text-gray-400">
                  暂无待处理事项
                </div>
              </div>
              <div v-else class="space-y-2">
                <div
                  v-for="todo in pendingTodos"
                  :key="todo.key"
                  class="flex items-center justify-between gap-2 border border-gray-200 rounded-lg px-2.5 py-2 text-xs dark:border-gray-700"
                >
                  <div>
                    <div class="font-medium text-gray-800 dark:text-gray-200">{{ todo.label }}</div>
                    <div class="text-gray-400">{{ todo.countText }}</div>
                  </div>
                  <BaseButton size="sm" variant="secondary" :loading="actionBusy === todo.action" :disabled="!!actionBusy" @click="runAction(todo.action)">
                    处理
                  </BaseButton>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>

      <div v-if="props.section === 'tasks'" class="flex flex-wrap gap-2 border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4">
        <BaseButton size="sm" :loading="actionBusy === 'restock'" :disabled="!!actionBusy" @click="runAction('restock')">
          一键补菜
        </BaseButton>
        <BaseButton size="sm" variant="secondary" :loading="actionBusy === 'processOrders'" :disabled="!!actionBusy" @click="runAction('processOrders')">
          结算到期订单
        </BaseButton>
        <BaseButton size="sm" variant="secondary" :loading="actionBusy === 'cleanTrash'" :disabled="!!actionBusy" @click="runAction('cleanTrash')">
          清理垃圾
        </BaseButton>
        <BaseButton size="sm" variant="secondary" :loading="actionBusy === 'claimWage'" :disabled="!!actionBusy" @click="runAction('claimWage')">
          领取工资
        </BaseButton>
        <BaseButton
          size="sm"
          variant="secondary"
          :loading="actionBusy === 'dailyShare'"
          :disabled="!!actionBusy || snapshot.dailyShare?.claimed === true"
          @click="runAction('dailyShare')"
        >
          {{ snapshot.dailyShare?.claimed ? '每日分享已领' : '领取每日分享' }}
        </BaseButton>
        <BaseButton
          size="sm"
          variant="secondary"
          :loading="actionBusy === 'dispatchStudy'"
          :disabled="!!actionBusy"
          @click="runAction('dispatchStudy')"
        >
          自动偷师一次
        </BaseButton>
        <BaseButton
          size="sm"
          variant="secondary"
          :loading="actionBusy === 'recallStudy'"
          :disabled="!!actionBusy || !snapshot.studyDispatches?.some(d => d.completed)"
          @click="runAction('recallStudy')"
        >
          召回已完成偷师
        </BaseButton>
        <BaseButton
          size="sm"
          variant="secondary"
          :loading="actionBusy === 'claimTasks'"
          :disabled="!!actionBusy"
          @click="runAction('claimTasks')"
        >
          领取餐厅任务
        </BaseButton>
        <BaseButton
          size="sm"
          variant="secondary"
          :loading="actionBusy === 'claimGrowthFund'"
          :disabled="!!actionBusy || !(snapshot.growthFund && snapshot.growthFund.claimableCount > 0)"
          @click="runAction('claimGrowthFund')"
        >
          {{ snapshot.growthFund ? `领爆单计划 (${snapshot.growthFund.claimableCount})` : '爆单计划' }}
        </BaseButton>
        <BaseButton
          size="sm"
          variant="secondary"
          :loading="actionBusy === 'cleanSocialItems'"
          :disabled="!!actionBusy || !(snapshot.socialItems?.length)"
          @click="runAction('cleanSocialItems')"
        >
          清理捣乱道具 ({{ snapshot.socialItems?.length || 0 }})
        </BaseButton>
        <BaseButton
          size="sm"
          variant="secondary"
          :loading="actionBusy === 'claimEmploymentReward'"
          :disabled="!!actionBusy"
          @click="runAction('claimEmploymentReward')"
        >
          领取雇佣奖励 ({{ snapshot.pendingRewards?.length || 0 }})
        </BaseButton>
      </div>

      <div v-if="props.section === 'overview'" class="space-y-4">
        <RestaurantScene
          :snapshot="snapshot"
          :action-busy="actionBusy"
          @action="runAction"
        />

        <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-3">
            <div class="text-xs text-gray-500 dark:text-gray-400">餐厅等级 / 经验</div>
            <div class="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              Lv.{{ snapshot.profile?.level ?? 0 }} · {{ snapshot.profile?.exp ?? 0 }}
            </div>
          </div>
          <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-3">
            <div class="text-xs text-gray-500 dark:text-gray-400">菜槽总库存</div>
            <div class="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              {{ unlockedSlots.reduce((sum, s) => sum + s.remaining, 0) }} / {{ unlockedSlots.reduce((sum, s) => sum + s.capacity, 0) }}
            </div>
          </div>
          <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-3">
            <div class="text-xs text-gray-500 dark:text-gray-400">待清理垃圾 / 道具</div>
            <div class="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              {{ trashCount }} 处 / {{ socialItemCount }} 个
            </div>
          </div>
          <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-3">
            <div class="text-xs text-gray-500 dark:text-gray-400">待领工资 / 奖励</div>
            <div class="mt-1 text-base font-semibold text-gray-900 dark:text-gray-100">
              {{ claimableWageCount }} 条 / {{ snapshot.pendingRewards?.length || 0 }} 项
            </div>
          </div>
        </div>
      </div>

      <div v-if="props.section === 'overview'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
        <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
          菜槽库存
        </h3>
        <div v-if="unlockedSlots.length === 0" class="text-xs text-gray-500 dark:text-gray-400">
          暂无已解锁菜槽。
        </div>
        <div v-else class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div
            v-for="slot in unlockedSlots"
            :key="`${slot.kind}-${slot.slotId}`"
            class="border border-gray-200 rounded-lg p-3 space-y-2 dark:border-gray-700"
          >
            <div class="flex items-center justify-between gap-2 text-xs">
              <span class="shrink-0 font-medium text-gray-800 dark:text-gray-200">
                {{ slot.kind === 'main' ? '主菜槽' : '副菜槽' }} #{{ slot.slotId }}
              </span>
              <span class="truncate text-gray-600 font-medium dark:text-gray-300">
                {{ slot.dishId > 0 ? `${slot.dishName || `菜品 #${slot.dishId}`} · ${slot.kind === 'main' ? '主菜' : '配菜'}` : '空槽' }}
              </span>
            </div>
            <div class="flex items-center justify-between text-xs text-gray-600 dark:text-gray-300">
              <span>库存</span>
              <span>{{ slot.remaining }} / {{ slot.capacity }}</span>
            </div>
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
              <div
                class="h-full rounded-full bg-blue-500 transition-all"
                :style="{ width: `${slot.capacity > 0 ? Math.min(100, Math.round((slot.remaining / slot.capacity) * 100)) : 0}%` }"
              />
            </div>
            <div class="flex justify-end gap-1.5 pt-1">
              <BaseButton
                size="sm"
                variant="secondary"
                :disabled="!!actionBusy || slot.remaining >= slot.capacity"
                @click="runAction('restockSlot', { slotId: slot.slotId, dishId: slot.dishId, count: Math.max(1, slot.capacity - slot.remaining) })"
              >
                补满
              </BaseButton>
            </div>
          </div>
        </div>
      </div>

      <div v-if="props.section === 'decor' || props.section === 'staff'" class="grid gap-4 lg:grid-cols-2">
        <div v-if="props.section === 'decor'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
          <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            餐厅设置与装修布局
          </h3>
          <div class="text-xs text-gray-500 dark:text-gray-400">
            当前布局：{{ snapshot.layout?.name || `布局 #${snapshot.layout?.layoutId || 0}` }} · 场地：{{ snapshot.expansion ? `${snapshot.expansion.x}x${snapshot.expansion.y}` : '-' }}
          </div>
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <input
              v-model="renameInput"
              type="text"
              placeholder="输入新餐厅名称"
              class="w-36 border border-gray-300 rounded px-2 py-1 dark:border-gray-700 dark:bg-gray-900"
            >
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy || !renameInput.trim()" @click="runAction('renameRestaurant', { name: renameInput.trim() })">
              改名
            </BaseButton>
            <input
              v-model.number="characterIdInput"
              type="number"
              min="1"
              class="w-20 border border-gray-300 rounded px-2 py-1 dark:border-gray-700 dark:bg-gray-900"
            >
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy" @click="runAction('setCharacter', { characterId: characterIdInput })">
              换形象
            </BaseButton>
            <input
              v-model.number="cuisineIdInput"
              type="number"
              min="1"
              class="w-20 border border-gray-300 rounded px-2 py-1 dark:border-gray-700 dark:bg-gray-900"
            >
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy" @click="runAction('selectCuisine', { cuisineId: cuisineIdInput })">
              选菜系
            </BaseButton>
          </div>
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <input
              v-model.number="layoutIdInput"
              type="number"
              min="1"
              placeholder="布局ID"
              class="w-20 border border-gray-300 rounded px-2 py-1 dark:border-gray-700 dark:bg-gray-900"
            >
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy" @click="runAction('switchLayout', { layoutId: layoutIdInput })">
              切换布局
            </BaseButton>
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy" @click="runAction('buyLayout', { layoutId: layoutIdInput })">
              购买布局
            </BaseButton>
            <input
              v-model.number="expandX"
              type="number"
              min="0"
              class="w-16 border border-gray-300 rounded px-2 py-1 dark:border-gray-700 dark:bg-gray-900"
            >
            <input
              v-model.number="expandY"
              type="number"
              min="0"
              class="w-16 border border-gray-300 rounded px-2 py-1 dark:border-gray-700 dark:bg-gray-900"
            >
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy" @click="runAction('expandLayout', { xCells: expandX, yCells: expandY })">
              扩建场地
            </BaseButton>
          </div>
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <input
              v-model.number="furnitureIdInput"
              type="number"
              min="1"
              placeholder="家具实例ID"
              class="w-28 border border-gray-300 rounded px-2 py-1 dark:border-gray-700 dark:bg-gray-900"
            >
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy || furnitureIdInput <= 0" @click="runAction('upgradeFurniture', { instanceId: furnitureIdInput })">
              升级家具
            </BaseButton>
          </div>
        </div>

        <div v-if="props.section === 'staff'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
          <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            菜谱研发与员工管理
          </h3>
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <input
              v-model.number="dishIdInput"
              type="number"
              min="1"
              placeholder="菜品 dishId"
              class="w-28 border border-gray-300 rounded px-2 py-1 dark:border-gray-700 dark:bg-gray-900"
            >
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy || dishIdInput <= 0" @click="runAction('researchRecipe', { dishId: dishIdInput })">
              研发
            </BaseButton>
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy || dishIdInput <= 0" @click="runAction('speedUpRecipe', { dishId: dishIdInput, count: 1 })">
              加速研发
            </BaseButton>
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy || dishIdInput <= 0" @click="runAction('revealRecipe', { dishId: dishIdInput })">
              揭晓
            </BaseButton>
            <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy || dishIdInput <= 0" @click="runAction('trialRecipe', { dishId: dishIdInput, ingredientIds: [] })">
              试做
            </BaseButton>
          </div>
          <div v-if="snapshot.recipeOverview?.recipes?.length" class="flex flex-wrap gap-1.5">
            <BaseButton
              v-for="r in snapshot.recipeOverview.recipes.filter(x => x.recipeState === 1 || x.recipeState === 4).slice(0, 6)"
              :key="r.dishId"
              size="sm"
              variant="secondary"
              :disabled="!!actionBusy"
              @click="runAction(r.recipeState === 4 ? 'revealRecipe' : 'researchRecipe', { dishId: r.dishId })"
            >
              {{ r.recipeState === 4 ? `揭晓 #${r.dishId}` : `研发 #${r.dishId}` }}
            </BaseButton>
          </div>
          <div class="text-xs text-gray-500 dark:text-gray-400">
            在职员工：{{ snapshot.staffs?.length || 0 }} / {{ snapshot.employerState?.maxStaffs || 0 }} · 候选员工：{{ snapshot.staffCandidates?.length || 0 }}
          </div>
          <div v-if="snapshot.staffs?.length" class="space-y-1.5">
            <div
              v-for="s in snapshot.staffs"
              :key="s.staffId"
              class="flex items-center justify-between gap-2 border border-gray-200 rounded px-2.5 py-1.5 text-xs dark:border-gray-700"
            >
              <span>
                员工 #{{ s.cfgId || s.staffId }} · 岗位 {{ s.job }}
                <span v-if="s.employmentId <= 0" class="ml-1 text-[11px] text-gray-400">(系统员工)</span>
              </span>
              <div class="flex gap-1.5">
                <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy || !s.canChangeJob || s.employmentId <= 0" @click="runAction('changeStaffJob', { employmentId: s.employmentId, job: s.job === 1 ? 2 : 1 })">
                  换岗
                </BaseButton>
                <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy || s.employmentId <= 0" :title="s.employmentId <= 0 ? '仅好友雇佣员工支持信任检查' : ''" @click="runAction('trustCheckStart', { employmentId: s.employmentId, option: 1 })">
                  信任检查
                </BaseButton>
                <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy || s.employmentId <= 0" @click="runAction('dismissStaff', { employmentId: s.employmentId })">
                  解雇
                </BaseButton>
              </div>
            </div>
          </div>
          <div v-if="snapshot.staffCandidates?.length" class="flex flex-wrap gap-1.5">
            <BaseButton
              v-for="cand in snapshot.staffCandidates.slice(0, 4)"
              :key="cand.cfgId"
              size="sm"
              variant="secondary"
              :disabled="!!actionBusy"
              @click="runAction('hireStaff', { cfgId: cand.cfgId, tierId: cand.hireCosts?.[0]?.tierId || 1, job: 1 })"
            >
              雇佣 #{{ cand.cfgId }}
            </BaseButton>
          </div>
        </div>
      </div>

      <div v-if="props.section === 'staff'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            进行中偷师（{{ activeStudyCount + completedStudyCount }}）
          </h3>
          <BaseButton size="sm" variant="secondary" :loading="actionBusy === 'dispatchStudy'" :disabled="!!actionBusy || (activeStudyCount + completedStudyCount) > 0" @click="runAction('dispatchStudy')">
            自动偷师一次
          </BaseButton>
        </div>
        <div v-if="(activeStudyCount + completedStudyCount) === 0" class="text-xs text-gray-500 dark:text-gray-400">
          当前没有进行中的偷师派遣。
        </div>
        <div v-else class="grid gap-2 sm:grid-cols-2">
          <div
            v-for="item in (snapshot.studyDispatches || []).filter(d => d.endReason === 0)"
            :key="item.dispatchId"
            class="flex items-center justify-between gap-2 border border-gray-200 rounded-lg px-3 py-2 text-xs dark:border-gray-700"
          >
            <div>
              <div class="font-medium text-gray-800 dark:text-gray-200">
                好友 {{ item.hostGid }} · 菜品 #{{ item.dishId }}
              </div>
              <div class="mt-0.5 text-gray-500 dark:text-gray-400">
                进度 {{ item.learnedSec }}s / {{ item.planStudySec }}s · 熟练度 {{ item.gainedProficiency }} / {{ item.expectedProficiency }}
              </div>
            </div>
            <div class="flex gap-1.5">
              <BaseButton
                v-if="(item.tuitionCount || 0) > 0"
                size="sm"
                variant="secondary"
                :disabled="!!actionBusy"
                @click="runAction('payStudyTuition', { dispatchId: item.dispatchId })"
              >
                交学费
              </BaseButton>
              <BaseButton
                size="sm"
                variant="secondary"
                :disabled="!!actionBusy || !item.canRecall"
                @click="runAction('recallStudy', { dispatchId: item.dispatchId })"
              >
                {{ item.completed ? '召回领奖' : '召回' }}
              </BaseButton>
            </div>
          </div>
        </div>
        <div v-if="endedStudyCount > 0" class="pt-2 border-t border-gray-100 dark:border-gray-800 space-y-2">
          <div class="text-xs font-medium text-gray-500 dark:text-gray-400">
            历史偷师记录（{{ endedStudyCount }} 条已结算）
          </div>
          <div class="grid gap-2 sm:grid-cols-2">
            <div
              v-for="item in (snapshot.studyDispatches || []).filter(d => d.endReason > 0)"
              :key="`ended-${item.dispatchId}`"
              class="flex items-center justify-between gap-2 border border-gray-100 rounded-lg bg-gray-50/60 px-3 py-2 text-xs text-gray-500 dark:border-gray-800 dark:bg-gray-900/40 dark:text-gray-400"
            >
              <div>
                <div class="font-medium text-gray-700 dark:text-gray-300">
                  好友 {{ item.hostGid }} · 菜品 #{{ item.dishId }}
                </div>
                <div class="mt-0.5">
                  已学 {{ item.learnedSec }}s · 获得熟练度 {{ item.gainedProficiency }} / {{ item.expectedProficiency }}
                </div>
              </div>
              <span class="shrink-0 rounded bg-gray-200/80 px-2 py-0.5 text-[11px] text-gray-600 dark:bg-gray-800 dark:text-gray-400">
                已结束
              </span>
            </div>
          </div>
        </div>
      </div>

      <div v-if="props.section === 'staff' && snapshot.hostLearners?.length" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
        <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
          自家餐厅偷师访客（{{ snapshot.hostLearners.length }}）
        </h3>
        <div class="grid gap-2 sm:grid-cols-2">
          <div
            v-for="learner in snapshot.hostLearners"
            :key="learner.dispatchId"
            class="flex items-center justify-between gap-2 border border-gray-200 rounded-lg px-3 py-2 text-xs dark:border-gray-700"
          >
            <div>
              <div class="font-medium text-gray-800 dark:text-gray-200">
                好友 {{ learner.learnerGid }} · 菜品 #{{ learner.dishId }}
              </div>
              <div class="mt-0.5 text-gray-500 dark:text-gray-400">
                结束时间：{{ formatDateTime(learner.endAt * 1000) }}
              </div>
            </div>
            <div class="flex gap-1.5">
              <BaseButton
                size="sm"
                variant="secondary"
                :disabled="!!actionBusy"
                @click="runAction('exposeLearner', { learnerGid: learner.learnerGid, dispatchId: learner.dispatchId })"
              >
                揭发
              </BaseButton>
              <BaseButton
                size="sm"
                variant="secondary"
                :disabled="!!actionBusy"
                @click="runAction('evictLearner', { learnerGid: learner.learnerGid, dispatchId: learner.dispatchId })"
              >
                驱赶
              </BaseButton>
            </div>
          </div>
        </div>
      </div>

      <div v-if="props.section === 'overview'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            进行中订单（{{ snapshot.openOrders?.length || 0 }}）
          </h3>
          <div class="flex items-center gap-2 text-xs">
            <span class="text-gray-500 dark:text-gray-400">指定桌位</span>
            <input
              v-model="placeIdsInput"
              type="text"
              placeholder="桌位ID 如 1,2"
              class="w-28 border border-gray-300 rounded px-2 py-1 dark:border-gray-700 dark:bg-gray-900"
            >
            <BaseButton
              size="sm"
              variant="secondary"
              :disabled="!!actionBusy"
              @click="runAction('placeOrders', { placeIds: placeIdsInput.split(',').map(v => Number(v.trim())).filter(n => n > 0) })"
            >
              接待下单
            </BaseButton>
          </div>
        </div>
        <div v-if="!snapshot.openOrders?.length" class="text-xs text-gray-500 dark:text-gray-400">
          当前没有进行中的订单。
        </div>
        <div v-else class="grid gap-2 sm:grid-cols-2">
          <div
            v-for="order in snapshot.openOrders"
            :key="order.orderId"
            class="flex items-center justify-between border border-gray-200 rounded-lg px-3 py-2 text-xs dark:border-gray-700"
          >
            <div>
              <div class="font-medium text-gray-800 dark:text-gray-200">
                订单 #{{ order.orderId }}（桌位 {{ order.placeId }}）
              </div>
              <div class="mt-0.5 text-gray-500 dark:text-gray-400">
                结算时间：{{ formatDateTime(order.checkoutAtMs) }}
              </div>
            </div>
            <span
              class="rounded px-2 py-0.5 font-medium"
              :class="order.ready ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400'"
            >
              {{ order.ready ? '可结算' : '进行中' }}
            </span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
