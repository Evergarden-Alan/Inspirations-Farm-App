# Core-0a｜本地持久化基础 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline after explicit approval. Steps use checkbox (`- [ ]`) syntax. Do not delegate, commit or deploy without authorization.

**Goal:** 用隔离合成数据证明：可显式初始化、只读核对、串行短写、失败回滚、独立备份、恢复到新目录；原 B1a 仍能单独运行。

**Architecture:** 一个 Python 库，内部以 `sqlite3` 管理连接，使用显式事务和按序版本。只建设本地边界，首版不启动 HTTP 服务，不接入 GitHub、Hermes、日程或岗位来源。

**Tech Stack:** Python 3.11+，Linux 本地文件系统，标准库 `unittest`、`sqlite3`、`pathlib`、`tempfile`。测试只用临时目录，不依赖安装包。

**Spec:** [14 Core-0 §1–3、§6](14-core0-architecture.md)；[11 路线](11-product-roadmap.md)；[04 V17](04-acceptance.md)。本文件是可复验的实施草案，不代表已获编码或生产授权。

**文档校验记录（非产品实施）**：2026-12-24，Linux 本机 Python 3.14.10、SQLite 3.55.0。将下文六个 Python 块逐组提取到临时目录，复制 B1a 两份文件作回归；各组在对应模块缺失时先红，补齐后分别为 5/5、3/3、3/3，合并 B1a 为 15/15。第一次试验识别出沙箱的空 `.git` 目录可能误判为真实上级仓库，已修正并复验。未在 Debian、Python 3.11、CI 或真实目录验证；没有在 `personal-core/` 写入这些模块。

## Global Constraints

- 工作目录仓库根。Core-0a 排在 A1b 后、A1c 持久化前。先确认当前工作区归属；有同名文件、他人正在改动的共享路径或版本不符就复核，不覆盖。只新建下文文件，不改 `feed/ledger.py`、`tests/test_ledger.py`、前端、部署和现有调度。
- 所有示例代码块按标注的目标路径新建。**测试先落盘并确认红灯后再写实现**，不能用评审时的临时试验代替开发者的运行证据。每个任务末尾独立核对 diff、记录实际命令与退出状态；未获授权不执行 Git 写操作。
- 禁止真实 vault、个人台账、付费 API、外部网络、新依赖和真实数据库。不要启用 CLI 自动初始化、导入时建库、HTTP 服务、迁移守护程序或动态加载用户 SQL。0a 只接受**内部调用者创建的空私有临时目录**；配置来自显式参数，服务环境变量解析归 0b。
- 新目录 `personal-core/farm_core/`（Python 命名空间包）：`store.py` 管初始化、只读打开与事务；`snapshot.py` 管备份和异目录恢复。测试均在 `personal-core/tests/`。将来服务端输入不能直达路径、SQL、连接或迁移模块。
- 错误约定：配置、标识、版本或结构无效抛 `StoreError`；锁超时/损坏/只读写入保留 `sqlite3.Error` 分类；目标目录已存在抛 `FileExistsError`。在将来 0b 的边界映射为稳定类别，不把路径与 SQL 原文发给浏览器。

## Task 1｜明确建库和只读检查

**Files:** 新建 `personal-core/tests/test_store.py`、`personal-core/farm_core/store.py`。**接口：** `initialize(root: Path) -> None`，`connect(root: Path, *, writable=False, timeout=1.0) -> sqlite3.Connection`，`StoreError`。调用者关闭连接。

- [ ] 1. 用 `git status -sb -uall` 核对并行任务；运行以下基线，记录实际 Python/SQLite 版本。若 B1a 未随工作区移交，先补齐原文件而非重新实现。

```sh
python3 -B -c 'import sys, sqlite3; print(sys.version,sqlite3.sqlite_version); assert sys.version_info >= (3,11)'
(cd personal-core && python3 -B -m unittest discover -s tests -p 'test_ledger.py' -v)
```

- [ ] 2. 新建以下测试。所有测试创建专属临时目录，不读取任何默认数据路径。

