# Inspirations Farm 数据安全与逻辑评审报告

- 日期：2026-12-07
- 评审基线：`main@0cbfec4`（工作区起始状态干净）
- 应用目录：`inspirations-farm-app/`
- 评审性质：本地只读代码审查、最小运行时复现、依赖公告检查与构建验证
- 配套文档：`02-design.md`、`03-implementation-plan.md`（设计书面复核后生成）、`04-verification.md`

## 1. 范围与边界

本次覆盖：

- workspace 页面、PIN 锁屏、客户端请求与状态管理
- API routes、GitHub REST 客户端、Markdown 读写与任务/专注逻辑
- Service Worker、附件、逻辑日、依赖公告、测试与项目文档

明确未执行：

- 未读取 `.env.local` 的值，未输出任何真实凭证
- 未请求线上实例或真实 GitHub vault
- 未在真实仓库中创建、修改、删除或恢复数据
- 未对生产环境复现路径逃逸、暴力破解、并发覆盖或依赖公告中的漏洞
- 未进行线上性能测量或真实 GraphQL 写操作

因此，“已确认”指代码路径或本地复现已证实，不等于线上已经被利用或已经发生数据丢失。

## 2. 当前基线验证

| 检查 | 结果 |
|---|---|
| `npm --prefix inspirations-farm-app test` | passed，56/56 |
| `npm --prefix inspirations-farm-app run typecheck` | passed |
| `npm --prefix inspirations-farm-app run lint` | passed |
| `npm --prefix inspirations-farm-app run build` | passed，workspace 与 API 均为动态路由 |
| 工作区 | 验证后无产品代码改动 |
| `npm --prefix inspirations-farm-app audit --omit=dev` | failed，报告 31 条公告；详见第 10 节 |

现有测试主要证明工具函数的已知用例通过，不能覆盖本文中的 SSR 隐私、API 路径、并发、跨日和同名任务问题。

## 3. 风险等级

- **P0**：未授权访问、未授权写入或安全边界失效，应最先处理。
- **P1**：可能直接造成错误记录、重复数据、静默覆盖或整页不可用。
- **P2**：有明确触发条件的数据一致性、可靠性和维护问题。
- **P3**：影响局部展示或边缘行为，修复成本较低。

## 4. P0：访问控制与缓存边界

### AUTH-01：PIN 覆盖层之前，私人数据已经进入 HTML/RSC 与客户端 props

证据：

- `inspirations-farm-app/src/app/(workspace)/page.tsx:7-10`
- `inspirations-farm-app/src/app/(workspace)/inspirations/page.tsx:7-10`
- `inspirations-farm-app/src/app/(workspace)/jottings/page.tsx:7-10`
- `inspirations-farm-app/src/components/app-shell/workspace-shell.tsx:81-93`

三个页面都先执行服务端 loader，再把数据传给客户端组件。`WorkspaceShell` 始终渲染 `children`，PIN 只是 fixed overlay。

历史设计文档还明确记录了这一取舍：`docs/superpowers/plans/2026-10-01-route-first-dashboard-refactor.md:15`。

后果：未输入 PIN 的请求也能获得序列化后的私人数据；锁屏只影响视觉，不构成保密边界。

### AUTH-02：未解锁的 GET 页面请求可能触发 GitHub 写入

证据：`inspirations-farm-app/src/lib/dashboard-loader.ts:23-42`。

`loadTodayWorkspace()` 在 GET 渲染期间读取所有灵感，并对已完成联动任务调用 `syncCompletedIdeas()`。这会产生三个问题：

1. GET 不再只读，预取或普通访问也可能改变数据。
2. PIN 尚未验证，写入已经可能发生。
3. 页面请求可同时放大 GitHub 读取和写入配额消耗。

### AUTH-03：Service Worker 与浏览器缓存可保留私人内容

证据：

- `inspirations-farm-app/public/sw.js:4-8`：预缓存 `/`
- `inspirations-farm-app/public/sw.js:34-46`：缓存导航 HTML
- `inspirations-farm-app/public/sw.js:51-67`：非 API 请求 cache-first，可能包含 RSC 响应
- `inspirations-farm-app/src/app/api/attachment/route.ts:127-131`：附件允许浏览器私有缓存一天

