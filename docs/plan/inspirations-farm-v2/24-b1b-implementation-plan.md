# 24｜B1b 岗位批次与来源修订 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task after explicit approval. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将已封存的合成台账及日报安全导入 Core，重复、迟到、部分失败与恢复后均能按原批次复核，保留人工状态。

**Architecture:** B1a 只做单份纯合并；B1b 先在库外校验文件、封套和日报，再以一致读快照计算差量，最终用 Core 的单写事务提交。用修订表和带版本的观察表保留历史，不新增对外服务。

**Tech Stack:** Python 3.11+ 标准库、Linux、SQLite、`unittest`；既有 GitHub Actions。无新依赖。

**Spec:** [23 正式数据设计](23-b1b-data-design.md) 为主；另读 [08](08-b1a-import-plan.md)、[14](14-core0-architecture.md)、[22 T2](22-a1c-plan.md)、[04 V13](04-acceptance.md)。**只批准写本计划，不等于批准实施。**

## Global Constraints

- 2026-12-24 设计基线 `e382b30`，`personal-core/`（下称 Core）实际为 v1，**现在不能直接执行 J4–J6**。按 [11](11-product-roadmap.md) 先完成 Core-0b、A1c 并取得 B1b 明确授权。候选迁移 2→3。实际版本、迁移器、只读服务契约与假定不符先停，更新文档和测试，不另建一套数据库。
- 仅临时目录与虚构数据（URL 用 `example.invalid`）。不动 B1a、Web、Hermes、真实源、飞书、vault、Git 数据仓库、部署配置、定时器、供应商或模型。不得在测试中访问网络或启动生产进程。不自行建分支、提交、推送或清理他人文件。
- `feed/` 为现有 Python 命名空间；从 Core 根运行 unittest discovery，不引入同名依赖。所有 `# personal-core/...` 标记为目标位置，不是授权用脚本覆盖文件。测试互相导入的是纯 fixture 函数。每个 J 包先记录失败，再最小实现、复跑、审 diff、记录停止点；若已有部分代码，先核对，禁止覆盖重做。
- 正常日志只能含枚举码、计数、耗时、合成批次标识；不输出真实路径、原始 JSON、正文、URL、回执载荷或异常堆栈给客户端。以下片段是可执行的合同样例，不是整套未来 Core 的替代品。

## J0｜开工核对与基线

**Files:** 只读 Core、`.github/workflows/ci.yml`、[0a 验证](2026-12-24-core0a-verification.md) 和实施时的 0b、A1c 记录。根目录定义 `coretest`，后续复用。

```sh
git status -sb -uall
git log -3 --oneline
coretest() { (cd personal-core && python3 -B -m unittest discover -s tests -p "$1" -v); }
python3 -B -c 'import sys,sqlite3; print(sys.version.split()[0],sqlite3.sqlite_version)'
rg -n 'VERSION|def (initialize|connect|write|upgrade|backup|restore|verify_version)|user_version' personal-core/farm_core
coretest 'test_ledger.py'
coretest 'test*.py'
```

- [ ] 记录分支、提交号、并行工作区、Python/SQLite 版本、B1a 4 项及 Core 全量基线。已有失败或别人正改迁移器、CI 则先协调。禁止为绿灯改弱既有断言。
- [ ] 核对实际 `connect(root, *, writable=False, timeout=1.0)`、`write(root, *, timeout=1.0)`、`backup/restore`、版本验证、数据目录规则和日程四表。A1c K5 与 v2 恢复记录缺失则停止正式实施；纯函数原型也须单独获批。
- [ ] 列出此次准改文件。J1–J3 只新增纯函数、测试读器与测试；J4–J5 是数据库变动，须单独审查；J6 写入；J7 测试、CI、验证记录。每包只读上一包的稳定接口。

## J1｜日期类型、日报块与一对一关联

**Files:** 新建 `personal-core/tests/test_job_digest.py`、`personal-core/feed/digest.py`。`deadline(raw)` 返回 `(kind,day|None)`；`match_report(bytes|None,day,items)` 返回 `{url:evidence}` 与 `(part,line,code)` 列表。只支持 23 §2.3 合成格式。

- [ ] 先放测试；`coretest test_job_digest.py` 应因缺 `feed.digest` 失败。

```python
# personal-core/tests/test_job_digest.py
import unittest
from feed.digest import deadline, match_report

DAY = '2026-12-24'
URL = 'https://example.invalid/ad/1'


def report(*urls):
    return (f'科研助理日报 {DAY} 新增 {len(urls)} 条\n' + ''.join(
        f'{i}. 示例\n城市：甲市\n关键要求：数据分析\n来源：{u}\n'
        for i, u in enumerate(urls, 1))).encode()


class DigestTest(unittest.TestCase):
    def test_deadline(self):
        for raw, kind in [('长期有效', 'long_term'), ('招满即止', 'until_filled'),
                          ('2027-02-29', 'unknown'), ('3月', 'unknown'), (None, 'unknown')]:
            self.assertEqual(deadline(raw), (kind, None))
        self.assertEqual(deadline('2028-02-29'), ('date', '2028-02-29'))

    def test_exact(self):
        m, errors = match_report(report(URL, URL+'?b'), DAY, {URL})
        self.assertEqual(m, {URL: dict(line=2, city='甲市', requirement='数据分析')})
        self.assertEqual(errors, [('digest', 6, 'unmatched')])
        m, errors = match_report(report(URL).replace('甲市'.encode(), b''), DAY, {URL})
        self.assertIsNone(m[URL]['city']); self.assertTrue(errors)

    def test_unsafe_blocks(self):
        for blob in [None, b'\xff', report(URL, URL), report(URL).replace(b'24 ', b'25 '),
                     report(URL).split('来源'.encode())[0], report(URL)+b'extra']:
            m, errors = match_report(blob, DAY, {URL})
            self.assertEqual(m, {}); self.assertTrue(errors)
```

- [ ] 只按明确标签提取，不从标题猜岗位、城市、发布时间或通知状态。先验证整份结构，重复 URL 不取第一条。

