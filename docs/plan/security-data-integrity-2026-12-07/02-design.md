# Inspirations Farm 安全与数据一致性加固设计

- 日期：2026-12-07
- 状态：用户已于 2026-12-07 复核并批准本书面规格；后续变更需重新确认
- 依据：`01-review.md`
- 下一阶段：本书面规格获用户明确批准后，使用 `superpowers:writing-plans` 编写 `03-implementation-plan.md` 总纲及阶段 0 详细计划；后续阶段分别编写子计划
- 实施约束：本文件不构成改代码、创建云资源、提交或推送 Git 的授权

## 1. 目标

在保留“单用户、Obsidian + GitHub vault 为事实源、Next.js PWA”的前提下：

1. 未通过服务端鉴权时，不返回私人内容，也不触发任何 GitHub 读取或写入。
2. 每个业务写操作及其涉及的全部文件，都在同一个 Git commit 中原子生效。
3. 不用时间延迟猜测一致性，不让旧请求、同名任务或跨日状态写错目标。
4. 单个损坏文件不拖垮整个工作区，非幂等请求不被盲重放。
5. 每一阶段都有可复现测试、真实验证证据和明确回滚方式。

## 2. 非目标

本轮不做：

- 多用户、团队权限、实时协同或 WebSocket 同步
- 私人内容离线副本或离线编辑队列
- 主数据库迁移、全文搜索索引、缓存中台或持久任务队列
- 归档目录搬迁或全库任务 ID 一次性重写
- Passkey/WebAuthn
- 新功能扩展、视觉重设计、A/B 测试
- 在真实 vault 中执行写入型测试

归档目录迁移和索引层只有在后续容量数据证明必要时才单独立项。

## 3. 已确认的决策记录

| 决策点 | 用户选择 | 设计含义 |
|---|---|---|
| 总体路线 | B：分阶段彻底加固 | 五阶段实施，不采用一次性大爆炸重写 |
| PIN 安全边界 | 真正访问控制 | 客户端 overlay 不再是安全边界 |
| 离线行为 | A：在线鉴权 | 离线只显示公共页面，不保存私人副本 |
| 任务与灵感一致性 | 两文件原子提交 | 不允许任务完成而灵感归档悄悄失败 |
| 原子提交范围 | 全部写操作统一 | 不再保留 Contents API PUT 写路径 |
| 原子提交实现 | GraphQL `createCommitOnBranch` | 使用 `expectedHeadOid`，支持多文件与二进制 |
| 04:00 行为 | 提示后手动切换 | 不自动打断当前页面，不混用新旧日期 |
| 任务身份 | 持久任务 ID | Obsidian 原生块 ID，旧任务渐进补齐 |
| 删除行为 | 默认归档 | 永久删除独立菜单并再次确认 |
| 登录凭证 | 保留短 PIN | 必须增加持久 IP + 全局限流并接受残余风险 |
| 写入验证环境 | 独立测试仓库 | 真实 vault 不做写入型验证 |

## 4. 总体架构

```text
未登录浏览器
  → 公共 /login 或公共离线页
  → 不执行 workspace loader，不读取 GitHub

登录流程
  → POST /api/auth/unlock
  → 持久 IP/全局限流 + PIN 校验
  → 设置 HttpOnly 签名会话 Cookie
  → 完整跳转到同源目标页面

已登录页面读取
  → workspace page / API
  → requireAuth()
  → 只读 GitHub 查询
  → 返回私人数据；GET 不产生任何写入

业务写入
  → mutation API
  → requireAuth() + 同源检查 + 输入校验
  → 查询分支 HEAD 与所需文件快照
  → 验证 blob 内容哈希并执行业务 operation
  → createCommitOnBranch(expectedHeadOid, 全部 additions/deletions)
  → 返回新 HEAD、权威 content/sha/path/date
```

