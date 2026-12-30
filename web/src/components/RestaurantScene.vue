<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'

const props = defineProps<{
  state: any
  busy: boolean
  masteredRecipes: any[]
}>()

const emit = defineEmits<{
  action: [name: string, payload?: Record<string, any>]
  navigate: [tab: string]
}>()

const selectedFurniture = ref<any>(null)
const selectedSlot = ref<any>(null)
const replaceDishId = ref<number | undefined>(undefined)
const restockQty = ref<string>('')
const failedImgs = reactive<Record<string, boolean>>({})

const info = computed(() => props.state?.info || {})
const currencies = computed(() => props.state?.currencies || {})
const decor = computed(() => props.state?.decor || {})
const placements = computed<any[]>(() => props.state?.layout?.placements || [])
const employees = computed<any[]>(() => props.state?.employees || [])
const slots = computed<any[]>(() => (props.state?.slots || []).filter((s: any) => s.unlocked))
const orders = computed<any[]>(() => props.state?.orders || [])
const trashes = computed<any[]>(() => props.state?.social?.trashes || [])
const dispatches = computed<any[]>(() => (props.state?.studyDispatches || []).filter((d: any) => d.status === 1 || d.status === 2))
const claimableTasks = computed<any[]>(() => (props.state?.tasks || []).filter((t: any) => t.canClaim))
const lowStockSlots = computed(() => slots.value.filter(s => s.active && s.dishId > 0 && s.maxStock > 0 && s.stock < s.maxStock))
const readyOrders = computed(() => orders.value.filter(o => o.ready))

const ZONE_META: Record<number, { name: string, tag: string, bg: string }> = {
  101: { name: '后厨灶台区', tag: '厨房', bg: 'from-orange-100/90 to-amber-50/90 border-orange-300/80' },
  103: { name: '出餐传菜区', tag: '出餐', bg: 'from-amber-100/90 to-yellow-50/90 border-amber-300/80' },
  102: { name: '餐厅用餐大厅', tag: '大厅', bg: 'from-amber-50/95 to-orange-50/85 border-amber-300/80' },
  107: { name: '学艺偷师区', tag: '学艺', bg: 'from-emerald-50/90 to-teal-50/80 border-emerald-300/70' },
  105: { name: '东北墙面装饰', tag: '墙面', bg: 'from-stone-100/85 to-amber-50/70 border-stone-300/70' },
  106: { name: '西北墙面装饰', tag: '墙面', bg: 'from-stone-100/85 to-amber-50/70 border-stone-300/70' },
}

const zoneSections = computed(() => {
  const order = [101, 103, 102, 107, 105, 106]
  const grouped = new Map<number, any[]>()
  for (const z of order) grouped.set(z, [])
  for (const p of placements.value) {
    const zId = Number(p.pos?.zoneId || 102)
    if (!grouped.has(zId)) grouped.set(zId, [])
    grouped.get(zId)!.push(p)
  }
  return Array.from(grouped.entries())
    .filter(([zId, items]) => items.length > 0 || [101, 102, 103, 107].includes(zId))
    .map(([zId, items]) => ({
      zoneId: zId,
      ...(ZONE_META[zId] || { name: `区域 ${zId}`, tag: '场地', bg: 'from-amber-50 to-orange-50 border-amber-200' }),
      items: items.slice().sort((a, b) => (Number(a.pos?.y || 0) - Number(b.pos?.y || 0)) || (Number(a.pos?.x || 0) - Number(b.pos?.x || 0))),
    }))
})

const ordersByPlace = computed(() => {
  const map = new Map<number, any>()
  for (const o of orders.value) map.set(Number(o.placeId), o)
  return map
})

const tableIndexMap = computed(() => {
  const tables = placements.value.filter(p => String(p.furnitureType) === '桌椅' || String(p.itemId).startsWith('1801'))
  return new Map(tables.map((t, idx) => [Number(t.instanceId), idx + 1]))
})

