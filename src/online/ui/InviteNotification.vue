<template></template>

<script setup>
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElNotification } from 'element-plus/es/components/notification/index.mjs'
import 'element-plus/es/components/notification/style/css'
import { canRespondToInvite, onlineErrorMessage } from './lobbyView.js'

const props = defineProps({
  invite: { type: Object, required: true },
  lobby: { type: Object, required: true },
  connected: Boolean,
  processing: Boolean,
})
const emit = defineEmits(['accepted', 'closed'])
const busy = ref(false)
const expired = ref(false)
const error = ref('')
const canRespond = computed(() => !expired.value && canRespondToInvite(props.invite, props.lobby.getServerTime(), props.connected, busy.value || props.processing))
let notification = null
let expiryTimer = null
let mounted = false
let closing = false
let dismissed = false

function close() {
  if (closing || !mounted) return
  // A dismissed toast must keep its confirmation waiter until ACK + room arrives.
  if (busy.value) { dismissed = true; notification?.close(); return }
  closing = true
  notification?.close()
  emit('closed', props.invite.inviteId)
}

function scheduleExpiry() {
  window.clearTimeout(expiryTimer)
  const serverTime = props.lobby.getServerTime()
  const remaining = Number.isFinite(serverTime) ? props.invite.expiresAt - serverTime : 0
  expired.value = remaining <= 0
  if (expired.value) { if (!busy.value) close(); return }
  // The estimate only disables UI; it never changes the server invitation state.
  expiryTimer = window.setTimeout(scheduleExpiry, Math.min(remaining + 1, 2147483647))
}

async function respond(accept) {
  if (!canRespond.value || !canRespondToInvite(props.invite, props.lobby.getServerTime(), props.connected, busy.value || props.processing)) return
  busy.value = true
  error.value = ''
  try {
    const result = await props.lobby.respondInvite(props.invite.inviteId, accept)
    if (!mounted) return
    // Acceptance resolves only after ACK plus membership in the matching snapshot.
    if (accept && result?.room) emit('accepted', result.room)
    close()
  } catch (failure) {
    if (mounted) error.value = onlineErrorMessage(failure)
  } finally {
    busy.value = false
    if (mounted && (dismissed || expired.value || props.invite.state !== 'pending')) close()
  }
}

watch(() => [props.invite.state, props.invite.expiresAt, props.connected], () => {
  if (!mounted) return
  if ((!props.connected || props.invite.state !== 'pending') && !busy.value) close()
  else scheduleExpiry()
})
onMounted(() => {
  mounted = true
  // h() keeps player/catalog names as text; never pass untrusted HTML strings.
  notification = ElNotification({
    title: '联动邀请', duration: 0, position: 'top-right', offset: 76,
    customClass: 'online-invite-notification', showClose: true,
    message: () => h('div', { class: 'online-invite-body', 'data-testid': 'invite-notification', 'data-invite-id': props.invite.inviteId }, [
      h('p', null, `${props.invite.sender.displayName}用户邀请您玩${props.invite.gameTitle}游戏。`),
      error.value ? h('p', { class: 'online-invite-error', role: 'status' }, error.value) : null,
      h('div', { class: 'online-invite-actions' }, [
        h('button', { type: 'button', disabled: !canRespond.value, onClick: () => respond(true), 'data-testid': 'invite-accept', 'data-invite-id': props.invite.inviteId }, busy.value ? '处理中…' : '接受'),
        h('button', { type: 'button', disabled: !canRespond.value, onClick: () => respond(false), 'data-testid': 'invite-decline', 'data-invite-id': props.invite.inviteId }, '拒绝'),
      ]),
    ]),
    onClose: close,
  })
  scheduleExpiry()
})
onBeforeUnmount(() => {
  mounted = false
  window.clearTimeout(expiryTimer)
  notification?.close()
})
</script>

<style>
.online-invite-notification {
  /* Element Plus 2.x reads the overlay token for the notification surface. */
  --el-bg-color-overlay: #0f0f16;
  --el-notification-border-color: #1f1f2e;
  --el-notification-title-color: #e6edf3;
  --el-notification-content-color: rgba(230, 237, 243, 0.78);
  --online-invite-accent: #40b4ff;
  width: min(330px, calc(100vw - 32px));
  padding: 14px;
  font-family: inherit;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
}
html:has(.site-layout.is-daytime) .online-invite-notification {
  --el-bg-color-overlay: #fff;
  --el-notification-border-color: #e1e5ed;
  --el-notification-title-color: #1f2937;
  --el-notification-content-color: #667085;
  --online-invite-accent: #087dbb;
}
.online-invite-notification .el-notification__group { margin-left: 0; margin-right: 14px; }
.online-invite-notification .el-notification__title { font-size: 15px; }
.online-invite-notification .el-notification__content { margin-top: 8px; font-size: 14px; text-align: left; }
.online-invite-body p { margin: 0; overflow-wrap: anywhere; line-height: 1.6; }
.online-invite-body .online-invite-error { margin-top: 8px; }
.online-invite-actions { display: flex; gap: 12px; margin-top: 12px; }
.online-invite-actions button { padding: 4px 12px; border: 1px solid currentColor; border-radius: 5px; color: var(--online-invite-accent); background: transparent; font: inherit; cursor: pointer; }
.online-invite-actions button:disabled { opacity: 0.5; cursor: default; }
.online-invite-actions button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
</style>
