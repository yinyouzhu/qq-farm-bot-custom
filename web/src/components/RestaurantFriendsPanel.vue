<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useAccountStore } from '@/stores/account'
import { useFriendStore } from '@/stores/friend'
import { useToastStore } from '@/stores/toast'

interface FriendRestaurantSlot {
  slotId: number
  slotGroup: string
  slotType: number
  unlocked: boolean
  dishId: number
  dishName?: string
  remaining: number
  capacity: number
}

interface FriendRestaurantDetail {
  hostGid: number
  notCreated?: boolean
  message?: string
  profile: {
    name: string
    level: number
    exp: number
    characterId: number
  }
  status: number
  slots: FriendRestaurantSlot[]
  trashes: Array<{ trashId: number, placerGid: number, itemId: number, count: number }>
  socialItems: Array<{ id: number, itemId: number, count: number, placerGid: number, expireAt: number }>
  learners: Array<{ learnerGid: number, dispatchId: number, dishId: number, dishName?: string, startAt: number, protectionEndAt: number }>
  studyCandidates: Array<{ dishId: number, dishName?: string, totalProficiency: number, proficiencyCap: number, expectedProficiency: number, planStudySec: number }>
}

const { currentAccountId, currentAccount } = storeToRefs(useAccountStore())
const friendStore = useFriendStore()
const { friends, loading: friendsLoading } = storeToRefs(friendStore)
const toast = useToastStore()

const keyword = ref('')
const expandedGid = ref<number | null>(null)
const details = ref<Record<number, FriendRestaurantDetail>>({})
const detailLoadingGid = ref<number | null>(null)
const detailError = ref<Record<number, string>>({})
const actionBusyKey = ref('')

const visibleFriends = computed(() => {
  const text = keyword.value.trim().toLowerCase()
  const list = Array.isArray(friends.value) ? friends.value : []
  if (!text)
    return list
  return list.filter((f: any) => String(f?.name || '').toLowerCase().includes(text) || String(f?.gid || '').includes(text))
})

const currentDetail = computed(() => expandedGid.value ? details.value[expandedGid.value] || null : null)

watch(currentAccountId, () => {
  expandedGid.value = null
  details.value = {}
  detailError.value = {}
  detailLoadingGid.value = null
})

async function fetchFriendRestaurant(hostGid: number) {
  if (!hostGid || !currentAccountId.value)
    return
  detailLoadingGid.value = hostGid
  detailError.value = { ...detailError.value, [hostGid]: '' }
  try {
    const res = await api.post('/api/restaurant/getFriendRestaurant', { hostGid })
    if (res.data?.ok && res.data?.data) {
      details.value = { ...details.value, [hostGid]: res.data.data }
    }
    else {
      detailError.value = { ...detailError.value, [hostGid]: res.data?.error || '读取好友餐厅失败' }
    }
  }
  catch (e: any) {
    detailError.value = { ...detailError.value, [hostGid]: e?.response?.data?.error || e?.message || '读取好友餐厅失败' }
  }
  finally {
    if (detailLoadingGid.value === hostGid)
      detailLoadingGid.value = null
  }
}

async function toggleFriend(friend: any) {
  const gid = Number(friend?.gid || 0)
  if (!gid)
    return
  if (expandedGid.value === gid) {
    expandedGid.value = null
    return
  }
  expandedGid.value = gid
  await fetchFriendRestaurant(gid)
}

async function refreshFriends() {
  if (!currentAccountId.value)
    return
  await friendStore.fetchFriends(currentAccountId.value, true)
}

