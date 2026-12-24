# Inspirations Farm 🌱

个人灵感、日记与任务面板，使用私有 GitHub 仓库作为 Obsidian vault 的扁平文件存储，前端/服务端为 Next.js 16 App Router（React 19、Tailwind v4）。

## 当前状态

- 安全与数据一致性基础线 **S0–S4** 已完成并有本地验证记录。
- 产品工作包 A/B/C **未启用**；应用基线不包含模型/伙伴后台功能。
- 外部 Hermes 负责每天早上 07:30（北京时间）的日记带入；本仓库保存受审脚本源码与隔离重放记录，**不修改生产任务，生产首次运行未在本地验证**。
- 真实 Vercel 部署、WAF/Upstash 生产配置、真机/离线与云端恢复演练尚未验证。

## 真实路由

| 路由 | 方法 | 用途 |
|---|---|---|
| `/` | GET | 今日日记仪表盘（不扫描全灵感库） |
| `/jottings` | GET | 今日杂记 |
| `/inspirations` | GET | 灵感流（有界并发读取） |
| `/login` | GET | 公共登录页 |
| `/api/auth/unlock` | POST | 同源 PIN 解锁，设置 HttpOnly 会话 Cookie |
| `/api/auth/logout` | POST | 清除会话 |
| `/api/daily?date=YYYY-MM-DD` | GET | 读取指定日期日记 |
| `/api/github` | GET | 活跃灵感；`?archived=1` 读取归档 |
| `/api/attachment?file=...` | GET | 私有附件代理 |
| `/api/operations` | POST | **唯一业务写入入口** |
| `/api/operations/[operationId]` | GET | 查询操作回执/状态 |

旧写方法（`POST/PUT/DELETE /api/daily`、`/api/github`、`/api/attachment`）、旧 Contents 写入层和 Vercel Cron rollover 路由均已移除。

## 会话与写入边界

- 浏览器持有签名服务端会话 Cookie（`farm_session`），PIN 只在服务端校验，不在浏览器本地保存。
- 登录失败由 Upstash Redis 做 IP/全局限流；Store 不可用或响应异常时 fail-closed。
- 所有写操作经 `POST /api/operations`：UUID `operationId`、规范化摘要、`baseRevision` 校验，并通过一次 GraphQL `createCommitOnBranch` 原子提交；结果不明返回 `pending_verification`，不盲目重放。
- Service Worker 只缓存静态资源与公共离线说明页；私人响应使用 `Cache-Control: private, no-store`。

## 逻辑日与外部日记带入

- 逻辑日以 **北京时间 04:00** 为界；00:00–03:59 仍绑定前一日。
- 跨过 04:00 只显示提示，用户点击后才切换查看日期。
- 07:30 的 Hermes「每日日记带入」由 Debian 上的外部任务负责；应用本身没有内置 cron。生产任务与已部署脚本不在本仓库修改范围内；`ops/hermes/farm_rollover.py` 是审查后的源码副本，`docs/plan/inspirations-farm-v2/2026-12-23-s3-rollover.md` 记录隔离样本；生产 07:30 的实际运行未在本地验证。

## Sentry 现状

`src/lib/sentry.ts` 只是写入控制台的占位实现：未安装 `@sentry/nextjs`，不会向 Sentry 发送事件；`NEXT_PUBLIC_SENTRY_DSN` 不改变这一点。生产错误上报仍以控制台日志为准，除非另行审查授权真实 SDK。

## 恢复与回退

完整步骤与降级矩阵见 `docs/plan/inspirations-farm-v2/recovery.md`。摘要：

1. 暂停新写入与外部自动化（通过其负责人暂停外部 Hermes）；保留 `pending_verification` 清单与已确认回执。
2. 不改写 Git 历史、不删除任务块 ID（`^if-<uuid>`）；通过新恢复提交恢复 vault 内容，保持笔记、`Assets/Sources` 媒体引用与模板一致。
3. 浏览器本地草稿/专注状态、环境变量凭证和 Upstash 限流状态不在 vault 内，需单独处理。
4. 恢复环境默认不自动发送消息或执行任务；恢复写入前重跑 S0–S3 检查。

## 本地开发与验证

```bash
npm --prefix inspirations-farm-app install
npm --prefix inspirations-farm-app run dev
```

质量门（从仓库根目录执行）：

```bash
npm --prefix inspirations-farm-app test
npm --prefix inspirations-farm-app run typecheck
npm --prefix inspirations-farm-app run lint
npm --prefix inspirations-farm-app run build
npm --prefix inspirations-farm-app run test:recovery
python3 -B -m unittest discover -s ops/hermes -v
```

集成/E2E 必须使用隔离测试仓库环境（`RUN_GITHUB_INTEGRATION=1`、精确 `TEST_REPO_NAME=inspirations-farm-test-vault` 与 `TEST_*` 变量），绝不读写真 vault。详见 `inspirations-farm-app/.env.example`。
