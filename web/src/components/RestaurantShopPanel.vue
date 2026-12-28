<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

interface RestaurantShopGood {
  goodsId: number
  slotType: number
  slotLabel?: string
  name: string
  priceId: number
  priceName: string
  priceCount: number
  originalPrice: number
  discountText?: string
  isDiscounted?: boolean
  isFree: boolean
  limitType?: number
  limitCount?: number
  boughtCount?: number
  remaining: number | null
  shareOnly?: boolean
  shareId?: number
  shareStatus?: number
  available: boolean
  rewards: Array<{ id: number, name: string, count: number }>
}

const { currentAccountId, currentAccount } = storeToRefs(useAccountStore())
const toast = useToastStore()

const loading = ref(false)
const buyingId = ref<number | null>(null)
const errorMsg = ref('')
const goods = ref<RestaurantShopGood[]>([])
const balances = ref<Record<number, number>>({})
const activeSlotFilter = ref<number>(0)

const slotTabs = computed(() => {
  const slots = [...new Set(goods.value.map(g => g.slotType))].sort((a, b) => a - b)
  const has7 = slots.includes(7)
  const labelFor = (s: number) => {
    if (s === 8) return '特惠商城'
    if (s === 9) return '礼包商城'
    if (s === 6) return '礼包商城'
    if (s === 7) return '特惠商城'
    if (s === 5) return has7 ? '特惠商城 #5' : '特惠商城'
    const fromServer = goods.value.find(g => g.slotType === s)?.slotLabel
    return fromServer || `分区 ${s}`
  }
  return [{ value: 0, label: '全部' }, ...slots.map(s => ({ value: s, label: labelFor(s) }))]
})

function limitText(item: RestaurantShopGood) {
  if (item.remaining === null) return ''
  const prefix = item.limitType === 1
    ? '每日限购'
    : item.limitType === 2
      ? '每周限购'
      : item.limitType === 3
        ? '每月限购'
        : item.limitType === 4
          ? '永久限购'
          : '限购'
  if ((item.limitCount || 0) > 0)
    return `${prefix} ${item.boughtCount ?? 0}/${item.limitCount}`
  return `${prefix}余 ${item.remaining}`
}

const visibleGoods = computed(() => {
  if (activeSlotFilter.value === 0)
    return goods.value
  return goods.value.filter(g => g.slotType === activeSlotFilter.value)
})

async function loadShop() {
  if (!currentAccountId.value || !currentAccount.value?.running)
    return
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await api.post('/api/restaurant/getShop', {})
    if (res.data?.ok && res.data?.data) {
      goods.value = Array.isArray(res.data.data.goods) ? res.data.data.goods : []
      balances.value = res.data.data.balances || {}
    }
    else {
      errorMsg.value = res.data?.error || '读取餐厅商店失败'
    }
  }
  catch (e: any) {
    errorMsg.value = e?.response?.data?.error || e?.message || '读取餐厅商店失败'
  }
  finally {
    loading.value = false
  }
}

async function buyGood(item: RestaurantShopGood) {
  if (buyingId.value !== null)
    return
  buyingId.value = item.goodsId
  try {
    const res = await api.post('/api/restaurant/buyShopGoods', {
      goodsId: item.goodsId,
      count: 1,
      name: item.name,
      priceId: item.priceId,
      priceCount: item.priceCount,
      priceName: item.priceName,
      shareOnly: !!item.shareOnly,
      shareId: item.shareId || 0,
      shareStatus: item.shareStatus || 0,
    })
    if (res.data?.ok) {
      toast.success(res.data?.data?.message || `已购买 ${item.name}`)
      await loadShop()
    }
    else {
      toast.error(res.data?.error || '购买失败')
    }
  }
  catch (e: any) {
    toast.error(e?.response?.data?.error || e?.message || '购买失败')
  }
  finally {
    buyingId.value = null
  }
}

watch(currentAccountId, () => {
  goods.value = []
  balances.value = {}
  errorMsg.value = ''
  loadShop()
})

onMounted(() => {
  loadShop()
})
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-white p-4 shadow dark:bg-gray-800">
      <div class="flex items-center gap-3">
        <div class="i-carbon-store text-xl text-primary-500" />
        <div>
          <h2 class="text-lg font-bold">
            餐厅商店
          </h2>
          <div class="text-xs text-gray-400">
            美食金币 {{ balances[1034] ?? 0 }} · 厨神券 {{ balances[1036] ?? 0 }} · 钻石 {{ balances[1002] ?? 0 }}
          </div>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="tab in slotTabs"
            :key="tab.value"
            type="button"
            class="rounded-full px-2.5 py-1 text-xs transition"
            :class="activeSlotFilter === tab.value ? 'bg-primary-500 text-white font-medium' : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300'"
            @click="activeSlotFilter = tab.value"
          >
            {{ tab.label }}
          </button>
        </div>
        <BaseButton variant="secondary" size="sm" :loading="loading" @click="loadShop">
          刷新商店
        </BaseButton>
      </div>
    </div>

    <div v-if="!currentAccount?.running" class="rounded-lg bg-white p-8 text-center text-sm text-gray-400 shadow dark:bg-gray-800">
      账号未运行，请先启动账号后再查看餐厅商店。
    </div>

    <div v-else-if="loading && goods.length === 0" class="flex justify-center py-12">
      <div class="i-svg-spinners-90-ring-with-bg text-3xl text-primary-500" />
    </div>

    <div v-else-if="errorMsg" class="rounded-lg bg-red-50 p-6 text-center text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
      {{ errorMsg }}
    </div>

    <div v-else-if="visibleGoods.length === 0" class="rounded-lg bg-white p-8 text-center text-sm text-gray-400 shadow dark:bg-gray-800">
      当前暂无可购买的餐厅商品
    </div>

    <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <div
        v-for="item in visibleGoods"
        :key="item.goodsId"
        class="flex flex-col justify-between rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800"
      >
        <div>
          <div class="flex items-start justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="font-medium text-gray-900 dark:text-gray-100">
                {{ item.name }}
              </span>
              <span v-if="item.discountText" class="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 dark:bg-rose-900/40 dark:text-rose-300">
                {{ item.discountText }}
              </span>
              <span v-if="item.slotLabel" class="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                {{ item.slotLabel }}
              </span>
            </div>
            <span v-if="item.remaining !== null" class="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-500 dark:bg-gray-700 dark:text-gray-300">
              {{ limitText(item) }}
            </span>
          </div>
          <div class="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
            包含：{{ item.rewards.map(r => `${r.name}×${r.count}`).join('、') || `商品#${item.goodsId}` }}
          </div>
        </div>

        <div class="mt-4 flex items-center justify-between gap-2 border-t border-gray-100 pt-3 dark:border-gray-700">
          <div class="text-sm font-semibold text-amber-600 dark:text-amber-400">
            <template v-if="item.shareOnly && item.shareStatus !== 2">
              分享免费领
            </template>
            <template v-else>
              {{ item.isFree ? '免费' : `${item.priceCount} ${item.priceName}` }}
            </template>
          </div>
          <BaseButton
            size="sm"
            variant="primary"
            :disabled="!item.available || buyingId !== null"
            :loading="buyingId === item.goodsId"
            @click="buyGood(item)"
          >
            {{ item.available ? (item.shareOnly && item.shareStatus !== 2 ? '分享领取' : (item.isFree ? '免费领取' : '购买')) : '不可购买' }}
          </BaseButton>
        </div>
      </div>
    </div>
  </div>
</template>