Next proxy 可以改善重定向体验，但不能作为唯一防线。每个 workspace page、loader 和 API route 都必须在数据访问前独立鉴权；不能只依赖 layout，因为页面与布局可能并行执行。

## 5. 鉴权、会话与限流

### 5.1 公共与私有路由

- 新增公共 `/login`，不属于 `(workspace)` 数据加载路径。
- workspace 页面在调用 `loadTodayWorkspace()`、`getInspirations()`、`loadJottingsWorkspace()` 前调用 `requireAuth()`。
- 除公共 `/api/auth/unlock` 外，所有 API 在处理请求正文或 GitHub 操作前调用 `requireAuth()`；unlock 只接受规定大小的 PIN 请求并执行限流。
- 未认证页面请求只返回登录跳转；API 只返回 401。
- `returnTo` 只允许同源、以单个 `/` 开头且不以 `//` 开头的内部路径，并拒绝反斜杠与编码后的等价绕过，防止开放重定向。

### 5.2 会话

- 保留 `APP_PIN` 的 4–6 位数字形式。
- 新增至少 32 字节随机值的 `AUTH_SECRET`，不使用短 PIN 派生会话签名密钥。
- 新增 `AUTH_SESSION_VERSION`，默认 `1`；修改它或轮换 `AUTH_SECRET` 可使全部旧会话失效。
- 会话包含 `iat`、`exp`、`nonce`、`version`，使用 HMAC-SHA256 签名并校验。
- Cookie：`HttpOnly`、`Secure`、`SameSite=Lax`、`Path=/`。
- 会话固定有效期 7 天，到期重新登录；不在本轮实现单设备远程吊销。
- `POST /api/auth/logout` 清除 Cookie 并完整跳转 `/login`。
- 解锁、登出和 `auth:expired` 都进行完整页面跳转，清除旧 DOM、组件状态和内存中的 blob URL。
- 删除 localStorage PIN 与直接 `x-app-pin` API 鉴权通道，避免绕过统一限流。

### 5.3 短 PIN 的强制补偿控制

用户明确选择保留短 PIN，因此以下限制是上线硬条件，而不是可选优化：

- 同一 IP：15 分钟内最多 5 次失败尝试。
- 全局：15 分钟内最多 10 次失败尝试。
- 超限返回 429 和 `Retry-After`；已有有效会话不受登录计数器影响。
- IP 计数优先由 Vercel WAF 实施；全局计数使用持久存储，首选 Upstash Redis。
- serverless 实例内 Map 不得作为唯一限流状态。
- 部署验收必须证明 IP 规则和全局持久计数都已启用，不能只配置其中一项。
- 持久全局限流不可用或未配置时，unlock 返回 503 并失败关闭；不能绕过限流继续接受 PIN。
- 日志只记录请求 ID、结果类别和计数器状态，不记录 PIN、会话签名或请求正文。

已接受的残余风险：短 PIN 的密钥空间小，持久全局限流可能遭受分布式猜测或恶意锁定尝试。系统以 429、告警和已有会话不受影响降低影响，但不宣称短 PIN 与强口令等价。

### 5.4 同源与安全头

- 所有 mutation 校验 `Origin`/`Host` 与部署配置一致，拒绝跨站写入。
- workspace/API 响应使用 `Cache-Control: private, no-store`。
- 增加 `X-Content-Type-Options: nosniff`、严格 Referrer Policy、`frame-ancestors 'none'`。
- 完整 CSP 使用与 Next 内联脚本、KaTeX、Mermaid 相容的 nonce/hash 策略单独验证，不能为了赶进度加入会阻塞应用的宽泛规则。

## 6. 缓存与 PWA

Service Worker 改为静态资源 allowlist：

允许缓存：

- `/_next/static/` 中带内容哈希的构建资源
- 图标、manifest、公共离线页

禁止缓存：

- `/` 和任何页面 HTML
- RSC/Client Router 请求
- `/api/` 全部响应
- 附件和任何私人内容