```python
# personal-core/feed/digest.py
from collections import Counter
from datetime import date
import re


def deadline(raw):
    if raw in ('长期', '长期有效'):
        return 'long_term', None
    if raw == '招满即止':
        return 'until_filled', None
    if raw and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', raw):
        try:
            return 'date', date.fromisoformat(raw).isoformat()
        except ValueError:
            pass
    return 'unknown', None


def match_report(data, day, items):
    # 合成格式 v1；先验整份边界，再决定哪些块可用。
    if data is None:
        return {}, [('digest', 0, 'missing')]
    try:
        lines = data.decode('utf-8').splitlines()
    except UnicodeError:
        return {}, [('digest', 0, 'encoding')]
    head = re.fullmatch(r'科研助理日报 ([0-9-]{10}) 新增 ([0-9]{1,4}) 条', lines[0] if lines else '')
    if not head or head[1] != day:
        return {}, [('digest', 1, 'header')]
    n = int(head[2])
    if len(lines) != 1 + 4*n:
        return {}, [('digest', 0, 'structure')]
    blocks = []
    for i in range(n):
        k = 1 + 4*i
        title, city, req, link = lines[k:k+4]
        if (not title.startswith(f'{i+1}. ') or not title[len(f'{i+1}. '):].strip()
                or not city.startswith('城市：') or not req.startswith('关键要求：')
                or not link.startswith('来源：') or not link[3:].strip()):
            return {}, [('digest', k+1, 'structure')]
        blocks.append((k+1, link[3:].strip(), city[3:].strip(), req[5:].strip()))
    counts = Counter(b[1] for b in blocks)
    result, issues = {}, []
    for line, url, city, req in blocks:
        if counts[url] != 1 or url not in items:
            issues.append(('digest', line, 'duplicate' if counts[url] > 1 else 'unmatched'))
            continue
        evidence = {'line': line}
        for key, value, cap in [('city', city, 40), ('requirement', req, 512)]:
            if not value or value in ('未知', '待核验', '-') or len(value) > cap:
                issues.append(('digest', line, key))
                value = None
            evidence[key] = value
        result[url] = evidence
    return result, issues
```

- [ ] `coretest test_job_digest.py` 预期 3 项通过。手核空字段、精确 query、错日、坏编码、结构截断、重复块；`coretest test_ledger.py` 仍 4 项通过。停止点：仅两个新文件，无副作用。

## J2｜封套、B1a 复用与结果分类

**Files:** 新建 `personal-core/tests/test_job_batch.py`、`personal-core/feed/batch.py`。`prepare(Seal,bytes,bytes|None)` 消费 J1 和现有 `feed.ledger.merge_ledger`，返回 `(fingerprint,items,matches,issues,status)`；不能在此读取数据库或创建全局游标。

- [ ] `coretest test_job_batch.py` 先红：缺 `feed.batch`。覆盖 0/2、1/2、2/2、未知、通知失败、冲突、零结果和封套异常。

```python
# personal-core/tests/test_job_batch.py
from dataclasses import replace
import unittest
from feed.batch import Seal, encode, prepare, sha
from test_job_digest import DAY, URL, report

ROW = dict(url=URL, title='示例公告', org='甲校', first_seen='2026-12-20', deadline='长期')


def batch(n, rows=(ROW,), digest=report(URL), **kw):
    data = encode(dict(items=rows)).encode()
    seal = Seal('job-'+str(n), n, DAY, 2, 2, 'unknown', sha(data), None if digest is None else sha(digest))
    return replace(seal, **kw), data, digest


class BatchTest(unittest.TestCase):
    def test_matrix(self):
        for args, state, count in [(batch(1, delivery='failed'), 'complete', 1),
                (batch(2, [], report()), 'complete', 0), (batch(3, [None]), 'failed', 0),
                (batch(4, [ROW, None]), 'partial', 1), (batch(5, ok=0), 'failed', 0),
                (batch(6, ok=1), 'partial', 1), (batch(7, digest=None), 'partial', 1),
                (batch(8, ok=None, total=None), 'partial', 1),
                (batch(9, [ROW, dict(ROW,title='另'),ROW]), 'failed', 0)]:
            _, items, _, _, status = prepare(*args)
            self.assertEqual((status, len(items)), (state, count))

    def test_reject(self):
        for kw in [dict(seq=True), dict(ok=None), dict(total=0), dict(day='2026-02-30'),
                   dict(ledger_hash='wrong'), dict(report_hash=None), dict(run_id='')]:
            with self.assertRaises(ValueError):
                prepare(*batch(1, **kw))
        seal, _, digest = batch(1)
        for raw in [b'{}', b'{"items":[],"items":[]}', b'\xff', b'x'*(4*1024*1024+1)]:
            with self.assertRaises(ValueError):
                prepare(replace(seal, ledger_hash=sha(raw)), raw, digest)
```

- [ ] 新建实现。`Seal` 是受控生成者已封存的输入，不是向不可信网络开放的 JSON 解析器。`sha` 不构成来源身份认证。脚本不能在看到文件变了以后重新生成摘要“修复”失败。

```python
# personal-core/feed/batch.py
from dataclasses import asdict, dataclass
from datetime import date
import hashlib
import json
import re
from .digest import match_report
from .ledger import merge_ledger


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def sha(data):
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True)
class Seal:
    run_id: str
    seq: int
    day: str
    ok: int | None
    total: int | None
    delivery: str
    ledger_hash: str
    report_hash: str | None


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('duplicate_key')
    return obj


def _invalid(value):
    raise ValueError('nonfinite')


def prepare(seal, ledger, report):
    if (type(seal) is not Seal or type(seal.run_id) is not str
            or not re.fullmatch(r'job-[A-Za-z0-9_-]{1,60}', seal.run_id)
            or type(seal.seq) is not int or not 1 <= seal.seq < 2**63
            or type(seal.day) is not str or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', seal.day)
            or seal.delivery not in ('unknown', 'sent', 'failed', 'skipped')
            or not ((seal.ok is seal.total is None) or
                    (type(seal.ok) is type(seal.total) is int and 0 <= seal.ok <= seal.total <= 10000 and seal.total > 0))):
        raise ValueError('invalid_seal')
    try:
        date.fromisoformat(seal.day)
    except ValueError:
        raise ValueError('invalid_seal') from None
    if (type(ledger) is not bytes or len(ledger) > 4*1024*1024 or sha(ledger) != seal.ledger_hash
            or (report is None and seal.report_hash is not None)
            or (report is not None and (type(report) is not bytes or len(report) > 512*1024
                                        or sha(report) != seal.report_hash))):
        raise ValueError('unsealed_input')
    fingerprint = sha(encode(['jobs-v1', asdict(seal)]).encode())
    try:
        doc = json.loads(ledger.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_invalid)
        encode(doc).encode('utf-8')
        if not isinstance(doc, dict) or not isinstance(doc.get('items'), list) or len(doc['items']) > 5000:
            raise ValueError('shape')
        items, rows = merge_ledger({}, doc)
    except (ValueError, RecursionError, OverflowError):
        raise ValueError('invalid_ledger') from None
    issues = [('ledger', line, code) for line, code in rows]
    for item in items.values():
        for key, cap in [('sourceUrl', 2048), ('title', 512), ('org', 256), ('deadlineRaw', 256)]:
            value = item[key] or ''
            if len(value) > cap or any(ord(ch) < 32 for ch in value):
                raise ValueError('field_limit')
        if item['firstSeenDate'] > seal.day:
            raise ValueError('future_first_seen')
    matches, warnings = match_report(report, seal.day, items)
    issues.extend(warnings)
    if seal.ok == 0 or (not items and rows):
        status, items, matches = 'failed', {}, {}
    elif issues or seal.ok is None or seal.ok < seal.total:
        status = 'partial'
    else:
        status = 'complete'
    return fingerprint, items, matches, issues, status
```