后果：旧 PIN 失效或用户登出后，旧私人副本仍可能留在本机；非导航 RSC 缓存还可能导致旧数据覆盖新部署或新内容。

### AUTH-04：请求路径未被统一限制在目标 vault 目录

代表性证据：

- `inspirations-farm-app/src/app/api/daily/route.ts:56-65`：GET 的 `date` 直接拼入日记路径
- `inspirations-farm-app/src/app/api/daily/route.ts:227-237`：PUT 接受任意 `path`
- `inspirations-farm-app/src/app/api/github/route.ts:127-140`：DELETE 接受任意 `path`
- `inspirations-farm-app/src/app/api/github/route.ts:189-211`：PATCH 接受任意 `path`
- `inspirations-farm-app/src/lib/github.ts:292-305`：底层删除无目录白名单

本地 URL 级复现证明，点段和查询分隔符可让最终 URL 逃出 `Journal/Daily`，甚至变为另一个仓库的 Contents endpoint。此次未对真实 GitHub 发出该请求。

风险放大因素：`.env.example:1-2` 建议使用宽范围 `repo` PAT。若 PAT 可访问多个仓库，影响范围不只在当前 vault。

### AUTH-05：短 PIN 缺少在线防猜测与完整的客户端认证状态

证据：

- `inspirations-farm-app/src/lib/auth.ts:21-36`：恒定时间比较有良好基础，但没有失败次数限制
- `inspirations-farm-app/src/lib/api.ts:16-31`：localStorage 中是否存在 PIN 就等于客户端是否解锁
- `inspirations-farm-app/src/components/app-shell/lock-screen.tsx:25-40`：PIN 在验证前保存，非 401/网络异常不会清除
- `inspirations-farm-app/src/components/app-shell/workspace-shell.tsx:21-25`：冷启动只检查 PIN 是否存在

后果：离线或 500 后，任意已保存文本都可能在刷新后让 UI 进入解锁状态。API 仍可能拒绝请求，但 AUTH-01 使这一问题也会影响私人数据保密。

## 5. P1：写入、重试与数据可用性

### DATA-01：409 重试不能解决“旧内容 + 新 SHA”

证据：

- `inspirations-farm-app/src/lib/github-client.ts:71-86`：只重试 409
- `inspirations-farm-app/src/lib/github.ts:743-788`：整个日记 read-modify-write
- `inspirations-farm-app/src/lib/github.ts:747-759`：只有重试时才等待，首次读取不等待
- `docs/DEVLOG.md:62-73`：项目已识别 stale content + fresh SHA 的静默覆盖机制

若 GET 返回旧正文和新 SHA，PUT 会成功，不会触发 409，却可能覆盖另一份刚写入的内容。当前实现与 DEVLOG 所述“读前暂停”也不一致。固定 sleep 无论如何都不是严格的一致性证明。

本次未在真实 GitHub 上复现，因此记录为已确认存在的高风险机制，而非已发生的数据事故。

### DATA-02：非幂等 mutation 默认被自动重放

证据：`inspirations-farm-app/src/lib/api.ts:41-49,71-94`。

默认 `retryOnNetworkError=true`，最多发出三次请求，且不区分 HTTP 方法。受影响调用包括：

- 灵感创建：`capture-fab.tsx:71-74`、`inspiration-feed.tsx:144-147`
- 杂记创建：`jottings-card.tsx:98-105`
- 追加记录：`inspiration-feed.tsx:310-316`
- 图片关联：`jottings-card.tsx:156-166`

服务端已提交、响应在途中丢失时，可能生成重复灵感、杂记、patch 或图片嵌入。附件上传本身已显式关闭重试，说明现有代码也认识到该风险，但策略没有统一。

### DATA-03：YAML 可注入/损坏，且单文件失败会让整批加载失败

证据：

- `inspirations-farm-app/src/app/api/github/route.ts:92-105`：标签仅校验数量和长度
- `inspirations-farm-app/src/lib/github.ts:134-147`：手工拼接 frontmatter
- `inspirations-farm-app/src/lib/github.ts:242-282`：无上限 `Promise.all`，任一解析失败整批 reject

