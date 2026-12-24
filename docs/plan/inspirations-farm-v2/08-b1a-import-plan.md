# B1a｜岗位台账纯数据转换 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把一份合成的 `seen_jobs.json` 形状输入转换为可重复合并的公告候选，坏行可定位，不写用户状态。

**Architecture:** 这是 B1 最小、独立可测的一步：只接收已解析的内存对象，输出来源记录和行级问题。没有文件读取、HTTP、模型、数据库、Git 或调度副作用。它不承担真实来源校验、日报字段抽取、批次入库和通知投递。

**Tech Stack:** Python 3 标准库 `unittest`、`datetime`、`urllib.parse`。无需安装依赖。

**Spec:** [02 §B](02-contracts.md)、[05 数据分区](05-architecture.md)、[V13](04-acceptance.md)。

## Global Constraints

- **2026-12-24 状态：本机已实现并复核 4/4，两个文件已由 `274678f` 纳管。** 不按本计划重复新建；B1b 参阅 [23](23-b1b-data-design.md)、[24](24-b1b-implementation-plan.md)，另批。禁止改旧任务、读生产台账、联网或写真实 vault。
- 输入为单来源的一份完整快照，来源顺序由后续适配器保障，过时批次不能回放成最新版本。以去除两端空白的原始 URL 严格匹配；不合并参数不同的公告，不把一个公告当一个职位。仅判基本形状，不将 URL 当作发起网络访问的许可。
- `first_seen` 必须是合法 `YYYY-MM-DD`；`deadline` 允许缺失、文本或空值，保留原文而非猜截止日。真实文件字段类型未核实前不接入，错误不能记为「今日无新增」。
- 起始目录为仓库根。仅创建下述测试与源文件；不自动提交。审批通过后如文件已存在则先复核兼容性，不覆盖其他工作。

---

### Task 1：验证身份、合并与错误隔离

**Files:** Create `personal-core/feed/ledger.py`；Test `personal-core/tests/test_ledger.py`。

**Interfaces:** `merge_ledger(previous, document) -> (by_url, issues)`。`previous` 是上次**来源候选**的 URL → 记录映射，不是用户状态；输出是新映射。`issues` 为 `(从 1 开始的行序, 原因码)` 列表，顶层结构无效直接 `ValueError`。这里只产出 `sourceKey` 等来源字段；后续存储层才分配 `itemId`。

- [ ] **1. 先创建测试文件**。下列 `example.invalid` 仅为合成标识，不访问。

```python
import unittest
from feed.ledger import merge_ledger

URL = 'https://example.invalid/ad/1'
ROW = dict(url=URL, title='样例公告', org='样例机构',
           first_seen='2026-01-03', deadline='招满即止')


class LedgerTests(unittest.TestCase):
    def test_replay_and_revision(self):
        old, errors = merge_ledger({}, {'items': [ROW, ROW]})
        self.assertEqual(errors, [])
        self.assertEqual(list(old), [URL])
        self.assertEqual(merge_ledger(old, {'items': [ROW]}), (old, []))
        revised = dict(ROW, first_seen='2026-01-06', deadline='2026-03-01', saved=True)
        new, errors = merge_ledger(old, {'items': [revised]})
        self.assertEqual(errors, [])
        self.assertEqual(old[URL]['deadlineRaw'], '招满即止')
        self.assertEqual(new[URL]['firstSeenDate'], '2026-01-03')
        self.assertEqual(new[URL]['deadlineRaw'], '2026-03-01')
        self.assertNotIn('saved', new[URL])

    def test_bad_rows_do_not_drop_valid_neighbors(self):
        other = dict(ROW, url=URL + '?group=b', deadline=None)
        rows = [ROW, None, dict(ROW, first_seen='2026-02-30'), other,
                dict(ROW, title=' '), dict(ROW, url='not a link')]
        data, errors = merge_ledger({}, {'items': rows})
        self.assertEqual(len(data), 2)
        self.assertIsNone(data[other['url']]['deadlineRaw'])
        self.assertEqual(errors, [(2, 'fields'), (3, 'date'), (5, 'fields'), (6, 'url')])
        self.assertEqual(merge_ledger(data, {'items': []}), (data, []))

    def test_conflicting_rows_preserve_prior_version(self):
        old, _ = merge_ledger({}, {'items': [ROW]})
        rows = [dict(ROW, title='甲'), dict(ROW, title='乙'), ROW]
        new, errors = merge_ledger(old, {'items': rows})
        self.assertEqual(new, old)
        self.assertEqual(errors, [(2, 'conflict')])

    def test_bad_envelope_is_not_zero_results(self):
        for doc in (None, {}, {'items': 'wrong'}):
            with self.assertRaises(ValueError):
                merge_ledger({}, doc)
```

- [ ] **2. 运行红灯检查**：`(cd personal-core && python3 -m unittest discover -s tests -p 'test_ledger.py' -v)`。首次应因缺少 `feed.ledger` 无法导入；不是因为目录错误或零测试。
- [ ] **3. 创建源文件**。同一快照中同 URL 有不同内容时不猜哪行正确；整条候选保留导入前的版本，无旧版本则本批不插入。

```python
from datetime import date
from urllib.parse import urlsplit


def merge_ledger(previous, document):
    if not isinstance(document, dict) or not isinstance(document.get('items'), list):
        raise ValueError('invalid_ledger')
    pending, conflicts, issues = {}, set(), []
    for line, row in enumerate(document['items'], 1):
        required = ('url', 'org', 'title', 'first_seen')
        if not isinstance(row, dict) or not all(
            isinstance(row.get(key), str) and row[key].strip() for key in required
        ):
            issues.append((line, 'fields'))
            continue
        url = row['url'].strip()
        try:
            parts = urlsplit(url)
            if parts.scheme not in ('https', 'http') or not parts.hostname:
                raise ValueError('url')
        except ValueError:
            issues.append((line, 'url'))
            continue
        first = row['first_seen'].strip()
        try:
            if date.fromisoformat(first).isoformat() != first:
                raise ValueError('date')
        except ValueError:
            issues.append((line, 'date'))
            continue
        deadline = row.get('deadline')
        if deadline is not None and not isinstance(deadline, str):
            issues.append((line, 'fields'))
            continue
        item = dict(sourceKey=url, sourceUrl=url, title=row['title'].strip(),
                    org=row['org'].strip(), firstSeenDate=first,
                    deadlineRaw=(deadline or '').strip() or None)
        if url in conflicts:
            continue
        if url in pending and pending[url] != item:
            conflicts.add(url)
            del pending[url]
            issues.append((line, 'conflict'))
            continue
        pending[url] = item
    result = dict(previous)
    for url, item in pending.items():
        if url in previous:
            item['firstSeenDate'] = min(previous[url]['firstSeenDate'], item['firstSeenDate'])
        result[url] = item
    return result, issues
```

- [ ] **4. 运行绿灯检查**：`(cd personal-core && python3 -m unittest discover -s tests -p 'test_ledger.py' -v)`，预期 `Ran 4 tests`、`OK`。对照 `git status --short -uall`，不提交运行时缓存。
- [ ] **5. 交接**：仅记录 B1a 结果。下一包 B1b 才负责受控读取、日报匹配、来源顺序、批次事务和状态隔离。日期精度只到日，不伪造午夜时间；`firstSeenDate` 原值保留在来源载荷，`first_seen_at` 无真实时刻时留空。任意坏行都应标为部分成功或失败。需另验同一批次两次入库只计一次、个人收藏与申请不变、飞书失败不重采，才能判 V13。
