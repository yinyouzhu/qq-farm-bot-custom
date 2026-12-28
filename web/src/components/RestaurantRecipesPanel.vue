<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useToastStore } from '@/stores/toast'

export interface RecipeEntry {
  dishId: number
  name: string
  dishType: string
  cuisineId: number
  cond: string
  sellPrice: number
  researchCost: number
  exp: number
  cookTimeSec: number
  diningTimeSec: number
  proficiencyCap: number
  description: string
  ingredientCount: number
  candidateIngredients: Array<{ id: number, name: string }>
  recipeState: number
  proficiency: number
  learnSource: number
  canReveal: boolean
  trialFailCount: number
  trialIngredientIds: number[]
  endAtMs: number
}

const props = defineProps<{
  snapshot: any
  actionBusy: string | null
}>()

const emit = defineEmits<{
  action: [name: string, payload?: Record<string, any>]
}>()

const toast = useToastStore()

const CUISINE_NAMES: Record<number, string> = {
  0: '通用配餐',
  1: '川菜',
  2: '鲁菜',
  3: '粤菜',
  4: '湘菜',
  5: '闽菜',
  6: '苏菜',
  7: '浙菜',
  8: '徽菜',
}

const cuisineList = [1, 2, 3, 4, 5, 6, 7, 8]
const selectedCuisine = ref<number>(1)
const filterCuisine = ref<'current' | 'all' | number>('current')
const filterType = ref<'all' | '主餐' | '配餐'>('all')
const filterState = ref<'all' | 'equipped' | 2 | 1 | 4 | 3>('all')
const keyword = ref('')
const displayLimit = ref(60)
const slotPickByDish = ref<Record<number, number>>({})

// 试菜选料弹窗状态
const trialModalDish = ref<RecipeEntry | null>(null)
const trialPickedIds = ref<number[]>([])
const trialSlotsFeedback = ref<Array<{ index: number, ingredientId: number, status: number }>>([])
const trialSubmitting = ref(false)
const trialMatched = ref(false)

const currentCuisineId = computed(() => Number(props.snapshot?.recipeOverview?.cuisineId || 0))
const recipes = computed<RecipeEntry[]>(() => Array.isArray(props.snapshot?.recipeOverview?.recipes) ? props.snapshot.recipeOverview.recipes : [])
const unlockedSlots = computed<any[]>(() => (props.snapshot?.slots || []).filter((s: any) => s.unlocked))

watch(currentCuisineId, (cid) => {
  if (cid > 0)
    selectedCuisine.value = cid
}, { immediate: true })

const slotByDishId = computed(() => {
  const map = new Map<number, any>()
  for (const s of unlockedSlots.value) {
    if (Number(s.dishId) > 0)
      map.set(Number(s.dishId), s)
  }
  return map
})

const stateCounts = computed(() => {
  const counts = { mastered: 0, researchable: 0, researching: 0, locked: 0 }
  for (const r of recipes.value) {
    if (r.recipeState === 2) counts.mastered += 1
    else if (r.recipeState === 1) counts.researchable += 1
    else if (r.recipeState === 4) counts.researching += 1
    else counts.locked += 1
  }
  return counts
})

watch([filterCuisine, filterType, filterState, keyword], () => {
  displayLimit.value = 60
})

function recipeSortRank(r: RecipeEntry): number {
  if (slotByDishId.value.has(r.dishId)) return 0
  if (r.recipeState === 4) return 1
  if (r.recipeState === 1) return 2
  if (r.recipeState === 2) return 3
  return 4
}

const visibleRecipes = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  const cid = currentCuisineId.value
  return recipes.value.filter((r) => {
    if (filterCuisine.value === 'current') {
      if (cid > 0 && r.cuisineId !== cid && r.cuisineId !== 0)
        return false
    }
    else if (filterCuisine.value !== 'all') {
      if (r.cuisineId !== filterCuisine.value)
        return false
    }
    if (filterType.value !== 'all' && r.dishType !== filterType.value)
      return false
    if (filterState.value === 'equipped') {
      if (!slotByDishId.value.has(r.dishId))
        return false
    }
    else if (filterState.value !== 'all' && r.recipeState !== filterState.value) {
      return false
    }
    if (kw && !r.name.toLowerCase().includes(kw) && !String(r.dishId).includes(kw))
      return false
    return true
  }).sort((a, b) => {
    const rankDiff = recipeSortRank(a) - recipeSortRank(b)
    if (rankDiff !== 0) return rankDiff
    return a.dishId - b.dishId
  })
})

