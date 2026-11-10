import { createRouter, createWebHistory } from 'vue-router'
import { authorDestination, refreshAuthorAccess } from '@/blog/data/access.js'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  scrollBehavior(to, from, savedPosition) {
    if (!to.path.startsWith('/blog')) return false
    if (savedPosition) return savedPosition
    return to.path !== from.path ? { top: 0 } : false
  },
  routes: [
    {
      path: '/demo',
      alias: '/',
      name: 'Demo',
      component: () => import('@/views/site/cases/CaseList.vue'),
      meta: { public: true, siteTitle: '案例', siteSlug: 'demo' },
    },
    {
      path: '/demo/tank-battle',
      name: 'TankBattle',
      component: () => import('@/views/site/cases/CaseScreenHost.vue'),
      props: { caseId: 'tank-battle' },
      meta: { public: true, layout: 'game', siteTitle: '坦克大战', siteSlug: 'demo' },
    },
    {
      path: '/demo/:caseId',
      name: 'CaseScreen',
      component: () => import('@/views/site/cases/CaseScreenHost.vue'),
      meta: { public: true, layout: 'demo', siteTitle: '案例', siteSlug: 'demo' },
    },
    {
      path: '/blog',
      name: 'Blog',
      component: () => import('@/views/site/blog/BlogList.vue'),
      meta: { public: true, siteTitle: '博客', siteSlug: 'blog' },
    },
    {
      path: '/blog/article/:slug',
      name: 'BlogArticle',
      component: () => import('@/views/site/blog/BlogArticle.vue'),
      meta: { public: true, siteTitle: '博客', siteSlug: 'blog' },
    },
    {
      path: '/blog/unlock',
      name: 'BlogUnlock',
      component: () => import('@/views/site/blog/BlogUnlock.vue'),
      meta: { public: true, siteTitle: '管理验证', siteSlug: 'blog' },
    },
    {
      path: '/blog/manage',
      name: 'BlogManage',
      component: () => import('@/views/site/blog/BlogManage.vue'),
      meta: { public: true, blogAuthor: true, siteTitle: '文章管理', siteSlug: 'blog' },
    },
    {
      path: '/blog/write',
      name: 'BlogWrite',
      component: () => import('@/views/site/blog/BlogWrite.vue'),
      meta: { public: true, blogAuthor: true, siteTitle: '写文章', siteSlug: 'blog' },
    },
    {
      path: '/blog/edit/:id',
      name: 'BlogEdit',
      component: () => import('@/views/site/blog/BlogWrite.vue'),
      meta: { public: true, blogAuthor: true, siteTitle: '编辑文章', siteSlug: 'blog' },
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
      component: () => import('@/views/site/about/AboutPage.vue'),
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

router.beforeEach(async to => {
  if (!to.meta.blogAuthor) return true
  return await refreshAuthorAccess({ force: true }) ? true : { name: 'BlogUnlock', query: { redirect: authorDestination(to.path) } }
})

export default router
