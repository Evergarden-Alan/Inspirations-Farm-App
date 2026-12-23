# 2026-12-23｜Phase 1（S1 统一会话与只读页面）验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-23；S1（Tasks 1–10 + 独立审查修复）；V01–V02；分支 `fix/security-data-integrity`，执行起点 `20ec2a7`，功能验证代码至 `274c9ee`，随后完成审查修复并重新验证。
- 环境、样例版本、设备与浏览器：Linux；Node `v26.15.1`；npm `12.2.3`；Next.js `16.5.0`；Chromium 159.0.8154.6（Playwright chromium v1255）；E2E 使用生产构建 `next build && next start`；端口 `3100` 使用隔离测试 vault `inspirations-farm-test-vault`；mock Upstash `3101`；GitHub 录制代理 `3102`；无真实 vault 读写。
- 实际命令或手动步骤、预期、实际、passed / failed / not-run：

| 检查 | 命令/动作 | 预期 | 实际 | 结果 |
|---|---|---|---|---|
| 单元与契约测试 | `npm --prefix inspirations-farm-app test` | 全部通过 | 94 tests，94 pass / 0 fail | passed |
| TypeScript | `npm --prefix inspirations-farm-app run typecheck` | 退出 0 | 退出 0 | passed |
| ESLint | `npm --prefix inspirations-farm-app run lint` | 退出 0 | 退出 0 | passed |
| 生产构建 | `npm --prefix inspirations-farm-app run build` | 成功且路由为动态 | 成功；`ƒ /`、`ƒ /api/attachment`、`ƒ /api/auth/logout`、`ƒ /api/auth/unlock`、`ƒ /api/daily`、`ƒ /api/github`、`ƒ /inspirations`、`ƒ /jottings`、`ƒ /login`、`ƒ Proxy (Middleware)`；`○ /manifest.webmanifest` | passed |
| 隔离 GraphQL 集成 | `npm --prefix inspirations-farm-app run test:github` | 提交与回读成功 | `ok: true`；commit `bb8c29d4652711da1e9367d12448e0c4655486f2` | passed |
| 生产模式浏览器 E2E | `npm --prefix inspirations-farm-app run test:e2e` | 全部通过（`next build && next start`） | 6 passed（auth 4、render-regression 1、sw-cache 1） | passed |

## V01 鉴权、会话与限流