本地复现结果：

```text
标签 "[" 生成 YAMLException: unexpected end of the stream within a flow collection
标签 "safe]\nextraField: injected\n#" 可注入 extraField: injected
```

GitHub 不会替应用验证 YAML，因此坏文件可以成功落盘，之后影响整页读取。

### DATA-04：创建冲突和重复文件名处理不完整

- 灵感文件名精确到秒：`inspirations-farm-app/src/app/api/github/route.ts:107`。同秒创建没有附件上传那样的后缀重试。
- `modifyDailyJournal()` 在文件不存在时先创建：`inspirations-farm-app/src/lib/github.ts:761-776`。
- 并发创建同一日记时，后一请求可能得到 422；`withConflictRetry` 只识别 409。
- 多个 daily route 将上述错误统一映射为 500，调用方难以区分冲突、配额和真实服务错误。

### DATA-05：N+1 请求、无上限并发与历史数据增长

证据：

- `inspirations-farm-app/src/lib/dashboard-loader.ts:24`：今日页同时读取完整灵感库
- `inspirations-farm-app/src/lib/github.ts:240-282`：逐文件下载，完成后才过滤 completed

今日页其实只需要日记及完成任务 ID，却在任何完成联动判断之前下载全部灵感。灵感页还会随归档历史持续增加读取量。单文件损坏、GitHub 配额和函数超时都会由局部问题放大为整页不可用。

### DATA-06：灵感 ID 正则与 wiki link 文本未安全编码

证据：`inspirations-farm-app/src/app/api/daily/route.ts:172-181`。

- `ideaId` 未转义便进入 `new RegExp`。本地复现 `ideaId="["` 会抛出 `SyntaxError: Unterminated character class`。
- `ideaTitle` 直接进入 `[[id|title]]`，包含 `]]`、`|` 或换行时可破坏任务文本乃至 Markdown 结构。

### DATA-07：API 输入与错误合约不一致

- 多个 daily 请求只检查 truthy 或 TypeScript cast，没有统一运行时 schema。
- 日期格式检查不等于真实日历日期检查。
- addNote、full-document PUT 等缺少统一正文大小限制。
- `syncIdeas` 的 ID 数组没有数量上限。
- daily GET/POST/DELETE 大多把异常统一变成 500；GitHub 配额、404、409、413、422 的语义不一致。

## 6. P1：逻辑日与任务定位

### DAY-01：页面跨过 04:00 后不会可靠切换，且可能混用新旧日期

证据：

- `inspirations-farm-app/src/features/daily/daily-dashboard.tsx:133`：渲染时计算 date
- `daily-dashboard.tsx:249-280`：事件监听器以 `[]` 安装，捕获首轮 date/fetchJournal
- `daily-dashboard.tsx:538-549`：可把当前 render 的 date 与另一日期文件的任务定位器组合
- `inspirations-farm-app/src/features/jottings/jottings-card.tsx:48,68-88`：同类陈旧闭包
- `inspirations-farm-app/src/components/app-shell/workspace-shell.tsx:37-43`：没有逻辑日更新机制

具体后果包括旧日写入、错误刷新、新旧事件互相覆盖，以及新日期与旧任务定位器混用。

### DAY-02：跨日后可能静默删除未保存的专注记录

证据：

- `daily-dashboard.tsx:140-145`：stored date/path 不匹配就清除
- `daily-dashboard.tsx:602-605`：打开计时器时重复该清理
- `inspirations-farm-app/src/features/focus/focus-timer.tsx:111-126`：只有用户保存时才提交时长

跨过 04:00 后重新打开或恢复页面，尚未保存的 elapsed time 可能直接消失。

### TASK-01：删除任务可破坏围栏代码块

证据：`inspirations-farm-app/src/lib/cascade.ts:114-126` 计算了 `codeLines`，但 subtree 扫描没有使用它。

主会话复现：

~~~~text
输入:
- [ ] parent
  ```
code
  ```
- [ ] sibling

