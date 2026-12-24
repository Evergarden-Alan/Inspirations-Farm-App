# 验证证据记录

- 开始日期：2026-12-07
- 基线：`main@0cbfec4`
- 原则：只记录实际执行的结果；不以代码阅读或文档代替运行证据
- 当前阶段：评审与设计，尚未开始产品实施

## 1. 数据与凭证边界

| 项目 | 状态 | 说明 |
|---|---|---|
| 读取 `.env.local` 值 | not-run | 仅确认 ignore/tracking 状态，未读取内容 |
| 请求线上应用 | not-run | 未检查 `todo.alanevergarden.xyz` |
| 请求真实 GitHub vault | not-run | 未读取、创建、修改或删除真实数据 |
| 生产漏洞利用 | not-run | 路径、鉴权与依赖问题均未对生产验证 |
| 创建云资源 | not-run | Upstash/WAF/测试仓库均尚未创建 |
| 产品代码修改 | not-run | 当前仅新增本目录文档 |

## 2. 基线质量门

执行时间：2026-12-07。

### 2.1 单元测试

命令：

```sh
npm --prefix inspirations-farm-app test
```

结果：**passed**。

```text
tests 56
pass 56
fail 0
duration_ms 160.345778
```

### 2.2 TypeScript

命令：

```sh
npm --prefix inspirations-farm-app run typecheck
```

结果：**passed**，无错误输出。

### 2.3 ESLint

命令：

```sh
npm --prefix inspirations-farm-app run lint
```

结果：**passed**，无错误输出。

### 2.4 生产构建

命令：

```sh
npm --prefix inspirations-farm-app run build
```

结果：**passed**。

```text
Next.js 16.2.9 (Turbopack)
✓ Compiled successfully in 4.0s
✓ Generating static pages (7/7)

ƒ /
ƒ /api/attachment
ƒ /api/daily
ƒ /api/github
ƒ /inspirations
ƒ /jottings
○ /manifest.webmanifest
```

构建后 `git status --short` 无产品代码改动输出。

## 3. 本地最小复现

### 3.1 YAML 标签注入与损坏

方法：使用项目本地 `gray-matter` + `js-yaml` JSON_SCHEMA，对 `createInspiration` 的同形 frontmatter 进行解析，不请求 GitHub。

结果：**confirmed**。

```text
YAML malicious-tag parse: YAMLException unexpected end of the stream within a flow collection
YAML injected fields: {"type":"inspiration","status":"active","tags":["safe"],"extraField":"injected"}
```

结论：标签可造成 YAML 解析失败，也可注入额外 frontmatter 字段。由于 GitHub 不验证业务 YAML，创建可成功后破坏后续读取。

### 3.2 路径规范化逃逸

方法：仅在 Node 中构造并规范化 URL，不发送网络请求。

结果：**confirmed（URL 级）**。

```text
Normalized daily-read URL:
https://api.github.com/repos/another-owner/another-repo/contents/private.txt?ignored=.md
```

结论：当前拼接方式不能将输入约束在原定目录或仓库路径内。真实 GitHub 响应未测试。

### 3.3 动态灵感 ID 正则

结果：**confirmed**。

```text
"[" => SyntaxError Invalid regular expression: Unterminated character class
".*" => \[\[.*(?:\||\]\])
"2026-01-01-123456" => 正常构造
```

### 3.4 任务、专注与杂记复现

执行方式：通过项目现有 strip-types/register-hooks Node harness 调用实际函数，不修改文件。

结果：以下均为 **confirmed**。

~~~~text
DELETE_FENCED "code\n  ```\n- [ ] sibling"

MIXED_INDENT "- [ ] root\n\t- [ ] parent\n  - [ ] sibling\n\t\t- [ ] child"

STALE_FOCUS "- [ ] A\n\t- [ ] same ⏱️1m"

BLANK_NOTE "## 今日杂记\n- **12:00** undefined\n"

DELETE_ANCESTOR "- [ ] grandparent\n  - [x] parent"
~~~~

分别证明：

1. 删除带代码块任务会留下代码和结束围栏。
2. 混合缩进会把 child 放到 sibling 下。
3. 删除原目标后，专注时长会写入同名兄弟任务。
4. 空白杂记会持久化为 `undefined`。
5. 删除最后 child 后，祖父任务未按全后代完成规则勾选。

### 3.5 专项代码审查

两路独立只读审查分别覆盖：

- frontend / client state / workspace SSR / focus / image
- markdown / cascade / date / focus-session / related tests

主会话对首屏鉴权、自动重放、跨日闭包、删除/插入、同名专注和空白杂记进行了源码或运行时交叉复核。其余发现均在 `01-review.md` 标明具体文件与行号，未把未复现项目描述为线上事故。

## 4. 依赖公告

命令：

```sh
npm --prefix inspirations-farm-app audit --omit=dev
```

结果：**failed（发现公告）**。

```text
31 vulnerabilities (4 low, 10 moderate, 14 high, 3 critical)
```

补充执行 `npm ls` 与 JSON 摘要，确认：

```text
next@16.2.9
mermaid@11.16.0
dompurify@3.4.12 (mermaid 传递依赖)
sharp@0.34.5 (next 传递依赖)
shadcn@4.14.1 及其工具链依赖
```

