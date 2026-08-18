import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      redirect: '/x',
    },
    
    {
      path: '/x',
      name: 'YuBotStream',
      component: () => import('@/views/site/YuBotStreamPage.vue'),
      meta: { public: true, layout: 'blank' },
    },
    {
      path: '/demo',
      name: 'Demo',
      component: () => import('@/views/site/cases/CaseList.vue'),
      meta: { public: true, siteTitle: '案例', siteSlug: 'demo' },
    },
    {
      path: '/demo/:caseId',
      name: 'CaseScreen',
      component: () => import('@/views/site/cases/CaseScreenHost.vue'),
      meta: { public: true, layout: 'blank' },
    },
    {
      path: '/blog',
      name: 'Blog',
      component: () => import('@/components/UnderDevelopPage.vue'),
      meta: { public: true, siteTitle: '博客', siteSlug: 'blog' },
    },
    {
      path: '/utils',
      name: 'Utils',
      component: () => import('@/views/site/utils/UtilsHome.vue'),
      meta: { public: true, siteTitle: '工具', siteSlug: 'utils' },
    },
    {
      path: '/utils/3d-model-compressor',
      name: 'ModelCompressor',
      component: () => import('@/views/site/utils/ModelCompressor.vue'),
      meta: { public: true, siteTitle: '3D 模型压缩', siteSlug: '3d-model-compressor' },
    },
    {
      path: '/guestbook',
      redirect: '/utils',
    },
    {
      path: '/about',
      name: 'About',
      component: () => import('@/components/UnderDevelopPage.vue'),
      meta: { public: true, siteTitle: '关于', siteSlug: 'about' },
    },

    // Auth
    {
      path: '/login',
      name: 'Login',
      component: () => import('@/views/auth/Login.vue'),
      meta: { public: true, layout: 'blank' },
    },

    // 404
    {
      path: '/:pathMatch(.*)*',
      name: 'NotFound',
      component: () => import('@/views/NotFound.vue'),
      meta: { public: true },
    },
  ],
})

export default router
