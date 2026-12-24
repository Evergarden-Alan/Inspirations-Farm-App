# 恢复、回退与降级规程（V17 / S4）

本文记录 Inspirations Farm 基线的恢复步骤、边界和降级行为。当前基线只启用日记、任务、杂记、灵感和附件；A/B/C 产品包与模型/伙伴后台**未启用**。真实 Vercel/WAF/Upstash、真机、受信离线 V12 与云端灾难恢复不在本地验证范围，标记为 not-run。

## 1. 停止与保留

1. 先停止新的业务写入；如需暂停外部 Hermes「每日日记带入」，由该外部任务的负责人按既有回滚说明暂停。不要从本应用修改生产 Hermes 或 Debian 脚本。
2. 保留 `pending_verification` 清单、operationId、已确认提交回执与任何本地未同步数据；不要删除或清空这些记录来“重试”。
3. 保留原 Git HEAD；若需要回退应用版本，保留当前数据提交历史，先只读核查，再恢复服务。绝不改写 vault Git 历史或删除任务块 ID（`^if-<uuid>`）。
4. 不恢复旧 Contents 写 API/旧私人缓存；若旧版本不满足会话或数据兼容要求，保持受控只读或暂停服务。

## 2. 隔离恢复步骤

- 恢复单位是 vault 的允许目录：`Journal/Daily/`、`Inspirations/`、`Assets/Sources/`、`Templates/`（以及现有配置的 `ATTACHMENTS_DIR`/`DIARY_TEMPLATE_PATH`）。不要把 vault 目录外的 `.env`、备份脚本或无关 secret 复制进恢复目录。
- 使用 Git 历史中的内容通过**新的恢复提交**恢复，或先复制到隔离目录验证后再以受控方式提交；不重写历史。
- 必需保留：笔记正文/标题、任务层级与 `^if-<uuid>` 任务 ID、图片引用（`![[...]]` 与 `Assets/Sources` 文件字节）、frontmatter（status/priority/tags/create）与追加记录。
- 恢复后先只读验证：任务可解析、父子关系/ID 不变、杂记与图片引用可渲染、媒体文件哈希一致、灵感 frontmatter/追加记录可读取；确认无误再恢复写入。
- 浏览器本地的草稿（按日期/按卡片）与专注状态保存在浏览器 localStorage，不随 vault 恢复；需要保留时由浏览器侧单独导出/保留，不把凭据写进笔记。
- 授权/环境配置（`AUTH_SECRET`、PIN、PAT、Upstash REST 配置）属于部署环境，不在 vault 中；恢复环境必须重新配置并通过会话/同源/限流检查，不能把旧私人缓存或旧 PIN 遮罩当作认证恢复。
- 基线的功能开关：没有启用 A/B/C 产品包，也没有应用内 cron；外部 Hermes 任务由部署方单独管理。恢复环境默认不会自动发送消息或执行任务。
- 隔离恢复演练命令：`npm --prefix inspirations-farm-app run test:recovery`。脚本只在系统临时目录构造合成 vault、复制允许目录并调用真实解析函数检查任务 ID、杂记、图片引用、灵感 frontmatter/追加记录与媒体哈希；不访问真实 vault、网络或模型。

## 3. 降级矩阵

| 场景 | 基线行为 | 证据/边界 |
|---|---|---|
| 模型超预算 / 模型不可用 | 应用基线不调用模型；日记/任务/灵感/附件读取与原子写入不依赖模型 | 依赖审计与依赖清单；外部 Hermes provider 失败时脚本 fail-closed，不提交 |
| 供应商不可用 | 外部 Hermes 选择器调用失败时停止并保留空日程；应用仍可手工编辑日记 | `ops/hermes/test_rollover.py` 的 provider failure/preserve 用例；本地测试，不代表生产调度 |
| 家庭后台宕机 | 应用基线没有必需的家庭后台；模型型 A/B/C 功能未启用 | 不启动后台服务；V17 真实后台演练 not-run |
| 手机移动网络/慢网 | GET 有超时与有限重试；写入不自动重放；未知结果返回 `pending_verification`，由用户核对 | `read-scaling`/`github-read-retry` 测试；真实移动网络 not-run |
| 桌面关机 | vault 在 GitHub；本应用不依赖桌面进程。外部 Hermes 若暂停，数据不丢；恢复后重验 | 本地恢复演练通过；外部调度/生产恢复 not-run |
| pending_verification | 展示待核对状态，按 operationId 查询回执；核对前不允许继续写入 | UI/引擎测试；不要直接再次提交相同 mutation |
| 恢复环境自动行为 | 应用无内置 cron/scheduler；恢复默认不自动发消息或执行任务；外部 Hermes 由负责人显式管理 | `recovery-contract.test.mjs` 检查无 `/cron/` 路由、无 `vercel.json`、无模型 SDK |

## 4. 回退顺序

1. 暂停新调度/付费处理（若有）和受影响写入；保留 pending_verification、回执、未同步草稿与媒体引用。
2. 核对提交回执，按需要以新的恢复提交恢复 vault 内容；不删除块 ID、不改写历史。
3. 回退应用版本时保持受控只读或暂停写入；不重新开放旧 Contents 写路径/私人缓存。
4. 恢复后重验登录/会话/只读页面、统一写入与幂等、任务 ID/逻辑日与恢复演练，再决定是否恢复写入。