async function runFriendAction(busyKey: string, action: string, payload: Record<string, any>, hostGid: number) {
  if (actionBusyKey.value)
    return
  actionBusyKey.value = busyKey
  try {
    const res = await api.post(`/api/restaurant/${action}`, payload)
    if (res.data?.ok) {
      toast.success(res.data?.data?.message || '操作成功')
      await fetchFriendRestaurant(hostGid)
    }
    else {
      toast.error(res.data?.error || '操作失败')
    }
  }
  catch (e: any) {
    toast.error(e?.response?.data?.error || e?.message || '操作失败')
  }
  finally {
    actionBusyKey.value = ''
  }
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-white p-4 shadow dark:bg-gray-800">
      <div class="flex items-center gap-2">
        <div class="i-carbon-restaurant text-xl text-primary-500" />
        <h2 class="text-lg font-bold">
          好友餐厅
        </h2>
        <span class="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-500 dark:bg-gray-700 dark:text-gray-300">
          {{ visibleFriends.length }} 位
        </span>
      </div>
      <div class="flex items-center gap-2">
        <BaseInput
          v-model="keyword"
          placeholder="搜索好友昵称 / GID"
          class="w-48"
        />
        <BaseButton
          variant="outline"
          size="sm"
          :loading="friendsLoading"
          @click="refreshFriends"
        >
          刷新好友
        </BaseButton>
      </div>
    </div>

    <div v-if="!currentAccount?.running" class="rounded-lg bg-white p-8 text-center text-sm text-gray-400 shadow dark:bg-gray-800">
      账号未运行，请先启动账号后再拜访好友餐厅。
    </div>

    <div v-else-if="friendsLoading && visibleFriends.length === 0" class="flex justify-center py-12">
      <div class="i-svg-spinners-90-ring-with-bg text-3xl text-primary-500" />
    </div>

    <div v-else-if="visibleFriends.length === 0" class="rounded-lg bg-white p-8 text-center text-sm text-gray-400 shadow dark:bg-gray-800">
      暂无匹配的好友记录
    </div>

    <div v-else class="space-y-3">
      <div
        v-for="friend in visibleFriends"
        :key="friend.gid"
        class="overflow-hidden rounded-lg bg-white shadow dark:bg-gray-800"
      >
        <div
          class="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition hover:bg-gray-50 dark:hover:bg-gray-700/40"
          @click="toggleFriend(friend)"
        >
          <div class="flex min-w-0 items-center gap-3">
            <img
              v-if="friend.avatarUrl"
              :src="friend.avatarUrl"
              alt=""
              class="h-10 w-10 shrink-0 rounded-full object-cover"
            >
            <div v-else class="h-10 w-10 shrink-0 flex items-center justify-center rounded-full bg-gray-100 text-gray-400 dark:bg-gray-700">
              <div class="i-carbon-user" />
            </div>
            <div class="min-w-0">
              <div class="truncate font-medium">
                {{ friend.name || `好友 ${friend.gid}` }}
              </div>
              <div class="text-xs text-gray-400">
                GID {{ friend.gid }}<span v-if="friend.level"> · Lv.{{ friend.level }}</span>
              </div>
            </div>
          </div>
          <div class="flex items-center gap-2 text-xs text-gray-400">
            <span>{{ expandedGid === Number(friend.gid) ? '收起餐厅' : '进入餐厅' }}</span>
            <div :class="expandedGid === Number(friend.gid) ? 'i-carbon-chevron-up' : 'i-carbon-chevron-down'" />
          </div>
        </div>

        <div
          v-if="expandedGid === Number(friend.gid)"
          class="border-t border-gray-100 bg-gray-50/70 p-4 dark:border-gray-700 dark:bg-gray-900/40"
        >
          <div v-if="detailLoadingGid === Number(friend.gid)" class="flex items-center justify-center gap-2 py-6 text-sm text-gray-400">
            <div class="i-svg-spinners-90-ring-with-bg text-xl text-primary-500" />
            <span>正在进入好友餐厅...</span>
          </div>

          <div v-else-if="detailError[Number(friend.gid)]" class="flex items-center justify-between gap-2 rounded bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-950/30 dark:text-red-300">
            <span>{{ detailError[Number(friend.gid)] }}</span>
            <BaseButton size="sm" variant="outline" @click="fetchFriendRestaurant(Number(friend.gid))">
              重试
            </BaseButton>
          </div>

          <div v-else-if="currentDetail?.notCreated" class="flex items-center justify-between gap-2 rounded bg-gray-100 px-3 py-3 text-xs text-gray-500 dark:bg-gray-800 dark:text-gray-400">
            <span>{{ currentDetail.message || '该好友尚未创建餐厅' }}</span>
            <BaseButton size="sm" variant="ghost" @click="fetchFriendRestaurant(Number(friend.gid))">
              重新检查
            </BaseButton>
          </div>

          <div v-else-if="currentDetail" class="space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-sm font-medium">
                {{ currentDetail.profile.name || friend.name || `好友 ${friend.gid}` }}
                <span class="ml-1.5 text-xs text-gray-400">Lv.{{ currentDetail.profile.level }}</span>
                <span class="ml-2 text-xs text-gray-400">
                  垃圾 {{ currentDetail.trashes.length }} 处 · 捣乱道具 {{ currentDetail.socialItems.length }} 个
                </span>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <BaseButton
                  size="sm"
                  variant="outline"
                  :disabled="currentDetail.trashes.length === 0 || !!actionBusyKey"
                  :loading="actionBusyKey === `clean-${friend.gid}`"
                  @click="runFriendAction(`clean-${friend.gid}`, 'friendCleanTrash', { hostGid: Number(friend.gid) }, Number(friend.gid))"
                >
                  清理垃圾 ({{ currentDetail.trashes.length }})
                </BaseButton>
                <BaseButton
                  size="sm"
                  variant="primary"
                  :disabled="!!actionBusyKey"
                  :loading="actionBusyKey === `mooch-${friend.gid}`"
                  @click="runFriendAction(`mooch-${friend.gid}`, 'friendMooch', { hostGid: Number(friend.gid) }, Number(friend.gid))"
                >
                  蹭饭
                </BaseButton>
                <BaseButton
                  size="sm"
                  variant="ghost"
                  @click="fetchFriendRestaurant(Number(friend.gid))"
                >
                  刷新
                </BaseButton>
              </div>
            </div>

            <div>
              <div class="mb-2 text-xs font-medium text-gray-500">
                菜槽详情
              </div>
              <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                <div
                  v-for="slot in currentDetail.slots"
                  :key="slot.slotId"
                  class="rounded border border-gray-200 bg-white px-3 py-2 text-xs dark:border-gray-700 dark:bg-gray-800"
                >
                  <div class="flex items-center justify-between text-gray-400">
                    <span>{{ slot.slotGroup === 'main' ? '主菜' : '配菜' }} #{{ slot.slotId }}</span>
                    <span>{{ slot.unlocked ? '已解锁' : '未解锁' }}</span>
                  </div>
                  <div class="mt-1 font-medium">
                    {{ slot.dishId > 0 ? (slot.dishName || `菜品 #${slot.dishId}`) : '空菜槽' }}
                  </div>
                  <div v-if="slot.dishId > 0" class="mt-0.5 text-gray-400">
                    余量 {{ slot.remaining }} / {{ slot.capacity }}
                  </div>
                </div>
              </div>
            </div>

            <div v-if="currentDetail.studyCandidates.length > 0">
              <div class="mb-2 text-xs font-medium text-gray-500">
                可偷师菜品（按等级从高到低）
              </div>
              <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div
                  v-for="cand in currentDetail.studyCandidates"
                  :key="cand.dishId"
                  class="flex items-center justify-between gap-2 rounded border border-gray-200 bg-white px-3 py-2 text-xs dark:border-gray-700 dark:bg-gray-800"
                >
                  <div>
                    <div class="font-medium">
                      {{ cand.dishName || `菜品 #${cand.dishId}` }}
                    </div>
                    <div class="text-gray-400">
                      熟练度 {{ cand.totalProficiency }} / {{ cand.proficiencyCap || '-' }} · 预计 +{{ cand.expectedProficiency }}
                    </div>
                  </div>
                  <BaseButton
                    size="sm"
                    variant="outline"
                    :disabled="!!actionBusyKey"
                    :loading="actionBusyKey === `study-${friend.gid}-${cand.dishId}`"
                    @click="runFriendAction(`study-${friend.gid}-${cand.dishId}`, 'dispatchStudy', { hostGid: Number(friend.gid), dishId: cand.dishId }, Number(friend.gid))"
                  >
                    派员偷师
                  </BaseButton>
                </div>
              </div>
            </div>

            <div v-if="currentDetail.learners.length > 0">
              <div class="mb-2 text-xs font-medium text-gray-500">
                当前偷师访客
              </div>
              <div class="space-y-1.5">
                <div
                  v-for="learner in currentDetail.learners"
                  :key="learner.dispatchId"
                  class="flex items-center justify-between gap-2 rounded border border-gray-200 bg-white px-3 py-2 text-xs dark:border-gray-700 dark:bg-gray-800"
                >
                  <span>GID {{ learner.learnerGid }} · 菜品 #{{ learner.dishId }}</span>
                  <BaseButton
                    size="sm"
                    variant="ghost"
                    :disabled="!!actionBusyKey"
                    :loading="actionBusyKey === `expose-${learner.dispatchId}`"
                    @click="runFriendAction(`expose-${learner.dispatchId}`, 'exposeLearner', { hostGid: Number(friend.gid), learnerGid: learner.learnerGid, dispatchId: learner.dispatchId }, Number(friend.gid))"
                  >
                    揭发
                  </BaseButton>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
