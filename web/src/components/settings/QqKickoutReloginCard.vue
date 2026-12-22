<script setup lang="ts">
import { computed } from 'vue'
import type { QqKickoutReloginConfig, QqKickoutReloginStatus } from '@/composables/settings/useQqKickoutRelogin'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'

const props = defineProps<{
  saving: boolean
  status: QqKickoutReloginStatus | null
  error?: string | null
}>()

const emit = defineEmits<{
  save: []
}>()

const config = defineModel<QqKickoutReloginConfig>('config', { required: true })

const nextRunText = computed(() => {
  const ts = Number(props.status?.nextRunAt) || 0
  return ts ? ` · 下次 ${new Date(ts).toLocaleString()}` : ''
})

const statusLabel = computed(() => {
  if (props.error)
    return '自动连回状态读取失败'
  if (props.status?.blocked)
    return '已达每日上限或连续失败熔断'
  if (props.status?.enabled === false)
    return '自动连回已关闭'
  if (!props.status)
    return '状态读取中'
  if (!props.status.gatewayReady)
    return '请先在系统配置中切换为「外部 NapCat 网关」并填写地址与签名'
  if (props.status.pending)
    return `已排程自动连回${nextRunText.value}`
  return '外部桥接网关已就绪'
})

const statusTone = computed(() => {
  if (props.error || props.status?.blocked)
    return 'text-red-700 bg-red-50 dark:bg-red-900/30 dark:text-red-300'
  if (!props.status || props.status?.enabled === false)
    return 'text-gray-500 bg-gray-100 dark:bg-gray-700 dark:text-gray-300'
  if (!props.status.gatewayReady)
    return 'text-amber-700 bg-amber-50 dark:bg-amber-900/30 dark:text-amber-300'
  return 'text-green-700 bg-green-50 dark:bg-green-900/30 dark:text-green-300'
})
</script>

<template>
  <div class="border border-gray-200 rounded-lg bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h4 class="flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
        <div class="i-carbon-renew" />
        QQ 被踢自动连回（外部桥接网关）
      </h4>
      <span class="rounded-full px-2 py-1 text-xs font-medium" :class="statusTone">
        {{ statusLabel }}
      </span>
    </div>

    <div class="space-y-3">
      <p v-if="error" class="text-xs text-red-600 dark:text-red-400">
        {{ error }}
      </p>
      <div class="flex flex-wrap items-center gap-3">
        <BaseSwitch v-model="config.enabled" label="启用" />
        <p class="text-xs text-gray-500 dark:text-gray-400">
          仅在「系统配置 → QQ 扫码登录」选择「外部 NapCat 网关（/api/qq/*）」时生效。被顶掉后自动向外部网关 POST /api/qq/miniapp/code 获取新 Code 重登。
        </p>
      </div>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <BaseInput
          v-model.number="config.delayMinutes"
          label="重登延迟 (分钟)"
          type="number"
          min="0"
          max="4320"
          placeholder="0=默认递增退避 (5m→30m→1h→3h)"
        />
        <BaseInput
          v-model.number="config.dailyLimit"
          label="每日自动连回次数"
          type="number"
          min="0"
          max="999"
          placeholder="0=不限"
        />
      </div>

      <div class="flex justify-end border-t pt-3 dark:border-gray-700">
        <BaseButton size="sm" :loading="saving" @click="emit('save')">
          保存 QQ 自动连回设置
        </BaseButton>
      </div>
    </div>
  </div>
</template>