处理状态：**not-run（尚未升级）**。本公告计数不等于本应用可直接利用的漏洞数量；适用性和升级结果必须在实施阶段单独验证。

## 5. GitHub GraphQL 资料核实

实际读取了 GitHub 官方公开资料：

- <https://docs.github.com/public/fpt/schema.docs.graphql>
- <https://docs.github.com/en/graphql/guides/forming-calls-with-graphql>

已确认 Schema 中存在：

- `createCommitOnBranch`
- `CreateCommitOnBranchInput.expectedHeadOid`
- `FileChanges.additions/deletions`
- `FileAddition.contents: Base64String!`
- 文本与二进制 Base64 内容说明

实际 fine-grained PAT 对目标测试仓库执行 GraphQL mutation：**not-run**。这项是实施阶段的必要 smoke test，不能由 Schema 阅读替代。

部分第三方文档工具返回余额不足，随后使用官方公开页面和 Schema 直接核实；没有将失败工具的结果当作事实来源。

## 6. 当前未验证项目

以下全部为 **not-run**：

- 未登录真实响应中私人内容的线上抓取
- 真实 Service Worker 安装、升级和旧缓存清除
- 真实 GitHub stale content + fresh SHA 场景
- 真实并发创建、原子提交和 expectedHeadOid 冲突
- 真实 GraphQL 配额/错误映射
- 外部机器 rollover 对持久任务 ID 的处理
- Playwright 登录、跨日、离线和多标签页 E2E
- 依赖升级后的完整回归
- 生产部署、回滚或真实 vault 恢复

## 7. 实施阶段记录

尚未开始实施，因此没有阶段 0–4 的 passed 声明。

后续每个阶段必须追加：

- 实际命令、时间、commit/工作区标识
- passed / failed / not-run
- 失败输出与对应修复
- 测试仓库或浏览器证据位置
- 未验证项及未验证原因

不得把“测试未运行”写成“测试通过”，也不得把“代码已修改”写成“问题已解决”。

## 8. 书面规格自审

执行时间：2026-12-07。

| 检查 | 结果 | 处理 |
|---|---|---|
| 占位符扫描 | passed | 未发现 TBD、TODO、待定、待补或 placeholder |
| 内部一致性 | passed（修正后） | 明确 unlock 是公共认证端点；补充 returnTo 的 `//` 与编码绕过限制；要求 IP 与全局限流同时启用 |
| 范围检查 | passed（修正后） | 总设计拆成阶段总纲与逐阶段子计划；阶段 0–2 不得单独上线，首个生产候选至少完成阶段 3 |
| 歧义检查 | passed（修正后） | 明确外部 rollover 保留 taskId 是阶段依赖，不满足时停止并协调，不静默删除 ID |
| Markdown 格式 | passed（修正后） | 含嵌套代码围栏的复现块改用 `~~~~` |
| `git diff --check` | passed | 无 whitespace 错误输出 |

本次自审只修改文档，没有重新运行产品测试；产品实施验证仍为 not-run。

## 9. 书面规格批准与实施计划自审

### 9.1 用户复核

- 用户于 2026-12-07 选择“批准规格，写计划”。
- `02-design.md` 的状态已改为“用户已复核并批准；后续变更需重新确认”。
- 该批准只允许编写实施计划，不构成产品实施、创建云资源、Git 提交或部署授权。

### 9.2 计划产物

- 文件：`03-implementation-plan.md`
- 内容：五阶段总纲、Review Focus、阶段 0 的五个详细任务、每步命令和条件式 commit 步骤。
- 后续阶段没有伪装成已详细规划：每个阶段仍要求独立的 `phase-N-implementation-plan.md` 和用户复核。

### 9.3 计划自审结果

| 检查 | 结果 | 处理 |
|---|---|---|
| Spec coverage | passed | §5–6 归阶段 1，§7–9 归阶段 2，§10–13 归阶段 3，§14–18 归阶段 0/4；没有无归属的总规格要求 |
| Placeholder scan | passed | 未发现 TBD、TODO、implement later、空泛“适当处理”或“仿照其他任务” |
| Type/interface consistency | passed（修正后） | `graphql`/`requiredEnv` 均在同一 smoke harness 定义；Playwright 的 `Window.__fixtureXss` 改由 `tests/e2e/fixture-globals.d.ts` 声明 |
| Review Focus | passed | 错仓库/未 opt-in、缺 HEAD、Node 版本、动态路由、Mermaid/KaTeX/raw HTML 均有对应任务和验证步骤 |
| 命令与文件结构 | passed（修正后） | Playwright install 增加 `--`；engine 先于 npm install 写入；shadcn grep 引号修正；fixture 类型文件加入 commit 清单 |
| `git diff --check` | passed | 无 whitespace 错误输出 |

阶段 0 尚未执行：分支创建、测试仓库写入、依赖安装、浏览器 E2E 和产品代码修改全部为 not-run。

### 9.4 执行决定

用户于 2026-12-07 复核计划后选择“暂不执行”。因此：

