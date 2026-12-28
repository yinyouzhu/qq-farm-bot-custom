<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

interface ActivityRewardItem {
  id: number
  name: string
  count: number
}

interface RestaurantActivityItem {
  activityId: number
  type: number
  kind: string
  title: string
  desc: string
  startTimeMs: number
  endTimeMs: number
  status: 'upcoming' | 'active' | 'ended'
  claimableCount: number
  newbieOpen?: {
    participateEndAtMs: number
    privilegeExpireAtMs: number
    monthCardGranted: boolean
    signinDays: Array<{ day: number, state: number, rewards: ActivityRewardItem[] }>
  } | null
  growthFund?: {
    activityId: string
    title: string
    unlocked: boolean
    totalTiers: number
    claimedCount: number
    claimableTierCount: number
    claimableTaskCount: number
    claimableCount: number
    tiers: Array<{ id: number, state: number, claimed: boolean, claimable: boolean }>
  } | null
  tasks: Array<{
    activityId: number
    taskId: number
    desc: string
    progress: number
    target: number
    claimed: boolean
    claimable: boolean
    rewards: ActivityRewardItem[]
  }>
  taskTiers: Array<{
    activityId: number
    tierId: number
    threshold: number
    status: number
    claimable: boolean
    claimed: boolean
    rewards: ActivityRewardItem[]
  }>
  inviteFriendTiers: Array<{
    activityId: number
    tierId: number
    threshold: number
    status: number
    claimable: boolean
    claimed: boolean
    rewards: ActivityRewardItem[]
  }>
  globalCount?: {
    total: number
    tiers: Array<{
      activityId: number
      tierId: number
      needTotal: number
      status: number
      claimable: boolean
      claimed: boolean
      rewards: ActivityRewardItem[]
    }>
  } | null
  inviteGift?: {
    activityId: number
    claimableCount: number
    tiers: Array<{
      tierId: number
      requiredInvites: number
      progress: number
      status: number
      claimable: boolean
      claimed: boolean
      rewards: ActivityRewardItem[]
    }>
  } | null
  dailySignin?: {
    claimedToday: boolean
    canClaim: boolean
  } | null
}

const { currentAccountId, currentAccount } = storeToRefs(useAccountStore())
const toast = useToastStore()

const loading = ref(false)
const busyKey = ref<string | null>(null)
const errorMsg = ref('')
const activities = ref<RestaurantActivityItem[]>([])
const statusFilter = ref<'active' | 'upcoming' | 'ended'>('active')
const selectedActivityId = ref<number | null>(null)

const statusFilters = [
  { key: 'active' as const, label: '进行中' },
  { key: 'upcoming' as const, label: '未开始' },
  { key: 'ended' as const, label: '已结束' },
]

const filteredActivities = computed(() =>
  activities.value.filter(a => a.status === statusFilter.value),
)

const selectedActivity = computed(() =>
  activities.value.find(a => a.activityId === selectedActivityId.value) || null,
)

function formatDateTime(ms: number) {
  if (!ms) return '-'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms))
}

function formatRewards(rewards: ActivityRewardItem[]) {
  if (!rewards?.length) return '奖励'
  return rewards.map(r => `${r.name}×${r.count}`).join('、')
}

function cardDescription(a: RestaurantActivityItem) {
  if (a.newbieOpen) {
    const claimableDays = a.newbieOpen.signinDays.filter(d => d.state === 2).length
    return `餐厅七日签到与月卡特权 · ${claimableDays > 0 ? `${claimableDays} 天可领` : '已同步签到进度'}`
  }
  if (a.growthFund) {
    return `成长基金与冲榜任务 · 已领 ${a.growthFund.claimedCount}/${a.growthFund.totalTiers} 档`
  }
  if (a.inviteGift || a.inviteFriendTiers.length > 0) {
    return '好友相聚/邀友进度与档位奖励'
  }
  if (a.tasks.length > 0) {
    const done = a.tasks.filter(t => t.claimed).length
    return `活动任务 ${done}/${a.tasks.length} 已领取`
  }
  return a.desc || '查看餐厅活动详情与领奖'
}

