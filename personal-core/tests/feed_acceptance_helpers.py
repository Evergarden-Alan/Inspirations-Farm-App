from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from farm_core.store import initialize, connect
from farm_core.unit_of_work import write
from feed.repository import ingest
from feed.commands import canonical, apply_command
from test_job_batch import ROW, batch
from test_job_digest import DAY, URL, report

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone(timedelta(hours=8)))


def mention_report(*blocks):
    lines = [f'科研助理日报 {DAY} 新增 {len(blocks)} 条']
    for i, (url, city, req) in enumerate(blocks, 1):
        lines += [f'{i}. 示例', f'城市：{city}', f'关键要求：{req}', f'来源：{url}']
    return ('\n'.join(lines) + '\n').encode()


class StoreCase(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        initialize(self.root)
        self._op_count = 0

    @contextmanager
    def historical_scope(self, root, version):
        """Pin historical schema defaults for legacy migrated roots only."""
        from types import MethodType
        from unittest.mock import patch
        import farm_core.store as store
        import farm_core.unit_of_work as uow
        import farm_core.schedule_reader as schedule_reader
        import feed.reader as feed_reader
        original = store.connect

        def pinned(target, **kw):
            kw['version'] = version
            return original(target, **kw)

        with patch.object(store, 'VERSION', version), \
                patch.object(uow, 'connect', pinned), \
                patch.object(schedule_reader, 'connect', pinned), \
                patch.object(feed_reader, 'connect', pinned), \
                patch.object(self, 'root', root):
            self._pinned_version = version
            try:
                yield
            finally:
                self._pinned_version = None

    def op(self, item, base, action, value, source=1, operation_id=None, n=None):
        if n is None:
            self._op_count += 1
            n = self._op_count
        req = dict(
            operationId=operation_id or f'accept-test-{n:04d}',
            baseRevision=base,
            sourceRevision=source,
            action=action,
            value=value,
        )
        with self._write() as db:
            return apply_command(db, *canonical(item, req))

    def _write(self):
        return write(self.root)

    def rows(self, sql, args=()):
        with closing(connect(self.root)) as db:
            return db.execute(sql, args).fetchall()

    TABLES = ('feed_run', 'feed_item', 'feed_revision', 'feed_observation',
              'feed_issue', 'feed_user', 'feed_intent', 'feed_receipt',
              'position', 'application_ref', 'schedule_state', 'schedule_rule',
              'schedule_exception', 'schedule_receipt')

    def state(self, root=None, version=None):
        from farm_core.feed_schema import inventory
        root = root or self.root
        with closing(connect(root, version=version)) as db:
            if version is not None:
                inv = inventory(db, version)
            else:
                inv = None
            tables = {
                table: db.execute('SELECT * FROM ' + table + ' ORDER BY 1,2').fetchall()
                for table in self.TABLES
            }
        return {'tables': tables, 'inventory': inv}
