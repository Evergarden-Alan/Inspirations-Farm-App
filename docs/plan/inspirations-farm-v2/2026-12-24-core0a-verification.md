# 2026-12-24｜Core-0a 本地持久化基础验证记录

- 日期、工作包、验收编号、代码版本与工作区差异：2026-12-24；Core-0a（Task 1–3）；本地基线 `bd48dab`（A1b/M01–M04 提交后）；新增 `personal-core/farm_core/{__init__,store,unit_of_work,snapshot}.py` 与 `personal-core/tests/{test_store,test_unit_of_work,test_snapshot}.py`，未修改 `feed/ledger.py`、`tests/test_ledger.py`、前端与部署配置。
- 环境、样例版本、设备与浏览器：Linux；Python `3.14.10`；SQLite `3.55.0`；全部测试使用 `tempfile.TemporaryDirectory()` 创建的独立私有临时目录与合成数据；未启动 HTTP 服务、未安装依赖、未访问真实 Obsidian vault、生产 seen_jobs.json、Hermes 配置或私人数据。
- 实际命令或手动步骤、预期、实际、passed / failed / not-run：

| 检查 | 命令/动作 | 预期 | 实际 | 结果 |
|---|---|---|---|---|
| 版本基线 | `python3 -B -c ...` | Python ≥ 3.11 | `3.14.10`；SQLite `3.55.0` | passed |
| Task 1 红灯 | `(cd personal-core && python3 -B -m unittest discover -s tests -p 'test_store.py' -v)` | 缺 `farm_core.store` | `ModuleNotFoundError: No module named 'farm_core'` | 红灯已记录 |
| Task 1 绿灯 | 同命令 | 5/5 | `Ran 5 tests ... OK` | passed |
| Task 2 红灯 | `(cd personal-core && python3 -B -m unittest discover -s tests -p 'test_unit_of_work.py' -v)` | 缺 `farm_core.unit_of_work` | 导入失败缺模块 | 红灯已记录 |
| Task 2 绿灯 | 同命令 | 3/3 | `Ran 3 tests ... OK`（锁竞争 `SQLITE_BUSY/LOCKED`、提交/回滚、进程 `os._exit(7)` 回滚、失败迁移不发布版本） | passed |
| Task 3 红灯 | `(cd personal-core && python3 -B -m unittest discover -s tests -p 'test_snapshot.py' -v)` | 缺 `farm_core.snapshot` | 导入失败缺模块 | 红灯已记录 |
| Task 3 绿灯 | 同命令 | 3/3 | `Ran 3 tests ... OK`（独立快照、目标不覆盖、损坏输入不发布、空间不足不发布、嵌套拒绝） | passed |
| personal-core 全量 | `(cd personal-core && python3 -B -m unittest discover -s tests -v)` | 至少 15 项 | `Ran 15 tests ... OK`（Task 新增 11 项 + B1a 原 4 项） | passed |
| Hermes 回归 | `python3 -B -m unittest discover -s ops/hermes -v` | 全部通过 | `Ran 20 tests ... OK` | passed |
| diff/范围 | `git diff --check`；`git status -sb -uall` | 无空白错误、无越界文件 | 无输出/仅新增 `personal-core` 文件（提交前检查） | passed |

## 行为证据

- **Task 1**：只读 `connect()` 不创建数据库；`initialize()` 在空私有目录创建 v1（`core_meta(format=farm-core)`、`application_id=0x4641524D`、`user_version=1`），重复初始化只校验；陌生数据库不接管且字节不变；高版本/不完整库拒绝；相对路径、符号链接别名、缺失目录、项目 `.git` 与 `.obsidian` 目录拒绝，且不留下数据库。
- **Task 2**：`write()` 以 `BEGIN IMMEDIATE` 单事务执行；第二个写者在等待 `timeout=0.02` 后得到 `sqlite3.OperationalError`（`SQLITE_BUSY`/`SQLITE_LOCKED`）；业务异常回滚且无半成品；失败初始化不发布 `user_version`；独立子进程 `os._exit(7)` 后未提交插入不可见。
- **Task 3**：`backup()`/`restore()` 使用 SQLite backup 接口复制到临时 staging、校验完整性与外键/格式后再原子发布目标；源更新后备份/恢复独立；目标已存在拒绝覆盖；损坏输入不创建目标；空间不足不发布；源/目标相互包含或嵌套拒绝。
- **未修改**：`personal-core/feed/ledger.py`、`personal-core/tests/test_ledger.py`、Next.js 代码、部署、Core-0b/A1c 文件。

## 未运行项与剩余风险

- Core-0b 服务宿主、HTTP/权限、健康探针、A1c 业务表/规则与 B1b 批次未运行且未开始；真实 Debian/Python 3.11、掉电、跨文件系统、远程/生产备份、V17 与 Vercel 未验证。
- 备份复制依赖离线维护窗口和源库无外部写者；0a 不提供自动调度/保留策略。
- 未进行 Git push、部署或真实数据接触。

## 回退与恢复证据

- 新增模块可整体移除回退到 `bd48dab`，不触碰 B1a、Git 历史、Hermes 或 Obsidian；数据库仅位于测试临时目录，测试结束自动清理。

## 下一步

- 等待 Codex 独立复核 Core-0a；不提前启动 Core-0b、A1c、B1b 或 C1。