- [ ] `coretest test_job_batch.py` 预期 2 项通过。确认损坏外壳拒绝而非空；合法全失败不更新条目；`issues` 非空绝不 complete；`delivery` 不影响采集状态。保留 J1 与 B1a 绿灯。

## J3｜固定文件名、只读、读中变化拒绝

**Files:** 新建 `personal-core/tests/test_job_fixture.py`、`personal-core/feed/fixture_source.py`。`read_fixture(root,seal)` 返回 `(ledger_bytes,report_bytes|None)`，随后必须交给 `prepare` 或 J6 的 `ingest`。本模块不设 CLI、默认目录、环境变量或自动发现。只用于受控合成输入。

- [ ] `coretest test_job_fixture.py` 先红：缺 `feed.fixture_source`。预先声明有日报但文件暂缺，必须整批停止；声明无日报才允许带警告导入。

```python
# personal-core/tests/test_job_fixture.py
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from feed.fixture_source import read_fixture
from feed.batch import prepare
from test_job_batch import batch


class FileTest(unittest.TestCase):
    def test_sealed_pair(self):
        seal, raw, digest = batch(1)
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root/'digests').mkdir(mode=0o700)
            ledger = root/'seen_jobs.json'
            ledger.write_bytes(raw)
            with self.assertRaises(FileNotFoundError):
                read_fixture(root, seal)
            file = root/'digests'/(seal.day+'.md')
            file.write_bytes(digest)
            self.assertEqual(prepare(seal, *read_fixture(root, seal))[-1], 'complete')
            ledger.write_bytes(raw+b' ')
            with self.assertRaisesRegex(ValueError, 'unsealed_input'):
                prepare(seal, *read_fixture(root, seal))
            self.assertEqual(ledger.read_bytes(), raw+b' ')

    def test_link(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root/'alias').write_bytes(b'{}')
            (root/'seen_jobs.json').symlink_to(root/'alias')
            with self.assertRaisesRegex(ValueError, 'invalid_file'):
                read_fixture(root, batch(1)[0])
```

- [ ] 目录仅接受进程独占的临时目录；复用 0a 私有根校验。若实际 Core 已将 `_check_root` 改名，先找同约束接口，不要降低检查。只读两份有上界的文件，不遍历、不跟随链接。

```python
# personal-core/feed/fixture_source.py
from datetime import date
import os
from pathlib import Path
import stat
from farm_core.store import _check_root


def _read(folder: Path, name: str, limit: int):
    _check_root(folder)
    path = folder / name
    attrs = path.lstat()
    if not stat.S_ISREG(attrs.st_mode) or attrs.st_nlink != 1 or attrs.st_uid != os.getuid():
        raise ValueError('invalid_file')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        before = os.fstat(fd)
        if not os.path.samestat(attrs, before) or before.st_size > limit:
            raise ValueError('file_changed_or_large')
        data = stream.read(limit+1)
        after = os.fstat(fd)
        if (len(data) != before.st_size or before.st_mtime_ns != after.st_mtime_ns
                or not os.path.samestat(after, path.lstat())):
            raise ValueError('file_changed_or_large')
        return data


def read_fixture(root, seal):
    # 仅接收测试进程拥有、无并发目录替换的临时私有根，不是通用文件服务。
    _check_root(root)
    if date.fromisoformat(seal.day).isoformat() != seal.day:
        raise ValueError('invalid_day')
    data = _read(root, 'seen_jobs.json', 4*1024*1024)
    report = None if seal.report_hash is None else _read(root/'digests', seal.day+'.md', 512*1024)
    return data, report
```

- [ ] `coretest test_job_fixture.py` 预期 2 项通过。补查 `coretest 'test_job_*.py'`。不得给真实 Hermes 路径建立软链接来测试。本层异常不调用导入，文件与库保持原样。

## J4｜版本化 DDL 和外键门

**Files:** 新建 `personal-core/tests/test_feed_schema.py`、`personal-core/farm_core/feed_schema.py`。`V3` 为固定 SQL 元组；`apply_v3(db)` 只处理已验证的 v2 副本、外层已开启事务；`inventory(db,version)` 对 23 中指定的表按主键顺序计算行数及内容摘要。J4 不改默认运行版本。

- [ ] 在隔离 SQLite 用例先运行 `coretest test_feed_schema.py`，因无模块失败。以第三条 DDL 失败和延迟外键提交失败验证没有半张表或悬空 head。

```python
# personal-core/tests/test_feed_schema.py
from contextlib import closing
import sqlite3
import unittest
from farm_core.feed_schema import V3, apply_v3


class SchemaTest(unittest.TestCase):
    def test_boundary_and_rollback(self):
        with closing(sqlite3.connect(':memory:', isolation_level=None)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA user_version=2')
            with self.assertRaises(ValueError):
                apply_v3(db)
            db.execute(V3[2])  # 仅用于触发第三条失败
            db.execute('BEGIN IMMEDIATE')
            with self.assertRaises(sqlite3.OperationalError):
                apply_v3(db)
            db.execute('ROLLBACK')
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (2,))
            self.assertEqual(db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall(), [('feed_revision',)])

    def test_head_must_exist(self):
        with closing(sqlite3.connect(':memory:', isolation_level=None)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('PRAGMA user_version=2')
            db.execute('BEGIN IMMEDIATE')
            apply_v3(db)
            db.execute("INSERT INTO feed_item(kind,source_key,source_url,revision) VALUES('job','u','u',1)")
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute('COMMIT')
            db.execute('ROLLBACK')
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (2,))
```

- [ ] DDL 不加 `IF NOT EXISTS` 掩盖冲突，不设级联删除，不用 `executescript`。`feed_run`、`feed_revision`、`feed_observation`、`feed_issue` 业务只追加，严禁来源写入用户表和申请表。表清单不接受外部标识符。