function orderForPlacement(p: any) {
  const seatNo = tableIndexMap.value.get(Number(p.instanceId))
  return seatNo ? ordersByPlace.value.get(seatNo) || null : null
}

function furnitureImg(p: any) {
  const id = Number(p.skinId || p.itemId || p.furnitureCfgId)
  return `/restaurant-assets/furniture/${id}.png`
}

function dishImg(dishId: number) {
  return `/restaurant-assets/dishes/${dishId}.png`
}

function fmt(n: any) {
  const v = Number(n || 0)
  return Number.isFinite(v) ? v.toLocaleString('zh-CN') : '0'
}

function selectPlacement(p: any) {
  selectedFurniture.value = p
  selectedSlot.value = null
}

function openSlotEditor(slot: any) {
  selectedSlot.value = slot
  selectedFurniture.value = null
  replaceDishId.value = slot.dishId > 0 ? slot.dishId : undefined
  restockQty.value = slot.maxStock > slot.stock ? String(slot.maxStock - slot.stock) : ''
}

const slotMasteredChoices = computed(() => {
  if (!selectedSlot.value) return []
  const kind = Number(selectedSlot.value.kind)
  return (props.masteredRecipes || [])
    .filter((r: any) => Number(r.type === 'side' ? 2 : 1) === kind)
    .slice()
    .sort((a: any, b: any) => (Number(b.level) || 1) - (Number(a.level) || 1) || (Number(b.profit) || 0) - (Number(a.profit) || 0))
})

function moveSelected(dx: number, dy: number) {
  const p = selectedFurniture.value
  if (!p) return
  const nextX = Math.max(0, Math.min(24, Number(p.pos?.x || 0) + dx))
  const nextY = Math.max(0, Math.min(24, Number(p.pos?.y || 0) + dy))
  emit('action', 'saveLayout', {
    placements: [{
      instanceId: p.instanceId,
      itemId: p.itemId,
      placement: {
        zone_id: Number(p.pos?.zoneId || 102),
        position_x: nextX,
        position_y: nextY,
        direction: Number(p.pos?.direction || 1),
      },
    }],
    view: 'scene',
  })
  selectedFurniture.value = null
}

function upgradeSelected() {
  const p = selectedFurniture.value
  if (!p?.instanceId) return
  emit('action', 'upgradeFurniture', { instanceId: p.instanceId, view: 'scene' })
  selectedFurniture.value = null
}

function toggleEmployeeJob(emp: any) {
  const targetId = Number(emp.employmentId || emp.instanceId || emp.id || 0)
  if (!targetId) return
  const nextJob = Number(emp.role) === 1 ? 2 : 1
  emit('action', 'changeStaffJob', { employmentId: targetId, job: nextJob, view: 'scene' })
}

function submitSlotRestock() {
  if (!selectedSlot.value) return
  const count = Number(restockQty.value)
  emit('action', 'restock', {
    slotId: selectedSlot.value.slotId,
    count: Number.isFinite(count) && count > 0 ? count : undefined,
    view: 'scene',
  })
  selectedSlot.value = null
}

function submitSlotReplace() {
  if (!selectedSlot.value || !replaceDishId.value) return
  emit('action', 'replaceDish', { slotId: selectedSlot.value.slotId, dishId: Number(replaceDishId.value), view: 'scene' })
  selectedSlot.value = null
}

function settleAllReadyOrders() {
  for (const o of readyOrders.value) {
    emit('action', 'processOrders', { placeId: o.placeId, clientOrderId: o.orderId, view: 'scene' })
  }
}
</script>