function stateLabel(r: RecipeEntry) {
  if (r.recipeState === 2) return { text: '已掌握', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' }
  if (r.recipeState === 4) return { text: r.canReveal ? '可揭晓' : '研发中', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' }
  if (r.recipeState === 1) return { text: '可研发', cls: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' }
  return { text: '未解锁', cls: 'bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400' }
}

function compatibleSlotsFor(r: RecipeEntry) {
  const targetKind = r.dishType === '配餐' ? 'side' : 'main'
  return unlockedSlots.value.filter((s: any) => s.kind === targetKind)
}

function selectedSlotIdFor(r: RecipeEntry): number {
  const picked = slotPickByDish.value[r.dishId]
  if (picked) return picked
  const compat = compatibleSlotsFor(r)
  const empty = compat.find((s: any) => Number(s.dishId) === 0)
  return Number(empty?.slotId || compat[0]?.slotId || 0)
}

function formatRemain(endAtMs: number) {
  if (!endAtMs) return ''
  const sec = Math.max(0, Math.floor((endAtMs - Date.now()) / 1000))
  if (sec <= 0) return '已完成，可揭晓'
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m > 0 ? `剩余 ${m}分${s}秒` : `剩余 ${s}秒`
}

function openTrialModal(r: RecipeEntry) {
  trialModalDish.value = r
  trialPickedIds.value = r.trialIngredientIds?.filter(id => id > 0) || []
  trialSlotsFeedback.value = []
  trialMatched.value = r.canReveal
}

function toggleIngredient(id: number) {
  if (!trialModalDish.value) return
  const need = Math.max(1, trialModalDish.value.ingredientCount || 3)
  const idx = trialPickedIds.value.indexOf(id)
  if (idx !== -1) {
    trialPickedIds.value.splice(idx, 1)
  }
  else if (trialPickedIds.value.length < need) {
    trialPickedIds.value.push(id)
  }
  else {
    trialPickedIds.value = [...trialPickedIds.value.slice(1), id]
  }
}

async function submitTrial() {
  if (!trialModalDish.value || trialSubmitting.value) return
  const dish = trialModalDish.value
  const need = Math.max(1, dish.ingredientCount || 3)
  if (trialPickedIds.value.length < need) {
    toast.error(`请选择 ${need} 种原料`)
    return
  }
  trialSubmitting.value = true
  try {
    const res = await api.post('/api/restaurant/trialRecipe', {
      dishId: dish.dishId,
      ingredientIds: trialPickedIds.value,
    })
    if (res.data?.ok && res.data?.data) {
      trialSlotsFeedback.value = res.data.data.slots || []
      trialMatched.value = !!res.data.data.matched
      toast.success(res.data.data.message || '试菜完成')
      if (trialMatched.value) {
        emit('action', 'revealRecipe', { dishId: dish.dishId })
        trialModalDish.value = null
      }
    }
    else {
      toast.error(res.data?.error || '试菜失败')
    }
  }
  catch (e: any) {
    toast.error(e?.response?.data?.error || e?.message || '试菜失败')
  }
  finally {
    trialSubmitting.value = false
  }
}
</script>

<template>
  <div class="ui-card-elevated rounded-xl p-4 space-y-4">
    <!-- 顶部标题与菜系切换 -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <div class="i-carbon-book text-lg text-amber-600" />
        <h3 class="text-base font-bold text-gray-900 dark:text-gray-100">
          餐厅菜谱图鉴
        </h3>
        <span class="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
          当前菜系：{{ CUISINE_NAMES[currentCuisineId] || (currentCuisineId ? `菜系#${currentCuisineId}` : '未选择') }}
        </span>
        <span class="text-xs text-gray-400">
          已掌握 {{ stateCounts.mastered }} · 可研发 {{ stateCounts.researchable }} · 研发中 {{ stateCounts.researching }}
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <select
          v-model.number="selectedCuisine"
          class="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs dark:border-gray-700 dark:bg-gray-900"
        >
          <option v-for="cid in cuisineList" :key="cid" :value="cid">
            {{ CUISINE_NAMES[cid] }}
          </option>
        </select>
        <BaseButton
          size="sm"
          variant="secondary"
          :disabled="!!actionBusy || selectedCuisine === currentCuisineId"
          @click="emit('action', 'selectCuisine', { cuisineId: selectedCuisine })"
        >
          切换菜系
        </BaseButton>
      </div>
    </div>

    <!-- 多维筛选栏 -->
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3 dark:border-gray-800">
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="opt in [
            { id: 'current', label: '当前菜系+配餐' },
            { id: 'all', label: '全部菜系' },
            ...cuisineList.map(c => ({ id: c, label: CUISINE_NAMES[c] })),
            { id: 0, label: '通用配餐' },
          ]"
          :key="String(opt.id)"
          type="button"
          class="rounded-full px-2.5 py-1 text-xs transition"
          :class="filterCuisine === opt.id ? 'bg-primary-500 text-white font-medium' : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300'"
          @click="filterCuisine = opt.id as any"
        >
          {{ opt.label }}
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <select
          v-model="filterType"
          class="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs dark:border-gray-700 dark:bg-gray-900"
        >
          <option value="all">全部餐类</option>
          <option value="主餐">主餐</option>
          <option value="配餐">配餐</option>
        </select>
        <select
          v-model="filterState"
          class="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs dark:border-gray-700 dark:bg-gray-900"
        >
          <option value="all">全部状态</option>
          <option value="equipped">已上架</option>
          <option :value="2">已掌握</option>
          <option :value="1">可研发</option>
          <option :value="4">研发中</option>
          <option :value="3">未解锁</option>
        </select>
        <BaseInput
          v-model="keyword"
          placeholder="搜索菜名 / ID"
          class="w-36"
        />
      </div>
    </div>

    <!-- 菜谱卡片列表 -->
    <div v-if="!visibleRecipes.length" class="py-10 text-center text-xs text-gray-400">
      当前筛选条件下暂无匹配菜谱
    </div>

    <div v-else class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      <div
        v-for="r in visibleRecipes.slice(0, displayLimit)"
        :key="r.dishId"
        class="flex flex-col justify-between rounded-xl border p-3.5 text-xs transition"
        :class="r.recipeState === 2
          ? 'border-emerald-200/80 bg-emerald-50/30 dark:border-emerald-900/40 dark:bg-emerald-950/10'
          : r.recipeState === 1 || r.recipeState === 4
            ? 'border-amber-200/80 bg-amber-50/30 dark:border-amber-900/40 dark:bg-amber-950/10'
            : 'border-gray-200 bg-gray-50/40 opacity-80 dark:border-gray-800 dark:bg-gray-900/40'"
      >
        <div>
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="truncate text-sm font-bold text-gray-900 dark:text-gray-100">{{ r.name }}</span>
                <span class="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                  {{ CUISINE_NAMES[r.cuisineId] || '通用' }} · {{ r.dishType || '菜品' }}
                </span>
                <span
                  v-if="r.learnSource === 2"
                  class="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300"
                >
                  偷学
                </span>
              </div>
              <div class="mt-0.5 text-[11px] text-gray-400">
                #{{ r.dishId }} <span v-if="r.cond">· {{ r.cond }}</span>
              </div>
            </div>
            <span class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium" :class="stateLabel(r).cls">
              {{ stateLabel(r).text }}
            </span>
          </div>

          <div class="mt-2 grid grid-cols-3 gap-1.5 rounded-lg bg-white/80 p-2 text-[11px] text-gray-600 dark:bg-gray-800/60 dark:text-gray-300">
            <div>售价 {{ r.sellPrice }} 金币</div>
            <div>经验 +{{ r.exp }}</div>
            <div>熟练 {{ r.proficiency }}/{{ r.proficiencyCap || 1 }}</div>
          </div>

          <div v-if="r.recipeState === 4" class="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400">
            {{ formatRemain(r.endAtMs) }}
          </div>
          <div v-if="slotByDishId.has(r.dishId)" class="mt-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            已上架：菜槽 #{{ slotByDishId.get(r.dishId).slotId }}（余量 {{ slotByDishId.get(r.dishId).remaining }}/{{ slotByDishId.get(r.dishId).capacity }}）
          </div>
        </div>

        <!-- 对应状态可执行的操作 -->
        <div class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-2.5 dark:border-gray-800">
          <template v-if="r.recipeState === 1">
            <div class="flex flex-wrap gap-1.5">
              <BaseButton size="sm" variant="primary" :disabled="!!actionBusy" @click="emit('action', 'researchRecipe', { dishId: r.dishId })">
                研发 (花{{ r.researchCost }})
              </BaseButton>
              <BaseButton
                v-if="r.ingredientCount > 0 && r.candidateIngredients.length > 0"
                size="sm"
                variant="outline"
                :disabled="!!actionBusy"
                @click="openTrialModal(r)"
              >
                试菜选料 ({{ r.ingredientCount }}料)
              </BaseButton>
            </div>
          </template>

          <template v-else-if="r.recipeState === 4">
            <div class="flex flex-wrap gap-1.5">
              <BaseButton size="sm" variant="primary" :disabled="!!actionBusy" @click="emit('action', 'revealRecipe', { dishId: r.dishId })">
                揭晓新菜
              </BaseButton>
              <BaseButton size="sm" variant="secondary" :disabled="!!actionBusy" @click="emit('action', 'speedUpRecipe', { dishId: r.dishId, count: 1 })">
                加速研发
              </BaseButton>
            </div>
          </template>

          <template v-else-if="r.recipeState === 2">
            <div class="flex w-full flex-wrap items-center justify-between gap-1.5">
              <div class="flex items-center gap-1.5">
                <select
                  :value="selectedSlotIdFor(r)"
                  class="rounded border border-gray-300 bg-white px-1.5 py-1 text-[11px] dark:border-gray-700 dark:bg-gray-900"
                  @change="slotPickByDish[r.dishId] = Number(($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="s in compatibleSlotsFor(r)" :key="s.slotId" :value="s.slotId">
                    槽#{{ s.slotId }} ({{ s.dishName || (s.dishId > 0 ? `#${s.dishId}` : '空') }})
                  </option>
                </select>
                <BaseButton
                  size="sm"
                  variant="primary"
                  :disabled="!!actionBusy || !selectedSlotIdFor(r)"
                  @click="emit('action', 'replaceDish', { slotId: selectedSlotIdFor(r), dishId: r.dishId })"
                >
                  上架/替换
                </BaseButton>
              </div>
              <div v-if="slotByDishId.has(r.dishId)" class="flex items-center gap-1">
                <BaseButton
                  size="sm"
                  variant="secondary"
                  :disabled="!!actionBusy"
                  @click="emit('action', 'restockSlot', { slotId: slotByDishId.get(r.dishId).slotId, dishId: r.dishId, count: Math.max(1, slotByDishId.get(r.dishId).capacity - slotByDishId.get(r.dishId).remaining) })"
                >
                  补满
                </BaseButton>
                <BaseButton
                  size="sm"
                  variant="ghost"
                  :disabled="!!actionBusy || slotByDishId.get(r.dishId).remaining <= 0"
                  @click="emit('action', 'recycleDish', { slotId: slotByDishId.get(r.dishId).slotId, dishId: r.dishId, count: slotByDishId.get(r.dishId).remaining })"
                >
                  回收
                </BaseButton>
              </div>
            </div>
          </template>

          <template v-else>
            <span class="text-[11px] text-gray-400">尚未解锁该菜谱</span>
          </template>
        </div>
      </div>
    </div>

    <div v-if="visibleRecipes.length > displayLimit" class="flex flex-wrap items-center justify-center gap-2 pt-1 text-xs text-gray-400">
      <span>当前展示 {{ Math.min(displayLimit, visibleRecipes.length) }} / {{ visibleRecipes.length }} 道菜谱</span>
      <BaseButton size="sm" variant="secondary" @click="displayLimit += 60">
        加载更多
      </BaseButton>
      <BaseButton size="sm" variant="ghost" @click="displayLimit = visibleRecipes.length">
        显示全部
      </BaseButton>
    </div>

    <!-- 试菜选料弹窗 -->
    <Teleport to="body">
      <div
        v-if="trialModalDish"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        @click.self="!trialSubmitting && (trialModalDish = null)"
      >
        <div class="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl dark:bg-gray-900">
          <div class="flex items-center justify-between border-b border-gray-100 pb-3 dark:border-gray-800">
            <div>
              <h4 class="text-base font-bold text-gray-900 dark:text-gray-100">
                试菜选料 · {{ trialModalDish.name }}
              </h4>
              <div class="text-xs text-gray-400">
                请选择 {{ trialModalDish.ingredientCount }} 种原料进行试菜（已选 {{ trialPickedIds.length }}/{{ trialModalDish.ingredientCount }}）
              </div>
            </div>
            <button
              type="button"
              class="rounded p-1 text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
              @click="trialModalDish = null"
            >
              <div class="i-carbon-close text-lg" />
            </button>
          </div>

          <div class="mt-4">
            <div class="mb-2 text-xs font-medium text-gray-500">
              当前已选原料槽位
            </div>
            <div class="flex flex-wrap gap-2">
              <div
                v-for="idx in trialModalDish.ingredientCount"
                :key="idx"
                class="min-w-[88px] rounded-lg border px-3 py-2 text-center text-xs"
                :class="trialPickedIds[idx - 1] ? 'border-amber-400 bg-amber-50 font-medium text-amber-800 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-300' : 'border-dashed border-gray-300 text-gray-400 dark:border-gray-700'"
              >
                {{
                  trialPickedIds[idx - 1]
                    ? (trialModalDish.candidateIngredients.find(i => i.id === trialPickedIds[idx - 1])?.name || `#${trialPickedIds[idx - 1]}`)
                    : `料位 ${idx}`
                }}
              </div>
            </div>
          </div>

          <div v-if="trialSlotsFeedback.length" class="mt-3 rounded-lg bg-gray-50 p-2.5 text-xs dark:bg-gray-800/60">
            <div class="mb-1 text-[11px] font-medium text-gray-500">
              上次试菜反馈：
            </div>
            <div class="flex flex-wrap gap-1.5">
              <span
                v-for="fb in trialSlotsFeedback"
                :key="`${fb.index}-${fb.ingredientId}`"
                class="rounded px-2 py-0.5 text-[11px]"
                :class="fb.status === 1 ? 'bg-emerald-100 text-emerald-700' : fb.status === 2 ? 'bg-amber-100 text-amber-700' : 'bg-gray-200 text-gray-600'"
              >
                位置{{ fb.index + 1 }}: {{ trialModalDish.candidateIngredients.find(i => i.id === fb.ingredientId)?.name || `#${fb.ingredientId}` }}
                ({{ fb.status === 1 ? '位置正确' : fb.status === 2 ? '原料正确位置不对' : '未命中' }})
              </span>
            </div>
          </div>

          <div class="mt-4">
            <div class="mb-2 text-xs font-medium text-gray-500">
              候选原料池（点击勾选/取消）
            </div>
            <div class="flex flex-wrap gap-2">
              <button
                v-for="ing in trialModalDish.candidateIngredients"
                :key="ing.id"
                type="button"
                class="rounded-lg border px-2.5 py-1.5 text-xs transition"
                :class="trialPickedIds.includes(ing.id)
                  ? 'border-primary-500 bg-primary-50 text-primary-700 font-medium dark:bg-primary-950/30 dark:text-primary-300'
                  : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300'"
                @click="toggleIngredient(ing.id)"
              >
                {{ ing.name }}
              </button>
            </div>
          </div>

          <div class="mt-5 flex justify-end gap-2 border-t border-gray-100 pt-3 dark:border-gray-800">
            <BaseButton variant="ghost" size="sm" :disabled="trialSubmitting" @click="trialModalDish = null">
              取消
            </BaseButton>
            <BaseButton
              variant="primary"
              size="sm"
              :loading="trialSubmitting"
              :disabled="trialPickedIds.length < trialModalDish.ingredientCount"
              @click="submitTrial"
            >
              开始试菜
            </BaseButton>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