```python
# personal-core/farm_core/feed_schema.py
V3 = (
    """CREATE TABLE feed_run (
        run_id TEXT PRIMARY KEY NOT NULL, source TEXT NOT NULL CHECK(source='jobs-v1'),
        seq INTEGER NOT NULL CHECK(seq>0), report_day TEXT NOT NULL,
        digest TEXT NOT NULL, ledger_hash TEXT NOT NULL, report_hash TEXT,
        started_at TEXT, finished_at TEXT, imported_at TEXT NOT NULL,
        coverage_ok INTEGER, coverage_total INTEGER,
        status TEXT NOT NULL CHECK(status IN ('complete','partial','failed')),
        delivery_status TEXT NOT NULL CHECK(delivery_status IN ('unknown','sent','failed','skipped')),
        result TEXT NOT NULL, UNIQUE(source,seq),
        CHECK((coverage_ok IS NULL AND coverage_total IS NULL) OR
            (coverage_ok IS NOT NULL AND coverage_total IS NOT NULL AND coverage_total>0
             AND coverage_ok BETWEEN 0 AND coverage_total)))""",
    """CREATE TABLE feed_item (
        item_id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind='job'),
        source_key TEXT NOT NULL, source_url TEXT NOT NULL CHECK(source_key=source_url),
        first_seen_at TEXT, published_at TEXT, verified_at TEXT,
        revision INTEGER NOT NULL CHECK(revision>0), UNIQUE(kind,source_key),
        FOREIGN KEY(item_id,revision) REFERENCES feed_revision(item_id,revision)
            DEFERRABLE INITIALLY DEFERRED)""",
    """CREATE TABLE feed_revision (
        item_id INTEGER NOT NULL REFERENCES feed_item(item_id), revision INTEGER NOT NULL CHECK(revision>0),
        run_id TEXT NOT NULL REFERENCES feed_run(run_id), payload TEXT NOT NULL,
        PRIMARY KEY(item_id,revision), UNIQUE(item_id,run_id)) WITHOUT ROWID""",
    """CREATE TABLE feed_observation (
        run_id TEXT NOT NULL REFERENCES feed_run(run_id), item_id INTEGER NOT NULL,
        revision INTEGER NOT NULL, evidence TEXT, PRIMARY KEY(run_id,item_id),
        FOREIGN KEY(item_id,revision) REFERENCES feed_revision(item_id,revision)) WITHOUT ROWID""",
    """CREATE INDEX report_history ON feed_observation(item_id,revision)
        WHERE evidence IS NOT NULL""",
    """CREATE TABLE feed_issue (
        run_id TEXT NOT NULL REFERENCES feed_run(run_id), part TEXT NOT NULL CHECK(part IN ('ledger','digest')),
        line INTEGER NOT NULL CHECK(line>=0), code TEXT NOT NULL,
        PRIMARY KEY(run_id,part,line,code)) WITHOUT ROWID""",
    """CREATE TABLE feed_user (
        item_id INTEGER PRIMARY KEY REFERENCES feed_item(item_id), saved INTEGER NOT NULL CHECK(saved IN (0,1)),
        read_state TEXT NOT NULL CHECK(read_state IN ('unread','read','later')),
        revision INTEGER NOT NULL CHECK(revision>0), archive_ref TEXT)""",
    """CREATE TABLE position (
        position_id TEXT PRIMARY KEY NOT NULL, item_id INTEGER NOT NULL REFERENCES feed_item(item_id),
        source_position_key TEXT NOT NULL, UNIQUE(item_id,source_position_key))""",
    """CREATE TABLE application_ref (
        application_id TEXT PRIMARY KEY NOT NULL, position_id TEXT NOT NULL REFERENCES position(position_id),
        note_ref TEXT NOT NULL UNIQUE, indexed_revision TEXT NOT NULL)""",
)


def apply_v3(db):
    # 仅供已验证的 v2 隔离副本调用；外层负责校验完整结构与提交。
    if not db.in_transaction or db.execute('PRAGMA user_version').fetchone() != (2,):
        raise ValueError('expected_v2_transaction')
    for sql in V3:
        db.execute(sql)
    db.execute('PRAGMA user_version=3')
    if db.execute('PRAGMA foreign_key_check').fetchone():
        raise ValueError('foreign_key_check_failed')


# 调用方在同一读快照中比较；不打印表内容或摘要。
ORDER = {'core_meta': 'key', 'schedule_state': 'singleton',
         'schedule_rule': 'rule_id,version', 'schedule_exception': 'rule_id,local_day,slot_id',
         'schedule_receipt': 'operation_id', 'feed_run': 'run_id', 'feed_item': 'item_id',
         'feed_revision': 'item_id,revision', 'feed_observation': 'run_id,item_id',
         'feed_issue': 'run_id,part,line,code', 'feed_user': 'item_id',
         'position': 'position_id', 'application_ref': 'application_id'}


def inventory(db, version):
    from hashlib import sha256
    import json
    if version not in (2, 3):
        raise ValueError('unsupported_inventory')
    result = {}
    for table, order in ORDER.items():
        if version == 2 and table != 'core_meta' and not table.startswith('schedule_'):
            continue
        h, count = sha256(), 0
        for row in db.execute(f'SELECT * FROM {table} ORDER BY {order}'):
            h.update(json.dumps(tuple(row), separators=(',', ':'), allow_nan=False).encode()+b'\n')
            count += 1
        result[table] = count, h.digest()
    return result
```

- [ ] `coretest test_feed_schema.py` 预期 2 项通过。审 DDL 的身份唯一性、引用方向、`PRAGMA foreign_keys=ON` 和三张隔离表，检查 `ORDER` 与 v2、v3 已批准表完全对应。**在 J5 前停下审迁移边界**。

## J5｜合入 A1c 的迁移器、运行版本、备份与恢复

**Files:** 修改 `personal-core/farm_core/{migrations,store,snapshot,health}.py`、对应 `personal-core/tests/{test_store,test_snapshot,test_health,test_schedule_migration}.py`，新增 `personal-core/tests/test_job_upgrade.py`。若实际 0b 将就绪检查放在其他文件，核定范围后再改。不得将 `initialize()` 变成旧库自动升级器。

- [ ] 先 `coretest test_job_upgrade.py`；未提供 `upgrade_jobs` 应红。下例冻结 22 T2 的旧版 SQL，正文是存储层哨兵，**不冒充合法的完整日程命令**。正式测试还要用已验收的 A1c 规则和例外复跑 `read_day`、`schedule_receipt` 重放，升级前后值完全相等。若实际 v2 SQL 不同，按 J0 停止，不迁就测试库。

