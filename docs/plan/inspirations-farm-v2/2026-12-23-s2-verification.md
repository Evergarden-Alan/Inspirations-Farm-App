# 2026-12-23｜Phase 2（S2 统一 GraphQL 原子写入与资源边界）验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-23；S2（Tasks 1–10、验证中修复及独立审查修复）；V03–V04；分支 `fix/security-data-s2`，执行起点 `2100814`，功能代码至 `d0d50a5`，Task 10 补充了重复操作 HEAD 提交回退与真实 HEAD 冲突错误映射；独立审查后补充图片 3MB 上限、daily/jottings revision 同步与 pending 核对 UI 并重新验证。
- 环境、样例版本、设备与浏览器：Linux；Node `v26.15.1`；npm `12.2.3`；Next.js `16.5.0`；Chromium 159.0.8154.6（Playwright chromium v1255）；E2E 使用生产构建 `next build && next start`；端口 `3100` 使用隔离测试 vault `inspirations-farm-test-vault`；mock Upstash `3101`；GitHub 录制代理 `3102`；无真实 vault 读写。
- 实际命令或手动步骤、预期、实际、passed / failed / not-run：

| 检查 | 命令/动作 | 预期 | 实际 | 结果 |
|---|---|---|---|---|
| 单元与契约测试 | `npm --prefix inspirations-farm-app test` | 全部通过 | 139 tests，139 pass / 0 fail | passed |
| TypeScript | `npm --prefix inspirations-farm-app run typecheck` | 退出 0 | 退出 0 | passed |
| ESLint | `npm --prefix inspirations-farm-app run lint` | 退出 0 | 退出 0 | passed |
| 生产构建 | `npm --prefix inspirations-farm-app run build` | 成功且路由为动态 | 成功；`ƒ /`、`ƒ /api/attachment`、`ƒ /api/auth/logout`、`ƒ /api/auth/unlock`、`ƒ /api/daily`、`ƒ /api/github`、`ƒ /api/operations`、`ƒ /api/operations/[operationId]`、`ƒ /inspirations`、`ƒ /jottings`、`ƒ /login`、`ƒ Proxy (Middleware)`；`○ /manifest.webmanifest` | passed |
| 隔离测试 vault GraphQL 冒烟 | `npm --prefix inspirations-farm-app run test:github` | 提交与回读成功 | `ok: true`；commit `d8d9caf984f794ca36d8efbd7cd46958f7949aad` | passed |
| 隔离测试 vault operations 集成 | `npm --prefix inspirations-farm-app run test:operations` | 提交、回执、多文件与 HEAD 冲突验证成功 | `ok: true`；commit `f2cac222b5799143cdb48bd2c020a43beeaa7a98`；多文件 commit `84c52da8f8153bfee13d88741cdf8b20d95782c3`；`conflictMapped: true` | passed |
| 生产模式浏览器 E2E | `npm --prefix inspirations-farm-app run test:e2e` | 全部通过（`next build && next start`） | 8 passed（auth 4、operations 2、render-regression 1、sw-cache 1） | passed |

## V03 资源与内容边界

| 验收点 | 证据 | 结果 |
|---|---|---|
| 严格日期/ideaId/status/priority/tags/内容/JSON/附件大小与路径白名单 | `write-contract.test.mjs` 拒绝归一化/非法日期、路径穿越与未知 ID 格式、裁剪并限制标签；`daily-operations.test.mjs`、`inspiration-operations.test.mjs`、`attach-image-operation.test.mjs` 校验目标、内容长度与附件大小/后缀 | passed |
| 结构化 YAML 注入样例与 wiki link 标题注入 | `write-contract.test.mjs` 与 `inspiration-operations.test.mjs` 使用 `[`、换行字段与恶意标题生成合法 YAML/转义 wiki alias | passed |
| 坏文件 parseError 隔离 | `parseInspirationFile` 捕获解析错误返回 `parseError`；`listInspirationsWithContent` 继续返回其余文件 | passed |
| 旧通用路径写入/Contents PUT/DELETE 无残留 | `legacy-write-removal.test.mjs` 检查 `github.ts`/`github-client.ts` 无写函数与冲突重试 helper；`operations-route.test.mjs` 检查旧路由仅剩 GET；E2E 旧 mutation 端点返回 404/405/410 | passed |
| 图片附件大小边界适配 Vercel body 上限 | `write-contract.test.mjs` 验证 3MB 图片 base64 + envelope 低于 4.5MB 请求上限且超限 413；`image-compress.test.mjs` 客户端同样以 3MB 拒绝 | passed |

## V04 原子写入、幂等与冲突

