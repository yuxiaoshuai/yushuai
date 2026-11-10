<template>
  <div class="login-page">
    <header class="login-header">
      <RouterLink class="login-brand" to="/" aria-label="于舒爱 home">
        <img :src="siteBrandLogo" width="32" height="32" alt="" />
        <span>于舒爱</span>
      </RouterLink>
    </header>

    <main class="login-main">
      <section class="login-card" aria-labelledby="login-title">
        <div class="login-mail-icon" aria-hidden="true"><ElIcon><Message /></ElIcon></div>
        <!-- <h1 id="login-title" class="login-title">于舒爱</h1> -->
        <EmailLoginForm
          ref="loginForm"
          v-model:email="email"
          :code="code"
          :busy="isBusy"
          :sending="sending"
          :logging-in="submitting || navigating"
          :can-submit="canSubmit"
          :remaining-seconds="remainingSeconds"
          :send-button-text="sendButtonText"
          :error="error"
          @code-input="onCodeInput"
          @code-paste="onCodePaste"
          @send-code="onSendCode"
          @submit="onSubmit"
        />
      </section>
    </main>

    <footer class="login-footer"><SiteCopyright /></footer>
  </div>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useEmailLogin } from '@/composables/useEmailLogin.js'
import { clearMe, setMe, setToken } from '@/utils/auth'
import { ElIcon } from 'element-plus'
import { ElNotification } from 'element-plus/es/components/notification/index.mjs'
import { Message } from '@element-plus/icons-vue'
import EmailLoginForm from '@/components/auth/EmailLoginForm.vue'
import SiteCopyright from '@/components/site/SiteCopyright.vue'
import siteBrandLogo from '@/assets/site-brand-logo.webp?inline'
import 'element-plus/es/components/notification/style/css'
import 'element-plus/es/components/icon/style/css'

const router = useRouter()
const route = useRoute()
const loginForm = ref(null)
const navigating = ref(false)
const {
  email, code, sending, submitting, remainingSeconds, hasSentCode,
  busy, canSubmit, error, requestCode, submitLogin, updateCode,
} = useEmailLogin()
const isBusy = computed(() => busy.value || navigating.value)
const sendButtonText = computed(() => {
  if (sending.value) return '发送中...'
  if (remainingSeconds.value > 0) return `重新发送(${remainingSeconds.value}s)`
  return hasSentCode.value ? '重新发送' : '获取验证码'
})

function getRedirectPath() {
  const path = route.query.redirect
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') ? path : '/'
}

function onCodeInput(event) {
  updateCode(event.target.value)
  event.target.value = code.value
}

function onCodePaste(event) {
  if (isBusy.value || !event.clipboardData) return
  event.preventDefault()
  const input = event.target
  const digits = event.clipboardData.getData('text').replace(/\D/g, '')
  input.setRangeText(digits, input.selectionStart, input.selectionEnd, 'end')
  updateCode(input.value)
  input.value = code.value
}

async function onSendCode() {
  if (isBusy.value) return
  if (await requestCode()) {
    ElNotification({
      title: '验证码已发送',
      message: '请查收邮箱。',
      type: 'success',
      position: 'top-right',
      duration: 4500,
      showClose: true,
      offset: 20,
      customClass: 'email-login-notification',
    })
    await nextTick()
    loginForm.value?.focusCode()
  }
}

async function onSubmit() {
  if (isBusy.value) return
  const response = await submitLogin()
  if (!response) return
  const result = response.data || response
  const token = result.token || result.accessToken || result.jwt
  if (typeof token !== 'string' || !token.trim()) {
    error.value = '登录暂不可用，请稍后重试'
    return
  }

  navigating.value = true
  try {
    const me = result.me || result.user || result.profile
    if (me) setMe(me)
    else clearMe()
    setToken(token)
    await router.push(getRedirectPath())
  } catch (cause) {
    error.value = cause?.message || '登录失败，请稍后重试'
  } finally {
    navigating.value = false
  }
}
</script>

<style scoped src="./login.css"></style>
<style src="./login-notification.css"></style>