- 阶段 0 未开始，阶段 1–4 的子计划也未编写。
- 不创建执行分支、测试仓库、PAT 或其他云资源。
- 不安装升级依赖，不修改产品代码，不运行写入型集成测试。
- 保留 `01-review.md`、`02-design.md`、`03-implementation-plan.md` 和本文件作为后续恢复依据。
- 当前文档目录尚未提交 Git；后续恢复时应先复核计划是否仍符合当时代码与依赖状态。

## 10. V2 合并后 S0 Task 1 部分执行记录（2026-12-23）

执行分支：`fix/security-data-integrity`，起点 `main@0cbfec4`；改动未提交。

| 项目 | 结果 | 实际输出/原因 |
|---|---|---|
| 运行时与测试加载器 | passed | Node `v26.15.1`，npm `12.2.3`，加载 `tests/register-hooks.mjs` 输出 `v26.15.1 test loader ready`，退出 0 |
| 未开启 `RUN_GITHUB_INTEGRATION` | passed（拒绝契约） | `Refusing GitHub integration without RUN_GITHUB_INTEGRATION=1`，退出 1，未发网络请求 |
| 错误仓库名 | passed（拒绝契约） | `Refusing repository not-the-test-vault; expected inspirations-farm-test-vault`，退出 1，未发网络请求 |
| 缺失分支拒绝（Task 1 Step 6） | passed（拒绝契约） | `Test branch not found: refs/heads/not-a-branch`，退出 1，未提交 |
| 隔离仓库提交与四路径回读（Task 1 Step 7） | passed | `ok: true`；`operationId` `35d65b61-a2da-4438-b136-345553268d3f`；commit `ce9b3058f5d2d6a85a85c5f48534a68353c8496c`；四路径均写入并回读 |

已创建 `inspirations-farm-app/tests/github-graphql-smoke.mjs`，并在 `package.json` 注册 `test:github`、在 `.env.example` 追加 `TEST_*` 变量占位。隔离测试仓库为 `Evergarden-Alan/inspirations-farm-test-vault`（私有，`main`）。测试提交：<https://github.com/Evergarden-Alan/inspirations-farm-test-vault/commit/ce9b3058f5d2d6a85a85c5f48534a68353c8496c>。V2 侧交叉记录见 `docs/plan/inspirations-farm-v2/2026-12-23-s0-task1.md`。

## 11. V2 合并后 S0 Task 2 执行记录（2026-12-23）

| 项目 | 结果 | 实际输出/原因 |
|---|---|---|
| fixture 契约测试（先写测试） | passed（预期失败） | 3 用例均因样例缺失 ENOENT，退出 1 |
| 新安全样例 | passed | 已创建 `mixed-indent.md`、`fenced-task.md`、`malformed-tags.json`、`invalid-dates.json` |
| fixture 契约测试（加样例后） | passed | 3 pass / 0 fail |
| 全量单元测试 | passed | `npm --prefix inspirations-farm-app test`：59 tests，59 pass / 0 fail |
| 执行记录初始化 | passed | 已创建 `inspirations-farm-app/progress.txt` 与 `lessons.md` |

V2 侧交叉记录见 `docs/plan/inspirations-farm-v2/2026-12-23-s0-task2.md`。未安装依赖、未提交或推送。

## 12. V2 合并后 S0 Task 3 执行记录（2026-12-23）

| 项目 | 结果 | 实际输出/原因 |
|---|---|---|
| 本地 Next.js 16 升级指南 | passed | 已阅读 `18-upgrading.md` 与 `version-16.md`；无自定义 webpack 或受影响 API 用法 |
| 升级前质量门 | passed | test 59/59；typecheck、lint 均退出 0；build 成功，动态路由保持 `ƒ` |
| 依赖版本变更 | passed | Node `v26.15.1`；`engines.node >=22.12.0`；`next@16.5.0`、`eslint-config-next@16.5.0`、`sharp@0.35.6` |
| 升级后单测/静态检查 | passed | test 59/59；typecheck、lint 均退出 0 |
| 升级后构建与路由 | passed | Next.js 16.5.0 (Turbopack) 构建成功；`ƒ /`、`ƒ /api/attachment`、`ƒ /api/daily`、`ƒ /api/github`、`ƒ /inspirations`、`ƒ /jottings` |

npm 安装报告 38 项 audit findings，未执行自动修复，留待 Task 5 分类处置。V2 侧交叉记录见 `docs/plan/inspirations-farm-v2/2026-12-23-s0-task3.md`。未提交或推送。

## 13. V2 合并后 S0 Task 4 执行记录（2026-12-23）

| 项目 | 结果 | 实际输出/原因 |
|---|---|---|
| Playwright 与 Chromium | passed | `@playwright/test@1.65.2`；Chromium 159.0.8154.6（chromium v1255 headless） |
| 升级前浏览器回归（首次） | failed（测试夹具问题） | 30s 超时：`127.0.0.1` 下 Next 16 dev 阻止跨源 dev 资源/HMR，客户端未 hydration，PIN 按钮保持 disabled |
| 升级前浏览器回归（修正夹具后） | passed | 将 `playwright.config.ts` 的 `baseURL` 与 `webServer.url` 改为 `localhost:3100` 后 1 passed |
| 渲染依赖升级 | passed | mermaid `12.4.1`、katex `0.19.1`、dompurify `3.5.2`（补丁版本高于预期 3.5.1）、sharp `0.35.6` |
| 升级后浏览器回归 | passed | 1 passed |
| 升级后单测/静态/构建 | passed | test 59/59；typecheck、lint 退出 0；build 成功且动态路由保持 `ƒ` |

