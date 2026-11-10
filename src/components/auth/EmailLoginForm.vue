<template>
  <ElForm class="email-login-form" novalidate @submit.prevent="emit('submit')">
    <ElFormItem class="login-field">
      <ElInput
        id="login-email"
        v-model.trim="email"
        type="email"
        placeholder="you@example.com"
        aria-label="邮箱地址"
        autocomplete="email"
        inputmode="email"
        maxlength="254"
        spellcheck="false"
        autocapitalize="none"
        :readonly="busy"
        :validate-event="false"
        autofocus
      />
    </ElFormItem>

    <ElFormItem class="login-field code-field">
      <ElInput
        id="login-code"
        ref="codeInput"
        :model-value="code"
        type="text"
        placeholder="6 位数字验证码"
        aria-label="邮箱验证码"
        inputmode="numeric"
        autocomplete="one-time-code"
        maxlength="6"
        pattern="[0-9]{6}"
        :readonly="busy"
        :validate-event="false"
        @input.capture="emit('code-input', $event)"
        @paste="emit('code-paste', $event)"
      >
        <template #suffix>
          <ElButton
            class="send-code-button"
            native-type="button"
            text
            :disabled="busy || remainingSeconds > 0"
            :loading="sending"
            :aria-busy="sending"
            @click="emit('send-code')"
          >
            {{ sendButtonText }}
          </ElButton>
        </template>
      </ElInput>
    </ElFormItem>

    <ElButton
      class="login-button"
      type="primary"
      native-type="submit"
      :disabled="busy || !canSubmit"
      :loading="loggingIn"
      :aria-busy="loggingIn"
      :auto-insert-space="false"
    >
      <span>{{ loggingIn ? '登录中...' : '登录' }}</span>
      <ElIcon class="login-arrow" aria-hidden="true"><Right /></ElIcon>
    </ElButton>

    <div class="login-feedback">
      <p v-if="error" class="login-error" role="alert">{{ error }}</p>
    </div>
  </ElForm>
</template>

<script setup>
import { ref } from 'vue'
import { ElButton, ElForm, ElFormItem, ElIcon, ElInput } from 'element-plus'
import { Right } from '@element-plus/icons-vue'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/icon/style/css'
import 'element-plus/es/components/input/style/css'

const email = defineModel('email', { type: String, required: true })
defineProps({
  code: { type: String, required: true },
  busy: Boolean,
  sending: Boolean,
  loggingIn: Boolean,
  canSubmit: Boolean,
  remainingSeconds: { type: Number, required: true },
  sendButtonText: { type: String, required: true },
  error: { type: String, default: '' },
})
const emit = defineEmits(['submit', 'send-code', 'code-input', 'code-paste'])
const codeInput = ref(null)

// Forward the native input/paste events so the page keeps its existing handlers.
function focusCode() { codeInput.value?.focus() }
defineExpose({ focusCode })
</script>

<style scoped>
.email-login-form {
  --el-color-primary: var(--login-primary);
  --el-text-color-regular: var(--login-text);
  --el-text-color-placeholder: var(--login-placeholder);
  --el-border-color: var(--login-border);
  --el-border-radius-base: var(--login-control-radius);
  --el-fill-color-blank: #fff;
  --el-font-size-base: 14px;
}

.login-field { margin: 0; }
.login-field + .login-field { margin-top: 16px; }

.login-field :deep(.el-input) {
  height: var(--login-control-height);
  --el-input-border-color: var(--login-border);
  --el-input-hover-border-color: #c5cbd8;
  --el-input-focus-border-color: var(--login-primary);
  --el-input-text-color: var(--login-text);
  --el-input-bg-color: #fff;
}

.login-field :deep(.el-input__wrapper) { padding: 0 14px; }
.login-field :deep(.el-input__wrapper.is-focus) { box-shadow: 0 0 0 1px var(--login-primary) inset, 0 0 0 3px rgb(78 106 242 / 9%); }
.login-field :deep(.el-input__inner) { height: 100%; font-size: 14px; }
.code-field :deep(.el-input__suffix-inner) { margin-left: 0; }

.send-code-button {
  --el-button-text-color: var(--login-primary);
  --el-button-hover-text-color: var(--login-primary-hover);
  --el-button-disabled-text-color: #9ba3b5;
  width: 112px;
  height: 24px;
  padding: 0 0 0 12px;
  border: 0;
  border-left: 1px solid var(--login-border);
  border-radius: 0;
  font-size: 13px;
  font-weight: 500;
}

.send-code-button.is-text:not(.is-disabled):hover,
.send-code-button.is-text:not(.is-disabled):focus { background: transparent; }
.send-code-button :deep(.el-icon) { font-size: 12px; }

.login-button {
  --el-button-bg-color: var(--login-primary);
  --el-button-border-color: var(--login-primary);
  --el-button-hover-bg-color: var(--login-primary-hover);
  --el-button-hover-border-color: var(--login-primary-hover);
  --el-button-active-bg-color: var(--login-primary-hover);
  --el-button-active-border-color: var(--login-primary-hover);
  --el-button-disabled-bg-color: #a8b5fa;
  --el-button-disabled-border-color: #a8b5fa;
  --el-button-disabled-text-color: #fff;
  position: relative;
  width: 100%;
  height: var(--login-control-height);
  margin-top: 24px;
  font-size: 15px;
  font-weight: 500;
}

.login-button :deep(> span) { display: inline-flex; align-items: center; gap: 9px; }
.login-arrow { font-size: 16px; }
.login-feedback { min-height: 36px; margin-top: 12px; }
.login-error { margin: 0; color: #c44747; font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }

@media (max-width: 360px) {
  .login-field :deep(.el-input__wrapper) { padding-inline: 10px; }
  .code-field :deep(.el-input__inner) { font-size: 12px; }
  .send-code-button { width: 97px; padding-left: 8px; font-size: 12px; }
}
</style>