实际删除结果:
code
  ```
- [ ] sibling
~~~~

父任务和开始围栏被删除，代码与结束围栏残留，Markdown 结构损坏。

### TASK-02：Tab/空格混合缩进会把子任务插到兄弟任务下

证据：`inspirations-farm-app/src/lib/markdown-utils.ts:708-729` 使用原始 indent 字符串长度比较，而 parser 使用规范化层级。

主会话复现结果：

```text
- [ ] root
	- [ ] parent
  - [ ] sibling
		- [ ] child
```

请求的 parent 是 `parent`，新 child 实际成为 `sibling` 的后代。

### TASK-03：原目标任务消失后，专注时长可写入同名兄弟任务

证据：

- `inspirations-farm-app/src/lib/markdown-utils.ts:338-395`：没有同父同名 occurrence 身份，精确行失配后选择最近同名项
- `inspirations-farm-app/src/lib/focus-session.ts:51-59`：信任该 fallback

主会话复现：两个同父同名 `same` 中第二个被外部删除后，对第二个的旧 locator 写入 60 秒，结果第一个变成 `same ⏱️1m`。这是错误记录写入，不是普通行号变化。

## 7. P2/P3：其余已确认问题

| ID | 级别 | 问题与证据 | 后果 |
|---|---|---|---|
| TASK-04 | P2 | `daily-dashboard.tsx:323-331,453-460` 以第一个同名文本匹配或旧 index fallback | toggle、加子任务可能选错同名任务 |
| TASK-05 | P2 | `cascade.ts:184-193` 父状态未变即停止向上 | 删除最后 child 后祖父状态错误；已本地复现 |
| NOTE-01 | P2 | `markdown-utils.ts:798-805` 未检查过滤后的 firstLine | 空白杂记写成字面量 `undefined`；已本地复现 |
| NOTE-02 | P2 | `markdown-utils.ts:811-825` 在 summary 标题后立即创建杂记区 | 原 summary 正文被归入新杂记区 |
| NOTE-03 | P2 | `markdown-utils.ts:904-920` 只屏蔽单反引号 code span | 多反引号代码中的图片语法仍被改写 |
| NOTE-04 | P2 | `markdown-utils.ts:911-917` URL destination 中的 `)` 未处理 | 文件名含 `)` 时图片 URL 被截断 |
| NOTE-05 | P3 | `markdown-utils.ts:124-133` 标题 regex 不排除代码块 | 代码示例可被误认为真实标题 |
| TIME-01 | P2 | `time.ts:27-44` 只检查形状和 NaN | `2026-02-30` 被静默归一化为 3 月日期 |
| CLIENT-01 | P2 | `inspiration-feed.tsx:78-110`、`daily-dashboard.tsx:226-280`、`jottings-card.tsx:54-88` 无取消或请求代次 | 较慢旧响应覆盖较新状态 |
| CLIENT-02 | P2 | `daily-dashboard.tsx:309,323-375` 使用 retry 前数组与 retry 后数组按 index 比较，并吞掉归档错误 | 联动归档被跳过或假成功 |
| CLIENT-03 | P2 | `inspiration-feed.tsx:199-250` 延迟删除、unmount 清 timer、失败盲目 prepend | 删除被取消、假删除、幽灵或重复项 |
| CLIENT-04 | P2 | `inspiration-feed.tsx:267-345,629-632` 全局共享 appendText/appendingId | 卡片 A 完成会清除卡片 B 的草稿 |
| CLIENT-05 | P3 | `components/proxied-image.tsx:67-91` URL 变化不重置 objectUrl/failed | 暂时显示上一张图或永久保留失败状态 |
| CLIENT-06 | P3 | `daily-dashboard.tsx:655-678` + `focus-duration.ts:30-38` | 零秒保存被格式化成 1 分钟 |
| CLIENT-07 | P3 | `image-compress.ts:143-163` 不核对 canvas 输出 `blob.type` | 不支持 WebP 的浏览器可能把 PNG 命名成 `.webp` |
| CLIENT-08 | P3 | `focus-timer-state.ts:268-295`、`focus-timer.tsx:94-126` 单 key、无跨标签协调 | 标签页互相覆盖或清除专注状态 |

## 8. 文档、测试与运维差距

### DOC-01：当前文档与代码存在明显漂移

- `inspirations-farm-app/README.md:103-114` 和 `CLAUDE.md` 仍描述已不存在的 `home.tsx`、`dashboard-content.tsx` 等路径。
- 根 README 仍描述 Vercel cron/rollover，但当前源码没有对应 route 或 `vercel.json`。
- `.env.example:14-16` 仍保留未被源码使用的 `CRON_SECRET`。
- `src/lib/sentry.ts:36-60` 实际只输出控制台，并没有安装或调用真正的 Sentry SDK；文档不能把它当作已完成的错误上报。
- 04:00 逻辑日、另一台机器创建日记的运维事实没有在当前项目文档中一致表达。

### TEST-01：关键风险区域没有回归覆盖

- 没有直接的 `cascade.ts` 或 `time.ts` 测试。
- 没有 API 鉴权、路径逃逸、SSR 隐私、请求重放或真实 GitHub 冲突集成测试。
- 同名同父任务、混合缩进、代码块删除、空白 note、跨 04:00 等复现均未被现有 suite 覆盖。
- 没有 CI workflow 或当前 `progress.txt` / `lessons.md`。

## 9. 已有的良好基础

评审同时确认了以下有效防护，应在改造中保留：

- 生产未配置 APP_PIN 时默认拒绝，开发才允许显式放行：`src/lib/auth.ts:21-36`
- PIN 比较使用 `timingSafeEqual`
- full-document daily PUT 使用调用方 SHA，不以新 SHA 偷换旧内容：`src/lib/github.ts:697-727`
- Markdown 多数章节定位已经使用 mdast，保留原文而非全量重序列化
- 附件有流式大小限制、魔数识别、服务端命名和文件名白名单
- Mermaid 配置为 `securityLevel: "strict"`
- Markdown renderer 使用 `rehype-sanitize`
- `.env.local` 被忽略，未发现它被 Git 跟踪的历史记录
- 当前单元测试、类型检查、lint 和 build 均通过

## 10. 依赖公告检查

原始结果：`npm audit --omit=dev` 报告 **31 vulnerabilities（4 low、10 moderate、14 high、3 critical）**。

这些条目不能直接等同于 31 个本应用可利用漏洞；必须区分运行时路径、工具链、操作系统、部署方式和具体配置。

| 依赖 | 本地版本/关系 | 审计结果与处理建议 |
|---|---|---|
| `next` | 16.2.9，直接依赖 | critical；fix 指向 16.5.0。与 App Router、Image Optimization 等本应用路径有关，优先查官方指南并升级验证 |
| `mermaid` | 11.16.0，直接依赖 | moderate；涉及 prototype pollution、CSS injection、DoS 等公告，需升级并回归渲染 |
| `dompurify` | 3.4.12，经 Mermaid 引入 | high；与用户内容渲染相关，优先定向升级，不做未经审查的全量 force fix |
| `sharp` | 0.34.5，经 Next 引入 | high；需随 Next/官方兼容版本评估实际图片处理路径 |
| `katex` | 0.17.x，直接依赖 | low；prototype pollution 与 trust 限制组合场景，纳入升级评估 |
| `shadcn` 及 MCP/zod/cross-spawn 等 | 主要是工具链传递依赖 | 区分 CLI 与生产运行时；`shadcn` 可评估移到 devDependencies |

禁止把 `npm audit fix --force` 当作无需审查的自动答案，尤其当前审计结果同时包含降级建议和跨版本建议。

## 11. 优先级结论

1. 先建立服务端鉴权、去除 GET 副作用、清除私有缓存、限制 API 路径和 PAT 权限。
2. 统一原子写入与重试策略，修复跨日、任务身份和 Markdown 数据损坏。
3. 处理前端响应竞争、草稿/删除状态及逐文件错误隔离。
4. 降低 N+1 请求放大，升级运行时依赖并建立 API/E2E/CI 质量门。
5. 暂缓新功能、数据库迁移、离线私人副本和多用户扩展。

所有已确认的设计取舍见 `02-design.md`；实际验证证据与未执行项目持续记录在 `04-verification.md`。