```python
# personal-core/tests/test_store.py
from contextlib import closing
from pathlib import Path
import sqlite3, tempfile, unittest
from farm_core.store import initialize, connect, StoreError, DB

class StoreTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_read_does_not_create(self):
        with self.assertRaises(StoreError):
            connect(self.root)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_init_twice_and_read_only(self):
        initialize(self.root)
        initialize(self.root)
        with closing(connect(self.root)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (1,))
            self.assertEqual(db.execute('PRAGMA foreign_keys').fetchone(), (1,))
            self.assertEqual(db.execute('SELECT * FROM core_meta').fetchall(), [('format','farm-core')])
            with self.assertRaises(sqlite3.OperationalError):
                db.execute('DELETE FROM core_meta')

    def test_unknown_store_is_not_adopted(self):
        path = self.root / DB
        path.touch(mode=0o600)
        with closing(sqlite3.connect(path)) as db:
            db.execute('CREATE TABLE unrelated (id INTEGER)')
        before = path.read_bytes()
        with self.assertRaises(StoreError):
            initialize(self.root)
        self.assertEqual(before, path.read_bytes())

    def test_refuse_newer_or_incomplete(self):
        initialize(self.root)
        with closing(sqlite3.connect(self.root / DB)) as db:
            db.execute('PRAGMA user_version=2')
            with self.assertRaises(StoreError):
                initialize(self.root)
            db.execute('PRAGMA user_version=1')
            db.execute('DROP TABLE core_meta')
        with self.assertRaises(StoreError):
            connect(self.root)

    def test_paths(self):
        alias = self.root / 'alias'
        alias.symlink_to(self.root, target_is_directory=True)
        for place in (Path('.'), alias, self.root / 'missing'):
            with self.assertRaises(StoreError):
                initialize(place)
        alias.unlink()
        (self.root / '.git').mkdir()
        (self.root / '.git' / 'HEAD').touch()
        with self.assertRaises(StoreError):
            initialize(self.root)
        self.assertFalse((self.root / DB).exists())
```

- [ ] 3. 红灯：`(cd personal-core && python3 -B -m unittest discover -s tests -p 'test_store.py' -v)`。预期缺 `farm_core.store`，不是零测试。
- [ ] 4. 新建 `store.py`。初始化只负责空库→v1，重复启动只验格式。以后新增 v2 之前必须补“旧版本可只读备份→迁移→回退”子计划，禁止简单提高 `VERSION` 然后让旧库打不开。连接 `mode=rw` 不隐式建库。

```python
# personal-core/farm_core/store.py
from contextlib import closing
import os
from pathlib import Path
import sqlite3

DB = 'core.sqlite3'
APP = 0x4641524D
VERSION = 1
V1 = ("CREATE TABLE core_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
      "INSERT INTO core_meta VALUES ('format','farm-core')")

class StoreError(Exception):
    pass

def _check_root(root: Path):
    if not root.is_absolute() or not root.is_dir() or root.resolve() != root:
        raise StoreError('invalid_root')
    stat = root.stat()
    if stat.st_uid != os.getuid() or stat.st_mode & 0o077:
        raise StoreError('private_root_required')
    for parent in (root, *root.parents):
        git = parent / '.git'
        if ((parent / '.obsidian').exists() or git.is_file() or (git / 'HEAD').exists()
                or (parent == root and git.exists())):
            raise StoreError('workspace_not_allowed')

def _db_path(root):
    _check_root(root)
    path = root / DB
    if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1:
        raise StoreError('invalid_store')
    if path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
        raise StoreError('private_store_required')
    return path

def _open(path, mode, timeout):
    db = sqlite3.connect(path.as_uri() + '?mode=' + mode, uri=True,
                         timeout=timeout, isolation_level=None)
    try:
        db.execute('PRAGMA foreign_keys=ON')
        if db.execute('PRAGMA foreign_keys').fetchone() != (1,):
            raise StoreError('foreign_keys_required')
        return db
    except BaseException:
        db.close()
        raise

def _verify(db):
    if db.execute('PRAGMA application_id').fetchone() != (APP,):
        raise StoreError('wrong_application')
    if db.execute('PRAGMA user_version').fetchone() != (VERSION,):
        raise StoreError('unsupported_version')
    schema = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='core_meta'").fetchone()
    if schema != (V1[0],):
        raise StoreError('wrong_schema')
    if db.execute("SELECT value FROM core_meta WHERE key='format'").fetchall() != [('farm-core',)]:
        raise StoreError('missing_format')

def connect(root: Path, *, writable=False, timeout=1.0):
    db = _open(_db_path(root), 'rw' if writable else 'ro', timeout)
    try:
        _verify(db)
        return db
    except BaseException:
        db.close()
        raise

def initialize(root: Path):
    _check_root(root)
    path = root / DB
    if path.exists() or path.is_symlink():
        with closing(connect(root)):
            return
    if any(root.iterdir()):
        raise StoreError('empty_root_required')
    path.touch(mode=0o600, exist_ok=False)
    with closing(_open(path, 'rw', 1.0)) as db:
        db.execute('BEGIN IMMEDIATE')
        try:
            for statement in V1:
                db.execute(statement)
            db.execute(f'PRAGMA application_id={APP}')
            db.execute(f'PRAGMA user_version={VERSION}')
            _verify(db)
            db.execute('COMMIT')
        except BaseException:
            if db.in_transaction:
                db.execute('ROLLBACK')
            raise
```