```python
# personal-core/tests/test_job_upgrade.py
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import unittest
from farm_core.feed_schema import inventory
from farm_core.store import APP, DB, V1, connect, StoreError
from farm_core.migrations import upgrade_jobs


class UpgradeTest(unittest.TestCase):
    def test_schedule_survives(self):
        with TemporaryDirectory() as tmp:
            parent = Path(tmp).resolve()
            old, backup, target = (parent/name for name in ('v2','bak','v3'))
            old.mkdir(mode=0o700)
            path = old/DB
            path.touch(mode=0o600)
            with closing(sqlite3.connect(path, isolation_level=None)) as db:
                db.execute('PRAGMA foreign_keys=ON')
                for sql in V1:
                    db.execute(sql)
                db.execute(f'PRAGMA application_id={APP}')
                db.execute('PRAGMA user_version=2')
                db.execute('CREATE TABLE schedule_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), rev INTEGER NOT NULL CHECK(rev>=0))')
                db.execute('INSERT INTO schedule_state VALUES(1,0)')
                db.execute('CREATE TABLE schedule_rule (rule_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), effective_from TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(rule_id,version))')
                db.execute('CREATE INDEX rule_effective ON schedule_rule(rule_id,effective_from,version)')
                db.execute("CREATE TABLE schedule_exception (rule_id TEXT NOT NULL, local_day TEXT NOT NULL, slot_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('cancel','override')), payload TEXT, origin_version INTEGER NOT NULL, PRIMARY KEY(rule_id,local_day,slot_id), FOREIGN KEY(rule_id,origin_version) REFERENCES schedule_rule(rule_id,version), CHECK((action='cancel' AND payload IS NULL) OR (action='override' AND payload IS NOT NULL)))")
                db.execute('CREATE TABLE schedule_receipt (operation_id TEXT PRIMARY KEY NOT NULL, request_digest TEXT NOT NULL, applied_rev INTEGER NOT NULL UNIQUE, rule_id TEXT NOT NULL, action TEXT NOT NULL, applied_at_utc TEXT NOT NULL)')
                db.execute('UPDATE schedule_state SET rev=1')
                db.execute("INSERT INTO schedule_rule VALUES('r',1,'2026-12-01',?)", ('{"ruleId":"r","effectiveFrom":"2026-12-01"}',))
                db.execute("INSERT INTO schedule_exception VALUES('r','2026-12-24','am','cancel',NULL,1)")
                db.execute("INSERT INTO schedule_receipt VALUES('op','d',1,'r','create','2026-11-30T00:00:00Z')")
                sentinels = inventory(db, 2)
            original = path.read_bytes()
            with self.assertRaises(StoreError):
                with closing(connect(old)):
                    pass
            upgrade_jobs(old, backup, target)
            self.assertEqual(path.read_bytes(), original)
            with closing(sqlite3.connect((backup/DB).as_uri()+'?mode=ro', uri=True)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (2,))
                self.assertEqual(inventory(db, 2), sentinels)
            with closing(connect(target)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (3,))
                self.assertEqual(inventory(db, 2), sentinels)
                self.assertEqual(inventory(db, 3)['feed_run'][0], 0)
            with self.assertRaises((FileExistsError, StoreError)):
                upgrade_jobs(old, parent/'bak2', target)
```

- [ ] 在 A1c 现有 `upgrade` 上抽取共用的 `upgrade_copy(source,backup_dir,target,*,old,new,migrate)`。这是本包要求的内部接口，不是假定 v1 已提供的方法。原 1→2 维护入口保留，新增 `upgrade_jobs` **只接受 2→3**。函数职责和固定顺序如下：
  1. 仅离线维护窗口：验证三处独立私有路径、目标不存在、空间足够；`_open(_db_path(source),'ro',1.0)` + `verify_version(db,old)` 及完整性、外键检查，旧版不可绕到默认可写 `connect`。
  2. 沿用 A1c 的 SQLite backup 和 staging 发布逻辑，先创建不可覆盖的 old 备份；用 `inventory(db,2)` 核对 v2 原件和备份。再**从已验证备份**恢复到目标父目录同文件系统的临时私有目录；不在原件、备份上升级。旧版 v1 仍走原校验器。
  3. 在已验证 staging 上用 `_open(...,'rw',1.0)`，`BEGIN IMMEDIATE` 后复核 old，调用下列 `migrate(db)`；随后 `verify_version(db,new)`、`PRAGMA integrity_check` 必须仅一行 `ok`、`foreign_key_check` 必须无行。异常回滚并拒绝发布；不得在迁移函数内部提交。提交后关闭并只读重验，再按原有不覆盖策略发布目标；不切换生产指针。

```python
# personal-core/farm_core/migrations.py （增量，保留 A1c 的 upgrade）
from .feed_schema import apply_v3, inventory


def _upgrade_feed_copy(db):
    # 外层已持有私有 staging 副本，确认是 v2 且开启外键；外层管理事务。
    before = inventory(db, 2)
    apply_v3(db)
    after = inventory(db, 3)
    if any(after[k] != v for k, v in before.items()) or any(
            count for key, (count, _) in after.items() if key not in before):
        raise ValueError('migration_mismatch')


def upgrade_jobs(source, backup_dir, target):
    return upgrade_copy(source, backup_dir, target, old=2, new=3, migrate=_upgrade_feed_copy)
```

- [ ] `store.py`：默认版本由实际 2 改 3；新空库在同一显式初始化事务顺序建 v1、v2、`apply_v3`，调用前 `user_version=2`，成功后 3。不能把 v3 号写到只有 v1 表的库。`verify_version` 保留 APP、format 与旧版检查；v3 对比固定 DDL 所生成的表和索引（包括 `report_history`），缺表、列、唯一约束、外键或未知版本均拒绝；不能只看数字。只读探针检查当前版本和结构，不建库、不迁移，不把完整库扫描移入每次请求。
- [ ] `snapshot.py`：`_check` 返回值在 v3 按 `inventory(db,3)` 比较，v2 维护路径按 `inventory(db,2)`，不能只比较 `core_meta`；保留外键、完整性、权限、不可覆盖与独立副本校验。锁定维护窗口，无其他写者。回退时不把旧版服务指向 v3。
- [ ] `coretest test_job_upgrade.py` 预期 1 项通过；`coretest 'test*.py'` 复跑 0a/0b/A1c。沿用 22 T2 的故障注入对新路径再测：源 v1/未知版本、空间不足、备份受损、第三条失败、目标已有、损坏 v3 索引，均不生成可用新目标；v2 文件字节与已有目标不变。记录源、备份和新库的表计数与校验结果而非原文。**未过不准进入 J6**。

## J6｜短事务导入、重放和写集合隔离

**Files:** 新建 `personal-core/tests/test_job_repository.py` 和 `personal-core/feed/repository.py`。`ingest(root,seal,ledger,report,*,timeout=1.0) -> dict`，root 是已初始化的 **Core 数据目录**，不是 J3 输入目录。没有写入服务端点。