| 验收点 | 证据 | 结果 |
|---|---|---|
| 单快照、一次 `createCommitOnBranch`、`expectedHeadOid` | `github-graphql.test.mjs` 验证快照 blob OID、提交输入与提交消息 trailer；`operation-engine.test.mjs` 验证一次提交与 `expectedHeadOid`；`test:operations` 在测试 vault 提交并回读 blob | passed |
| 并发/同秒创建冲突、已存在目标、HEAD 冲突最多 3 次重读重算 | `inspiration-operations.test.mjs` 覆盖同秒/已存在目标；`operation-engine.test.mjs` 覆盖 3 次重读重算与 409 `HEAD_CONFLICT`；`test:operations` 验证过期 `expectedHeadOid` 的真实 GitHub 错误映射为 `GitHeadConflictError` | passed |
| 重复 operationId 同摘要 duplicate 不重复提交、不同摘要 409、未知结果 pending_verification | `operation-engine.test.mjs` 覆盖同摘要、不同摘要、未知提交结果及历史查询延迟时 HEAD 提交消息回退；E2E 覆盖成功→duplicate→409 `OPERATION_ID_CONFLICT`→400 `INVALID_DATE`→删除 | passed |
| 日记 + 联动灵感归档同一 commit；图片 + 引用同一 commit | `daily-operations.test.mjs` 验证 `updateDaily` 同 additions 归档联动灵感；`attach-image-operation.test.mjs` 验证图片字节与日记引用同 commit；`test:operations` 真实测试 vault 提交两个日记文件并回读 | passed |
| 旧 mutation 端点 405/410；客户端无自动 mutation 重放 | `operations-route.test.mjs`、`client-operations-contract.test.mjs`、`api-auth-contract.test.mjs` 断言路由方法与重试策略；E2E `legacy mutation endpoints are rejected` | passed |
| 跨组件 revision 同步与 pending_verification 处理 | `client-operations-contract.test.mjs` 验证 daily 任务写入广播含 sha 的 `daily:updated`、jottings 监听更新 `dailySha`、daily pending 保留 operationId 并用 `getOperationStatus` 核对、禁止 pending 状态下继续操作 | passed |

## 偏差与说明

- 在首次 operations E2E 中，重复请求恰逢 GitHub 提交历史查询可见性延迟，`findOperationCommit` 未命中而同 operationId 再次提交；随后在 `readSnapshot` 同时读取当前 HEAD 提交消息，`executeOperation` 在历史未命中时以 HEAD 提交的 operationId/digest 兜底判重，并新增 `operation-engine.test.mjs` 回归用例（RED→GREEN）。测试仓库保留该失败探测产生的历史提交，不改写测试仓库历史。
- 真实测试 vault 的过期 `expectedHeadOid` 返回 `Expected branch to point to "..." but it did not.  Pull and try again.`，原错误映射正则未覆盖该文案；已补充 `github-graphql.test.mjs` 用真实文案验证 `GitHeadConflictError` 映射并通过（RED→GREEN），确保引擎按 HEAD 冲突重读重试而非误判 `pending_verification`。
- `test:operations` 按 Interfaces 在计划样例基础上补充了多文件提交与过期 HEAD 冲突检查；E2E `operations.spec.ts` 覆盖创建、duplicate、409 冲突、日期校验失败与删除，并确认旧写端点拒绝。
- 任务 9 移除了 `markdown-utils.test.mjs` 中直接测试已删除旧 PUT 函数 `updateDailyJournal` 的过期用例；该写语义已由 operation 层测试覆盖。
- 独立审查后修复三项 Important：将图片二进制上限与客户端上限同步降至 3MB、operation body 上限调为 4.5MB 以下，避免 base64 JSON 超过 Vercel 请求限制；daily 任务变更统一广播含 path/sha/content 的 `daily:updated` 并由 jottings 更新 `dailySha`；daily 的 pending_verification 保留 operationId、显示独立待核对状态、通过 `getOperationStatus` 核对并刷新前禁止继续操作。对应契约测试均先 RED 后 GREEN。
- 审查 Minor（inspiration 删除 pending 提示）按流程记入台账延迟处理；未在 S2 增加真实测试 vault 的 updateDaily 联动/attachImage 引擎集成测试（现有引擎多文件单测与直接多文件提交冒烟覆盖）。

## 未运行项与剩余风险

- not-run：真实 Vercel 部署与 WAF/Upstash/生产 Node 版本复核（本阶段未部署、未改云配置）；真实设备与受信离线 V12；完整 CSP。
- 本阶段未实现 S3 的任务块 ID、逻辑日/跨日、专注记录迁移与 Markdown/客户端竞态修复；未实现 S4 规模限制、文档、CI 与发布复核。
- 所有既有生产发现保持开放，直到对应后续阶段提供通过证据。
- 回退：停止新写入入口并恢复 S2 提交前版本；保留 `pending_verification` 清单与已确认 commit 回执；不删除测试仓库历史；不修改用户真实数据。