`next dev` 自动更新了 `inspirations-farm-app/AGENTS.md` 的 Next agent 规则块（非手工编辑）。V2 侧交叉记录见 `docs/plan/inspirations-farm-v2/2026-12-23-s0-task4.md`。未提交或推送。

## 14. V2 合并后 S0 Task 5 与 Phase 0 验收（2026-12-23）

### 兼容矩阵

| 项 | 版本/结果 |
|---|---|
| Node / npm | `v26.15.1` / `12.2.3` |
| Next.js / eslint-config-next | `16.5.0` / `16.5.0` |
| React / React DOM | `19.2.4` / `19.2.4` |
| Mermaid | `12.4.1` |
| DOMPurify | `3.5.2`（mermaid 传递依赖） |
| KaTeX | 直接 `0.19.1`；传递 `0.16.47`（rehype-katex/remark-math）与 `0.18.10`（mermaid） |
| sharp | `0.35.6` |
| shadcn | `4.24.1`（devDependencies；运行源码无引用） |
| @playwright/test / Chromium | `1.65.2` / 159.0.8154.6（chromium v1255） |

### 依赖审计

- 定向 `npm update` 后：`npm audit --omit=dev` 为 critical 0 / high 0 / moderate 2 / low 4；`npm audit` 为 critical 0 / high 0 / moderate 9 / low 4。
- 已修复 high/critical 路径：es-toolkit `1.54.0`、gray-matter 下 js-yaml `3.15.3`、hast-util-from-html `2.1.0`、parse5 `8.1.1`、nanoid `3.3.20`、source-map-js `1.3.0`；开发路径 cross-spawn `7.1.2`、brace-expansion `1.1.22`/`5.1.6`、fast-uri `3.1.9`、systeminformation `5.33.39`、zod `4.6.7`、semver `7.8.6`、minimatch `10.2.6`。
- 剩余生产 moderate/low：`@tailwindcss/typography@0.5.20` 与 `postcss-selector-parser@6.0.10` 仅构建期处理仓库 CSS（无运行时用户输入路径）；`katex@0.16.47`（经 rehype-katex/remark-math）与 `rehype-katex@7.0.1`、`remark-math@6.0.0`、`micromark-extension-math@3.1.0` 为 low，触发需原型污染并绕过 trust，当前未启用 `trust`。均接受并记录。
- 剩余全量仅开发工具 moderate：@typescript-eslint 系列 8.65.0、typescript-eslint 8.65.0、minimatch 10.2.6，不进入生产构建，无运行时路径。

### Phase 0 全量门禁

| 命令 | 结果 |
|---|---|
| `npm --prefix inspirations-farm-app test` | passed（59/59） |
| `npm --prefix inspirations-farm-app run typecheck` | passed（退出 0） |
| `npm --prefix inspirations-farm-app run lint` | passed（退出 0） |
| `npm --prefix inspirations-farm-app run build` | passed（动态路由保持 `ƒ`） |
| `npm --prefix inspirations-farm-app run test:github` | passed（commit `f4c4eb954aeeb804d9fed4c70739f49a5bd2f115`） |
| `npm --prefix inspirations-farm-app run test:e2e` | passed（1 passed） |

未运行项：Vercel 项目 Node 版本读取（当前连接对团队 `alans-projects-c0e33329` 返回 403，未部署、未修改云配置；首次部署前必须复核）。

**Phase 0: passed**

V2 侧交叉记录见 `docs/plan/inspirations-farm-v2/2026-12-23-s0-task5.md`。未提交或推送。

## 15. Phase 1 验证记录（2026-12-23）

- 环境：Node `v26.15.1`；Next.js `16.5.0`；E2E 生产模式 `next build && next start`；端口 3100 隔离测试 vault；mock Upstash 3101；GitHub 录制代理 3102；Chromium 159.0.8154.6；分支 `fix/security-data-integrity`。
- V01：
  - 未登录页面/RSC 经 `src/proxy.ts` 307 跳转 `/login?returnTo=...`，响应无私人标记；API 401：passed
  - 未登录页面/RSC/API 请求零 GitHub 调用（录制代理 count 0），已登录请求 count > 0 正对照：passed
  - 会话 Cookie `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`：passed
  - 登出 303 `/login` 并清除 Cookie；伪造/过期 Cookie 拒绝：passed
  - 限流 5 IP / 10 全局返回 429 + `Retry-After`；Redis `EVAL` 原子并发边界（6 同 IP 仅 5 允许、11 不同 IP 仅 10 允许）；畸形 Store 响应 fail-closed；Store 不可用 503：passed
  - 可信代理 IP 头显式配置（未配置忽略头）；returnTo 上限 256 与 unlock body 512 一致；Unicode 重定向百分号编码：passed
  - 同源 mutation 403（缺少或跨站 Origin）：passed
  - 响应头 `Cache-Control: private, no-store`、`nosniff`、`Referrer-Policy`、`frame-ancestors 'none'`：passed