- [ ] `coretest test_job_repository.py` 先红：缺 `feed.repository`。下例的并发仅为冲突测试；生产契约仍是单实例单写。TEMP 触发器在写入最后一组问题时主动抛错，不能用固定 sleep 代替并发屏障。

```python
# personal-core/tests/test_job_repository.py
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from unittest.mock import patch
import json
import sqlite3
import unittest
from farm_core.feed_schema import inventory
from farm_core.store import initialize, connect
from farm_core.unit_of_work import write
from farm_core.snapshot import backup, restore
from feed import repository as repo
from test_job_batch import ROW, batch
from test_job_digest import URL, report


class RepositoryTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.root = self.base / 'current'
        self.root.mkdir(mode=0o700)
        initialize(self.root)

    def rows(self, sql):
        with closing(connect(self.root)) as db:
            return db.execute(sql).fetchall()

    def load(self, n, *args, **kw):
        return repo.ingest(self.root, *batch(n, *args, **kw))

    def test_replay_before_watermark(self):
        a = self.load(1)
        self.assertEqual(a, self.load(1))
        b = self.load(3, digest=report(), delivery='failed')
        self.assertEqual((b['observed'], b['inserted'], b['revised'], b['reported']), (1,0,0,0))
        self.assertEqual(self.load(1), a)
        with self.assertRaisesRegex(ValueError, 'run_conflict'):
            self.load(1, digest=report())
        for seq in (2, 3):
            with self.assertRaisesRegex(ValueError, 'stale_sequence'):
                self.load(seq, run_id='job-other')
        self.assertEqual(self.rows('SELECT count(*) FROM feed_observation'), [(2,)])
        self.assertEqual(self.rows('SELECT count(*) FROM feed_revision'), [(1,)])

    def test_isolation_and_recovery(self):
        self.load(1)
        self.assertEqual(self.rows('SELECT * FROM position'), [])
        with write(self.root) as db:
            db.execute("INSERT INTO feed_user VALUES(1,1,'later',7,'ref')")
            db.execute("INSERT INTO position VALUES('p1',1,'A'),('p2',1,'B')")
            db.execute("INSERT INTO application_ref VALUES('a','p2','synthetic.md','v7')")
        def state():
            return [self.rows('SELECT * FROM '+t+' ORDER BY 1,2') for t in
                    ('feed_user','position','application_ref','schedule_state')]
        before = state()
        changed = dict(ROW, first_seen='2026-12-21', title='修订', deadline='2027-01-20', saved=False)
        self.assertEqual(self.load(2, [changed], report())['revised'], 1)
        self.assertEqual(self.load(3, [ROW,changed,ROW])['status'], 'failed')
        self.assertEqual(self.load(4, [], report())['observed'], 0)
        self.assertEqual(self.load(5, ok=0)['status'], 'failed')
        self.assertEqual(before, state())
        self.assertEqual(self.rows('SELECT revision,first_seen_at FROM feed_item'), [(2,None)])
        item = json.loads(self.rows('SELECT payload FROM feed_revision WHERE revision=2')[0][0])
        self.assertEqual((item['deadlineDate'],item['firstSeenDate']), ('2027-01-20','2026-12-20'))
        self.assertNotIn('saved', item)
        self.assertEqual(self.rows('SELECT revision FROM feed_observation WHERE evidence IS NOT NULL'), [(1,)])
        self.assertEqual(self.rows('SELECT count(DISTINCT item_id),count(*) FROM position'), [(1,2)])
        with closing(connect(self.root)) as db:
            baseline = inventory(db, 3)
        backup(self.root, self.base/'backup')
        restore(self.base/'backup', self.base/'restored')
        self.root = self.base/'restored'
        with closing(connect(self.root)) as db:
            self.assertEqual(inventory(db, 3), baseline)
        self.assertEqual(state(), before)
        self.assertEqual(self.load(1)['inserted'], 1)
        self.assertEqual(self.rows('SELECT count(*) FROM feed_run'), [(5,)])

    def test_bad_neighbor_and_older_date(self):
        self.load(1)
        new = dict(ROW, url=URL+'?k')
        res = self.load(2, [dict(ROW, first_seen='2026-12-01'), None, new, new], report(new['url']))
        self.assertEqual(res, dict(runId='job-2',status='partial',delivery='unknown',
                                  inserted=1, revised=1, observed=2, reported=1, issues=1))
        self.assertEqual(self.rows('SELECT part,line,code FROM feed_issue'), [('ledger',2,'fields')])
        self.assertEqual(json.loads(self.rows('SELECT payload FROM feed_revision WHERE revision=2')[0][0])['firstSeenDate'], '2026-12-01')

    def test_failure_and_lock(self):
        from contextlib import contextmanager
        @contextmanager
        def inject(*args, **kw):
            with write(*args, **kw) as db:
                db.execute("""CREATE TEMP TRIGGER inject BEFORE INSERT ON feed_issue
                    BEGIN SELECT RAISE(ABORT,'fixture_failure'); END""")
                yield db
        with patch.object(repo, 'write', inject), self.assertRaisesRegex(sqlite3.IntegrityError, 'fixture_failure'):
            self.load(1, [ROW,None])
        for table in ('feed_run','feed_item','feed_revision','feed_observation','feed_issue'):
            self.assertEqual(self.rows('SELECT count(*) FROM '+table), [(0,)])
        with write(self.root) as db:
            with self.assertRaises(sqlite3.OperationalError):
                repo.ingest(self.root, *batch(1, [ROW,None]), timeout=0.01)
        self.assertEqual(self.load(1, [ROW,None])['inserted'], 1)

    def test_duplicate_writers(self):
        barrier = Barrier(2, timeout=5)
        def racing(*args, **kw):
            barrier.wait()
            return write(*args, **kw)
        with patch.object(repo, 'write', racing), ThreadPoolExecutor(2) as pool:
            a, b = pool.map(self.load, [1,1])
        self.assertEqual(a,b)
        self.assertEqual(self.rows('SELECT count(*) FROM feed_run'), [(1,)])

    def test_stale_plan(self):
        def race(*args, **kw):
            with patch.object(repo, 'write', write):
                self.load(1)
            return write(*args, **kw)
        with patch.object(repo, 'write', race), self.assertRaisesRegex(ValueError, 'retry_snapshot'):
            self.load(2)
        self.assertEqual(self.load(2)['inserted'], 0)

    def test_next_day_is_not_another_discovery(self):
        self.load(1)
        tomorrow = report().replace(b'2026-12-24', b'2026-12-25')
        b = self.load(2, [ROW], tomorrow, day='2026-12-25')
        self.assertEqual((b['observed'],b['reported'],b['inserted'],b['revised']), (1,0,0,0))
        self.assertEqual(self.rows('SELECT count(*) FROM feed_revision'), [(1,)])
        c = self.load(3, [dict(ROW, title='不可写入')], ok=0)
        self.assertEqual(c['status'], 'failed')
        with self.assertRaisesRegex(ValueError, 'stale_sequence'):
            self.load(3, run_id='job-replacement')
        self.assertEqual(self.rows('SELECT revision FROM feed_item'), [(1,)])

    def test_file_to_store(self):
        from feed.fixture_source import read_fixture
        seal, raw, digest = batch(1)
        source = self.base/'input'
        source.mkdir(mode=0o700)
        (source/'digests').mkdir(mode=0o700)
        ledger = source/'seen_jobs.json'
        ledger.write_bytes(raw)
        (source/'digests'/(seal.day+'.md')).write_bytes(digest)
        result = repo.ingest(self.root, seal, *read_fixture(source, seal))
        self.assertEqual(result['inserted'], 1)
        with closing(connect(self.root)) as db:
            baseline = inventory(db, 3)
        ledger.write_bytes(raw+b' ')
        with self.assertRaisesRegex(ValueError, 'unsealed_input'):
            repo.ingest(self.root, seal, *read_fixture(source, seal))
        with closing(connect(self.root)) as db:
            self.assertEqual(inventory(db, 3), baseline)
```

