<script setup lang="ts">
import type { QqLoginConfig } from '@/composables/settings/useQqLoginConfig'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'

defineProps<{
  saving: boolean
  tokenFileDetected?: boolean
}>()

const emit = defineEmits<{
  save: []
}>()

const config = defineModel<QqLoginConfig>('config', { required: true })

const modeOptions = [
  { label: 'NapCat 直连（WebUI + OpenAuth 插件）', value: 'napcat' as const },
  { label: '外部 NapCat 网关（/api/qq/*）', value: 'gateway' as const },
]
</script>

<template>
  <div class="border border-gray-200 rounded-lg bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h4 class="flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
        <div class="i-carbon-qr-code" />
        QQ 扫码登录（NapCat）
      </h4>
      <span
        class="rounded-full px-2 py-1 text-xs font-medium"
        :class="config.qqQrLogin ? 'text-green-700 bg-green-50 dark:bg-green-900/30 dark:text-green-300' : 'text-gray-500 bg-gray-100 dark:bg-gray-700 dark:text-gray-300'"
      >
        {{ config.qqQrLogin ? '已开启' : '未开启' }}
      </span>
    </div>

    <div class="space-y-3">
      <div class="flex flex-wrap items-center gap-3">
        <BaseSwitch v-model="config.qqQrLogin" label="启用 QQ 扫码登录" />
        <p class="text-xs text-gray-500 dark:text-gray-400">
          开启后，添加/编辑账号弹窗将显示「QQ 扫码」标签页。需先启动 NapCat（含 qq-miniapp-openauth 插件）或外部 NapCat 网关。
        </p>
      </div>

      <div class="flex flex-col gap-1.5">
        <label class="text-sm text-gray-700 font-medium dark:text-gray-300">连接模式</label>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="option in modeOptions"
            :key="option.value"
            type="button"
            class="rounded-lg px-3 py-1.5 text-sm transition-all"
            :class="config.napCatMode === option.value
              ? 'text-white shadow-sm'
              : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600'"
            :style="config.napCatMode === option.value ? { backgroundColor: 'var(--theme-primary)' } : {}"
            @click="config.napCatMode = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <BaseInput
          v-model="config.napCatEndpoint"
          :label="config.napCatMode === 'gateway' ? '网关地址' : 'NapCat WebUI 地址'"
          type="text"
          :placeholder="config.napCatMode === 'gateway' ? 'http://127.0.0.1:8080' : 'http://127.0.0.1:6099 或 http://napcat:6099'"
        />
        <BaseInput
          v-model="config.napCatSignature"
          :label="config.napCatMode === 'gateway' ? '接口签名 (X-API-Signature)' : 'NapCat WebUI Token'"
          type="password"
          :placeholder="config.napCatMode === 'napcat' && tokenFileDetected ? '已检测到本地 Token 文件，可留空自动读取' : '填写 Token 或签名'"
        />
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span class="text-xs text-gray-500 dark:text-gray-400">
          {{ config.napCatMode === 'napcat'
            ? 'Docker 使用 --profile napcat 启动时，地址填 http://napcat:6099，Token 会从共享目录自动读取。'
            : '外部网关需提供 /api/qq/login/qrcode、status、miniapp/code 与 logout 接口。' }}
        </span>
        <BaseButton size="sm" :loading="saving" @click="emit('save')">
          保存 QQ 扫码配置
        </BaseButton>
      </div>
    </div>
  </div>
</template>