其他行为：

- 新 SW 激活时删除旧版本缓存，包括已缓存的 `/` 和旧 RSC 响应。
- 非静态请求直接走网络，不进入通用 cache-first 分支。
- 附件响应改为 `private, no-store`。
- 离线只显示公共说明页，不显示任务、灵感、杂记或图片。
- 安装、升级、登出和旧缓存清除均有浏览器自动化验证。

## 7. 统一 GraphQL 原子写入层

### 7.1 统一入口

所有 mutation 汇聚到一个服务端 `commitOperation` 合约：

```ts
commitOperation({
  expectedHeadOid,
  operationId,
  summary,
  additions: [{ path, contentsBase64 }],
  deletions: [{ path }]
})
```

适用范围包括但不限于：

- 灵感创建、追加、归档、恢复、永久删除、同步状态
- 日记创建、任务状态、添加/删除任务、添加子任务
- 杂记、图片上传与图片关联
- 专注时长保存
- 灵感推送到日记以及联动任务完成 + 灵感归档

每个业务操作涉及的全部文件必须进入同一次 `createCommitOnBranch`。禁止再在业务层调用 Contents API PUT/DELETE 写入。

### 7.2 快照与冲突

1. 查询目标分支 HEAD commit OID 和所需文件 blob。
2. 对文本按原始 UTF-8 字节计算 `SHA1("blob " + 字节长度 + "\\0" + 内容)`，与 blob OID 比较。
3. OID 与内容不一致时，只重读，不写入。
4. 业务 operation 在已验证快照上生成 additions/deletions。
5. 以 HEAD OID 作为 `expectedHeadOid` 调用 mutation。
6. HEAD 已变化时重新读取、重新执行同一 operation；最多三次，仍冲突则返回 409。
7. 不强制更新 ref，不改写历史。

GraphQL `FileAddition.contents` 使用 RFC 4648 Base64，文本不做隐式行尾转换，二进制附件走同一原子提交路径。现有二进制读取可继续使用受控 raw endpoint。

### 7.3 操作标识与不明结果

- 每次 mutation 生成 `operationId`（UUID），同时用于 `clientMutationId` 和 commit message trailer。
- 网络结果不明时，先按 `operationId` 查询最近提交，判断操作是否已经生效。
- 新建、追加等每执行一次都会增加内容的操作，不自动盲重放。
- `setTaskDone`、归档、恢复、幂等删除、具有基线校验的专注保存，可按明确规则重试。
- 对仍需用户判断的不明结果，UI 显示“结果待确认”，提供刷新核对，而不是直接再次创建。

### 7.4 配额与错误

REST 与 GraphQL 的配额和错误分别处理，不再沿用“每小时固定 5000 次”的单一文案。

统一映射：400、401、403、404、409、413、422、429、500、502、503。对客户端返回可操作的安全错误；详细正文只进入不含敏感内容的服务端结构化日志。

真实测试仓库必须先验证 fine-grained PAT 对 GraphQL mutation 的权限。若权限不满足，不通过扩大 PAT 范围绕过；暂停该阶段并重新提交实现选择给用户。

## 8. API 与资源边界

客户端不再提交任意仓库路径，只提交业务标识：

- `date`：严格 `YYYY-MM-DD`，并验证真实日历日期。
- `ideaId`：符合当前时间戳 ID 格式；若以后支持其他 ID，使用单独明确的白名单。
- `taskId`：`^if-` 后的 UUID 部分，按格式校验。
- `status`：`active | completed`。
- `priority`：`p0 | p1 | p2 | p3`。
- `tags`：最多 10 个，每个 trimming 后非空、最长 50，使用结构化 YAML 序列化。
- `content`、patch、note、数组长度、JSON body、附件均有明确大小上限。

服务端构造唯一允许的路径：

- `Journal/Daily/<date>.md`
- `Inspirations/<ideaId>.md`
- `<ATTACHMENTS_DIR>/<safeFilename>`

