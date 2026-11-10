<template>
  <div class="site-layout" :class="{ 'is-not-found': isNotFound, 'is-daytime': isDaytime, 'is-demo-screen': isDemoScreen, 'is-game-screen': isGameScreen, 'is-about-page': isAboutPage }">
    <header class="site-header">
      <RouterLink class="site-brand" to="/" aria-label="于舒爱 home">
        <img class="site-brand-logo" :src="siteBrandLogo" width="50" height="50" alt="" />
        <span class="site-brand-name">YuShuai</span>
      </RouterLink>

      <div class="site-header-actions">
        <nav class="site-nav" aria-label="Main navigation">
          <template v-for="item in navItems" :key="item.label">
            <a
              v-if="item.external"
              class="site-nav-link"
              :href="item.to"
              target="_blank"
              rel="noopener noreferrer"
            >
              {{ item.label }}
            </a>

            <RouterLink
              v-else
              class="site-nav-link"
              :class="{ 'is-active': isNavActive(item) }"
              :to="item.to"
            >
              {{ item.label }}
            </RouterLink>
          </template>
        </nav>
        <HeaderAccountMenu />
      </div>
    </header>

    <main class="site-container">
      <slot>
        <RouterView />
      </slot>
    </main>

    <footer v-if="!isDemoScreen && !isGameScreen" class="site-footer">
      <SiteCopyright />
      <span class="site-footer-divider">|</span>
      <a
        class="site-footer-link"
        href="https://beian.miit.gov.cn/#/Integrated/recordQuery"
        target="_blank"
        rel="noopener noreferrer"
      >
        沪ICP备2025127489号-1
      </a>
    </footer>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink, RouterView } from 'vue-router'
import { useRoute } from 'vue-router'
import HeaderAccountMenu from '@/components/auth/HeaderAccountMenu.vue'
import SiteCopyright from '@/components/site/SiteCopyright.vue'
// Bundle the small header logo so it is ready without a separate image request.
import siteBrandLogo from '@/assets/site-brand-logo.webp?inline'

const route = useRoute()
const isDaytime = ref(isDaytimeAt())
let themeTimer

// Use the visitor's local time: daytime is 06:00 (inclusive) to 18:00 (exclusive).
function isDaytimeAt(date = new Date()) {
  const hour = date.getHours()
  return hour >= 6 && hour < 18
}

function syncTimeTheme() {
  const now = new Date()
  isDaytime.value = isDaytimeAt(now)
  window.clearTimeout(themeTimer)
  // Align updates to minute boundaries, including 06:00 and 18:00.
  themeTimer = window.setTimeout(syncTimeTheme, 60000 - now.getSeconds() * 1000 - now.getMilliseconds())
}

function syncVisibleTheme() {
  if (document.visibilityState === 'visible') syncTimeTheme()
}

onMounted(() => {
  syncTimeTheme()
  window.addEventListener('focus', syncTimeTheme)
  document.addEventListener('visibilitychange', syncVisibleTheme)
})

onBeforeUnmount(() => {
  window.clearTimeout(themeTimer)
  window.removeEventListener('focus', syncTimeTheme)
  document.removeEventListener('visibilitychange', syncVisibleTheme)
})

const navItems = [
  { label: '案例', to: '/demo', match: ['/', '/demo'] },
  { label: '博客', to: '/blog', match: ['/blog'] },
  { label: '关于', to: '/about', match: ['/about'] },
  { label: 'AI', to: 'https://chat.yushuai.online', external: true },
]

const isNotFound = computed(() => route.name === 'NotFound')
const isDemoScreen = computed(() => route.meta?.layout === 'demo')
const isGameScreen = computed(() => route.meta?.layout === 'game')
const isAboutPage = computed(() => route.name === 'About')

function isNavActive(item) {
  if (isNotFound.value || item.external || !item.match) return false
  return item.match.some((path) => route.path === path || route.path.startsWith(`${path}/`))
}
</script>

<style scoped>
.site-layout {
  --site-header-height: 70px;
  --site-footer-height: 85px;
  --site-demo-height: calc(100vh - var(--site-header-height));
  --site-background: #08080c;
  --site-header-background: rgba(15, 15, 22, 0.95);
  --site-border: #1f1f2e;
  --site-text: #fff;
  --site-heading: #f5f7fb;
  --site-muted: rgba(230, 237, 243, 0.68);
  --site-nav-text: #ccc;
  --site-accent: #40b4ff;
  --site-footer-text: #555;
  min-height: 100vh;
  padding-top: var(--site-header-height);
  background: var(--site-background);
  color: var(--site-text);
}

.site-layout.is-daytime {
  --site-background: #f5f6f9;
  --site-header-background: #ffffff;
  --site-border: #e1e5ed;
  --site-text: #1f2937;
  --site-heading: #202734;
  --site-muted: #667085;
  --site-nav-text: #475467;
  --site-accent: #087dbb;
  --site-footer-text: #667085;
  --site-breadcrumb-background: #ffffff;
  --site-breadcrumb-text: #667085;
  --site-breadcrumb-link: #087dbb;
  --site-breadcrumb-hover: #075985;
}

.site-header {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 999;
  /* Keep navigation fixed when the document scrollbar appears or disappears. */
  width: 100vw;
  height: var(--site-header-height);
  padding: 0 12vw;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  background: var(--site-header-background);
  border-bottom: 1px solid var(--site-border);
  backdrop-filter: blur(8px);
}