- V02：
  - GET 只读（`dashboard-loader` 不再调用 `getInspirations` / `syncCompletedIdeas`；`data.ts` 移除对账 helper）：passed
  - 生产模式 SW 自动注册、旧缓存清除、仅缓存静态 allowlist、离线只显示 `offline.html`、旧 `app_pin` 清理：passed
  - 附件 object URL 替换/淘汰不 revoke 已挂载图像，仅在会话清理时 revoke：passed
- 命令结果：
  - `npm --prefix inspirations-farm-app test`：94/94 pass
  - `npm --prefix inspirations-farm-app run typecheck`：退出 0
  - `npm --prefix inspirations-farm-app run lint`：退出 0
  - `npm --prefix inspirations-farm-app run build`：成功；路由 `ƒ /`、`ƒ /api/attachment`、`ƒ /api/auth/logout`、`ƒ /api/auth/unlock`、`ƒ /api/daily`、`ƒ /api/github`、`ƒ /inspirations`、`ƒ /jottings`、`ƒ /login`、`ƒ Proxy (Middleware)`，以及 `○ /manifest.webmanifest`
  - `npm --prefix inspirations-farm-app run test:github`：passed，commit `bb8c29d4652711da1e9367d12448e0c4655486f2`
  - `npm --prefix inspirations-farm-app run test:e2e`：6 passed（生产模式；auth 4、render 1、sw 1）
- 未运行项与剩余风险：Vercel WAF 真实规则与真实 Upstash 配置尚未部署验证；完整 CSP 未实现（本阶段仅 `frame-ancestors 'none'`）；S2 写入层、资源路径白名单、YAML 校验与 operationId 去重未实施；真实设备/受信离线 V12 未验证。
- 回退：恢复 Phase 1 提交；保留隔离测试仓库与历史证据；不改写用户数据或 Git 历史。

**Phase 1: passed**

V2 侧交叉记录见 `docs/plan/inspirations-farm-v2/2026-12-23-s1-verification.md`。

## 16. Phase 2 验证记录（2026-12-23）

- 环境：Node `v26.15.1`；npm `12.2.3`；Next.js `16.5.0`；隔离测试 vault `inspirations-farm-test-vault`；mock Upstash `3101`；GitHub 录制代理 `3102`；Chromium `159.0.8154.6`（Playwright chromium v1255）；E2E 使用生产构建 `next build && next start`；无真实 vault 读写。
- V03：
  - 严格日期/ideaId/status/priority/tags/内容/JSON/附件大小与路径白名单：passed（`write-contract.test.mjs`、`daily-operations.test.mjs`、`inspiration-operations.test.mjs`、`attach-image-operation.test.mjs`）
  - 结构化 YAML 注入样例（`[`、换行注入字段）与 wiki link 标题注入：passed（`write-contract.test.mjs`、`inspiration-operations.test.mjs` 的对抗 tags/title 与 wiki alias 用例）
  - 坏文件 parseError 隔离、其余灵感正常列表：passed（`inspiration-operations.test.mjs` 验证 `parseInspirationFile` 返回 `parseError`，`listInspirationsWithContent` 继续返回其余条目）
  - 旧通用路径写入/Contents PUT/DELETE 无残留：passed（`legacy-write-removal.test.mjs`、`operations-route.test.mjs`、`client-operations-contract.test.mjs`；E2E 旧 mutation 端点均返回 404/405/410）
  - 图片附件二进制上限 3MB，base64 与 JSON envelope 低于 Vercel 4.5MB body 上限且客户端同步限制：passed（`write-contract.test.mjs`、`image-compress.test.mjs`）
- V04：
  - 单快照、一次 `createCommitOnBranch`、`expectedHeadOid`：passed（`github-graphql.test.mjs`、`operation-engine.test.mjs`；`test:operations` 在隔离测试 vault 验证提交、回执与 blob 回读）
  - 并发/同秒创建冲突、已存在目标、HEAD 冲突最多 3 次重读重算：passed（`inspiration-operations.test.mjs` 同秒/已存在目标；`operation-engine.test.mjs` 3 次重读重算；`test:operations` 用过期 `expectedHeadOid` 验证真实 GitHub `Expected branch to point to ...` 错误映射为 `GitHeadConflictError`）
  - 重复 operationId 同摘要返回 duplicate 不重复提交；不同摘要 409；未知结果返回 `pending_verification`：passed（`operation-engine.test.mjs` 含历史查询延迟时 HEAD 提交消息回退；E2E `operations.spec.ts` 验证成功→duplicate→409 `OPERATION_ID_CONFLICT`→校验失败 400→删除）
  - 日记 + 联动灵感归档同一 commit；图片 + 引用同一 commit：passed（`daily-operations.test.mjs` 的 `updateDaily` 联动归档 additions；`attach-image-operation.test.mjs` 图片字节与日记引用同 commit；`test:operations` 真实测试 vault 多文件提交 `Journal/Daily/2099-12-31.md` 与 `Journal/Daily/2099-12-30.md` 并回读验证）
  - 旧 mutation 端点返回 405/410；客户端无自动 mutation 重放：passed（`operations-route.test.mjs`、`client-operations-contract.test.mjs`、`api-auth-contract.test.mjs`；E2E `legacy mutation endpoints are rejected`；`apiFetch` 仅 GET 默认重试，`apiOperation` 不自动重放）
  - 跨组件 revision 同步与 pending_verification 展示：passed（`client-operations-contract.test.mjs` 验证 daily 任务写入广播含 sha 的 `daily:updated`、jottings 监听同步 `dailySha`、daily pending 状态保留 operationId 并通过 `getOperationStatus` 核对后再允许操作）