- [ ] 5. 绿灯：重跑步骤 3，预期 `Ran 5 tests`、`OK`。记录无目录副作用、重复初始化与版本拒绝。初建途中崩溃可能留下零版本文件：必须拒绝接管并让操作者复核，不能自动删除重建。

## Task 2｜单次事务、锁竞争与异常中断

**Files:** 新建 `personal-core/tests/test_unit_of_work.py` 和 `personal-core/farm_core/unit_of_work.py`。**接口：** 消费 Task 1 `connect`，提供 `write(root, *, timeout=1.0)` 上下文；默认最多等待锁 1 秒。内部业务不得自行提交、启动嵌套写事务或在锁内发网络请求。

- [ ] 1. 新建下列测试。使用独立进程异常退出检验未提交的修改不会被当作成功。

```python
# personal-core/tests/test_unit_of_work.py
from contextlib import closing
from pathlib import Path
import sqlite3, subprocess, sys, tempfile, unittest
from unittest.mock import patch
from farm_core.store import initialize, connect, DB
from farm_core.unit_of_work import write

class TransactionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        initialize(self.root)

    def values(self):
        with closing(connect(self.root, writable=True)) as db:
            return db.execute('SELECT * FROM core_meta ORDER BY key').fetchall()

    def test_commit_rollback_and_contention(self):
        with write(self.root) as db:
            db.execute("INSERT INTO core_meta VALUES ('fixture','ok')")
            with self.assertRaises(sqlite3.OperationalError) as busy:
                with write(self.root, timeout=0.02):
                    self.fail('second writer entered')
            self.assertIn(busy.exception.sqlite_errorcode, (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED))
        before = self.values()
        self.assertIn(('fixture','ok'), before)
        with self.assertRaises(ValueError):
            with write(self.root) as db:
                db.execute("DELETE FROM core_meta WHERE key='fixture'")
                raise ValueError('synthetic failure')
        self.assertEqual(self.values(), before)

    def test_failed_initial_migration_publishes_no_version(self):
        root = self.root / 'another'
        root.mkdir(mode=0o700)
        with patch('farm_core.store.V1', ('CREATE TABLE partial(i)', 'INVALID SQL')):
            with self.assertRaises(sqlite3.Error):
                initialize(root)
        with closing(sqlite3.connect(root / DB)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (0,))
            self.assertEqual(db.execute("SELECT name FROM sqlite_master WHERE name='partial'").fetchall(), [])

    def test_process_exit_before_commit(self):
        before = self.values()
        snippet = '''import os, sys
from pathlib import Path
from farm_core.unit_of_work import write
with write(Path(sys.argv[1])) as db:
    db.execute("INSERT INTO core_meta VALUES ('interrupted','not committed')")
    os._exit(7)
'''
        result = subprocess.run([sys.executable, '-B', '-c', snippet, str(self.root)], timeout=10)
        self.assertEqual(result.returncode, 7)
        self.assertEqual(self.values(), before)
```

- [ ] 2. 红灯：`(cd personal-core && python3 -B -m unittest discover -s tests -p 'test_unit_of_work.py' -v)`，确认缺 `farm_core.unit_of_work`。
- [ ] 3. 新建内部事务边界。应用写通过本入口，`connect(..., writable=True)` 仅模块内部和恢复测试使用。

```python
# personal-core/farm_core/unit_of_work.py
from contextlib import closing, contextmanager
from .store import connect

@contextmanager
def write(root, *, timeout=1.0):
    with closing(connect(root, writable=True, timeout=timeout)) as db:
        db.execute('BEGIN IMMEDIATE')
        try:
            yield db
            db.execute('COMMIT')
        except BaseException:
            if db.in_transaction:
                db.execute('ROLLBACK')
            raise
```

- [ ] 4. 绿灯：重跑步骤 2，预期 3/3；再跑 Task 1。写锁耗尽只向调用方报告，不能静默重复业务动作。异常退出测试不代表真实掉电验证。

## Task 3｜独立快照、恢复与交接

**Files:** 新建 `personal-core/tests/test_snapshot.py` 和 `personal-core/farm_core/snapshot.py`。**接口：** `backup(source, target)` 及 `restore(source, target)`。传入的是内部专用目录，目标目录必须不存在、与源目录互不包含、父目录私有；成功后才可作为新快照使用。首版仅同版本恢复，恢复不启动其他服务。

- [ ] 1. 先创建测试：