async function loadActivities() {
  if (!currentAccountId.value || !currentAccount.value?.running) {
    activities.value = []
    return
  }
  if (loading.value) return
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await api.post('/api/restaurant/getActivities', {})
    if (res.data?.ok && res.data?.data) {
      activities.value = Array.isArray(res.data.data.activities) ? res.data.data.activities : []
      if (selectedActivityId.value && !activities.value.some(a => a.activityId === selectedActivityId.value)) {
        selectedActivityId.value = null
      }
    }
    else {
      errorMsg.value = res.data?.error || '读取餐厅活动失败'
    }
  }
  catch (e: any) {
    errorMsg.value = e?.response?.data?.error || e?.message || '读取餐厅活动失败'
  }
  finally {
    loading.value = false
  }
}

async function runActivityOp(key: string, payload: Record<string, any>) {
  if (busyKey.value) return
  busyKey.value = key
  try {
    const res = await api.post('/api/restaurant/operateActivity', payload)
    if (res.data?.ok) {
      toast.success(res.data?.data?.message || '操作成功')
      await loadActivities()
    }
    else {
      toast.error(res.data?.error || '操作失败')
    }
  }
  catch (e: any) {
    toast.error(e?.response?.data?.error || e?.message || '操作失败')
  }
  finally {
    busyKey.value = null
  }
}

let pollTimer: ReturnType<typeof window.setInterval> | null = null
function handleVisibilityChange() {
  if (document.visibilityState === 'visible')
    loadActivities()
}

watch(currentAccountId, () => {
  selectedActivityId.value = null
  activities.value = []
  loadActivities()
})

onMounted(() => {
  loadActivities()
  pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible')
      loadActivities()
  }, 30_000)
  document.addEventListener('visibilitychange', handleVisibilityChange)
})

onUnmounted(() => {
  if (pollTimer)
    window.clearInterval(pollTimer)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})
</script>

