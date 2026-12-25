"""Independent, offline probes for e4da8d4. Run directly with python3 -B.

Only synthetic fixtures and private temporary stores. No product test discovery.
If APIs change, port the scenarios to their new entry points, retaining assertions.
"""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import UUID, uuid4
import sys
import unittest

CORE = Path(__file__).resolve().parents[4] / 'personal-core'
sys.path[:0] = [str(CORE), str(CORE / 'tests')]
from farm_core.feed_schema import inventory
from farm_core.migrations import upgrade_research
from farm_core.schedule_commands import apply
from farm_core.snapshot import backup, restore
from farm_core.store import DB, StoreError, connect, initialize
from farm_core.unit_of_work import write
from research.batch import prepare_run
from research.issue import build_issue, issue_warnings, publish
from research.repository import ingest
from research.sources import atom, crossref, rss
import test_feed_acceptance as d08
from test_a1c_k5 import CREATE, CANCEL
from test_research_upgrade import make_v4

FIX = CORE / 'tests' / 'fixtures' / 'research'
AX = atom.parse((FIX / 'arxiv.xml').read_bytes())[0]
CR = crossref.parse((FIX / 'crossref.json').read_bytes())[0]
RSS = rss.parse((FIX / 'mit.xml').read_bytes())[0]
NOW = datetime(2026, 12, 25, 4, tzinfo=timezone.utc)


def inv(root, version=5):
    with closing(connect(root, version=version)) as db:
        return inventory(db, version)


