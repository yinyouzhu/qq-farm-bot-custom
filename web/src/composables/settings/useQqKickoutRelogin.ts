import type { Ref } from 'vue'
import { ref, watch } from 'vue'
import api from '@/api'

export interface QqKickoutReloginConfig {
  enabled: boolean
  delayMinutes: number
  dailyLimit: number
  validUntil: string
}

export interface QqKickoutReloginStatus {
  enabled: boolean
  gatewayReady: boolean
  isQqAccount: boolean
  pending: boolean
  nextRunAt: number
  attemptsToday: number
  failures: number
  blocked: boolean
}

const DEFAULT_CONFIG: QqKickoutReloginConfig = {
  enabled: false,
  delayMinutes: 0,
  dailyLimit: 5,
  validUntil: '',
}

function normalizeConfig(input: any): QqKickoutReloginConfig {
  const src = (input && typeof input === 'object') ? input : {}
  const delay = Math.trunc(Number(src.delayMinutes))
  const limit = Math.trunc(Number(src.dailyLimit))
  return {
    enabled: src.enabled === true,
    delayMinutes: Number.isFinite(delay) && delay >= 0 ? Math.min(4320, delay) : DEFAULT_CONFIG.delayMinutes,
    dailyLimit: Number.isFinite(limit) && limit >= 0 ? Math.min(999, limit) : DEFAULT_CONFIG.dailyLimit,
    validUntil: typeof src.validUntil === 'string' ? src.validUntil : '',
  }
}

export function useQqKickoutRelogin(options: {
  currentAccountId: Ref<string | number | null | undefined>
  showAlert: (message: string, type?: 'primary' | 'danger') => void
}) {
  const qqKickoutReloginConfig = ref<QqKickoutReloginConfig>({ ...DEFAULT_CONFIG })
  const qqKickoutReloginStatus = ref<QqKickoutReloginStatus | null>(null)
  const qqKickoutReloginError = ref('')
  const qqKickoutReloginSaving = ref(false)
  let statusSeq = 0

  async function loadStatus() {
    const seq = ++statusSeq
    const accountId = String((options.currentAccountId.value as any) ?? '')
    const headers = accountId ? { 'x-account-id': accountId } : {}
    try {
      const { data } = await api.get('/api/settings/qq-reconnect/status', { headers })
      if (seq !== statusSeq)
        return
      if (data?.ok) {
        qqKickoutReloginStatus.value = data.data
        qqKickoutReloginError.value = ''
      }
    }
    catch (error: any) {
      if (seq !== statusSeq)
        return
      qqKickoutReloginStatus.value = null
      qqKickoutReloginError.value = error?.response?.data?.error || error?.message || '读取 QQ 自动连回状态失败'
    }
  }

  async function loadQqKickoutRelogin() {
    try {
      const { data } = await api.get('/api/settings/login-config')
      if (data?.ok)
        qqKickoutReloginConfig.value = normalizeConfig(data.data?.qqKickoutRelogin)
      await loadStatus()
    }
    catch (error: any) {
      options.showAlert(error?.response?.data?.error || error?.message || '读取 QQ 自动连回设置失败', 'danger')
    }
  }

  async function saveQqKickoutRelogin() {
    if (qqKickoutReloginSaving.value)
      return
    qqKickoutReloginSaving.value = true
    try {
      const { data } = await api.post('/api/settings/login-config', { qqKickoutRelogin: qqKickoutReloginConfig.value })
      if (!data?.ok)
        throw new Error(data?.error || '保存失败')
      qqKickoutReloginConfig.value = normalizeConfig(data.data?.qqKickoutRelogin)
      await loadStatus()
      options.showAlert('QQ 被踢自动连回设置已保存')
    }
    catch (error: any) {
      options.showAlert(error?.response?.data?.error || error?.message || '保存 QQ 自动连回设置失败', 'danger')
    }
    finally {
      qqKickoutReloginSaving.value = false
    }
  }

  watch(() => options.currentAccountId.value, () => {
    void loadStatus()
  })

  return {
    qqKickoutReloginConfig,
    qqKickoutReloginStatus,
    qqKickoutReloginError,
    qqKickoutReloginSaving,
    loadQqKickoutRelogin,
    saveQqKickoutRelogin,
  }
}
