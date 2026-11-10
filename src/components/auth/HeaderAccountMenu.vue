<template>
  <div ref="menuRoot" class="header-account" @keydown.esc.stop.prevent="closeMenu(true)" @focusout="onFocusOut">
    <button
      ref="trigger"
      class="account-trigger"
      type="button"
      :aria-label="isLoggedIn ? '打开账户信息' : '打开登录菜单'"
      :aria-expanded="isOpen"
      :aria-controls="panelId"
      @click="toggleMenu"
    >
      <UserAvatar :src="avatarUrl" />
    </button>

    <section v-if="isOpen" :id="panelId" ref="panel" class="account-panel" role="region" aria-label="账户菜单">
      <template v-if="isLoggedIn">
        <div class="account-summary">
          <div class="account-profile-avatar"><UserAvatar :src="avatarUrl" /></div>
          <div class="account-summary-text">
            <p class="account-name">{{ displayName }}</p>
            <p class="account-status">已登录</p>
          </div>
        </div>
        <dl v-if="accountDetails.length" class="account-details">
          <div v-for="item in accountDetails" :key="item.label">
            <dt>{{ item.label }}</dt>
            <dd>{{ item.value }}</dd>
          </div>
        </dl>
        <p v-else class="account-empty">暂无个人资料</p>
        <button class="account-logout" type="button" @click="signOut">退出登录</button>
      </template>

      <template v-else>
        <p class="account-welcome">欢迎来到 YuShuai</p>
        <p class="account-hint">登录后查看账户信息</p>
        <div class="account-actions">
          <RouterLink class="account-login" :to="loginDestination" @click="closeMenu()">登录</RouterLink>
          <button class="account-register" type="button" @click="registrationNotice = true">注册</button>
        </div>
        <p v-if="registrationNotice" class="account-notice" role="status">注册暂未开放</p>
      </template>
    </section>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useAuthSession } from '@/composables/useAuthSession.js'
import UserAvatar from './UserAvatar.vue'

const route = useRoute()
const { isLoggedIn, profile, logout } = useAuthSession()
const menuRoot = ref(null)
const trigger = ref(null)
const panel = ref(null)
const isOpen = ref(false)
const registrationNotice = ref(false)
const panelId = `account-panel-${useId()}`

function text(value) { return typeof value === 'string' ? value.trim() : '' }

const avatarUrl = computed(() => text(profile.value?.avatarUrl))
const displayName = computed(() => text(profile.value?.nickName) || text(profile.value?.userName) || '已登录用户')
const accountDetails = computed(() => [
  { label: '账号', value: text(profile.value?.userName) },
  { label: '邮箱', value: text(profile.value?.email) },
  { label: '手机号', value: text(profile.value?.phone) },
].filter(item => item.value))
const loginDestination = computed(() => ({ name: 'Login', query: { redirect: route.fullPath } }))

async function toggleMenu() {
  if (isOpen.value) return closeMenu()
  registrationNotice.value = false
  isOpen.value = true
  await nextTick()
  panel.value?.querySelector('a, button')?.focus()
}

function closeMenu(restoreFocus = false) {
  isOpen.value = false
  registrationNotice.value = false
  if (restoreFocus) trigger.value?.focus()
}

function onPointerDown(event) {
  if (!menuRoot.value?.contains(event.target)) closeMenu()
}

function onFocusOut(event) {
  // Clicking selectable profile text can blur a button without leaving the panel.
  if (event.relatedTarget && !menuRoot.value?.contains(event.relatedTarget)) closeMenu()
}

function signOut() {
  logout()
  closeMenu(true)
}

watch(() => route.fullPath, () => closeMenu())
watch(isLoggedIn, () => closeMenu())

onMounted(() => document.addEventListener('pointerdown', onPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onPointerDown))
</script>

<style scoped>
.header-account { position: relative; flex: 0 0 auto; }

.account-trigger {
  display: block;
  width: 38px;
  height: 38px;
  padding: 2px;
  border: 1px solid var(--site-border);
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  transition: border-color 0.2s ease;
}

.account-trigger:hover,
.account-trigger[aria-expanded='true'] { border-color: var(--site-accent); }

.account-trigger:focus-visible,
.account-panel a:focus-visible,
.account-panel button:focus-visible {
  outline: 2px solid var(--site-accent);
  outline-offset: 3px;
}

.account-panel {
  position: absolute;
  top: calc(100% + 16px);
  right: 0;
  width: min(272px, calc(100vw - 32px));
  padding: 20px;
  border: 1px solid var(--site-border);
  border-radius: 14px;
  background: var(--site-header-background);
  color: var(--site-text);
  box-shadow: 0 14px 40px rgb(0 0 0 / 16%);
  font-size: 14px;
  line-height: 1.5;
}

.account-panel p { margin: 0; }
.account-summary { display: flex; align-items: center; gap: 12px; }
.account-profile-avatar { width: 44px; height: 44px; flex: 0 0 auto; }
.account-summary-text { min-width: 0; }
.account-name { font-weight: 600; overflow-wrap: anywhere; }
.account-status { color: var(--site-muted); font-size: 12px; margin-top: 2px !important; }

.account-details { display: grid; gap: 8px; margin: 18px 0; }
.account-details > div { display: grid; grid-template-columns: 44px minmax(0, 1fr); gap: 12px; }
.account-details dt { color: var(--site-muted); font-size: 12px; }
.account-details dd { margin: 0; overflow-wrap: anywhere; font-size: 13px; }
.account-empty { padding-block: 16px; color: var(--site-muted); font-size: 13px; }
.account-welcome { font-weight: 600; }
.account-hint { margin-top: 4px !important; color: var(--site-muted); font-size: 12px; }
.account-actions { display: flex; gap: 10px; margin-top: 18px; }

.account-login,
.account-register,
.account-logout {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 16px;
  border: 1px solid var(--site-border);
  border-radius: 8px;
  background: transparent;
  color: var(--site-text);
  font: inherit;
  text-decoration: none;
  cursor: pointer;
}

.account-login { flex: 1; border-color: var(--site-accent); background: var(--site-accent); color: #fff; }
.account-register { flex: 1; }
.account-logout { width: 100%; color: var(--site-muted); }
.account-register:hover,
.account-logout:hover { border-color: var(--site-accent); color: var(--site-accent); }
.account-login:hover { filter: brightness(1.1); }
.account-notice { margin-top: 12px !important; color: var(--site-muted); font-size: 12px; }

@media (max-width: 560px) {
  .account-trigger { width: 34px; height: 34px; }
  .account-panel { top: calc(100% + 18px); }
}
</style>
