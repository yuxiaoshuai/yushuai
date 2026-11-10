# 博客模块

## 启动和入口

```sh
npm install
npm run dev
```

顶部导航“博客”进入 `/blog`；桌面和移动端共用现有导航。开发和生产环境均从后端读取文章。公开列表与文章详情不显示管理、写作或编辑入口，即使已经验证管理密码也一样；管理页面只通过手动输入 `/blog/manage` 进入，验证密码后可新建、编辑和发布文章：

- `/blog`：公开阅读列表，搜索、分类、标签、分页保存在查询参数中。
- `/blog/article/:slug`：只读取已发布、未删除的服务端快照。
- `/blog/unlock`：管理密码验证页，无公开页面入口。
- `/blog/manage`：草稿、已发布、回收站和分类标签管理。
- `/blog/write`、`/blog/edit/:id`：所见即所得编辑，设置抽屉和全屏预览。

手动访问 `/blog/manage`、`/blog/write` 或 `/blog/edit/:id` 时，前端先调用 `/api/blog/access` 确认管理会话。没有有效会话时进入密码页，正确密码由后端验证后签发 HttpOnly Cookie，再返回原管理路径；重定向仅允许这三类内部路径。密码页使用四格密码输入，字符显示为圆点，支持整串粘贴、键盘修改和 Enter 提交，并保留验证进度、密码错误、限流和未配置提示。当前输入长度为 4 位，与配置的管理密码长度一致；更换为其他长度密码时需同步调整 `BlogUnlock.vue` 中的 `passwordLength`。管理页“退出管理”向后端注销会话并返回博客。管理验证与网站账号登录独立，网站 token、开发环境和 localStorage 标记均不授予文章权限；每次受保护的后端操作仍独立校验管理会话。

## 后端与管理员配置

后端工程位于 `C:\yushuai\work\A-Project-serve\yushuai-service`，接口前缀为 `/api/blog`。文章、分类标签、正文图片和封面存储在该服务配置的数据库中。博客优先使用 `VITE_BLOG_API_BASE`，未配置时沿用 `VITE_API_BASE`。开发环境设置 `VITE_BLOG_API_BASE=/`，经 Vite 的 `/api` 代理转发到 `localhost:9090`，避免浏览器跨域屏蔽鉴权错误；生产环境沿用 `/`。启动前端前应启动包含最新博客代码的后端并配置数据库。生产代理需要转发 `/api/blog/**` 并保留请求 Cookie 与响应 Set-Cookie。使用独立 API 域名时须配置允许的明确前端来源及凭据跨域响应，不能使用通配符来源。

后端已配置指定管理密码的 BCrypt 哈希，可通过 `BLOG_ADMIN_PASSWORD_HASH` 覆盖；原始密码不写入前端代码或浏览器存储，哈希生成及部署方式见后端说明。配置为空或无效时不会开放文章管理。验证成功后由后端设置 `BLOG_ADMIN_SESSION` HttpOnly Cookie，管理会话固定有效 8 小时，服务器重启后失效。未验证密码的访问者只能读取已发布文章，无需网站账号。

数据库建表、上传限制、完整接口和部署说明见[后端博客接口说明](../../../A-Project-serve/yushuai-service/docs/blog-api.md)。该服务默认执行幂等建表；正式部署前应核对目标 MySQL 的连接、建表权限及图片请求大小限制。

旧版 IndexedDB 数据库 `yushuai-blog-local-v1` 保留原样，但应用默认仓储已切换为服务端。旧的浏览器草稿和图片不会自动迁移或发布，清除站点数据仍会清除这些旧本地内容。服务端正式列表没有预置文章；不同设备访问同一后端才能共享服务端文章。

## 内容、保存和媒体

正文以经过白名单校验的 Tiptap JSON 存储。阅读组件使用语义化 Vue VNode 渲染；预览与阅读共用组件和正文样式，不直接渲染外部 HTML。Tiptap 和编辑器组件仅由写作路由加载。

文章分别保存 `working` 工作副本与 `published` 阅读快照。自动保存只写工作副本；点击“发布文章”或“更新发布”才替换公开阅读快照。首次发布时间独立保留。公开接口不返回工作副本或其版本号，公开更新时间取自发布快照。取消发布保留工作副本；移入回收站立即阻止公开读取，恢复后进入草稿。