路由和底层服务都校验路径；URL 路径段正确编码，拒绝点段、斜杠逃逸、查询/fragment 注入。wiki link 文本和动态正则不使用未经转义的原始输入。

灵感新建使用结构化 frontmatter，不手工拼接 YAML。单文件解析失败时返回带路径的 `parseError` 项，其余项目正常显示；不得静默丢弃坏文件。

## 9. GET 只读与联动提交

- 从 `loadTodayWorkspace()` 删除灵感同步写入。
- 今日页先只读取日记，不再预先下载整个灵感库。
- 完成联动任务时，日记修改与灵感归档在同一个 GraphQL commit 中提交。
- 显式 `syncIdeas` 也把该批次的所有文件修改放入同一个 commit。
- 对账只能由已鉴权的显式 mutation 触发，不能由 GET、预取或爬虫触发。
- mutation 返回新 HEAD 与权威内容；客户端不再因担心旧副本而立即执行第二次全量刷新。

## 10. 逻辑日与专注状态

### 10.1 两种日期分离

新增共享逻辑日控制器：

- `currentLogicalDate`：当前北京时间 04:00 边界所属日期。
- `viewDate`：页面正在查看/编辑的日期。

控制器计算下一次北京 04:00，并在 timer、页面重新可见、网络恢复时重新校准。

04:00 到达后：

- 显示“新的一天已开始”提示，不自动切换。
- 用户点击后才修改 `viewDate` 并加载新日记。
- 未切换前，读取、事件和 mutation 继续明确使用旧 `viewDate`，不会混用新日期和旧任务定位器。
- 草稿按 `viewDate` 保存；切换不删除其他日期草稿。
- 请求携带日期与代次，旧日期响应不得覆盖新页面。

### 10.2 专注记录

- 专注持久状态升级到包含 `date`、`taskId`、session ID、基线和当前分配的版本。
- 从旧版本迁移时只允许严格、无歧义匹配；失败则保留原始记录并提示，不猜测同名任务。
- date/path 不匹配不再自动清除记录。
- 跨日后可继续原日期专注，或由用户明确选择“保存到原日期”或“丢弃”。
- 全零 session 不写入；正时长才按既定最小单位取整。
- 跨标签页使用 `BroadcastChannel` 维护单会话所有权；另一标签页必须明确接管，保存时只清除对应 session ID。

## 11. 持久任务 ID

格式采用 Obsidian 原生块 ID：

```md
- [ ] 买牛奶 ^if-<uuid>
```

规则：

- 新任务由服务端生成 UUID，ID 放在任务元数据末尾。
- parser 将 ID 从展示文本剥离，但在原文修改中保留。
- 现有任务不全库迁移；成功编辑旧任务时，在同一个原子 commit 中补齐 ID。
- 无 ID 的 legacy 操作只能使用严格 locator（原行、父级、规范化文本、indent、同父同名 occurrence）。任何歧义返回 409，不选择“最近同名项”。
- 同一文件内重复 taskId、taskId 缺失且无法唯一匹配、taskId 与日期路径不匹配，都拒绝写入。
- 凡继续执行 rollover 的外部脚本都必须保留任务 ID；以 `date + taskId` 定位跨日任务。实施前用真实格式样例核对，若外部脚本不满足，则停止该阶段并协调修改，不能由本应用静默删除 ID。
- toggle API 改为 `setTaskDone(taskId, done)`，避免网络重试时反复反转状态。

## 12. Markdown 与日期修复契约

必须为下列已复现问题建立先失败后通过的回归测试：

