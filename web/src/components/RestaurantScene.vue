<script setup lang="ts">
import { computed } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'

const props = defineProps<{
  snapshot: any
  actionBusy: string | null
}>()

const emit = defineEmits<{
  action: [name: string, payload?: Record<string, any>]
}>()

const unlockedSlots = computed(() => (props.snapshot?.slots || []).filter((s: any) => s.unlocked))
const ordersByPlace = computed(() => {
  const map = new Map<number, any>()
  for (const o of (props.snapshot?.openOrders || [])) {
    map.set(Number(o.placeId), o)
  }
  return map
})

const tables = computed<any[]>(() => Array.isArray(props.snapshot?.layout?.tables) ? props.snapshot.layout.tables : [])

const seatIds = computed(() => {
  const maxFromOrders = Math.max(4, tables.value.length, ...Array.from(ordersByPlace.value.keys()))
  return Array.from({ length: maxFromOrders }, (_, i) => i + 1)
})

function tableForSeat(seatId: number) {
  return tables.value[seatId - 1] || null
}

const jobLabel = (job: number) => {
  if (job === 1) return '厨师'
  if (job === 2) return '服务员'
  if (job === 3) return '收银员'
  return `岗位 ${job}`
}

function formatRemain(ms: number) {
  if (!ms) return '-'
  const diffSec = Math.max(0, Math.floor((ms - Date.now()) / 1000))
  if (diffSec === 0) return '可结算'
  const m = Math.floor(diffSec / 60)
  const s = diffSec % 60
  return m > 0 ? `${m}分${s}秒` : `${s}秒`
}
</script>