.site-brand {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: #40b4ff;
  line-height: 1;
  text-decoration: none;
  white-space: nowrap;
}

.site-brand-logo {
  width: 50px;
  height: 50px;
  border-radius: 8px;
  object-fit: contain;
}

.site-brand-name {
  /* 1. 设置渐变背景（方向：从左下到右上，完美契合星球的纹理走向） */
  background: linear-gradient(
    45deg,          /* 核心修改：45度表示从左下角指向右上角 */
    #f2b5db 0%,    /* 左下角：浅粉紫 */
    #9b6bfa 25%,   /* 梦幻紫 */
    #3b52ec 50%,   /* 中间：深宝蓝 */
    #4ccaf6 80%,   /* 明亮的浅蓝 */
    #abf3ff 100%   /* 右上角：浅冰蓝 */
  );

  /* 2. 核心：将背景裁剪为文字形状 */
  -webkit-background-clip: text;
  background-clip: text;

  /* 3. 核心：将文字颜色设为透明，露出背后的渐变色 */
  -webkit-text-fill-color: transparent;
  color: transparent;

  /* 可选：为了让渐变字更清晰，可以加粗加大一点 */
  font-weight: 700;
  font-size: 22px; 
  margin-bottom: 3px;
  display: inline-block; /* 确保背景渐变能正确渲染 */
}

.site-header-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 22px;
  min-width: 0;
}

.site-nav {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 7px;
  min-width: 0;
}

.site-nav-link {
  flex: 0 0 auto;
  padding: 0 14px;
  color: var(--site-nav-text);
  font-size: 15px;
  line-height: var(--site-header-height);
  text-decoration: none;
  white-space: nowrap;
  transition: color 0.3s ease;
}

.site-nav-link:hover,
.site-nav-link.is-active {
  color: var(--site-accent);
}

.site-container {
  background: var(--site-background);
  width: 100%;
  min-height: calc(100vh - 70px - 145px);
  margin: 0 auto;
  padding: 40px 15vw;
}

.site-footer {
  background: var(--site-background);
  margin-top: 60px;
  padding: 30px 0;
  border-top: 1px solid var(--site-border);
  color: var(--site-footer-text);
  font-size: 14px;
  line-height: 24px;
  text-align: center;
}

.site-footer-divider {
  margin: 0 10px;
}

.site-footer-link {
  color: var(--site-footer-text);
  text-decoration: none;
}

.site-footer-link:hover {
  color: var(--site-accent);
}

.site-layout.is-about-page {
  display: flex;
  flex-direction: column;
  min-height: 100svh;
}

.site-layout.is-about-page .site-container {
  flex: 1;
  min-height: 0;
  padding: clamp(128px, 15vh, 152px) 24px 64px;
}

.site-layout.is-about-page .site-footer {
  margin-top: 0;
  padding-inline: 20px;
  border-top: 0;
}

.site-layout.is-demo-screen {
  height: 100vh;
  min-height: 0;
  overflow: hidden;
}

.site-layout.is-demo-screen .site-container {
  position: relative;
  height: 100%;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow: hidden;
}

.site-layout.is-game-screen {
  height: 100vh;
  height: 100dvh;
  min-height: 0;
  touch-action: manipulation;
}

.site-layout.is-game-screen .site-container {
  height: 100%;
  min-height: 0;
  padding: 16px clamp(16px, 6vw, 96px);
  overflow: auto;
}

@media (max-height: 500px) and (orientation: landscape) {
  .site-layout.is-game-screen .site-container { padding-top: 8px; padding-bottom: 8px; }
}

@supports (height: 100dvh) {
  .site-layout.is-demo-screen {
    --site-demo-height: calc(100dvh - var(--site-header-height));
    height: 100dvh;
  }
}

.site-layout.is-not-found .site-container {
  min-height: 0;
  height: calc(100vh - var(--site-header-height) - var(--site-footer-height));
  padding-top: 0;
  padding-bottom: 0;
  overflow: hidden;
}

.site-layout.is-not-found .site-footer {
  min-height: var(--site-footer-height);
  margin-top: 0;
}

@media (max-width: 900px) {
  .site-header {
    padding: 0 6vw;
  }

  .site-container {
    padding: 32px 8vw;
  }

}

@media (max-width: 560px) {
  .site-header {
    padding: 0 16px;
    gap: 14px;
  }

  .site-brand-name {
    font-size: 18px;
  }

  .site-brand-logo {
    width: 28px;
    height: 28px;
  }

  .site-nav {
    gap: 4px;
    justify-content: flex-start;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .site-header-actions {
    gap: 12px;
  }

  .site-nav::-webkit-scrollbar {
    display: none;
  }

  .site-nav-link {
    padding: 0 6px;
    font-size: 13px;
  }

  .site-container {
    padding: 28px 16px;
  }

  .site-layout.is-about-page .site-container {
    padding: 96px 20px 44px;
  }
}

@media (max-width: 360px) {
  .site-header,
  .site-header-actions { gap: 10px; }
  .site-brand { gap: 6px; }
  .site-nav { gap: 2px; }
  .site-nav-link { padding-inline: 4px; font-size: 12px; }
}
</style>