1. 删除任务时，整个嵌套 fenced code block 一并处理，不能遗留代码或结束围栏。
2. 插入子任务统一使用规范化 indent 层级，不比较原始 Tab/空格字符串长度。
3. 无 ID 任务不使用最近同名 fallback；有 ID 任务只按 ID 定位。
4. 删除任务后重新计算所有受影响祖先，不因父状态未变而漏掉祖父变化。
5. 空白杂记在路由和纯函数两层拒绝，不能写入 `undefined`。
6. 缺少杂记区时，在 summary 正文之后、下一章节边界之前创建，不改变原有正文归属。
7. 图片 wikilink 转换使用 AST 识别 inline code，支持任意长度反引号。
8. 图片 URL 使用安全 destination 编码，文件名含 `)` 也不得截断。
9. 标题提取和剥离排除 fenced code。
10. 日期解析验证实际年月日，`2026-02-30` 等输入必须失败而非自动进位。

优先复用 mdast 定位与原文 splice，不做全量 Markdown 重序列化。

## 13. 客户端状态、归档与删除

- 每个数据组件维护 request generation 或 AbortController，只允许最新请求提交状态。
- mutation 响应为权威状态；更新事件包含来源 ID、date、HEAD、content，忽略自身已处理事件。
- 不使用 detail-less 自触发 refetch 覆盖刚收到的权威 mutation 响应。
- 灵感追加草稿按 ideaId 存储，只清理本次完成的草稿。
- 普通“删除”在 UI 和 API 上改为“归档”，状态写为 `completed`，可撤销恢复为 `active`。
- 永久删除位于独立菜单，展示标题并再次确认；成功后才移除条目。
- 永久删除不提供虚假的定时撤销；需要恢复时通过 Git 历史新提交恢复，不改写历史。
- 归档目录本轮不迁移，仍使用 frontmatter 状态；UI 明确区分归档与永久删除。
- 图片 URL 变化时同步清除旧 object URL/failed 状态。
- WebP 分支必须核对 `blob.type`，否则回退 JPEG。
- 上传成功但 attach 失败的孤立附件不自动删除，避免误删；记录并允许后续核对。

## 14. 读取规模与错误隔离

本轮只做低风险、可验证的规模改进：

- 今日页移除全灵感库读取。
- 灵感逐文件读取使用有界并发（默认 8），不再无上限 `Promise.all`。
- 每个文件独立处理成功或 parseError，局部错误不使整页失败。
- 对 GitHub 读取设置超时和有限 GET 重试，不盲目重试写入。
- 记录文件数量、请求数、耗时和配额错误，为后续是否需要索引提供依据。

已知边界：本轮不解决 Contents 单目录超大列表、历史归档持续增长的长期索引问题。达到该规模前必须另立目录迁移或索引设计，不能宣称当前方案无限扩展。

## 15. 依赖与文档治理

- 按 Next 官方升级指南，从 16.2.9 升到覆盖审计公告的补丁版本；当前审计指向 16.5.0，实际锁定版本和证据写入验证文档。
- 定向升级 Mermaid/DOMPurify，并测试用户 SVG、数学、代码块和 sanitize 顺序。
- 评估 sharp/KaTeX 公告的实际运行路径，不以工具链噪声掩盖运行时风险。
- `shadcn` CLI 评估移入 devDependencies，区分构建工具与生产依赖。
- 不运行未经审查的 `npm audit fix --force`。
- 更新根/应用 README、CLAUDE、`.env.example`：当前路由、04:00、外部机器日记创建、真实 Sentry 状态、移除的 cron 配置。
- 实施开始时创建 `inspirations-farm-app/progress.txt` 与 `lessons.md`，用于断点续作和失败模式记录。
- Git commit、push、PR 只在用户另行明确要求时执行。

## 16. 测试与验收

### 16.1 本地自动化

- 单元测试：本文全部已复现输入，以及 frontmatter/wiki/date 的对抗性输入。
- API 集成：鉴权、同源、路径、正文上限、错误映射、重试策略。
- 模拟 GraphQL：多文件 commit、二进制、HEAD 冲突、旧 blob + 新 OID、重复 taskId、网络不明结果。
- 前端：请求乱序、跨 04:00、同名任务、草稿隔离、归档恢复、跨标签专注。
- 浏览器：未登录响应无私人标记、无 GitHub 调用；登录/登出/过期；离线缓存无私人内容。
- 每次阶段验收运行 test、typecheck、lint、build。

