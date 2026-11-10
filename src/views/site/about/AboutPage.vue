<template>
  <section class="about-page" aria-labelledby="about-title">
    <article class="profile-card">
      <div class="profile-avatar">
        <img :src="myself" alt="YuShuai 的个人头像" width="120" height="120" />
      </div>

      <h1 id="about-title" class="profile-name">YuShuai</h1>
      <p class="profile-celebration" aria-hidden="true">👾 👾 👾</p>
      <p class="profile-interests">Web 3D、Three.js、数字孪生、AI 探索</p>

      <div class="profile-socials" role="group" aria-label="社交联系">
        <ElTooltip
          ref="githubTooltip"
          content="GitHub"
          placement="top"
          :trigger="['hover', 'focus']"
          :trigger-keys="[]"
        >
          <a
            class="profile-social-action"
            href="https://github.com/yu-suai"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitHub（在新标签页打开）"
          >
            <img class="profile-social" :src="githubIcon" alt="" width="22" height="22" />
          </a>
        </ElTooltip>
        <ElTooltip
          ref="emailTooltip"
          content="Email"
          placement="top"
          :trigger="['hover', 'focus']"
          :trigger-keys="[]"
        >
          <a class="profile-social-action" href="mailto:167634806@qq.com" aria-label="发送邮件至 167634806@qq.com">
            <img class="profile-social" :src="emailIcon" alt="" width="22" height="22" />
          </a>
        </ElTooltip>
        <ElTooltip
          ref="wechatTooltip"
          placement="top-end"
          effect="light"
          :trigger="canHover ? ['hover', 'focus'] : 'click'"
          :trigger-keys="canHover ? [] : ['Enter', 'NumpadEnter', 'Space']"
          :hide-after="150"
        >
          <template #content>
            <div class="wechat-tooltip-content">
              <img class="wechat-qr" :src="wechatQrCode" alt="YuShuai 的微信好友二维码" width="669" height="666" />
            </div>
          </template>
          <button class="profile-social-action" type="button" aria-label="查看微信二维码">
            <img class="profile-social" :src="wechatIcon" alt="" width="22" height="22" />
          </button>
        </ElTooltip>
      </div>
    </article>
  </section>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElTooltip } from 'element-plus/es/components/tooltip/index.mjs'
import 'element-plus/es/components/tooltip/style/css'
import myself from '@/assets/myself.jpg'
import githubIcon from '@/assets/github.png'
import emailIcon from '@/assets/Email.png'
import wechatIcon from '@/assets/WeChat.png'
import wechatQrCode from '@/assets/add_friends.jpg'

const githubTooltip = ref(null)
const emailTooltip = ref(null)
const wechatTooltip = ref(null)
const canHover = ref(true)
let hoverMedia

function syncHoverCapability() {
  wechatTooltip.value?.hide()
  canHover.value = hoverMedia.matches
}

function dismissTooltips(event) {
  if (event.key !== 'Escape') return
  githubTooltip.value?.hide()
  emailTooltip.value?.hide()
  wechatTooltip.value?.hide()
}

onMounted(() => {
  hoverMedia = window.matchMedia('(hover: hover) and (pointer: fine)')
  syncHoverCapability()
  hoverMedia.addEventListener('change', syncHoverCapability)
  window.addEventListener('keydown', dismissTooltips)
})

onBeforeUnmount(() => {
  hoverMedia?.removeEventListener('change', syncHoverCapability)
  window.removeEventListener('keydown', dismissTooltips)
})
</script>

<style scoped>
.about-page {
  width: 100%;
  max-width: 680px;
  margin-inline: auto;
  text-align: center;
}

.profile-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  min-height: 400px;
  padding: 110px 32px 24px;
  border-radius: 12px;
  background: linear-gradient(180deg, #abbaf5 0%, #c7a6e3 47%, #f17bc5 100%);
  color: #392a50;
  box-shadow: 0 12px 36px -20px rgba(168, 100, 191, 0.42);
}

.profile-avatar {
  position: absolute;
  top: 0;
  left: 50%;
  width: 120px;
  height: 120px;
  overflow: hidden;
  border: 3px solid #fff;
  border-radius: 50%;
  background: #34303e;
  box-shadow: 0 5px 18px rgba(40, 30, 65, 0.12);
  transform: translate(-50%, -50%);
}

.profile-avatar img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 45% 61%;
  transform: scale(1.45);
  transform-origin: 45% 61%;
}

.profile-name {
  margin: 0;
  font-family: 'Segoe UI', sans-serif;
  font-size: 36px;
  font-weight: 400;
  letter-spacing: 0.015em;
  line-height: 1.25;
}

.profile-celebration {
  margin: 22px 0 0;
  font-size: 28px;
  letter-spacing: 4px;
  line-height: 1.4;
}

.profile-interests {
  margin: 34px 0 0;
  font-size: 15px;
  font-weight: 500;
  letter-spacing: 0.06em;
  line-height: 1.8;
  text-wrap: balance;
}

.profile-socials {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0;
  align-self: stretch;
  margin-top: auto;
  padding-top: 20px;
}

.profile-social {
  display: block;
  width: 22px;
  height: 22px;
  object-fit: contain;
}

.profile-social-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  text-decoration: none;
  cursor: pointer;
}

.profile-social-action:hover {
  background: rgba(255, 255, 255, 0.2);
}

.profile-social-action:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}

.wechat-tooltip-content {
  width: min(240px, calc(100vw - 60px));
  max-height: calc(100dvh - 80px);
  padding: 8px;
  overflow: auto;
  color: #392a50;
  text-align: center;
}

.wechat-tooltip-content p {
  margin: 0 0 12px;
  font-size: 14px;
  font-weight: 600;
}

.wechat-qr {
  display: block;
  width: 100%;
  height: auto;
  background: #fff;
}

.profile-sparkle {
  color: #76503b;
  font-size: 21px;
}

@media (max-width: 560px) {
  .profile-card {
    min-height: 380px;
    padding: 86px 22px 18px;
  }

  .profile-avatar {
    width: 104px;
    height: 104px;
  }

  .profile-name {
    font-size: 32px;
  }

  .profile-interests {
    max-width: 260px;
    margin-top: 28px;
    font-size: 13px;
  }

}
</style>