- [ ] 实现时 `prepare` 和 `_plan` 必须发生在写锁之外。读快照关闭后才尝试写；写事务内仅复核、执行绑定参数 SQL、提交。针对已知 run 在两个检查点都先核对摘要，再判断 seq。`feed_item` 旧修订必须匹配；锁错误直接上抛，不能递归重试。未知提交结果以相同输入查询，不能盲换 run ID。

```python
# personal-core/feed/repository.py
from contextlib import closing
from datetime import datetime, timezone
import json
from farm_core.store import connect
from farm_core.unit_of_work import write
from .batch import encode, prepare
from .digest import deadline


def _check(db, seal, fingerprint):
    old = db.execute('SELECT digest,result FROM feed_run WHERE run_id=?', (seal.run_id,)).fetchone()
    if old:
        if old[0] != fingerprint:
            raise ValueError('run_conflict')
        return json.loads(old[1]), None
    mark = db.execute("SELECT coalesce(max(seq),0) FROM feed_run WHERE source='jobs-v1'").fetchone()[0]
    if seal.seq <= mark:
        raise ValueError('stale_sequence')
    return None, mark


def _plan(db, items, matches):
    changes = []
    for key, item in items.items():
        old = db.execute('''SELECT i.item_id,i.revision,r.payload FROM feed_item i
            JOIN feed_revision r USING(item_id,revision) WHERE i.kind='job' AND i.source_key=?''', (key,)).fetchone()
        identity, rev, before = old or (None, 0, None)
        first = item['firstSeenDate']
        if before:
            first = min(first, json.loads(before)['firstSeenDate'])
        kind, day = deadline(item['deadlineRaw'])
        payload = encode(dict(item, firstSeenDate=first, deadlineKind=kind, deadlineDate=day))
        evidence = encode(matches[key]) if key in matches else None
        changes.append((key, identity, rev, payload if payload != before else None, evidence))
    return changes


def ingest(root, seal, ledger, report, *, timeout=1.0):
    fingerprint, items, matches, issues, status = prepare(seal, ledger, report)
    with closing(connect(root, timeout=timeout)) as reader:
        reader.execute('BEGIN')
        result, base = _check(reader, seal, fingerprint)
        if result is not None:
            return result
        changes = _plan(reader, items, matches)
    run = seal.run_id
    result = dict(runId=run, status=status, delivery=seal.delivery, observed=len(changes),
                  inserted=sum(c[1] is None for c in changes),
                  revised=sum(c[1] is not None and c[3] is not None for c in changes),
                  reported=len(matches), issues=len(issues))
    receipt = encode(result)
    with write(root, timeout=timeout) as db:
        replay, mark = _check(db, seal, fingerprint)
        if replay is not None:
            return replay
        if base != mark:
            raise ValueError('retry_snapshot')
        db.execute('''INSERT INTO feed_run(run_id,source,seq,report_day,digest,ledger_hash,report_hash,
            imported_at,coverage_ok,coverage_total,status,delivery_status,result)
            VALUES(?,'jobs-v1',?,?,?,?,?,?,?,?,?,?,?)''',
            (run, seal.seq, seal.day, fingerprint, seal.ledger_hash, seal.report_hash,
             datetime.now(timezone.utc).isoformat(), seal.ok, seal.total, status, seal.delivery, receipt))
        for key, identity, rev, payload, evidence in changes:
            if identity is None:
                identity = db.execute('''INSERT INTO feed_item(kind,source_key,source_url,revision)
                    VALUES('job',?,?,1)''', (key, key)).lastrowid
            elif payload is not None:
                if db.execute('UPDATE feed_item SET revision=revision+1 WHERE item_id=? AND revision=?',
                              (identity, rev)).rowcount != 1:
                    raise ValueError('retry_snapshot')
            elif not db.execute('SELECT 1 FROM feed_item WHERE item_id=? AND revision=?', (identity, rev)).fetchone():
                raise ValueError('retry_snapshot')
            if payload is not None:
                rev += 1
                db.execute('INSERT INTO feed_revision VALUES(?,?,?,?)', (identity, rev, run, payload))
            db.execute('INSERT INTO feed_observation VALUES(?,?,?,?)', (run, identity, rev, evidence))
        db.executemany('INSERT INTO feed_issue VALUES(?,?,?,?)', ((run, *issue) for issue in issues))
    return result
```

- [ ] `coretest test_job_repository.py` 预期 8 项通过；`coretest 'test*.py'` 再全量。逐项检查相同 ID 并发、旧 run 在高水位下重放、同序不同 ID、同 ID 变日报、快照过期、锁超时、末步回滚、恢复后重放、较早首见日校正、旧证据不附到新版、用户字段不入来源载荷。无 `UPDATE/DELETE/REPLACE` 作用于隔离表。
- [ ] 记录 J3→J6 集成调用：`ingest(db_root, seal, *read_fixture(input_root, seal))`；以 `TemporaryDirectory()` 独立建两根，修改输入字节后抛 `unsealed_input`，比较前后 `inventory(db,3)` 完全相同。只用合成日报；不得顺便连接真实源。

## J7｜核账、容量、独立 CI 与交接

**Files:** 新建 `personal-core/tests/test_job_counts.py`；若尚无等价 job，修改根 `.github/workflows/ci.yml`；新建 `docs/plan/inspirations-farm-v2/YYYY-MM-DD-b1b-verification.md`（使用实际验收日期），按 [04](04-acceptance.md) 填结果，不覆盖历史记录。

