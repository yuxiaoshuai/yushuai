import './assets/main.css'
import '@fortawesome/fontawesome-free/css/all.min.css'

import { createApp } from 'vue'
import App from './App.vue'
import router from './router'

const app = createApp(App)

app.use(router)

router.isReady().then(() => {
  app.mount('#app')
})

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // Update only this site's old model-prefetch worker. New visitors use HTTP
    // caching directly; the retirement worker removes its own stale v3 cache.
    const retiredWorkerURL = new URL(`${import.meta.env.BASE_URL}yubot-cache-sw.js`, location.origin).href
    navigator.serviceWorker.getRegistrations().then((registrations) => Promise.all(
      registrations.filter((registration) => [registration.active, registration.waiting, registration.installing]
        .some((worker) => worker?.scriptURL === retiredWorkerURL))
        .map((registration) => registration.update()),
    )).catch((error) => console.warn('旧模型缓存更新失败，下次访问会重试。', error))
  })
}