- 命令结果：
  - `npm --prefix inspirations-farm-app test`：139/139 pass
  - `npm --prefix inspirations-farm-app run typecheck`：退出 0
  - `npm --prefix inspirations-farm-app run lint`：退出 0
  - `npm --prefix inspirations-farm-app run build`：成功；动态路由 `ƒ /`、`ƒ /api/attachment`、`ƒ /api/auth/logout`、`ƒ /api/auth/unlock`、`ƒ /api/daily`、`ƒ /api/github`、`ƒ /api/operations`、`ƒ /api/operations/[operationId]`、`ƒ /inspirations`、`ƒ /jottings`、`ƒ /login`、`ƒ Proxy (Middleware)`，以及 `○ /manifest.webmanifest`
  - `npm --prefix inspirations-farm-app run test:github`：passed，commit `d8d9caf984f794ca36d8efbd7cd46958f7949aad`
  - `npm --prefix inspirations-farm-app run test:operations`：passed；operationId `52383028-4212-4988-9a2a-3758d7a07213`，commit `f2cac222b5799143cdb48bd2c020a43beeaa7a98`，multiFileCommitOid `84c52da8f8153bfee13d88741cdf8b20d95782c3`，conflictMapped `true`
  - `npm --prefix inspirations-farm-app run test:e2e`：8 passed（生产模式；auth 4、operations 2、render-regression 1、sw-cache 1）
- 独立审查修复后复验：图片上限调为 3MB 且请求体上限 4.5MB，daily/jottings revision 同步与 pending 核对 UI 已通过上述测试；未对真实 Vercel 运行 4.5MB 平台限制复验。
- 未运行项与剩余风险：真实 Vercel 部署与 WAF/Upstash/生产 Node 复核；S3 任务 ID/跨日/客户端竞态与 Markdown 修复；S4 规模/文档/CI；真实设备与受信离线 V12；完整 CSP 未实现。
- 回退：停止新写入入口并恢复 S2 提交前版本时，保留 `pending_verification` 清单与已确认 commit 回执；不删除测试仓库历史；不修改用户真实数据。

**Phase 2: passed**

V2 侧交叉记录见 `docs/plan/inspirations-farm-v2/2026-12-23-s2-verification.md`。

## 17. Phase 3 验证记录（2026-12-24）

- 环境：Node `v26.15.1`；Next.js `16.5.0`；分支 `fix/security-data-s3`；隔离测试仓库 `inspirations-farm-test-vault`；E2E 使用生产构建 `next build && next start`、mock Upstash `3101`、录制代理 `3102`；Chromium `159.0.8154.6`；无真实 vault 读写。
- Pre-flight Rollover ID sample：passed。独立复核结果：`python3 -B -m unittest discover -s ops/hermes -v` 19/19（审查修复新增负向与隐私最小化用例）；`rollover-preflight.mjs create candidate-create.md` 与 `merge candidate-merge.md` 通过；`hermes-create.md` / `hermes-merge.md` 负样本均按预期 exit 1；`rollover-fixtures.test.mjs` 6/6；候选产物 SHA-256 `31bdef35…`、`2ab46185…` 与交接记录一致。原始已部署脚本 SHA-256 `ae03fe87…`；独立审查后仓库源码 `ops/hermes/farm_rollover.py` 已加固（取消否定、证据最小化、四空格/缩进代码兼容），当前源码 SHA-256 `806123ff…`，生产已部署脚本未改动，需另行授权部署。仅证明隔离重放，生产 07:30 实际调度/推送/投递仍为 not-run。
- V05：
  - 逻辑日纯函数 03:59/04:01 边界与 E2E 时钟推进显示「新的一天已开始」、未点击前 viewDate 不变、点击后切换：passed（`tests/logical-day.test.mjs`、`tests/e2e/logical-day.spec.ts`）
  - 持久任务 ID 解析、重复 ID 拒绝、严格 locator 拒绝同名兄弟误写、服务端 `addTask/addSubtask/setTaskDone` 同 commit 补 ID：passed（`tests/task-identity.test.mjs`、`tests/task-operations.test.mjs`、`tests/e2e/tasks.spec.ts`）
  - 专注 v3 迁移严格匹配、零秒不写、跨标签 ownership 纯函数与契约、跨日继续/保存/丢弃 UI：passed（`tests/focus-migration.test.mjs`、`tests/focus-tab-owner.test.mjs`、`tests/focus-tab-contract.test.mjs`）；真实多浏览器标签交互未单独运行：not-run
  - 外部 rollover 样例：passed（见上；生产实际 07:30 调度 not-run；仓库 `ops/hermes/farm_rollover.py` 已按审查修复，生产部署版本未更改）