<template>
  <div class="game-stage">
    <!-- 顶部游戏 HUD -->
    <header class="hud-bar">
      <div class="hud-profile">
        <div class="hud-badge">
          <img v-if="!failedImgs['cuisine']" src="/restaurant-assets/ui/cuisine-chuan.png" alt="" @error="failedImgs['cuisine'] = true">
          <span v-else class="i-carbon-restaurant text-xl text-amber-700" />
        </div>
        <div>
          <div class="hud-title">
            <strong>{{ info.name || '我的餐厅' }}</strong>
            <span class="hud-lv">Lv.{{ info.level || 1 }}</span>
            <span class="hud-cuisine">{{ state?.cuisineName || '川菜' }}</span>
          </div>
          <div class="hud-sub">
            <span>装修 Lv.{{ decor.level || 1 }}（{{ fmt(decor.score) }} 分）</span>
            <span v-if="state?.expansion">· 场地 {{ state.expansion.x }}×{{ state.expansion.y }}</span>
          </div>
        </div>
      </div>

      <div class="hud-currencies">
        <div class="currency-pill" title="美食金币">
          <img src="/restaurant-assets/items/1034.png" alt="美食金币">
          <b>{{ fmt(currencies.foodCoin) }}</b>
        </div>
        <div class="currency-pill" title="厨神券">
          <img src="/restaurant-assets/items/1036.png" alt="厨神券">
          <b>{{ fmt(currencies.chefTicket) }}</b>
        </div>
        <div class="currency-pill" title="钻石">
          <span class="text-sky-500">💎</span>
          <b>{{ fmt(currencies.diamond) }}</b>
        </div>
      </div>

      <div class="hud-nav">
        <button type="button" class="hud-btn" @click="emit('navigate', 'recipes')">菜谱</button>
        <button type="button" class="hud-btn" @click="emit('navigate', 'mall')">商城</button>
        <button type="button" class="hud-btn" @click="emit('navigate', 'activities')">活动</button>
        <button type="button" class="hud-btn" @click="emit('navigate', 'friends')">好友</button>
        <button type="button" class="hud-btn" @click="emit('navigate', 'logs')">日志</button>
      </div>
    </header>

    <!-- 场景内即时气泡待办 -->
    <div v-if="trashes.length || readyOrders.length || claimableTasks.length || dispatches.some(d => d.canRecall)" class="bubble-strip">
      <button v-if="trashes.length" type="button" class="scene-bubble scene-bubble--rose" :disabled="busy" @click="emit('action', 'cleanTrash', { view: 'scene' })">
        <img src="/restaurant-assets/ui/icon-clean.png" alt="" class="w-4 h-4 object-contain">
        清理地面垃圾 {{ trashes.length }} 处
      </button>
      <button v-if="readyOrders.length" type="button" class="scene-bubble scene-bubble--green" :disabled="busy" @click="settleAllReadyOrders">
        🍽️ 结算完成订单 {{ readyOrders.length }} 单
      </button>
      <button v-if="claimableTasks.length" type="button" class="scene-bubble scene-bubble--amber" :disabled="busy" @click="emit('action', 'claimTask', { taskId: claimableTasks[0].taskId, doShared: claimableTasks[0].shareMultiple > 1, view: 'scene' })">
        🎁 领取任务奖励（{{ claimableTasks.length }}）
      </button>
      <button v-for="d in dispatches.filter(x => x.status === 2)" :key="`rc-${d.dispatchId}`" type="button" class="scene-bubble scene-bubble--blue" :disabled="busy" @click="emit('action', 'recallStudy', { dispatchId: d.dispatchId, view: 'scene' })">
        🎓 召回偷师「{{ d.dish?.name }}」
      </button>
    </div>

    <!-- 主舞台：餐厅实景分区网格 + 员工/偷师 -->
    <div class="stage-grid">
      <div class="floor-canvas">
        <div
          v-for="zone in zoneSections"
          :key="zone.zoneId"
          class="zone-box bg-gradient-to-br"
          :class="zone.bg"
        >
          <div class="zone-box__head">
            <span class="zone-tag">{{ zone.tag }}</span>
            <b>{{ zone.name }}</b>
            <small>{{ zone.items.length }} 件</small>
          </div>
          <div v-if="!zone.items.length" class="zone-empty">暂无摆放家具</div>
          <div v-else class="furn-tiles">
            <button
              v-for="p in zone.items"
              :key="p.instanceId"
              type="button"
              class="furn-tile"
              :class="{ 'is-selected': selectedFurniture?.instanceId === p.instanceId }"
              @click="selectPlacement(p)"
            >
              <span class="furn-tile__lv">Lv.{{ p.level || 1 }}</span>
              <img
                v-if="!failedImgs[`f-${p.skinId || p.itemId}`]"
                :src="furnitureImg(p)"
                :alt="p.furnitureName"
                class="furn-tile__img"
                @error="failedImgs[`f-${p.skinId || p.itemId}`] = true"
              >
              <span v-else class="furn-tile__fallback">🪑</span>
              <span class="furn-tile__name">{{ p.furnitureName }}</span>
              <span class="furn-tile__coord">({{ p.pos?.x ?? 0 }},{{ p.pos?.y ?? 0 }})</span>
              <span v-if="orderForPlacement(p)" class="furn-tile__order" :class="orderForPlacement(p).ready ? 'is-ready' : ''">
                {{ orderForPlacement(p).ready ? '可结算' : orderForPlacement(p).mainDishName }}
              </span>
            </button>
          </div>
        </div>
      </div>

      <!-- 右侧：员工岗位 & 偷师位 -->
      <aside class="side-dock">
        <div class="dock-card">
          <div class="dock-card__head">
            <b>👨‍🍳 在岗员工（{{ employees.length }}）</b>
            <button type="button" class="link-btn" @click="emit('navigate', 'work')">管理</button>
          </div>
          <div v-if="!employees.length" class="dock-empty">暂无员工</div>
          <div v-else class="dock-list">
            <button
              v-for="emp in employees"
              :key="emp.employmentId || emp.staffCfgId"
              type="button"
              class="staff-pill"
              :disabled="busy"
              title="点击切换厨师/服务员"
              @click="toggleEmployeeJob(emp)"
            >
              <span class="staff-pill__role" :class="emp.role === 1 ? 'is-chef' : 'is-waiter'">{{ emp.roleName }}</span>
              <span class="staff-pill__name">{{ emp.name }}</span>
              <span class="staff-pill__swap">换岗 ⇄</span>
            </button>
          </div>
        </div>

        <div class="dock-card">
          <div class="dock-card__head">
            <b>🎓 偷师派遣（{{ dispatches.length }}）</b>
            <button type="button" class="link-btn" @click="emit('navigate', 'friends')">去派遣</button>
          </div>
          <div v-if="!dispatches.length" class="dock-empty">当前空闲，可去好友餐厅偷师</div>
          <div v-else class="dock-list">
            <div v-for="d in dispatches" :key="d.dispatchId" class="study-pill">
              <img v-if="d.dish?.icon" :src="d.dish.icon" :alt="d.dish.name" class="w-8 h-8 rounded-lg object-contain bg-white p-0.5">
              <div class="min-w-0 flex-1">
                <div class="truncate text-xs font-semibold text-amber-950">{{ d.dish?.name }}</div>
                <div class="truncate text-[11px] text-amber-700">{{ d.hostName }} · {{ d.status === 2 ? '已完成' : '偷师中' }}</div>
              </div>
              <BaseButton size="sm" variant="secondary" class="!h-7 !px-2 text-xs" :loading="busy" @click="emit('action', 'recallStudy', { dispatchId: d.dispatchId, view: 'scene' })">
                召回
              </BaseButton>
            </div>
          </div>
        </div>
      </aside>
    </div>

    <!-- 底部：热菜出餐吧台（可点击补货/换菜） -->
    <section class="counter-bar">
      <div class="counter-bar__head">
        <b>🍲 出餐吧台（点击菜槽可补货或更换菜谱）</b>
        <BaseButton size="sm" variant="primary" :loading="busy" :disabled="!lowStockSlots.length" @click="emit('action', 'restock', { all: true, view: 'scene' })">
          一键全部补满
        </BaseButton>
      </div>
      <div class="counter-slots">
        <button
          v-for="slot in slots"
          :key="slot.slotId"
          type="button"
          class="counter-slot"
          :class="{ 'is-empty': !slot.dishId || slot.stock === 0, 'is-selected': selectedSlot?.slotId === slot.slotId }"
          @click="openSlotEditor(slot)"
        >
          <span class="counter-slot__kind">{{ slot.kindName }}</span>
          <img v-if="slot.dishId && !failedImgs[`d-${slot.dishId}`]" :src="dishImg(slot.dishId)" :alt="slot.dishName" class="counter-slot__img" @error="failedImgs[`d-${slot.dishId}`] = true">
          <span v-else class="counter-slot__placeholder">🍽️</span>
          <strong class="counter-slot__name">{{ slot.dishName }}</strong>
          <span class="counter-slot__stock">{{ slot.stock }}/{{ slot.maxStock }}</span>
          <div class="counter-slot__bar"><div :style="{ width: `${slot.maxStock ? Math.min(100, slot.stock / slot.maxStock * 100) : 0}%` }" /></div>
        </button>
      </div>
    </section>

    <!-- 家具操作浮层 -->
    <div v-if="selectedFurniture" class="scene-modal" @click.self="selectedFurniture = null">
      <div class="scene-modal__panel">
        <div class="flex items-center gap-3">
          <img :src="furnitureImg(selectedFurniture)" :alt="selectedFurniture.furnitureName" class="h-14 w-14 rounded-xl bg-amber-50 object-contain p-1">
          <div class="flex-1">
            <h4 class="m-0 text-base font-bold text-amber-950">{{ selectedFurniture.furnitureName }}</h4>
            <div class="text-xs text-amber-700">{{ selectedFurniture.furnitureType }} · Lv.{{ selectedFurniture.level || 1 }} · 坐标 ({{ selectedFurniture.pos?.x ?? 0 }}, {{ selectedFurniture.pos?.y ?? 0 }})</div>
          </div>
          <button type="button" class="link-btn" @click="selectedFurniture = null">关闭</button>
        </div>
        <div class="flex flex-wrap items-center gap-2 pt-2">
          <BaseButton variant="primary" size="sm" :loading="busy" @click="upgradeSelected">升级家具</BaseButton>
          <BaseButton variant="secondary" size="sm" :loading="busy" @click="moveSelected(0, -1)">上移</BaseButton>
          <BaseButton variant="secondary" size="sm" :loading="busy" @click="moveSelected(0, 1)">下移</BaseButton>
          <BaseButton variant="secondary" size="sm" :loading="busy" @click="moveSelected(-1, 0)">左移</BaseButton>
          <BaseButton variant="secondary" size="sm" :loading="busy" @click="moveSelected(1, 0)">右移</BaseButton>
        </div>
      </div>
    </div>

    <!-- 菜槽操作浮层 -->
    <div v-if="selectedSlot" class="scene-modal" @click.self="selectedSlot = null">
      <div class="scene-modal__panel">
        <div class="flex items-center justify-between gap-2">
          <h4 class="m-0 text-base font-bold text-amber-950">菜槽 #{{ selectedSlot.slotId }} · {{ selectedSlot.dishName }}</h4>
          <button type="button" class="link-btn" @click="selectedSlot = null">关闭</button>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <input v-model="restockQty" type="number" min="1" placeholder="补满数量" class="h-8 w-28 border border-amber-300 rounded-lg px-2 text-sm">
          <BaseButton variant="primary" size="sm" :loading="busy" :disabled="!selectedSlot.dishId || selectedSlot.stock >= selectedSlot.maxStock" @click="submitSlotRestock">补货</BaseButton>
        </div>
        <div class="flex flex-wrap items-center gap-2 pt-1">
          <select v-model="replaceDishId" class="h-8 min-w-0 flex-1 border border-amber-300 rounded-lg bg-white px-2 text-sm">
            <option :value="undefined">选择已掌握{{ selectedSlot.kindName }}菜谱</option>
            <option v-for="r in slotMasteredChoices" :key="r.recipeId" :value="r.recipeId">{{ r.name }}（Lv.{{ r.level || 1 }}）</option>
          </select>
          <BaseButton variant="secondary" size="sm" :loading="busy" :disabled="!replaceDishId" @click="submitSlotReplace">更换上架</BaseButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.game-stage { display: flex; flex-direction: column; gap: 12px; padding: 14px; border: 1px solid #e7cfa8; border-radius: 20px; background: linear-gradient(180deg, #fff9ee 0%, #f9ebd4 100%); box-shadow: 0 10px 28px rgba(102, 65, 25, 0.08); }
.hud-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px; border: 1px solid #e6c696; border-radius: 16px; background: linear-gradient(90deg, #fffdf8, #fff1da); }
.hud-profile { display: flex; align-items: center; gap: 10px; }
.hud-badge { width: 42px; height: 42px; display: grid; place-items: center; border-radius: 12px; background: #ffe4bc; overflow: hidden; }
.hud-badge img { width: 34px; height: 34px; object-fit: contain; }
.hud-title { display: flex; align-items: center; gap: 6px; color: #4a2d16; font-size: 15px; }
.hud-lv { padding: 1px 7px; border-radius: 999px; background: #f39a3e; color: #fff; font-size: 11px; font-weight: 700; }
.hud-cuisine { padding: 1px 7px; border-radius: 999px; background: #f6e4c8; color: #8c5222; font-size: 11px; }
.hud-sub { margin-top: 2px; font-size: 12px; color: #8a694c; }
.hud-currencies { display: flex; flex-wrap: wrap; gap: 8px; }
.currency-pill { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border: 1px solid #ebd1a7; border-radius: 999px; background: #fff; font-size: 12px; color: #4a2d16; }
.currency-pill img { width: 18px; height: 18px; object-fit: contain; }
.hud-nav { display: flex; flex-wrap: wrap; gap: 6px; }
.hud-btn { height: 28px; padding: 0 10px; border: 1px solid #e4c190; border-radius: 10px; background: #fffaf2; color: #6c411d; font-size: 12px; font-weight: 600; cursor: pointer; transition: 0.15s; }
.hud-btn:hover { background: #ffe5be; }
.bubble-strip { display: flex; flex-wrap: wrap; gap: 8px; }
.scene-bubble { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; font-size: 12px; font-weight: 600; cursor: pointer; border: 1px solid transparent; transition: transform 0.12s; }
.scene-bubble:hover { transform: translateY(-1px); }
.scene-bubble--rose { background: #ffe8e8; border-color: #f6b8b8; color: #b42d2d; }
.scene-bubble--green { background: #e8f8ee; border-color: #a9dfbe; color: #1b7440; }
.scene-bubble--amber { background: #fff2d6; border-color: #f4c675; color: #9a5710; }
.scene-bubble--blue { background: #e7f2ff; border-color: #a8ccf8; color: #1e5ca8; }
.stage-grid { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: 12px; align-items: start; }
@media (max-width: 960px) { .stage-grid { grid-template-columns: 1fr; } }
.floor-canvas { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; padding: 12px; border: 2px dashed #e2be8a; border-radius: 18px; background-image: radial-gradient(#e7cca3 1px, transparent 1px); background-size: 18px 18px; background-color: #fffaf0; }
.zone-box { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid; border-radius: 14px; }
.zone-box__head { display: flex; align-items: center; gap: 6px; font-size: 13px; color: #4a2d16; }
.zone-box__head small { margin-left: auto; color: #8a694c; }
.zone-tag { padding: 1px 6px; border-radius: 6px; background: rgba(255, 255, 255, 0.85); color: #8c5222; font-size: 11px; font-weight: 600; }
.zone-empty { padding: 18px 8px; text-align: center; font-size: 12px; color: #9a7d62; }
.furn-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 8px; }
.furn-tile { position: relative; display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 8px 5px 6px; border: 1px solid #ead2af; border-radius: 12px; background: rgba(255, 255, 255, 0.9); cursor: pointer; transition: transform 0.12s, box-shadow 0.12s; }
.furn-tile:hover { transform: translateY(-2px); box-shadow: 0 6px 14px rgba(139, 86, 30, 0.14); }
.furn-tile.is-selected { border-color: #e67e22; box-shadow: 0 0 0 2px rgba(230, 126, 34, 0.25); }
.furn-tile__lv { position: absolute; top: 4px; left: 4px; padding: 0 4px; border-radius: 5px; background: #fff0d4; color: #9e5614; font-size: 10px; font-weight: 700; }
.furn-tile__img { width: 40px; height: 40px; object-fit: contain; margin-top: 4px; }
.furn-tile__fallback { font-size: 26px; line-height: 40px; margin-top: 4px; }
.furn-tile__name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; font-weight: 600; color: #4a2d16; }
.furn-tile__coord { font-size: 10px; color: #9c7d61; }
.furn-tile__order { padding: 1px 5px; border-radius: 999px; background: #fff1d6; color: #a15a14; font-size: 10px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.furn-tile__order.is-ready { background: #dcfce7; color: #15803d; font-weight: 700; }
.side-dock { display: flex; flex-direction: column; gap: 10px; }
.dock-card { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid #ead2af; border-radius: 14px; background: #fffdf9; }
.dock-card__head { display: flex; align-items: center; justify-content: space-between; font-size: 13px; color: #4a2d16; }
.dock-empty { font-size: 12px; color: #9c7d61; padding: 6px 0; }
.dock-list { display: flex; flex-direction: column; gap: 6px; }
.staff-pill { display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px 8px; border: 1px solid #f0dec1; border-radius: 10px; background: #fff8ee; font-size: 12px; cursor: pointer; text-align: left; }
.staff-pill:hover { background: #ffefd6; }
.staff-pill__role { padding: 1px 6px; border-radius: 6px; font-size: 11px; font-weight: 600; }
.staff-pill__role.is-chef { background: #ffe4cc; color: #b54708; }
.staff-pill__role.is-waiter { background: #e0f2fe; color: #0369a1; }
.staff-pill__name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #4a2d16; font-weight: 600; }
.staff-pill__swap { color: #9c7d61; font-size: 11px; }
.study-pill { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: 1px solid #f0dec1; border-radius: 10px; background: #fff8ee; }
.counter-bar { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid #ead2af; border-radius: 16px; background: #fffdf9; }
.counter-bar__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; color: #4a2d16; }
.counter-slots { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 8px; }
.counter-slot { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px; border: 1px solid #ecd4b2; border-radius: 12px; background: #fff9ef; cursor: pointer; }
.counter-slot.is-empty { border-color: #f3b2b2; background: #fff2f2; }
.counter-slot__kind { font-size: 10px; color: #9c7d61; }
.counter-slot__img { width: 42px; height: 42px; object-fit: contain; }
.counter-slot__placeholder { font-size: 24px; line-height: 42px; }
.counter-slot__name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: #4a2d16; }
.counter-slot__stock { font-size: 11px; color: #7a5c42; }
.counter-slot__bar { width: 100%; height: 5px; border-radius: 999px; background: #f0dec1; overflow: hidden; }
.counter-slot__bar > div { height: 100%; background: linear-gradient(90deg, #f59e0b, #d97706); }
.scene-modal { position: fixed; inset: 0; z-index: 90; display: grid; place-items: center; padding: 16px; background: rgba(45, 29, 14, 0.4); }
.scene-modal__panel { width: min(420px, 100%); display: flex; flex-direction: column; gap: 10px; padding: 16px; border-radius: 16px; background: #fffdf8; box-shadow: 0 20px 50px rgba(45, 29, 14, 0.25); }
.link-btn { border: 0; background: transparent; color: #b45309; font-size: 12px; font-weight: 600; cursor: pointer; }
</style>
