<template>
  <section class="blog-page blog-unlock">
    <div class="unlock-card">
      <div class="unlock-mark" aria-hidden="true"><ElIcon :size="26"><Lock /></ElIcon></div>
      <h1>验证管理密码</h1>
      <p v-if="checking" class="unlock-status" role="status">正在确认验证状态…</p>
      <template v-else>
        <ElAlert v-if="notConfigured" title="文章管理密码尚未配置" description="请先在后端配置管理密码，完成后再回来验证。" type="warning" :closable="false" show-icon />
        <form v-else class="unlock-form" @submit.prevent="submit">
          <div class="password-boxes" :class="{ 'is-disabled': submitting, 'has-error': error }">
            <input id="blog-management-password" ref="passwordInput" v-model="password" class="password-input" name="password" type="password" inputmode="numeric" autocomplete="current-password" :maxlength="passwordLength" aria-label="管理密码" :aria-invalid="Boolean(error)" :aria-describedby="error ? 'blog-password-error' : undefined" :disabled="submitting" @input="onInput" @focus="focused = true; updateSelection()" @blur="focused = false" @select="updateSelection" @keyup="updateSelection" @pointerdown="selectBox" />
            <span v-for="index in passwordLength" :key="index" class="password-box" :class="{ 'is-active': focused && activeBox === index - 1 }" aria-hidden="true">{{ password[index - 1] ? '●' : '' }}</span>
          </div>
          <p v-if="error" id="blog-password-error" class="unlock-error" role="alert">{{ error }}</p>
          <ElButton class="unlock-submit" type="primary" size="large" native-type="submit" :loading="submitting" :disabled="password.length !== passwordLength || submitting">{{ submitting ? '正在验证…' : '验证并进入' }}<ElIcon v-if="!submitting"><ArrowRight /></ElIcon></ElButton>
        </form>
        <ElButton v-if="notConfigured" class="unlock-recheck" :loading="checking" @click="check">重新检查配置</ElButton>
      </template>
      <RouterLink class="unlock-back" to="/blog"><ElIcon><ArrowLeft /></ElIcon>返回博客</RouterLink>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ElAlert, ElButton, ElIcon } from 'element-plus'
import { ArrowLeft, ArrowRight, Lock } from '@element-plus/icons-vue'
import { authorAccessState, authorDestination, refreshAuthorAccess, unlockAuthorAccess } from '@/blog/data/access.js'
import '@/blog/styles/blog.css'

const route = useRoute(), router = useRouter()
const password = ref(''), passwordInput = ref(), error = ref('')
const passwordLength = 4
const focused = ref(false), activeBox = ref(0)
const checking = ref(true), submitting = ref(false), notConfigured = ref(false)
const destination = computed(() => authorDestination(route.query.redirect))
function updateSelection() {
  activeBox.value = Math.min(passwordInput.value?.selectionStart ?? password.value.length, passwordLength - 1)
}
function onInput() {
  error.value = ''
  updateSelection()
}
function selectBox(event) {
  if (submitting.value) return
  event.preventDefault()
  const input = passwordInput.value
  const bounds = input.getBoundingClientRect()
  const index = Math.min(passwordLength - 1, Math.max(0, Math.floor((event.clientX - bounds.left) / (bounds.width / passwordLength))))
  const start = Math.min(index, password.value.length)
  input.focus()
  input.setSelectionRange(start, Math.min(start + 1, password.value.length))
  updateSelection()
}
async function check() {
  checking.value = true; error.value = ''
  try {
    if (await refreshAuthorAccess({ force: true })) { await router.replace(destination.value); return }
    notConfigured.value = authorAccessState.value.passwordConfigured === false
    error.value = authorAccessState.value.error
  } finally {
    checking.value = false
    await nextTick(); passwordInput.value?.focus()
  }
}
async function submit() {
  if (password.value.length !== passwordLength || submitting.value) return
  submitting.value = true; error.value = ''
  try {
    if (!await unlockAuthorAccess(password.value)) throw new Error('验证未完成，请重新输入密码。')
    password.value = ''
    await router.replace(destination.value)
  } catch (cause) {
    notConfigured.value = cause.code === 'PASSWORD_NOT_CONFIGURED'
    error.value = cause.code === 'PASSWORD_INVALID' ? '管理密码不正确，请重新输入。'
      : cause.code === 'TOO_MANY_ATTEMPTS' ? '尝试次数较多，请稍后再试。'
        : cause.message || '验证失败，请稍后重试。'
  } finally {
    submitting.value = false
    await nextTick(); passwordInput.value?.focus()
    if (error.value) passwordInput.value?.select()
  }
}
document.title = '管理验证 · YuShuai'
check()
</script>

<style scoped>
.blog-unlock{display:grid;place-items:center;min-height:68vh;padding:38px 0 64px}
.unlock-card{width:min(100%,440px);box-sizing:border-box;padding:40px;border:1px solid var(--site-border);border-radius:20px;background:linear-gradient(145deg,color-mix(in srgb,var(--site-accent,#40b4ff) 4%,var(--site-background)),var(--site-background));box-shadow:0 16px 60px color-mix(in srgb,var(--site-heading) 4%,transparent)}
.unlock-mark{display:grid;place-items:center;width:54px;height:54px;border-radius:16px;color:var(--site-accent,#40b4ff);background:color-mix(in srgb,var(--site-accent,#40b4ff) 10%,transparent);margin:0 auto 22px}
.unlock-card h1{font-size:28px;letter-spacing:-.025em;text-align:center;margin-bottom:32px}
.unlock-form{display:flex;flex-direction:column;gap:18px}
.password-boxes{position:relative;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;width:min(100%,292px);margin:0 auto 4px}
.password-input{position:absolute;inset:0;z-index:1;box-sizing:border-box;width:100%;height:100%;padding:0;border:0;outline:none;background:transparent;color:transparent;caret-color:transparent;-webkit-text-fill-color:transparent;font-size:16px;cursor:text}
.password-input::selection{background:transparent}
.password-box{display:grid;place-items:center;aspect-ratio:1;box-sizing:border-box;border:1px solid var(--site-border);border-radius:4px;background:var(--site-background);color:var(--site-heading);font-size:18px;pointer-events:none;transition:border-color .15s,box-shadow .15s}
.password-box.is-active{border-color:var(--site-accent);box-shadow:0 0 0 1px var(--site-accent)}
.password-boxes.has-error .password-box{border-color:var(--el-color-danger)}
.password-boxes.is-disabled{opacity:.6}
.unlock-error{margin:0;font-size:13px;line-height:1.7;color:var(--el-color-danger);text-align:center}
.unlock-submit{width:100%;margin-top:7px;min-height:44px;border-radius:9px;font-weight:600}
.unlock-submit .el-icon{margin-left:9px}
.unlock-back{display:flex;justify-content:center;align-items:center;gap:7px;width:fit-content;margin:26px auto 0;color:var(--site-muted);text-decoration:none;font-size:13px}
.unlock-back:hover{color:var(--site-accent)}
.unlock-status{font-size:14px;color:var(--site-muted);padding:18px 0;text-align:center}
.unlock-recheck{margin-top:16px;width:100%}
@media(max-width:560px){.blog-unlock{min-height:62vh;padding:18px 0 42px}.unlock-card{padding:28px 24px;border-radius:16px}.unlock-card h1{font-size:25px}.password-boxes{gap:10px}}
</style>