### 16.2 独立测试仓库

只使用专门的临时/测试 vault：

- fine-grained PAT GraphQL 权限 smoke test
- 单文件和多文件原子提交
- 两个并发 mutation 的 expectedHeadOid 冲突
- 创建、编辑、归档、恢复、永久删除与 Git 历史恢复
- 二进制附件、Obsidian 块 ID、模板和 rollover 兼容
- 模拟响应丢失后的 operationId 核对

不向真实 vault 写入测试数据。真实 vault 只做用户明确授权的只读格式核对。

### 16.3 上线门槛

- 所有 P0/P1 回归用例通过。
- test、typecheck、lint、build 通过。
- dependency critical 为 0；high 逐项判断，未修复的适用运行时 high 不得上线，工具链残余必须书面说明。
- 未登录页面和 API 测试证明无私人数据、无 GitHub 读取/写入。
- SW 升级测试证明旧私有缓存被删除。
- 独立测试仓库的 GraphQL 原子提交与冲突测试通过。
- 结果以 passed / failed / not-run 写入 `04-verification.md`，不能用文档替代运行证据。

## 17. 分阶段交付与回滚

### 阶段 0：规格、基线与依赖

- 完成本书面规格、实施计划、测试仓库和测试 fixtures。
- 隔离升级 Next/Mermaid 等依赖，先建立当前行为回归。

### 阶段 1：鉴权与缓存

- 服务端会话、全局限流、公共登录页、逐 loader/API 鉴权。
- GET 只读、SW 静态 allowlist、旧缓存清除、安全头。

### 阶段 2：统一写入与资源边界

- GraphQL 原子提交、快照校验、operationId、错误合约。
- 业务操作 API、结构化 YAML、路径/输入校验、重试策略。

### 阶段 3：任务、日期与客户端状态

- 持久 taskId、04:00 手动切换、专注迁移。
- Markdown 缺陷、请求代次、草稿隔离、默认归档与永久删除确认。

### 阶段 4：规模、文档与最终验收

- 今日页去全库读取、有界并发、错误隔离。
- 文档、CI、独立测试仓库 E2E 和完整验证记录。

每个阶段独立验证和复核，失败时不进入下一阶段。阶段验收是继续实施的门槛，不等于可以独立上线：阶段 0–2 不得单独成为生产版本，首个生产候选至少必须完成阶段 3，避免把鉴权、旧写层或任务身份修复的过渡状态部署出去。

部署回滚不会自动撤销已经产生的 Git 数据提交；任何数据恢复都通过新的恢复 commit 完成，不改写 vault 历史。旧应用若回滚，可能把 `^if-...` 当普通文本显示，这是已知的展示兼容风险，不得用删除 ID 的方式回滚数据。

## 18. 文档交付

本目录最终包含：

- `01-review.md`：完整发现、证据、风险与范围
- `02-design.md`：本总设计及全部用户决策
- `03-implementation-plan.md`：书面规格批准后生成的阶段总纲与阶段 0 详细计划
- `phase-N-implementation-plan.md`：后续每个阶段开始前分别生成的详细子计划
- `04-verification.md`：当前与各阶段的真实验证记录

本文件是统一架构总纲，不要求用单个实施计划一次性完成全部改造。每个阶段都有独立任务清单、验证门和恢复点；当前阶段未验收时，不开始下一阶段，也不把后续阶段的完成状态提前写成 passed。

实现中若发现外部依赖不兼容、需要扩大 PAT 权限、改变离线/短 PIN/原子提交等既定决策，必须暂停并重新给出选项，不得静默扩大范围。
