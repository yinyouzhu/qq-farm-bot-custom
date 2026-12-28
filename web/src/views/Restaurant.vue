<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'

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
  staffs?: Array<{ staffId: number, job: number, endAt: number, cfgId: number, employmentId: number }>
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
}

const accountStore = useAccountStore()
const { currentAccountId } = storeToRefs(accountStore)

const loading = ref(false)
const actionBusy = ref<string | null>(null)
const errorMsg = ref('')
const actionNotice = ref('')
const snapshot = ref<RestaurantSnapshot | null>(null)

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
})

onMounted(() => {
  if (currentAccountId.value)
    void fetchSnapshot()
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

      <div class="flex flex-wrap gap-2 border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4">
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
      </div>

      <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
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
          </div>
        </div>
      </div>

      <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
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

      <div v-if="snapshot.hostLearners?.length" class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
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

      <div class="border border-[var(--surface-border)] rounded-xl bg-[var(--surface-1)] p-4 space-y-3">
        <h3 class="text-sm text-gray-900 font-semibold dark:text-gray-100">
          进行中订单（{{ snapshot.openOrders?.length || 0 }}）
        </h3>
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
