<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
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
}

const accountStore = useAccountStore()
const statusStore = useStatusStore()
const { currentAccountId } = storeToRefs(accountStore)
const { logs: statusLogs } = storeToRefs(statusStore)

const logsLoading = ref(false)
const restaurantLogs = computed(() => {
  return (statusLogs.value || [])
    .map((log: any) => normalizeRuntimeLog(log))
    .filter((log: any) => log.module === 'restaurant' || String(log.event || '').startsWith('restaurant_'))
    .slice(-80)
})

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
const readyOrderCount = computed(() => (snapshot.value?.openOrders || []).filter(o => o.ready).length)
const trashCount = computed(() => (snapshot.value?.trashes || []).length)
const claimableWageCount = computed(() => (snapshot.value?.employeeState?.claimableWageIds || []).length)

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
    <div class="flex flex-wrap items-center justify-between gap-3 border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 shadow-[var(--shadow-1)]">
      <div>
        <h2 class="text-base text-gray-900 font-semibold dark:text-gray-100">
          {{ snapshot?.profile?.name || '我的餐厅' }}
        </h2>
        <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
          <template v-if="snapshot?.unlocked && snapshot.profile">
            Lv.{{ snapshot.profile.level }} · 经验 {{ snapshot.profile.exp }} · 菜槽 {{ unlockedSlots.length }} 个 · 进行中订单 {{ snapshot.openOrders?.length || 0 }} 单
          </template>
          <template v-else>
            查看餐厅菜槽、订单、打工与垃圾状态，并支持一键执行日常操作。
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

    <div v-if="!currentAccountId" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-8 text-center text-sm text-gray-500 dark:text-gray-400">
      请先在右上角选择或登录一个账号。
    </div>

    <div v-else-if="loading && !snapshot" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-8 text-center text-sm text-gray-500 dark:text-gray-400">
      正在加载餐厅数据...
    </div>

    <div v-else-if="errorMsg && !snapshot" class="border border-red-200 rounded-xl bg-red-50 p-6 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300">
      {{ errorMsg }}
    </div>

    <div v-else-if="snapshot && (!snapshot.unlocked || snapshot.empty)" class="border border-amber-200 rounded-xl bg-amber-50 p-6 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300">
      {{ snapshot.reason || '当前账号暂未解锁或未创建餐厅。' }}
    </div>

    <template v-else-if="snapshot">
      <div v-if="errorMsg" class="border border-red-200 rounded-xl bg-red-50 px-4 py-3 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300">
        {{ errorMsg }}
      </div>
      <div v-if="actionNotice" class="border border-emerald-200 rounded-xl bg-emerald-50 px-4 py-3 text-xs text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-900/20 dark:text-emerald-300">
        {{ actionNotice }}
      </div>

      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-3">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            可结算订单
          </div>
          <div class="mt-1 text-lg text-gray-900 font-semibold dark:text-gray-100">
            {{ readyOrderCount }} / {{ snapshot.openOrders?.length || 0 }}
          </div>
        </div>
        <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-3">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            待清理垃圾
          </div>
          <div class="mt-1 text-lg text-gray-900 font-semibold dark:text-gray-100">
            {{ trashCount }}
          </div>
        </div>
        <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-3">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            待领工资
          </div>
          <div class="mt-1 text-lg text-gray-900 font-semibold dark:text-gray-100">
            {{ claimableWageCount }}
          </div>
        </div>
        <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-3">
          <div class="text-xs text-gray-500 dark:text-gray-400">
            每日分享
          </div>
          <div class="mt-1 text-lg font-semibold" :class="snapshot.dailyShare?.claimed ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'">
            {{ snapshot.dailyShare?.claimed ? '已领取' : '待领取' }}
          </div>
        </div>
      </div>

      <div v-if="props.section === 'all' || props.section === 'overview' || props.section === 'tasks'" class="flex flex-wrap gap-2 border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4">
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
          :disabled="!!actionBusy || (snapshot.studyDispatches?.length || 0) > 0"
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

      <div v-if="props.section === 'all' || props.section === 'overview'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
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
            <div class="flex items-center justify-between text-xs">
              <span class="font-medium text-gray-800 dark:text-gray-200">
                {{ slot.kind === 'main' ? '主菜槽' : '副菜槽' }} #{{ slot.slotId }}
              </span>
              <span class="text-gray-500 dark:text-gray-400">
                {{ slot.dishId > 0 ? `菜品 ${slot.dishId}` : '空槽' }}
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

      <div v-if="props.section === 'all' || props.section === 'decor' || props.section === 'staff'" class="grid gap-4 lg:grid-cols-2">
        <div v-if="props.section === 'all' || props.section === 'decor'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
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

        <div v-if="props.section === 'all' || props.section === 'staff'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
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

      <div v-if="props.section === 'all' || props.section === 'staff'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
        <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
          偷师派遣（{{ snapshot.studyDispatches?.length || 0 }}）
        </h3>
        <div v-if="!snapshot.studyDispatches?.length" class="text-xs text-gray-500 dark:text-gray-400">
          当前没有进行中的偷师派遣。
        </div>
        <div v-else class="grid gap-2 sm:grid-cols-2">
          <div
            v-for="item in snapshot.studyDispatches"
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
      </div>

      <div v-if="(props.section === 'all' || props.section === 'staff') && snapshot.hostLearners?.length" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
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

      <div v-if="props.section === 'all' || props.section === 'overview'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            进行中订单（{{ snapshot.openOrders?.length || 0 }}）
          </h3>
          <div class="flex items-center gap-2 text-xs">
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

      <div v-if="props.section === 'all'" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
            餐厅日志（{{ restaurantLogs.length }} 条）
          </h3>
          <BaseButton size="sm" variant="secondary" :loading="logsLoading" :disabled="logsLoading" @click="refreshLogs">
            刷新日志
          </BaseButton>
        </div>
        <div class="max-h-72 overflow-y-auto border border-gray-200 rounded-lg p-2 space-y-1 text-xs dark:border-gray-700">
          <div v-if="!restaurantLogs.length" class="py-6 text-center text-gray-400">
            暂无餐厅日志，开启餐厅自动化或执行操作后会在此记录。
          </div>
          <div
            v-for="entry in restaurantLogs"
            :key="entry.id"
            class="flex items-start gap-2 rounded px-2 py-1 hover:bg-gray-50 dark:hover:bg-gray-800/50"
          >
            <span class="shrink-0 text-gray-400 font-mono">{{ formatDateTime(entry.ts || 0) }}</span>
            <span
              class="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium"
              :class="entry.meta?.result === 'error' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'"
            >
              {{ entry.meta?.result === 'error' ? '失败' : '完成' }}
            </span>
            <span class="break-words text-gray-700 dark:text-gray-300">{{ entry.msg }}</span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