- V06：
  - 删除含围栏代码任务完整删除：passed（`tests/cascade.test.mjs`）
  - 混合 Tab/空格缩进插入子任务、跳过嵌套 fence 后保持后续任务归属：passed（`tests/cascade.test.mjs`）
  - 删除最后 child 后祖先重算、级联祖先且不跨章节边界：passed（`tests/cascade.test.mjs`）
  - 空白杂记拒绝、summary 后创建杂记、任意长度反引号 code span、括号文件名 URL 编码、代码块标题排除、`2026-02-30` 拒绝：passed（`tests/markdown-fixes.test.mjs`、`tests/time.test.mjs`、`tests/markdown-utils.test.mjs`）
- V07：
  - 请求代次忽略旧响应、带 sourceId 事件、jottings 草稿/每日草稿隔离、灵感按 ideaId 草稿、跨日期响应/ hydration/初始日校验：passed（`tests/request-generation.test.mjs`、`tests/date-drafts.test.mjs`、`tests/client-operations-contract.test.mjs`、`tests/client-task-ui-contract.test.mjs`）
  - 归档恢复与永久删除二次确认、失败/待核对保留条目、持久归档列表：passed（`tests/inspiration-archive-contract.test.mjs`）
  - ProxiedImage URL 变化重置、WebP 仅接受真实 `image/webp` blob：passed（`tests/media-client-contract.test.mjs`）
- 命令结果：
  - `npm --prefix inspirations-farm-app test`：194/194 pass
  - `npm --prefix inspirations-farm-app run typecheck`：退出 0
  - `npm --prefix inspirations-farm-app run lint`：退出 0
  - `npm --prefix inspirations-farm-app run build`：成功
  - `npm --prefix inspirations-farm-app run test:github`：passed，commit `a3a103d836af7495a95459e6a2dd82d2c435bf5d`
  - `npm --prefix inspirations-farm-app run test:operations`：passed；operationId `4efc31a8-fc4d-4b73-b34c-5833e5677705`，commit `78d349cb10de6967b43bb3b111a2603471121278`，multiFileCommitOid `bc48a48ff06883a4f45ebcf35a58c32a970256c8`，conflictMapped `true`
  - `npm --prefix inspirations-farm-app run test:task-operations`：passed；parentTaskId `02f0cffe-4cca-4354-adbc-7a9d9c8a780d`，childTaskId `667c547c-2836-411c-98fa-ca2365c82f29`，duplicateCommitOid `826d515ca53664a2fe3f877a9412120497599b83`，finalCommitOid `87b950f8a2274f89646da49ba8494f4e2cfe38f7`
  - `npm --prefix inspirations-farm-app run test:e2e`：10 passed（auth 4、logical-day 1、operations 2、render 1、sw-cache 1、tasks 1）
- 独立审查修复后复验（覆盖 Critical + Important）：遗留 locator/专注迁移重绑定、保留任务标记校验、cascade 章节边界、subtask fence 归属、逻辑日/初始数据/异步日期竞争、jottings 日期切换、provider 挂载刷新、新专注 owner/跨日恢复接管/清空广播/fallback、持久归档列表、E2E 写入与子任务/删除/fence 流程、Hermes 取消否定/证据最小化/缩进兼容均已先 RED 后 GREEN。两处 Minor 留给后续（candidate 夹具 EOF 空行、CaptureFab 未携带 sourceId 的 refresh 事件）。
- 未运行项与剩余风险：真实 Vercel 部署/WAF/Upstash/生产 Node 复核；外部 Hermes 07:30 生产实际运行（仓库源码加固尚未部署到 Debian 脚本，需另行授权）；真实多标签浏览器交互与真实设备；S4 规模/文档/CI；完整 CSP。E2E tasks 对 GitHub 提交后 REST 读一致性使用有界轮询等待，未改变产品读缓存策略。
- 回退说明：保留原任务 ID、草稿、未保存专注与 pending 清单；不删除 vault 历史；不改写任务 ID；恢复旧版本时维持受控只读或暂停写入，不恢复旧 Contents 写路径。

**Phase 3: passed（受上述 not-run 与后续 S4 门禁限制）**

V2 侧交叉记录见 `docs/plan/inspirations-farm-v2/2026-12-24-s3-verification.md`。


## 18. Phase 4 验证记录（2026-12-24）

- 环境：Node `v26.15.1`；Next.js `16.5.0`；分支 `fix/security-data-s4`，执行起点 `93cf26a`；隔离测试仓库 `inspirations-farm-test-vault`；E2E 生产模式 `next build && next start`、mock Upstash `3101`、录制代理 `3102`；Chromium `159.0.8154.6`；合成恢复演练只在系统临时目录运行。
- V08：
  - 首页不扫描全灵感库：passed（`read-only-pages.test.mjs` 验证 `/` loader 只有 `getTodos`、无 `getInspirations`；`dashboard-loader.ts` 不调用灵感列表）
  - 灵感读取有界并发（默认 8）、单文件超时与失败隔离：passed（`read-scaling.test.mjs` 验证并发上限 3/默认 8、超时 `Read timed out`、单文件 `Load failed:*` 不拖垮其他项；`withTimeout` 超时会 abort 底层读取并等待其结束再释放 worker 槽位）
  - 只对安全 GET 有限重试、POST 不重试、超时边界与不记录响应正文：passed（`github-read-retry.test.mjs`：GET 503 重试一次成功、GET 404 不重试、POST 503 仅 1 次、5ms 超时最多 3 次尝试；响应正文 sentinel 不出现在日志）
  - 读取指标只包含操作/文件数/请求数/耗时/错误类别：passed（`read-scaling.test.mjs` 断言摘要不包含私人正文；`github.ts` 只记录 `read-summary` JSON 摘要）
  - 文档/环境/CI 与真实路由、会话、04:00、外部 Hermes、Sentry 控制台现状一致：passed（`docs-contract.test.mjs`；`.env.example` 移除 cron secret；新增 `.github/workflows/ci.yml` 仅运行无秘密质量门与 Python rollover 测试，显式 `permissions: contents: read` 且 actions 固定到完整提交 SHA）
  - 单文件失败在灵感 UI 可见且禁用修改操作；`REPO_BRANCH` 同时用于 REST 读取与 GraphQL 写入；非协作 loader 超时不再挂起、外部取消不重试、body 读取超时可有限重试且解析错误不重试、非 2xx body 被取消：passed（`inspiration-error-ui-contract.test.mjs`、`github-branch-read.test.mjs`、`read-scaling.test.mjs`、`github-read-retry.test.mjs`）
