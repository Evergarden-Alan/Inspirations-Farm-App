from contextlib import closing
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
        with write(self.root) as db:
            return apply_command(db, *canonical(item, req))

    def rows(self, sql, args=()):
        with closing(connect(self.root)) as db:
            return db.execute(sql, args).fetchall()

    def state(self):
        return {
            table: self.rows('SELECT * FROM ' + table + ' ORDER BY 1,2')
            for table in ('feed_run', 'feed_item', 'feed_revision', 'feed_observation',
                          'feed_issue', 'feed_user', 'feed_intent', 'feed_receipt',
                          'position', 'application_ref', 'schedule_state', 'schedule_rule',
                          'schedule_exception', 'schedule_receipt')
        }