<template>
  <div class="restaurant-stage relative overflow-hidden border border-amber-200/80 rounded-2xl bg-gradient-to-br from-amber-50 via-orange-50/70 to-amber-100/60 p-4 shadow-sm dark:border-amber-900/40 dark:from-gray-900 dark:via-amber-950/20 dark:to-gray-900">
    <!-- 顶部餐厅招牌与环境状态 -->
    <div class="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-amber-200/70 pb-3 dark:border-amber-900/40">
      <div class="flex items-center gap-2.5">
        <div class="h-10 w-10 flex items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
          <div class="i-carbon-restaurant text-xl" />
        </div>
        <div>
          <div class="flex items-center gap-2">
            <span class="text-base font-bold text-gray-900 dark:text-gray-100">
              {{ snapshot.profile?.name || '我的餐厅' }}
            </span>
            <span class="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
              Lv.{{ snapshot.profile?.level ?? 0 }}
            </span>
            <span v-if="snapshot.expansion" class="rounded-full bg-white/80 px-2 py-0.5 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">
              场地 {{ snapshot.expansion.x }}×{{ snapshot.expansion.y }}
            </span>
          </div>
          <div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            经验 {{ snapshot.profile?.exp ?? 0 }} · 布局 #{{ snapshot.layout?.layoutId || 1 }}
            <template v-if="snapshot.offlineSettlement">
              · 上次离线收益：金币 +{{ snapshot.offlineSettlement.coin }} / 经验 +{{ snapshot.offlineSettlement.exp }}
            </template>
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 text-xs">
        <button
          v-if="(snapshot.trashes?.length || 0) > 0"
          type="button"
          class="flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-1 text-rose-700 font-medium transition hover:bg-rose-200 dark:bg-rose-900/40 dark:text-rose-300"
          :disabled="!!actionBusy"
          @click="emit('action', 'cleanTrash')"
        >
          <div class="i-carbon-trash-can" />
          地面垃圾 {{ snapshot.trashes.length }} 处（点击清理）
        </button>
        <button
          v-if="(snapshot.socialItems?.length || 0) > 0"
          type="button"
          class="flex items-center gap-1 rounded-full bg-purple-100 px-2.5 py-1 text-purple-700 font-medium transition hover:bg-purple-200 dark:bg-purple-900/40 dark:text-purple-300"
          :disabled="!!actionBusy"
          @click="emit('action', 'cleanSocialItems')"
        >
          <div class="i-carbon-warning" />
          捣乱道具 {{ snapshot.socialItems.length }} 个（点击清理）
        </button>
        <button
          v-if="(snapshot.hostLearners?.length || 0) > 0"
          type="button"
          class="flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-amber-800 font-medium transition hover:bg-amber-200 dark:bg-amber-900/40 dark:text-amber-300"
          :disabled="!!actionBusy"
          @click="emit('action', 'evictLearner')"
        >
          <div class="i-carbon-user-follow" />
          偷师访客 {{ snapshot.hostLearners.length }} 位（点击驱赶）
        </button>
      </div>
    </div>

    <!-- 餐厅主平面图：左侧出菜台 + 中央餐桌区 + 右侧员工与偷师 -->
    <div class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,280px)_minmax(0,1fr)_minmax(0,240px)]">
      <!-- 出菜台（菜槽） -->
      <div class="min-w-0 rounded-xl border border-amber-200/80 bg-white/80 p-3 dark:border-amber-900/40 dark:bg-gray-900/70">
        <div class="mb-2 flex items-center justify-between gap-2 text-xs font-semibold text-gray-700 dark:text-gray-200">
          <span class="flex items-center gap-1 whitespace-nowrap">
            <div class="i-carbon-oven text-amber-600" />
            出菜台（{{ unlockedSlots.length }} 槽）
          </span>
          <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy" @click="emit('action', 'restock')">
            全补满
          </BaseButton>
        </div>
        <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-1">
          <div
            v-for="slot in unlockedSlots"
            :key="`${slot.kind}-${slot.slotId}`"
            class="min-w-0 rounded-lg border p-2.5 text-xs transition"
            :class="slot.remaining === 0 ? 'border-rose-300 bg-rose-50/70 dark:border-rose-800 dark:bg-rose-950/20' : 'border-amber-100 bg-amber-50/40 dark:border-gray-700 dark:bg-gray-800/60'"
          >
            <div class="flex items-center justify-between gap-2 font-medium text-gray-800 dark:text-gray-200">
              <span class="shrink-0 whitespace-nowrap">{{ slot.kind === 'main' ? '主菜' : '副菜' }} #{{ slot.slotId }}</span>
              <span class="truncate text-[11px] text-gray-500">{{ slot.dishId > 0 ? (slot.dishName || `#${slot.dishId}`) : '空' }}</span>
            </div>
            <div class="mt-1 flex items-center justify-between text-[11px] text-gray-500">
              <span>{{ slot.remaining }}/{{ slot.capacity }}</span>
              <button
                v-if="slot.remaining < slot.capacity && slot.dishId > 0"
                type="button"
                class="text-amber-600 font-medium hover:underline dark:text-amber-400"
                :disabled="!!actionBusy"
                @click="emit('action', 'restockSlot', { slotId: slot.slotId, dishId: slot.dishId, count: Math.max(1, slot.capacity - slot.remaining) })"
              >
                补满
              </button>
            </div>
            <div class="mt-1 h-1 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
              <div
                class="h-full rounded-full transition-all"
                :class="slot.remaining === 0 ? 'bg-rose-500' : 'bg-emerald-500'"
                :style="{ width: `${slot.capacity > 0 ? Math.min(100, Math.round((slot.remaining / slot.capacity) * 100)) : 0}%` }"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- 用餐大厅（餐桌映射） -->
      <div class="min-w-0 rounded-xl border border-amber-200/80 bg-white/80 p-3 dark:border-amber-900/40 dark:bg-gray-900/70">
        <div class="mb-2 flex items-center justify-between text-xs font-semibold text-gray-700 dark:text-gray-200">
          <span class="flex items-center gap-1">
            <div class="i-carbon-cafe text-amber-600" />
            用餐大厅（共 {{ seatIds.length }} 桌 · 进行中 {{ snapshot.openOrders?.length || 0 }} 桌）
          </span>
          <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy" @click="emit('action', 'processOrders')">
            一键结算
          </BaseButton>
        </div>
        <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-2">
          <div
            v-for="seatId in seatIds"
            :key="seatId"
            class="relative flex flex-col justify-between rounded-xl border p-3 text-xs transition"
            :class="ordersByPlace.get(seatId)?.ready
              ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/20'
              : ordersByPlace.get(seatId)
                ? 'border-amber-200 bg-amber-50/50 dark:border-amber-800/50 dark:bg-amber-950/15'
                : 'border-dashed border-gray-300 bg-gray-50/50 dark:border-gray-700 dark:bg-gray-800/30'"
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <span class="font-semibold text-gray-800 dark:text-gray-200">桌位 {{ seatId }}</span>
                <span
                  v-if="tableForSeat(seatId)"
                  class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                >
                  Lv.{{ tableForSeat(seatId).level }}
                </span>
              </div>
              <span
                v-if="ordersByPlace.get(seatId)"
                class="rounded px-1.5 py-0.5 text-[11px] font-medium"
                :class="ordersByPlace.get(seatId).ready ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'"
              >
                {{ formatRemain(ordersByPlace.get(seatId).checkoutAtMs) }}
              </span>
              <span v-else class="text-[11px] text-gray-400">空座</span>
            </div>

            <div v-if="ordersByPlace.get(seatId)" class="mt-2 space-y-0.5 text-[11px] text-gray-600 dark:text-gray-300">
              <div>订单 #{{ ordersByPlace.get(seatId).orderId }}</div>
              <div class="truncate text-gray-500 dark:text-gray-400">
                主菜: {{ ordersByPlace.get(seatId).mainDishName || (ordersByPlace.get(seatId).mainDishId ? `#${ordersByPlace.get(seatId).mainDishId}` : '-') }} · 配菜: {{ ordersByPlace.get(seatId).sideDishName || (ordersByPlace.get(seatId).sideDishId ? `#${ordersByPlace.get(seatId).sideDishId}` : '-') }}
              </div>
            </div>
            <div v-else class="mt-2 flex items-center justify-between">
              <span class="text-[11px] text-gray-400">等待客人</span>
              <button
                type="button"
                class="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
                :disabled="!!actionBusy"
                @click="emit('action', 'placeOrders', { placeIds: [seatId] })"
              >
                接待
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 员工岗位与偷师状态 -->
      <div class="min-w-0 rounded-xl border border-amber-200/80 bg-white/80 p-3 dark:border-amber-900/40 dark:bg-gray-900/70">
        <div class="mb-2 flex items-center justify-between text-xs font-semibold text-gray-700 dark:text-gray-200">
          <span class="flex items-center gap-1">
            <div class="i-carbon-user-avatar text-amber-600" />
            在岗员工（{{ snapshot.staffs?.length || 0 }}/{{ snapshot.employerState?.maxStaffs || 0 }}）
          </span>
        </div>
        <div class="space-y-1.5">
          <div v-if="!snapshot.staffs?.length" class="py-3 text-center text-xs text-gray-400">
            暂无在岗员工
          </div>
          <div
            v-for="s in snapshot.staffs"
            :key="s.staffId"
            class="flex items-center justify-between rounded-lg border border-gray-200/80 bg-gray-50/70 px-2.5 py-1.5 text-xs dark:border-gray-700 dark:bg-gray-800/50"
          >
            <div>
              <div class="font-medium text-gray-800 dark:text-gray-200">
                {{ jobLabel(s.job) }} #{{ s.cfgId || s.staffId }}
              </div>
              <div class="text-[11px] text-gray-400">
                {{ s.employmentId > 0 ? '好友雇佣' : '系统员工' }}
              </div>
            </div>
            <span class="h-2 w-2 rounded-full bg-emerald-500" title="在岗工作" />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