```python
# personal-core/tests/test_snapshot.py
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
import sqlite3, tempfile, unittest
from farm_core.store import DB, StoreError, connect, initialize
from farm_core.unit_of_work import write
from farm_core.snapshot import backup, restore

class SnapshotTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.live = self.base / 'live'
        self.saved = self.base / 'saved'
        self.restored = self.base / 'restored'
        self.live.mkdir(mode=0o700)
        initialize(self.live)

    def test_snapshot_is_independent_and_not_overwritten(self):
        with write(self.live) as db:
            db.execute("INSERT INTO core_meta VALUES ('counter','before')")
        backup(self.live, self.saved)
        with write(self.live) as db:
            db.execute("UPDATE core_meta SET value='after' WHERE key='counter'")
        restore(self.saved, self.restored)
        with closing(connect(self.restored)) as db:
            self.assertEqual(db.execute("SELECT value FROM core_meta WHERE key='counter'").fetchone(), ('before',))
        with self.assertRaises(FileExistsError):
            backup(self.live, self.saved)
        with self.assertRaises(FileExistsError):
            restore(self.saved, self.live)
        with self.assertRaises(StoreError):
            backup(self.live, self.live / 'nested')

    def test_corrupt_input_cannot_be_published(self):
        backup(self.live, self.saved)
        (self.saved / DB).write_bytes(b'not a database')
        with self.assertRaises((sqlite3.DatabaseError, StoreError)):
            restore(self.saved, self.restored)
        self.assertFalse(self.restored.exists())

    def test_no_space_does_not_publish(self):
        with patch('farm_core.snapshot.disk_usage') as usage:
            usage.return_value.free = 0
            with self.assertRaises(StoreError):
                backup(self.live, self.saved)
        self.assertFalse(self.saved.exists())
```

- [ ] 2. 红灯：`(cd personal-core && python3 -B -m unittest discover -s tests -p 'test_snapshot.py' -v)`，预期缺 `farm_core.snapshot`。
- [ ] 3. 用同一受控复制方法做备份和恢复。只接受固定库文件，禁止复制整个目录或覆盖旧库。要求离线维护窗口、源库无外部写者；临时目录与目标在同一文件系统。

```python
# personal-core/farm_core/snapshot.py
from contextlib import closing
from pathlib import Path
from shutil import disk_usage
from tempfile import TemporaryDirectory
from .store import DB, StoreError, _check_root, _db_path, _open, _verify, connect

def _check(db):
    _verify(db)
    if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
        raise StoreError('integrity_check_failed')
    if db.execute('PRAGMA foreign_key_check').fetchone():
        raise StoreError('foreign_key_check_failed')
    return db.execute('SELECT key,value FROM core_meta ORDER BY key').fetchall()

def _copy(source, target):
    if not target.is_absolute() or source == target or source in target.parents or target in source.parents:
        raise StoreError('overlapping_paths')
    _check_root(target.parent)
    if target.exists() or target.is_symlink():
        raise FileExistsError('target_exists')
    if disk_usage(target.parent).free < _db_path(source).stat().st_size * 2:
        raise StoreError('insufficient_space')
    with TemporaryDirectory(dir=target.parent) as scratch:
        stage = Path(scratch) / 'verified'
        stage.mkdir(mode=0o700)
        path = stage / DB
        path.touch(mode=0o600, exist_ok=False)
        with closing(connect(source)) as src, closing(_open(path, 'rw', 1.0)) as dst:
            expected = _check(src)
            src.backup(dst)
            if _check(dst) != expected:
                raise StoreError('copy_mismatch')
        # Reserve a new destination exclusively; only a complete, verified file is exposed.
        target.mkdir(mode=0o700)
        path.rename(target / DB)

def backup(source, target):
    _copy(source, target)

def restore(source, target):
    _copy(source, target)
```

- [ ] 4. 重跑步骤 2，应 3/3。再次执行全套 `personal-core` 本地测试，预期本计划新增 11 项 + B1a 原 4 项（如其他包合入，以逐项结果为准）。

```sh
(cd personal-core && python3 -B -m unittest discover -s tests -v)
git status -sb -uall
git diff --check
```

- [ ] 5. 在 `docs/plan/inspirations-farm-v2/` 新建与实际日期一致的 `YYYY-MM-DD-core0a-verification.md`，写入 Python 与 SQLite 实际版本、基线、每一步红灯和绿灯、锁冲突、进程中断、恢复结果、未运行项、六个新增文件和回退方式。任何失败先停，不以删除数据库修复。备份目录若只创建未发布文件，应视为无效，保留现场并换新目录，禁止作为新库初始化。
- [ ] 6. 交接：本包无启动服务、无端口、无业务数据、无 CI 修改；仅完成 0a 时不能宣称 A1c/B1b、远程服务、生产备份或 V17 已通过。0b 和业务表迁移各自评审；首个新增的业务 schema 须为自己的关键字段、外键、备份恢复补测试，不能只对比 `core_meta`。回退时停用新模块、保留隔离证据，不修改 B1a、Git 历史、Hermes 或 Obsidian。