文章更新携带 `expectedVersion`，后端在数据库事务及写锁内比较 `version`，提交后才返回成功；旧版本请求返回 HTTP 409 和 `VERSION_CONFLICT`，不会覆盖新版本。编辑器另维护编辑序号和加载会话代数，防止旧响应错误标记新输入为已保存。冲突时保留当前内容，可另存草稿或确认重新载入。中文输入期间暂停自动保存；Ctrl/Cmd+S 保存，离开和刷新有未保存/待处理状态保护。

博客使用独立 HTTP 客户端，以 `credentials: 'include'` 发送 Cookie，不发送网站 Bearer token，并保留后端的错误码和当前版本。网络失败可重试，HTTP 401 不会强制卸载编辑器；草稿保存或发布时会话过期，保留当前输入并提供在新标签页重新验证密码的入口。验证后返回原编辑器重试即可。未保存内容仍只在当前编辑会话中，不应关闭该页面。

图片统一经过媒体适配器校验，以 multipart `file` 上传到 `/api/blog/media`；正文仅存服务端 `mediaId`、原始尺寸、显示宽度、对齐、说明和替代文本。图片读取返回 Blob，匿名访客只能读取未删除已发布文章引用的图片，管理员可读取未发布图片。运行时 Blob URL 不会进入文章持久化数据，组件卸载或更换图片时释放 URL。选择、粘贴、拖入共用处理逻辑，异步处理始终按当前文档中的占位 ID 查找，已删除占位不会复活。失败节点允许重试、更换和删除；刷新时未完成节点会显示需要重新选择的错误。

图片限制集中在 `src/blog/data/media.js`：JPG、PNG、WebP；每张不超过 10 MiB；宽高不超过 12000；总像素不超过 4000 万。图片左/中/右对齐与独立左右图文块分别处理，移动端图文块纵向排列。

## 文件组织

- `src/views/site/blog/`：列表、阅读、密码验证、管理、写作页面。
- `src/blog/components/`：共用正文、目录、预览、图片、文章设置、分类标签管理。
- `src/blog/editor/`：Tiptap 编辑器、工具栏、图片和图文节点扩展。
- `src/blog/data/access.js`：管理会话查询、密码验证及注销、焦点恢复刷新、内部跳转白名单和前端作者边界。
- `src/blog/data/server.js`、`serverRepository.js`：博客 HTTP 客户端及服务端文章、分类标签仓储。
- `src/blog/data/repository.js`、`database.js`：应用仓储入口和保留的本地仓储工厂、IndexedDB 事务实现；应用默认导出服务端仓储。
- `src/blog/data/media.js`：图片校验和服务端媒体适配器，保留本地工厂供隔离测试使用。
- `src/blog/composables/`：保存编排与页面 SEO。
- `src/blog/utils/content.js`、`src/blog/types/index.js`：正文白名单、校验与数据契约。
- `src/blog/styles/`：博客和共享正文样式，限制在博客范围。
- `src/router/index.js`、`src/layouts/MainLayout.vue`：路由和导航接入。

## 接口与数据契约

文章响应沿用 `{id,working,published,version,createdAt,updatedAt,firstPublishedAt,deletedAt,pinned}`。工作副本为 `{title,slug,summary,content,categoryId,tagIds,cover}`，正文是 Tiptap JSON。公开响应只包含发布快照及公开元数据。不存在的文章返回 HTTP 404，前端适配器将其转换为页面使用的 `null` 空状态。

主要接口：`GET /access` 返回 `{canAuthor,passwordConfigured}`，`POST /session` 提交 `{password}` 验证并设置管理 Cookie，`DELETE /session` 注销；`GET /articles?publicOnly=true` 读取公开列表，`GET /published/{slug}` 阅读文章，`POST /articles` 新建草稿，`PUT /articles/{id}/draft` 保存，`POST /articles/{id}/publish` 发布。管理、回收站、置顶及分类标签操作也已接入同一后端。完整路径与请求参数以[后端接口表](../../../A-Project-serve/yushuai-service/docs/blog-api.md)为准。