<template>
  <section class="space-y-4">
    <!-- 顶部栏 -->
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white p-4 shadow-sm dark:bg-gray-800">
      <div class="flex items-center gap-2.5">
        <div class="i-carbon-gift text-xl text-amber-500" />
        <div>
          <h2 class="text-lg font-bold text-gray-900 dark:text-gray-100">
            餐厅活动
          </h2>
          <div class="text-xs text-gray-400">
            仅展示餐厅专属活动（{{ activities.length }} 个）
          </div>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <div v-if="!selectedActivity" class="segmented" role="group" aria-label="餐厅活动状态筛选">
          <button
            v-for="filter in statusFilters"
            :key="filter.key"
            class="segmented-item"
            :class="{ 'is-active': statusFilter === filter.key }"
            @click="statusFilter = filter.key"
          >
            {{ filter.label }}
          </button>
        </div>
        <BaseButton v-if="selectedActivity" variant="secondary" size="sm" @click="selectedActivityId = null">
          返回列表
        </BaseButton>
        <BaseButton variant="secondary" size="sm" :loading="loading" :disabled="!currentAccountId || !currentAccount?.running" @click="loadActivities">
          刷新
        </BaseButton>
      </div>
    </div>

    <div v-if="!currentAccountId" class="rounded-xl bg-white p-8 text-center text-sm text-gray-400 shadow-sm dark:bg-gray-800">
      请先选择账号，再查看餐厅活动。
    </div>

    <div v-else-if="!currentAccount?.running" class="rounded-xl bg-white p-8 text-center text-sm text-gray-400 shadow-sm dark:bg-gray-800">
      账号未运行，请先启动账号后再查看餐厅活动。
    </div>

    <div v-else-if="loading && activities.length === 0" class="flex justify-center py-12">
      <div class="i-svg-spinners-90-ring-with-bg text-3xl text-amber-500" />
    </div>

    <div v-else-if="errorMsg" class="rounded-xl bg-red-50 p-6 text-center text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
      {{ errorMsg }}
    </div>

    <!-- 活动卡片列表 -->
    <template v-else-if="!selectedActivity">
      <div v-if="filteredActivities.length === 0" class="rounded-xl border border-dashed border-gray-200 p-8 text-center text-sm text-gray-400 dark:border-gray-700">
        当前筛选条件下暂无餐厅活动
      </div>

      <div v-else class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <button
          v-for="card in filteredActivities"
          :key="card.activityId"
          type="button"
          class="group relative min-h-48 overflow-hidden rounded-xl border border-amber-200/70 bg-gradient-to-br from-amber-700 via-orange-800 to-stone-900 p-5 text-left text-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg dark:border-amber-900/40"
          :class="card.status === 'ended' ? 'cursor-not-allowed opacity-70 grayscale' : ''"
          :disabled="card.status === 'ended'"
          @click="selectedActivityId = card.activityId"
        >
          <div class="flex h-full flex-col justify-between gap-4">
            <div class="flex items-start justify-between gap-2">
              <span
                class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
                :class="card.status === 'active' ? 'bg-amber-100/95 text-amber-950' : 'bg-gray-100/85 text-gray-700'"
              >
                <span class="i-carbon-restaurant" />
                {{ card.status === 'active' ? '进行中' : card.status === 'upcoming' ? '未开始' : '已结束' }}
              </span>
              <span
                v-if="card.claimableCount > 0"
                class="rounded-full bg-emerald-500 px-2.5 py-0.5 text-xs font-bold text-white"
              >
                可领 {{ card.claimableCount }}
              </span>
              <span v-else class="i-carbon-arrow-up-right text-lg text-white/80 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </div>

            <div>
              <h3 class="text-xl font-bold">
                {{ card.title }}
              </h3>
              <p class="mt-1 text-xs text-amber-100/80">
                {{ formatDateTime(card.startTimeMs) }} — {{ formatDateTime(card.endTimeMs) }}
              </p>
              <p class="mt-3 text-xs text-white/80">
                {{ cardDescription(card) }}
              </p>
            </div>
          </div>
        </button>
      </div>
    </template>

    <!-- 活动详情视图 -->
    <div v-else class="space-y-4">
      <div class="rounded-xl bg-white p-5 shadow-sm dark:bg-gray-800">
        <div class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-4 dark:border-gray-700">
          <div>
            <div class="flex items-center gap-2">
              <h3 class="text-lg font-bold text-gray-900 dark:text-gray-100">
                {{ selectedActivity.title }}
              </h3>
              <span class="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                活动 #{{ selectedActivity.activityId }}
              </span>
            </div>
            <div class="mt-1 text-xs text-gray-400">
              {{ formatDateTime(selectedActivity.startTimeMs) }} — {{ formatDateTime(selectedActivity.endTimeMs) }}
            </div>
          </div>

          <div class="flex flex-wrap gap-2">
            <BaseButton
              v-if="selectedActivity.dailySignin?.canClaim"
              size="sm"
              variant="primary"
              :loading="busyKey === 'dailySignin'"
              :disabled="!!busyKey"
              @click="runActivityOp('dailySignin', { op: 'claimDailySignin', activityId: selectedActivity.activityId })"
            >
              领取今日签到
            </BaseButton>
            <BaseButton
              v-if="selectedActivity.growthFund"
              size="sm"
              variant="primary"
              :loading="busyKey === 'growthFund'"
              :disabled="!!busyKey || selectedActivity.growthFund.claimableCount <= 0"
              @click="runActivityOp('growthFund', { op: 'claimGrowthFund', activityId: selectedActivity.activityId })"
            >
              一键领取爆单计划 ({{ selectedActivity.growthFund.claimableCount }})
            </BaseButton>
            <BaseButton
              v-if="selectedActivity.inviteGift"
              size="sm"
              variant="primary"
              :loading="busyKey === 'inviteGiftAll'"
              :disabled="!!busyKey"
              @click="runActivityOp('inviteGiftAll', { op: 'claimInviteGiftAll', activityId: selectedActivity.inviteGift.activityId })"
            >
              一键领取档位奖励
            </BaseButton>
            <BaseButton
              v-if="selectedActivity.type === 312 || selectedActivity.title.includes('新手红包')"
              size="sm"
              variant="secondary"
              :loading="busyKey === 'inviteGiftSelf'"
              :disabled="!!busyKey"
              @click="runActivityOp('inviteGiftSelf', { op: 'claimInviteGiftSelf', activityId: selectedActivity.activityId })"
            >
              领取新手红包
            </BaseButton>
          </div>
        </div>

        <!-- 1. 开业大吉：七日签到 + 月卡特权 -->
        <div v-if="selectedActivity.newbieOpen" class="mt-4 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50/70 p-3 text-xs dark:bg-amber-950/20">
            <div>
              <span class="font-medium text-amber-900 dark:text-amber-200">开业月卡特权：</span>
              <span class="text-gray-600 dark:text-gray-300">
                {{ selectedActivity.newbieOpen.monthCardGranted ? '已激活 / 已领取' : '待领取' }}
              </span>
            </div>
            <BaseButton
              size="sm"
              variant="primary"
              :disabled="!!busyKey || selectedActivity.newbieOpen.monthCardGranted"
              :loading="busyKey === 'monthCard'"
              @click="runActivityOp('monthCard', { op: 'newbieOpenMonthCard', activityId: selectedActivity.activityId })"
            >
              {{ selectedActivity.newbieOpen.monthCardGranted ? '已领取月卡特权' : '领取月卡特权' }}
            </BaseButton>
          </div>

          <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <div
              v-for="d in selectedActivity.newbieOpen.signinDays"
              :key="d.day"
              class="flex flex-col justify-between rounded-lg border p-3 text-xs"
              :class="d.state === 2
                ? 'border-emerald-300 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-950/20'
                : 'border-gray-200 bg-gray-50/60 dark:border-gray-700 dark:bg-gray-900/40'"
            >
              <div>
                <div class="flex items-center justify-between font-semibold">
                  <span>第 {{ d.day }} 天</span>
                  <span
                    class="rounded-full px-2 py-0.5 text-[10px]"
                    :class="d.state === 3 ? 'bg-gray-200 text-gray-600' : d.state === 2 ? 'bg-emerald-500 text-white' : 'bg-amber-100 text-amber-800'"
                  >
                    {{ d.state === 3 ? '已领取' : d.state === 2 ? '可领取' : '未解锁' }}
                  </span>
                </div>
                <div class="mt-2 text-gray-600 dark:text-gray-300">
                  {{ formatRewards(d.rewards) }}
                </div>
              </div>
              <BaseButton
                v-if="d.state === 2"
                class="mt-3"
                size="sm"
                variant="primary"
                :loading="busyKey === `signin-${d.day}`"
                :disabled="!!busyKey"
                @click="runActivityOp(`signin-${d.day}`, { op: 'newbieOpenSignin', activityId: selectedActivity.activityId })"
              >
                领取签到奖励
              </BaseButton>
            </div>
          </div>
        </div>

        <!-- 2. 爆单计划：档位状态 -->
        <div v-if="selectedActivity.growthFund" class="mt-4 space-y-3">
          <div class="flex flex-wrap items-center gap-3 text-xs text-gray-600 dark:text-gray-300">
            <span>进阶档：{{ selectedActivity.growthFund.unlocked ? '已解锁' : '未解锁（免费档可领）' }}</span>
            <span>·</span>
            <span>已领档位：{{ selectedActivity.growthFund.claimedCount }} / {{ selectedActivity.growthFund.totalTiers }}</span>
            <span>·</span>
            <span>当前可领：{{ selectedActivity.growthFund.claimableCount }} 项</span>
          </div>
          <div class="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6">
            <div
              v-for="tier in selectedActivity.growthFund.tiers"
              :key="tier.id"
              class="rounded-lg border px-3 py-2 text-center text-xs"
              :class="tier.claimable
                ? 'border-emerald-300 bg-emerald-50/70 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300'
                : tier.claimed
                  ? 'border-gray-200 bg-gray-100/70 text-gray-500 dark:border-gray-700 dark:bg-gray-900/50'
                  : 'border-gray-200 bg-white text-gray-400 dark:border-gray-700 dark:bg-gray-800'"
            >
              <div class="font-semibold">第 {{ tier.id }} 档</div>
              <div class="mt-0.5 text-[11px]">
                {{ tier.claimed ? '已领取' : tier.claimable ? '可领取' : '未解锁' }}
              </div>
            </div>
          </div>
        </div>

        <!-- 3. 邀友 / 餐厅相聚档位 -->
        <div v-if="selectedActivity.inviteGift?.tiers?.length" class="mt-4 space-y-2">
          <h4 class="text-sm font-semibold text-gray-800 dark:text-gray-200">
            相聚档位奖励
          </h4>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <div
              v-for="tier in selectedActivity.inviteGift.tiers"
              :key="tier.tierId"
              class="flex items-center justify-between gap-2 rounded-lg border border-gray-200 p-3 text-xs dark:border-gray-700"
            >
              <div>
                <div class="font-semibold">档位 #{{ tier.tierId }}（要求 {{ tier.requiredInvites }} · 进度 {{ tier.progress }}）</div>
                <div class="mt-0.5 text-gray-500">{{ formatRewards(tier.rewards) }}</div>
              </div>
              <span
                class="shrink-0 rounded-full px-2 py-0.5 text-[11px]"
                :class="tier.claimed ? 'bg-gray-100 text-gray-500' : tier.claimable ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-50 text-amber-700'"
              >
                {{ tier.claimed ? '已领取' : tier.claimable ? '可领取' : '未达成' }}
              </span>
            </div>
          </div>
        </div>

        <div v-if="selectedActivity.inviteFriendTiers.length > 0" class="mt-4 space-y-2">
          <h4 class="text-sm font-semibold text-gray-800 dark:text-gray-200">
            好友互动档位
          </h4>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div
              v-for="tier in selectedActivity.inviteFriendTiers"
              :key="`${tier.activityId}-${tier.tierId}`"
              class="flex items-center justify-between gap-2 rounded-lg border border-gray-200 p-3 text-xs dark:border-gray-700"
            >
              <div>
                <div class="font-semibold">档位 #{{ tier.tierId }}（目标 {{ tier.threshold }}）</div>
                <div class="mt-0.5 text-gray-500">{{ formatRewards(tier.rewards) }}</div>
              </div>
              <BaseButton
                v-if="tier.claimable"
                size="sm"
                variant="primary"
                :loading="busyKey === `if-${tier.tierId}`"
                :disabled="!!busyKey"
                @click="runActivityOp(`if-${tier.tierId}`, { op: 'claimInviteFriendTier', activityId: tier.activityId, tierId: tier.tierId })"
              >
                领取
              </BaseButton>
              <span v-else class="text-[11px] text-gray-400">{{ tier.claimed ? '已领取' : '未达成' }}</span>
            </div>
          </div>
        </div>

        <div v-if="selectedActivity.globalCount?.tiers?.length" class="mt-4 space-y-2">
          <h4 class="text-sm font-semibold text-gray-800 dark:text-gray-200">
            全服累计进度（当前 {{ selectedActivity.globalCount.total }}）
          </h4>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div
              v-for="tier in selectedActivity.globalCount.tiers"
              :key="`${tier.activityId}-${tier.tierId}`"
              class="flex items-center justify-between gap-2 rounded-lg border border-gray-200 p-3 text-xs dark:border-gray-700"
            >
              <div>
                <div class="font-semibold">档位 #{{ tier.tierId }}（需 {{ tier.needTotal }}）</div>
                <div class="mt-0.5 text-gray-500">{{ formatRewards(tier.rewards) }}</div>
              </div>
              <BaseButton
                v-if="tier.claimable"
                size="sm"
                variant="primary"
                :loading="busyKey === `gc-${tier.tierId}`"
                :disabled="!!busyKey"
                @click="runActivityOp(`gc-${tier.tierId}`, { op: 'claimGlobalCountTier', activityId: tier.activityId, tierId: tier.tierId })"
              >
                领取
              </BaseButton>
              <span v-else class="text-[11px] text-gray-400">{{ tier.claimed ? '已领取' : '未达成' }}</span>
            </div>
          </div>
        </div>

        <!-- 4. 活动任务列表 -->
        <div v-if="selectedActivity.tasks.length > 0" class="mt-4 space-y-2">
          <h4 class="text-sm font-semibold text-gray-800 dark:text-gray-200">
            活动任务
          </h4>
          <div class="space-y-2">
            <div
              v-for="t in selectedActivity.tasks"
              :key="`${t.activityId}-${t.taskId}`"
              class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 p-3 text-xs dark:border-gray-700"
            >
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-medium text-gray-800 dark:text-gray-100">{{ t.desc }}</span>
                  <span class="shrink-0 text-gray-500">
                    {{ t.target > 0 ? `${t.progress}/${t.target}` : `${t.progress}` }}
                  </span>
                </div>
                <div v-if="t.target > 0" class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-700">
                  <div
                    class="h-full rounded-full bg-amber-500 transition-all"
                    :style="{ width: `${Math.min(100, Math.round((t.progress / t.target) * 100))}%` }"
                  />
                </div>
                <div class="mt-1 text-[11px] text-gray-500">
                  奖励：{{ formatRewards(t.rewards) }}
                </div>
              </div>
              <BaseButton
                v-if="t.claimable"
                size="sm"
                variant="primary"
                :loading="busyKey === `task-${t.taskId}`"
                :disabled="!!busyKey"
                @click="runActivityOp(`task-${t.taskId}`, { op: 'claimTask', activityId: t.activityId, taskId: t.taskId })"
              >
                领取
              </BaseButton>
              <span v-else class="shrink-0 text-[11px] text-gray-400">
                {{ t.claimed ? '已领取' : '进行中' }}
              </span>
            </div>
          </div>
        </div>

        <div v-if="selectedActivity.taskTiers.length > 0" class="mt-4 space-y-2">
          <h4 class="text-sm font-semibold text-gray-800 dark:text-gray-200">
            任务里程碑奖励
          </h4>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <div
              v-for="tier in selectedActivity.taskTiers"
              :key="`${tier.activityId}-${tier.tierId}`"
              class="flex items-center justify-between gap-2 rounded-lg border border-gray-200 p-3 text-xs dark:border-gray-700"
            >
              <div>
                <div class="font-semibold">阶段 #{{ tier.tierId }}（目标 {{ tier.threshold }}）</div>
                <div class="mt-0.5 text-gray-500">{{ formatRewards(tier.rewards) }}</div>
              </div>
              <BaseButton
                v-if="tier.claimable"
                size="sm"
                variant="primary"
                :loading="busyKey === `tt-${tier.tierId}`"
                :disabled="!!busyKey"
                @click="runActivityOp(`tt-${tier.tierId}`, { op: 'claimTaskTier', activityId: tier.activityId, tierId: tier.tierId })"
              >
                领取
              </BaseButton>
              <span v-else class="text-[11px] text-gray-400">{{ tier.claimed ? '已领取' : '未达成' }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
