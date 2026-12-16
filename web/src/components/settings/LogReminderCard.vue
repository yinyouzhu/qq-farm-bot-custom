<script setup lang="ts">
import type { LogReminderConfig } from '@/stores/setting'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'

defineProps<{
  channelOptions: { label: string, value: string | number }[]
  saving: boolean
  testing: boolean
}>()

const emit = defineEmits<{
  test: []
  save: []
}>()

const config = defineModel<LogReminderConfig>('config', { required: true })
</script>

<template>
  <div class="border border-gray-200 rounded-lg bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h4 class="flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
        <div class="i-carbon-document-export" />
        运行日志提醒
      </h4>
      <span
        class="rounded-full px-2 py-1 text-xs font-medium"
        :class="config.enabled ? 'text-green-700 bg-green-50 dark:bg-green-900/30 dark:text-green-300' : 'text-gray-500 bg-gray-100 dark:bg-gray-700 dark:text-gray-300'"
      >
        {{ config.enabled ? '已开启' : '未开启' }}
      </span>
    </div>

    <div class="space-y-3">
      <div class="flex flex-wrap items-center gap-3">
        <BaseSwitch v-model="config.enabled" label="启用全量日志推送" />
        <p class="text-xs text-gray-500 dark:text-gray-400">
          开启后，系统与各账号产生的每条运行日志都会按队列依次推送到下方配置的渠道。
        </p>
      </div>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <BaseSelect
          v-model="config.channel"
          label="推送渠道"
          :options="channelOptions"
        />
        <BaseInput
          v-model="config.title"
          label="推送标题"
          type="text"
          placeholder="运行日志提醒"
        />
      </div>

      <template v-if="config.channel === 'smtp'">
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          <BaseInput v-model="config.smtpHost" label="SMTP 服务器地址" type="text" placeholder="如 smtp.qq.com" />
          <BaseInput v-model.number="config.smtpPort" label="SMTP 端口" type="number" min="1" max="65535" placeholder="465" />
          <BaseInput v-model="config.smtpUser" label="邮箱账号" type="text" placeholder="发件人邮箱地址" />
          <BaseInput v-model="config.smtpPass" label="授权码" type="password" placeholder="SMTP 授权码" />
          <BaseInput v-model="config.senderName" label="发件人名称" type="text" placeholder="发件人显示名称" />
          <BaseInput v-model="config.recipientEmail" label="收件人邮箱" type="text" placeholder="接收通知的邮箱地址" />
        </div>
      </template>

      <template v-else>
        <BaseInput
          v-model="config.endpoint"
          label="接口地址"
          type="text"
          :disabled="config.channel !== 'webhook' && config.channel !== 'feishu' && config.channel !== 'dingtalk'"
          :placeholder="config.channel === 'feishu'
            ? '飞书填写完整 Webhook 地址，或留空并在下方填 Token'
            : config.channel === 'dingtalk'
              ? '钉钉填写完整 Webhook 地址，或留空并在下方填 access_token'
              : 'Webhook 渠道填写接口地址'"
        />

        <BaseInput
          v-model="config.token"
          label="Token"
          type="text"
          :placeholder="config.channel === 'feishu'
            ? '填写飞书 Hook Token 或完整 Webhook 地址（若已填接口地址可留空）'
            : '接收端 token'"
        />

        <BaseInput
          v-if="config.channel === 'feishu' || config.channel === 'dingtalk'"
          v-model="config.secret"
          label="签名密钥 (Secret，可选)"
          type="password"
          placeholder="若机器人开启了签名校验，请填写加签密钥"
        />
      </template>
    </div>

    <div class="mt-4 flex justify-end gap-2 border-t pt-3 dark:border-gray-700">
      <BaseButton
        variant="secondary"
        size="sm"
        :loading="testing"
        :disabled="saving"
        @click="emit('test')"
      >
        测试通知
      </BaseButton>
      <BaseButton
        variant="primary"
        size="sm"
        :loading="saving"
        :disabled="testing"
        @click="emit('save')"
      >
        保存日志提醒设置
      </BaseButton>
    </div>
  </div>
</template>
