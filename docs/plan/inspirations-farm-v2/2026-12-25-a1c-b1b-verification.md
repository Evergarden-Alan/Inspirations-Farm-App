# 2026-12-25｜A1c 与 B1b 实施验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-25；A1c（T1–T6）与 B1b（J0–J7）；基线 `9d6c303`，本地提交 A1c `264e108`、`4f45639`，B1b `f38c90b`、`593f805`。未修改 `personal-core/feed/ledger.py`、`personal-core/tests/test_ledger.py`、Hermes、前端页面组件（除时间轴/编辑器接入）、部署配置和真实数据。
- 环境：Linux；Python `3.14.10`；SQLite `3.55.0`；Node `v26.15.1`；Next.js `16.5.0`；仅使用临时目录、合成数据与回环测试；未启动生产服务、未访问真实 Obsidian vault 或生产数据。

## A1c（T1–T6）

| 检查 | 结果 | 证据 |
|---|---|---|
| T1 实例展开与时区 | passed | `personal-core/tests/test_schedule.py` 7/7：04:00 边界、跨日区间不重复、单日取消不污染下周、同名不同 ID、后续版本、有效期闭区间、闰日、输入不变 |
| T2 v1→v2 迁移与恢复 | passed | `test_schedule_migration.py` 5/5：源 v1 不变、独立私有备份、目标不覆盖、快照/脚本失败回滚无半表、空间不足不发布、v2 备份恢复核对四表与外键；原 `test_store.py` 5/5、`test_health.py` 3/3、`test_unit_of_work.py` 3/3 继续通过 |
| T3 命令、预览与幂等 | passed | `test_schedule_commands.py` 6/6、`test_schedule_reader.py` 2/2：create/revise/disable/cancel/override/restore、同 ID 重复返回原回执、异内容冲突、旧版本冲突、未确认拒绝、业务 SQL 后失败回滚、7 日预览零写、只读读取不增加 `total_changes`、损坏行不吞为完整空集 |
| T4 受控接口 | passed | Core `test_schedule_service.py` 4/4：`today.read`/`schedule.read`/`schedule.write` 分离，401/403/400/409/413/503、缺确认、回执查询；Web `tests/schedule-routes.test.mjs` 2/2 |
| T5 时间轴与编辑 | passed | `tests/agenda-action.test.mjs` 1/1；`FixedAgenda` 渲染 current/upcoming/overlap/past，`ScheduleEditor` 7 日预览、确认保存、停用、待核对核对；未改变 A1a 零 extras 基线（默认 `FARM_EXTRAS_ENABLED` 关闭） |
| T6 联合回归 | 部分 passed | Core 50 项全量通过；Web 284 项通过；现有 A1 回归 45 项（A1a 5、A1b 6、M01–M04/U1 34）通过；K5 恢复/回放 `test_a1c_k5.py` 1/1；v1→v2→v3 迁移由 `test_job_upgrade.py` 覆盖；未进行真实设备、真实部署和外部来源 |

## B1b（J0–J7）

| 检查 | 结果 | 证据 |
|---|---|---|
| J0 基线 | passed | 开工核对 Core 0a/0b 与 A1c 迁移器，B1a `test_ledger.py` 4/4 保留 |
| J1 日报匹配 | passed | `test_job_digest.py` 3/3：deadline 分类、精确 URL、坏编码/错日/截断/重复块拒绝 |
| J2 封套与分类 | passed | `test_job_batch.py` 2/2：0/2、1/2、2/2、未知、通知失败、冲突、零结果；封套/哈希/重复 JSON 键/超限拒绝 |
| J3 固定文件读取 | passed | `test_job_fixture.py` 2/2：缺日报整批停止、修改输入拒绝且不改原文件、符号链接拒绝 |
| J4 v3 DDL 与外键门 | passed | `test_feed_schema.py` 2/2：第三条 DDL 失败回滚无半表、延迟外键在 commit 拒绝、版本保持 2 |
| J5 2→3 迁移 | passed | `test_job_upgrade.py` 1/1：源 v2 字节不变、备份 v2、目标 v3、日程四表哨兵一致、`feed_run` 为空；默认运行版本升至 3，旧 1→2 维护入口保留 |
| J6 导入与隔离 | passed | `test_job_repository.py` 8/8：同批重放、同 ID 异内容冲突、旧序列拒绝、隔离表不被来源触碰、`saved` 不进入来源载荷、晚到/较早首见日、恢复后重放、锁超时、并发同 ID、末步故障回滚、文件到库集成、下一日不重复发现 |
| J7 复算与容量 | passed | `test_job_counts.py` 1/1 独立复算四批观察/回执/插入/修订；5000 条容量演练：首批 56.2ms、二批 55.3ms，文件约 2.50MB/2.61MB，5000/0 新增、0/0 修订 |
| CI | 修改 | `.github/workflows/ci.yml` 新增独立 `personal-core` job（Python 3.11，无密钥，固定 action SHA）；未触发远端 CI |

## 全量命令与结果

| 检查 | 命令 | 实际 | 结果 |
|---|---|---|---|
| personal-core 全量 | `(cd personal-core && python3 -B -m unittest discover -s tests -v)` | 69/69 OK（含 A1c、B1b、B1a） | passed |
| Hermes | `python3 -B -m unittest discover -s ops/hermes -v` | 20/20 OK | passed |
| Web 单测 | `npm test` | 284/284 pass | passed |
| TypeScript | `npm run typecheck` | 退出 0 | passed |
| ESLint | `npm run lint` | 退出 0 | passed |
| 生产构建 | `npm run build` | 成功，含 schedule API 路由 | passed |
| 恢复演练 | `npm run test:recovery` | `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)` | passed |
| Web E2E（隔离） | `npx playwright test tests/e2e/a1-mobile-fixes.spec.ts tests/e2e/a1a-today.spec.ts tests/e2e/a1b-capture.spec.ts` | 45 passed | passed |
| 差异检查 | `git diff --check`；`git status -sb -uall` | 无空白错误；未跟踪 `prototypes/b1c-discover.html` 为 Codex 设计资产未触碰 | passed |

## 未运行项与剩余风险

- 真实 Debian/Python 3.11、Windows/异机、掉电、远程服务宿主、生产身份/凭证、Vercel 部署、真实来源、飞书、真实 Hermes 调度、模型调用、A1c 真实规则与 K5 真实服务联调均 `not-run`。
- A1c Web 时间轴仅在 `FARM_EXTRAS_ENABLED=1` 且配置 Core 地址与只读令牌时显示；默认关闭，不出现假数据或通知。
- B1c 设计与代码级计划未提供，按停止条件未开始；B2/C1 等未批准工作包未开始。
- B1b 仅提供本地库导入函数，无写入服务端点，未接真实 `seen_jobs.json`。

## 回退与恢复

- A1c：关闭 `FARM_SCHEDULE_ENABLED`/`FARM_EXTRAS_ENABLED` 即停规则写与时间轴，不删 v2 表；已有新命令后不能直接回切旧库，需停写、核对回执、保留新库并人工恢复。
- B1b：可停止新导入路径回退到 v2 备份，不删除 `feed_*` 或旧回执；`upgrade_jobs` 源库和备份字节不变，目标不覆盖。
- 未修改 B1a、Hermes、真实 vault、Git 历史或生产数据。