- [ ] 先对照 23 开头四个批次手算并运行独立查询。测试不信任 `result` JSON，直接复算表关系。`coretest test_job_counts.py` 应有 1 项通过；把测试副本的 `COUNT(o.evidence)` 临时改成 `COUNT(*)` 应失败，恢复正确查询再验证。

```python
# personal-core/tests/test_job_counts.py
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from farm_core.store import initialize, connect
from feed.repository import ingest
from test_job_batch import ROW, batch
from test_job_digest import URL, DAY, report

STATS = '''
SELECT r.run_id,r.seq,r.status,r.delivery_status,r.coverage_ok,r.coverage_total,
       COUNT(o.item_id) AS observed, COUNT(o.evidence) AS reported,
       COUNT(CASE WHEN v.run_id=r.run_id AND v.revision=1 THEN 1 END) AS inserted,
       COUNT(CASE WHEN v.run_id=r.run_id AND v.revision>1 THEN 1 END) AS revised
FROM feed_run r LEFT JOIN feed_observation o ON o.run_id=r.run_id
LEFT JOIN feed_revision v ON v.item_id=o.item_id AND v.revision=o.revision
WHERE r.source='jobs-v1' AND r.report_day=? GROUP BY r.run_id ORDER BY r.seq;
'''


class CountsTest(unittest.TestCase):
    def test_recompute(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            initialize(root)
            b = dict(ROW, url=URL+'?b', first_seen=DAY)
            day = '2026-12-25'
            empty = report().replace(DAY.encode(), day.encode())
            a = batch(101, [ROW,b], report(b['url']))
            for args in (a, a, batch(102, [dict(ROW, deadline='2027-03-01'),b], empty, day=day),
                         batch(103, [b,None], empty, day=day, ok=1, delivery='failed'),
                         batch(104, [ROW,b], empty, day=day, ok=0)):
                ingest(root, *args)
            with closing(connect(root)) as db:
                rows = [r[1:] for d in (DAY,day) for r in db.execute(STATS,(d,))]
                self.assertEqual(rows, [
                    (101,'complete','unknown',2,2,2,1,2,0),
                    (102,'complete','unknown',2,2,2,0,0,1),
                    (103,'partial','failed',1,2,1,0,0,0),
                    (104,'failed','unknown',0,2,0,0,0,0)])
                self.assertEqual(db.execute('SELECT count(*) FROM feed_item').fetchone(), (2,))
```

- [ ] 容量演练：在临时库构造 `rows=[dict(ROW,url=URL+'?id='+str(k)) for k in range(5000)]`。两次 `ingest(root,*batch(n,rows,report()))`（n=1、2）应为 5000/0 新增、0/0 修订、10000 观察、5000 版本；记录文件大小、首批及第二批总耗时与从获得写锁到提交的耗时。再追加 1 条，预期 `invalid_ledger` 且全表不变。锁持有时间若接近 Core 的 1 秒竞争超时，停止接真实数据并审查上限或写集合，不能拆批部分提交。控制台不输出载荷。
- [ ] 对照现有只跑 Web/Hermes 的 CI。按开工提交已固定的 action SHA，在 `jobs:` 下添加独立 job，保持全局 `permissions: contents: read`，无密钥、无生产环境、无第三方 pip 安装。如已有等价 Core job 则只补覆盖，不重复。只在用户批准后提交或触发远端。

```yaml
  personal-core:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
        with:
          persist-credentials: false
      - uses: actions/setup-python@a26af69be951a213d495a4c3e4e4022e16d87065
        with:
          python-version: '3.11'
      - name: Core contracts and recovery
        working-directory: personal-core
        run: python3 -B -m unittest discover -s tests -v
```

- [ ] 根目录最终回归，实际结果逐条记录。原 Web 未修改不代表可以省去 A1c 对 Core 的降级和恢复回归；按 [22 T6](22-a1c-plan.md) 在获准的隔离环境复跑，未获准则记 not-run。CI 未远跑不得宣称绿灯。

```sh
coretest 'test*.py'
python3 -B -m unittest discover -s ops/hermes -v
git diff --check
git status -sb -uall
```

### 验收分账与退回

| 编号 | 可接受证据 | 不能替代 |
|---|---|---|
| V13.1 J1–J3 | 精确链接、缺报与坏行、错误外壳、未知覆盖、固定文件只读 | 生产格式兼容、可信顺序生成 |
| V13.2 J4–J5 | v2→v3 维护路径、哨兵、无半迁移、恢复、原规则与回执可用 | 生产切换、异机灾备 |
| V13.3 J6 | 同批重放、异内容拒绝、并发、过期、故障回滚、恢复后重放 | 实时推送或通知重试 |
| V13.4 J6–J7 | 收藏与申请引用隔离、一个公告两职位、报告匹配与统计独立复算 | 人工备注与实际申请状态、UI 提示、真实飞书不受中断影响 |
| V13.5 后续单批授权 | 真实源只读适配、B1c 联合验收、故障隔离演练 | 本包始终 not-run，不能在此勾选完整 V13 |

- [ ] 若任一关键合同不符，停在最近绿灯，拒绝发布目标。原库、备份与他人改动不动；不得删用户数据或用 Git 强制回退。若未来已切换且有新增写入，必须停写并核对增量，不能改低版本号打开。B1b 完成后只交验证记录，等待复核，不自动进入 B1c/B2。

## 设计阶段试跑记录（不是上面的实施验收）

2026-12-24：基线 `e382b30` 的 Core 全量 15/15。临时目录复制 B1a 与 0a，按 22 的固定 SQL **模拟** v2，使用临时初始化适配与 `upgrade_copy` 测试替身（仅模拟双副本及事务，不提供生产迁移器的发布保证）；提取本文件样例，Python 3.14.10 / SQLite 3.55.0。B1b 合成合同 19 项 + B1a 4 项，提取后共 23/23 通过，含 J7 复算、并发、锁超时、回滚及临时备份恢复。J7 将 `COUNT(o.evidence)` 故意换成 `COUNT(*)` 时查询测试按预期失败，恢复后通过。

另做两批 5000 项合成试验：观察 10000、版本 5000，第二批无新增。单次测量首批/次批库文件分别为 2,469,888 / 2,555,904 字节，取得写锁至提交约 16.6 / 7.8 ms。第 5001 条触发 `invalid_ledger`，已提交批次仍为 2。这是本机临时库的单次观测，不代表 Debian 性能承诺。

**未运行**：正式 A1c 迁移器、v3 运行时结构校验、完整故障发布矩阵、K5、CI、Python 3.11、实际来源、飞书、真实笔记或生产恢复。不能直接把临时版本适配器放入产品；J5 必须按实际 A1c 接口复核。所有任务框保留未勾选。