错误响应为 `{message,code,currentVersion?}`，密码相关错误包括 HTTP 401 `PASSWORD_INVALID`、HTTP 429 `TOO_MANY_ATTEMPTS`、HTTP 503 `PASSWORD_NOT_CONFIGURED`。会话过期、版本冲突、标识冲突、内容校验和图片缺失也保留各自错误码。服务端不会接受尚未上传的本地媒体引用作为可发布图片；旧本地图片需要重新选择并上传。

## 验收命令

```sh
npm run test:blog
npm run typecheck:blog
npm run test:blog:browser
node node_modules/vite/bin/vite.js build --emptyOutDir false
```

`test:blog` 检查本地工厂、草稿保存编排、HTTP Cookie 适配、图片上传、管理会话验证与注销、过期响应隔离及内部跳转白名单。Windows 沙箱若不允许 Node 测试子进程，可使用 `node --test --test-isolation=none tests/blog-data.test.mjs tests/blog-draft.test.mjs tests/blog-server.test.mjs` 执行同一组博客单测。需要检查其他模块时可另外运行 `npm test`。

`typecheck:blog` 检查博客 Vue 模板及相关 JS 模块。浏览器测试使用已安装的 Chrome 和独立浏览器上下文，启动或复用 `127.0.0.1:5174`。`tests/blog-api.fixture.mjs` 拦截博客 HTTP 请求并提供独立测试数据，页面仍调用真实前端 HTTP 适配器，不依赖开发环境匿名写入，也不会向真实后端或个人浏览器写入验收文章。每次 Playwright 输出使用独立目录，不清理既有测试结果。此前针对本地模式的独立编辑器、阅读和生产验收脚本尚未作为本次服务端接入的回归命令。

构建命令明确保留既有 dist 文件，遵守当前项目禁止批量删除的约束；部署时应使用干净的独立构建目录或由维护者处理旧产物。

手工检查建议：配置后端管理密码并启动 → 手动打开 `/blog/manage` → 验证错误密码仍留在密码页 → 输入正确密码 → 新建中文正文及分类标签 → 选择/拖入/粘贴图片 → 配置左右图文 → 保存刷新 → 全屏预览 → 发布文章 → 搜索筛选阅读 → 继续编辑并验证阅读版本保持不变 → 更新发布 → 取消发布 → 回收站恢复 → 单篇永久删除 → 退出管理。另打开两个标签页编辑同一草稿，验证冲突不会覆盖内容；模拟保存失败和管理会话过期，确认输入保留并可在新标签页验证后重试。

部署验收应分别使用已验证管理密码与未验证的浏览器：已验证浏览器可访问写作及管理页，其他浏览器不能读取草稿或写入；网站账号登录不能绕过管理密码。公开页面在两种状态下都没有管理入口。发布后用另一浏览器验证读取，再取消发布确认文章和图片均不再公开。

## 服务端接入与管理密码验证

- 博客 Node 单测 32 项通过，包含数据/保存编排、HTTP、权限、图片适配、密码会话及安全跳转测试。
- 博客 Vue 类型检查与生产构建通过；构建保留既有产物。
- Chrome 浏览器回归 12 项通过：7 项原有编辑/发布/回收站流程，以及 5 项密码页面、路由保护、退出、限流、未配置与会话恢复流程。首次运行的两处 URL 编码断言改为语义断言后复测通过。
- 后端博客及应用启动测试 50 项通过，使用隔离数据库覆盖会话校验、Cookie 属性、失败限速、会话过期、JWT 无法绕过、注销撤销、文章持久化、版本冲突、图片与跨域响应。
- 前端适配器已按实际后端控制器核对路径、请求字段、响应形状、图片格式及错误码。

浏览器回归使用模拟 HTTP 服务；后端集成测试使用独立 H2 MySQL 模式。本地 9090 服务已更新，真实浏览器经 5173 同源代理完成密码页联调：手动管理地址被拦截、错误密码被拒绝、指定密码验证成功并加载管理列表、退出后再次访问要求重新验证。公开博客不显示管理入口；公开文章/分类接口读取正常。未向真实数据库新增验收文章，未迁移旧 IndexedDB 数据；生产部署仍需单独验收。

管理密码页面回归位于 `tests/blog-access.e2e.spec.mjs`。