| 验收点 | 证据 | 结果 |
|---|---|---|
| 未登录页面/RSC 重定向 `/login?returnTo=...`，无私人标记 | E2E `auth.spec.ts`：`GET /` 经 `src/proxy.ts` 返回 307；`GET /` 与 `RSC: 1` 请求响应不含 `Render fixture` | passed |
| 未登录请求零 GitHub 调用 | GitHub 录制代理 `3102` 统计：未登录页面、RSC 与三条 API 请求后 `{"count":0}`；已登录 `/api/daily` 后 `count > 0`（正对照） | passed |
| 未登录 API 401 且 `Cache-Control: private, no-store` | E2E 对 `/api/daily`、`/api/github`、`/api/attachment` 断言 401 与响应头；契约测试断言 guard 位于请求体解析与任何 GitHub 调用之前 | passed |
| 会话 Cookie 属性 | E2E 断言 `Set-Cookie` 含 `farm_session=`、`HttpOnly`、`Secure`、`SameSite=lax`（大小写不敏感）、`Path=/`、`Max-Age=604800` | passed |
| 登出与过期/伪造 Cookie | E2E 浏览器登录→退出→`/login` 完整跳转；`POST /api/auth/logout` 303 `/login` 并清除 Cookie；伪造 Cookie 401；单测覆盖 7 天过期、版本不匹配、签名篡改 | passed |
| 持久登录限流 5 IP / 10 全局（原子） | 单测：Lua `EVAL` 单命令原子检查+计数，并发 6 次同 IP 仅 5 次允许、并发 11 次不同 IP 仅 10 次允许；畸形/缺失 Store 响应 fail-closed 为 `RateLimitUnavailableError`；E2E 同 IP 5 次失败后第 6 次 429 + `Retry-After`，10 个不同 IP 后新 IP 429 | passed |
| IP 来源可信边界 | 单测：未配置 `VERCEL=1`/`TRUST_PROXY_IP_HEADERS=1` 时忽略 `X-Real-IP`/`X-Forwarded-For` 返回 `unknown`；配置后按可信头取 IP | passed |
| returnTo 与重定向边界 | 单测：长度上限 256 与 unlock body 512 一致；非 ASCII 重定向目标经 `encodeRedirectPath` 百分号编码 | passed |
| Store 不可用 fail-closed 503 | E2E 通过 mock `/__fail` 使 Store 返回 503，unlock 返回 503 | passed |
| 同源 mutation 403 | E2E 跨站 `Origin` 与缺少 `Origin` 的 unlock 均 403；已登录跨站 `POST /api/daily` 403 | passed |
| 安全响应头 | E2E 断言页面响应含 `Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`Content-Security-Policy: frame-ancestors 'none'` | passed |

## V02 只读 GET、缓存与 Service Worker

| 验收点 | 证据 | 结果 |
|---|---|---|
| GET 不写、不做全库灵感对账 | 单测 `read-only-pages.test.mjs`：`dashboard-loader.ts` 不含 `getInspirations`/`syncCompletedIdeas`/`syncIdeasState`，三个 workspace 页面先 `requirePageAuth` 再调 loader；`data.ts` 不再导出 `syncCompletedIdeas` | passed |
| SW 只缓存静态 allowlist | 单测 `sw-cache-contract.test.mjs` 与生产模式 E2E `sw-cache.spec.ts`：缓存仅含 `offline.html`、`icon.svg`、`manifest.webmanifest` 与 `/_next/static/`；无 `/`、无 `/api/` | passed |
| 生产模式自动注册与旧缓存清除 | 生产构建 `next build && next start` 下未经手工注册，`navigator.serviceWorker.getRegistration()` 自动激活并接管；预置 `inspirations-farm-v3`（`/`、`/api/github`、`/inspirations`）被删除 | passed |
| 离线只显示公共说明页 | E2E 断网后导航 `/inspirations` 显示 `offline.html`「当前离线」，内容不含 `Render fixture` 或旧缓存标记 | passed |
| 旧本地 PIN 清理 | 单测断言 `layout.tsx` 含 `removeItem("app_pin")`；E2E reload 后 `localStorage.app_pin` 为 `null` | passed |
| 附件缓存头与 object URL 生命周期 | 单测断言 attachment GET 使用 `private, no-store` 且无 `max-age=86400`；`attachment-cache.test.mjs` 验证替换/淘汰不 revoke 已挂载图片 URL，仅在清除会话缓存时 revoke | passed |

## 偏差与说明

- 新增 `src/proxy.ts` 进行 HTTP 层 307 登录跳转；原因：Next.js 16 流式服务端 `redirect()` 在已开始渲染后返回 HTTP 200（含跳转指令），页面内 `requirePageAuth()` 仍作为独立防线保留。
- E2E 改为生产模式 `next build && next start`，并增加本地 mock Upstash `3101`、GitHub 录制代理 `3102` 与测试专用 `AUTH_SECRET`；代理同时证明未登录请求零 GitHub 调用、已登录请求正常通过。
- 独立审查后的修复已重新验证：限流改为 Redis 端 `EVAL` 原子预留/释放并严格校验响应；可信代理 IP 头需显式配置；returnTo 上限 256 字节与 unlock body 512 字节一致；Unicode 重定向目标百分号编码；附件 object URL 淘汰不 revoke。
- 测试/夹具相关缺陷已在执行中修正并记录于台账：unlock body 常量断言、json 状态码匹配、`login/page.tsx` 渲染期 `Date.now()` 纯度问题、SW `caches.keys()` 格式、`SameSite` 大小写、Next 配置路由匹配、流式重定向状态码。

## 未运行项与剩余风险

- not-run：Vercel WAF 真实 IP 限流规则、真实 Upstash Redis 环境变量、生产 Vercel Node 版本复核（本阶段未部署、未改云配置；部署前必须确认）。
- 本阶段仅实现 `Content-Security-Policy: frame-ancestors 'none'`；完整 nonce/hash CSP 未实现，需单独验证。
- S2 统一 GraphQL 原子写入、资源路径白名单、YAML 校验、operationId 去重尚未实施；现有写接口仍为旧 Contents 写入路径，仅已加会话/同源/输入边界（S1 范围）。
- 真实设备（鸿蒙）与受信离线模式（V12）不在本阶段；当前离线行为仅为公共说明页。
- 回退：恢复 S1 提交；保留隔离测试仓库与历史证据；不改写用户数据或 Git 历史。