class Round2(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.root = self.base / 'v5'
        self.root.mkdir(mode=0o700)
        initialize(self.root)

    def rows(self, sql, *args):
        with closing(connect(self.root)) as db:
            return db.execute(sql, args).fetchall()

    def add(self, source, items, day=0, failed=False, issues=()):
        t = NOW + timedelta(days=day)
        page = dict(candidates=items, failed=failed, issues=issues, next_hint=None)
        window = {'from': '2026-12-20', 'to': t.date().isoformat()}
        batch = prepare_run(source, 'scope-1', [page], window, str(uuid4()), lambda: t)
        return ingest(self.root, batch)

    def build(self, day=0):
        return build_issue(self.root, NOW + timedelta(days=day), str(uuid4()))

    def test_real_d08_chain(self):
        # Reuse the actual D08 populated store before its registered cleanup runs.
        case = d08.AcceptanceTests('test_d08_upgrade_backup_restore_replay')
        case.setUp()
        self.addCleanup(case.doCleanups)
        restored = []

        def capture(src, dst, **kw):
            restore(src, dst, **kw)
            restored.append(dst)

        with patch.object(d08, 'restore', capture):
            case.test_d08_upgrade_backup_restore_replay()
        src, = restored
        original = (src / DB).read_bytes()
        old = inv(src, 4)
        self.assertEqual((len(old), old['feed_receipt'][0]), (15, 3))
        self.root = self.base / 'migrated'
        upgrade_research(src, self.base / 'backup4', self.root)
        self.assertEqual((src / DB).read_bytes(), original)
        self.assertEqual(old, inv(self.base / 'backup4', 4))
        upgraded = inv(self.root)
        self.assertEqual(old, {k: upgraded[k] for k in old})
        self.add('arxiv', [AX[1]])
        publish(self.root, self.build())
        before = inv(self.root)
        self.assertEqual((len(before), before['rs_card'][0]), (30, 1))
        backup(self.root, self.base / 'backup5')
        case.root = self.base / 'restored5'
        restore(self.base / 'backup5', case.root)
        self.assertEqual(before, inv(self.base / 'backup5'))
        self.assertEqual(before, inv(case.root))
        for n, (action, value) in enumerate([('save', True), ('position', '新职位'), ('intent', 'intend_apply')], 1):
            case.op(1, n, action, value, source=2, operation_id=f'accept-test-{n:04d}')
        for cmd in (CREATE, CANCEL):
            self.assertEqual(apply(case.root, cmd, d08.NOW)['state'], 'duplicate')
        self.assertEqual(inv(case.root), before)
        self.assertEqual(case.op(1, 4, 'save', False, source=2, operation_id='accept-test-0004')['appliedRevision'], 5)

    def test_reject_nested_target(self):
        source = self.base / 'v4'
        make_v4(source)
        with self.assertRaises((ValueError, StoreError, FileExistsError)):
            upgrade_research(source, self.base / 'bak', source / 'child')
        self.assertFalse((self.base / 'bak').exists())

    def test_reject_nonprivate_target_parent(self):
        source = self.base / 'v4'
        make_v4(source)
        parent = self.base / 'shared'
        parent.mkdir()
        parent.chmod(0o755)  # itself under a private temporary root
        with self.assertRaises((ValueError, StoreError, FileExistsError)):
            upgrade_research(source, self.base / 'bak', parent / 'v5')
        self.assertFalse((self.base / 'bak').exists())

    def test_late_doi_after_publication(self):
        self.add('arxiv', [AX[0]])
        publish(self.root, self.build())
        before = self.rows('SELECT * FROM rs_card')
        self.assertEqual(self.add('crossref', [CR[0]], 1)['accepted'], 1)
        self.assertEqual(self.rows('SELECT * FROM rs_card'), before)
        self.assertEqual(self.rows('PRAGMA foreign_key_check'), [])

    def test_late_doi_preserves_user_target(self):
        self.add('arxiv', [AX[0]])
        wid = self.rows('SELECT wid FROM rs_work')[0][0]
        with write(self.root) as db:
            db.execute("INSERT INTO rs_library VALUES(?,1,1,1,'deep')", (wid,))
        self.add('crossref', [CR[0]], 1)
        self.assertEqual(self.rows('SELECT wid,rev,saved,later,mode FROM rs_library'), [(wid,1,1,1,'deep')])

    def test_same_edition_rescan(self):
        self.add('arxiv', [AX[0]])
        self.add('crossref', [CR[0]], 1)
        before = inv(self.root)['rs_version']
        self.add('arxiv', [AX[0]], 2)
        self.assertEqual(inv(self.root)['rs_version'], before)
        self.assertEqual(inv(self.root)['rs_seen'][0], 3)

    def test_unrelated_empty_run_does_not_propagate_a_retraction(self):
        self.add('crossref', [CR[0]])
        self.add('arxiv', [AX[0]])
        issue = self.build()
        publish(self.root, issue)
        data = (FIX / 'crossref.json').read_bytes().replace(b'"correction"', b'"retraction"')
        notice = crossref.parse(data)[0][1]
        self.add('crossref', [notice], 1)
        self.assertTrue(any(w['withdrawn'] for w in issue_warnings(self.root, issue['iid'])))
        before = inv(self.root)
        self.add('arxiv', [], 2)
        after = inv(self.root)
        for key in ('rs_version', 'rs_relation', 'rs_card'):
            self.assertEqual(after[key], before[key], key)

    def test_all_bad_is_failed(self):
        bad, issues, _ = atom.parse(b'<feed xmlns="http://www.w3.org/2005/Atom"><error>bad</error></feed>')
        self.assertEqual(self.add('arxiv', bad, issues=issues)['status'], 'failed')

    def test_failed_day_not_republished(self):
        self.add('arxiv', [AX[1]])
        publish(self.root, self.build())
        self.add('arxiv', [], 1, failed=True)
        second = self.build(1)
        self.assertEqual(second['manifest']['status'], 'failed')
        with self.assertRaises(ValueError):
            publish(self.root, second)
        self.assertEqual(inv(self.root)['rs_issue'][0], 1)

    def test_successful_empty_day(self):
        self.add('arxiv', [AX[1]])
        publish(self.root, self.build())
        self.add('arxiv', [], 1)
        second = self.build(1)
        self.assertEqual(second['manifest']['status'], 'ok')
        self.assertEqual(len(second['cards']), 0)
        publish(self.root, second)
        self.assertEqual(inv(self.root)['rs_card'][0], 1)

    def test_guide_and_position_bound_to_publication(self):
        self.add('arxiv', AX[:2])
        for change in ('pos', 'guide'):
            with self.subTest(change=change):
                issue = self.build()
                a, b = issue['cards']
                if change == 'pos':
                    a['pos'], b['pos'] = b['pos'], a['pos']
                else:
                    a['guide'] = {'origin':'rule', 'blocks':[{'kind':'fact','text':'Unsupported','refs':[]}],
                                  'matches':[], 'modeReason':'explore'}
                before = inv(self.root)
                with self.assertRaises(ValueError):
                    publish(self.root, issue, supplement=True)
                self.assertEqual(inv(self.root), before)

    def test_manual_mode(self):
        self.add('arxiv', [AX[1]])
        wid = self.rows('SELECT wid FROM rs_work')[0][0]
        with write(self.root) as db:
            db.execute("INSERT INTO rs_library VALUES(?,1,1,0,'deep')", (wid,))
        self.assertEqual(self.build()['cards'][0]['mode'], 'deep')

    def test_linked_report_not_an_independent_card(self):
        self.add('crossref', [CR[0]])
        self.add('arxiv', [AX[0]])
        self.add('mit-news', [RSS[1]])
        self.assertEqual(self.rows("SELECT count(*) FROM rs_relation WHERE kind='reports'"), [(1,)])
        self.assertEqual([c['title'] for c in self.build()['cards']], [AX[0].payload['title']])

    def test_public_business_ids_are_uuids(self):
        self.add('arxiv', [AX[1]])
        card, = self.build()['cards']
        for field in ('wid','vid'):
            with self.subTest(field=field):
                self.assertEqual(str(UUID(card[field])), card[field])


if __name__ == '__main__':
    unittest.main(verbosity=2)