- V17：
  - 隔离合成 vault 恢复演练：passed（`npm --prefix inspirations-farm-app run test:recovery` 输出 `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)`；验证任务 ID/父子关系、杂记与图片引用、灵感 frontmatter/追加记录、媒体 SHA、恢复边界外 sentinel 不被复制/输出）
  - 降级矩阵与恢复步骤：passed（`docs/plan/inspirations-farm-v2/recovery.md`；`recovery-contract.test.mjs` 覆盖模型/供应商/后台/网络/桌面关机/pending/ Hermes/Git 历史/草稿/授权等边界）
  - 应用基线无内置 scheduler/cron 或模型依赖；外部 Hermes provider 失败保持 fail-closed：passed（`recovery-contract.test.mjs`；`ops/hermes/test_rollover.py` provider failure 用例）
  - 真实云端恢复、模型预算/供应商故障、生产 Hermes 07:30 实际运行、真实移动网络/设备/离线 V12：not-run（仅本地合成与代码路径证据）
- 命令结果：
  - `npm --prefix inspirations-farm-app test`：214/214 pass
  - `npm --prefix inspirations-farm-app run typecheck`：退出 0
  - `npm --prefix inspirations-farm-app run lint`：退出 0
  - `npm --prefix inspirations-farm-app run build`：成功
  - `npm --prefix inspirations-farm-app run test:recovery`：passed（`tasks=2, notes=1, media=1, files=4`）
  - `python3 -B -m unittest discover -s ops/hermes -v`：19/19 OK
  - `npm --prefix inspirations-farm-app run test:github`：passed，commit `736712021a4cf70b4e4f88197fa26066834bf729`
  - `npm --prefix inspirations-farm-app run test:operations`：passed；operationId `ef16ecdb-d79e-4f86-9fc7-36d5682bbc2c`，commit `3c76f6f9f2687de836e171872c201efcca6d4e23`，multiFileCommitOid `7ca1fc00689af47b6c095d195cf6c6eb607c0b70`，conflictMapped `true`
  - `npm --prefix inspirations-farm-app run test:task-operations`：passed；parentTaskId `c9d67d49-df99-4510-83f2-4d7ee7513291`，childTaskId `2c86495a-0392-4583-82d1-5f8884a18b2f`，duplicateCommitOid `da19ee84a2864c8377764184fe302dba0b3a5366`，finalCommitOid `9d9fc464e6c5e653adebb620a6acb21ec8acd14d`
  - `npm --prefix inspirations-farm-app run test:e2e`：10 passed
- 独立审查修复后复验（覆盖 7 项 Important）：灵感 `parseError` UI 可见且禁用操作；`REPO_BRANCH` 一致应用于 REST 读取与 GraphQL 写入；非协作 loader 超时及时返回并测试默认并发 8；取消信号不重试、body 读取超时有限重试、解析错误不重试；非 2xx 响应 body 取消；恢复演练只复制精确的 `Journal/Daily`/`Inspirations`/`Assets/Sources`/`Templates` 路径并排除 vault 内 forbidden 目录；CI 最小权限 `contents: read` 与 action SHA 固定。对应测试均先 RED 后 GREEN，完整门禁复跑通过（214/214 单测、10 E2E）。
- 未运行项与剩余风险：真实 Vercel 部署、WAF/Upstash 生产配置、生产 Node 版本复核；真实外部 Hermes 07:30 生产实际运行与 Debian 脚本更新（仓库源码加固尚未部署）；真实多浏览器标签、真机、受信离线 V12、云端灾难恢复、真实模型预算/供应商故障。上述项在申请真实数据试用或部署前必须另行授权并复核。
- 回退说明：暂停新写入/外部自动化，保留 pending_verification 与回执；通过新恢复提交恢复 vault，不改写历史或任务 ID；不恢复旧 Contents 写路径/旧私人缓存；浏览器草稿/专注与部署授权配置单独处理；恢复后重验 S0–S3 与 V17。

**Phase 4: passed（受上述 not-run 与发布批准限制）**

V2 侧交叉记录见 `docs/plan/inspirations-farm-v2/2026-12-24-s4-verification.md`。
