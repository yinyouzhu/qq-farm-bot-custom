import { ref } from 'vue'
import api from '@/api'

export interface QqLoginConfig {
  qqQrLogin: boolean
  napCatMode: 'napcat' | 'gateway'
  napCatEndpoint: string
  napCatSignature: string
}

const DEFAULT_CONFIG: QqLoginConfig = {
  qqQrLogin: false,
  napCatMode: 'napcat',
  napCatEndpoint: '',
  napCatSignature: '',
}

function normalizeConfig(input: any): QqLoginConfig {
  const src = (input && typeof input === 'object') ? input : {}
  return {
    qqQrLogin: src.qqQrLogin === true,
    napCatMode: src.napCatMode === 'gateway' ? 'gateway' : 'napcat',
    napCatEndpoint: typeof src.napCatEndpoint === 'string' ? src.napCatEndpoint : '',
    napCatSignature: typeof src.napCatSignature === 'string' ? src.napCatSignature : '',
  }
}

export function useQqLoginConfig(showAlert: (msg: string, type?: 'primary' | 'danger') => void) {
  const qqLoginConfig = ref<QqLoginConfig>({ ...DEFAULT_CONFIG })
  const qqLoginSaving = ref(false)
  const napCatTokenFileDetected = ref(false)

  async function loadQqLoginConfig() {
    try {
      const { data } = await api.get('/api/settings/login-config')
      if (data?.ok) {
        qqLoginConfig.value = normalizeConfig(data.data)
        napCatTokenFileDetected.value = data.data?.napCatTokenFileDetected === true
      }
    }
    catch (error: any) {
      showAlert(error?.response?.data?.error || error?.message || '读取 QQ 扫码配置失败', 'danger')
    }
  }

  async function saveQqLoginConfig() {
    if (qqLoginSaving.value)
      return
    qqLoginSaving.value = true
    try {
      const { data } = await api.post('/api/settings/login-config', {
        qqQrLogin: qqLoginConfig.value.qqQrLogin,
        napCatMode: qqLoginConfig.value.napCatMode,
        napCatEndpoint: qqLoginConfig.value.napCatEndpoint.trim(),
        napCatSignature: qqLoginConfig.value.napCatSignature.trim(),
      })
      if (!data?.ok)
        throw new Error(data?.error || '保存失败')
      qqLoginConfig.value = normalizeConfig(data.data)
      showAlert('QQ 扫码配置已保存')
    }
    catch (error: any) {
      showAlert(error?.response?.data?.error || error?.message || '保存 QQ 扫码配置失败', 'danger')
    }
    finally {
      qqLoginSaving.value = false
    }
  }

  return {
    qqLoginConfig,
    qqLoginSaving,
    napCatTokenFileDetected,
    loadQqLoginConfig,
    saveQqLoginConfig,
  }
}
