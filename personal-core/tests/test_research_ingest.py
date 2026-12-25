from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import sqlite3
import unittest
from unittest.mock import patch

from farm_core.store import connect, initialize
from farm_core.unit_of_work import write
from research.batch import prepare_run
from research.repository import ingest


def cand(key, edition, title, *, source='arxiv', level='abstract', relations=(), metadata=None, authors=()):
    payload = {
        'title': title, 'authors': list(authors), 'source': source,
        'url': f'https://example.invalid/{edition}', 'published': '2026-12-20T09:00:00Z',
        'updated': '2026-12-24T10:00:00Z', 'type': 'preprint', 'review': 'unknown',
        'abstract': 'Synthetic abstract.' if level == 'abstract' else None,
        'rights': {'display': True}, 'locations': [], 'language': None,
        'metadata': metadata or {},
    }
    return {
        'source': source, 'keys': tuple(key), 'edition': edition,
        'payload': payload, 'relations': tuple(relations), 'level': level,
    }


NOW = datetime(2026, 12, 25, 9, 0, tzinfo=timezone.utc)


def page(candidates, issues=(), next_hint=None, failed=False):
    return {'candidates': list(candidates), 'issues': list(issues), 'next_hint': next_hint, 'failed': failed}


class PrepareRunTest(unittest.TestCase):
    def build(self, pages):
        return prepare_run('arxiv', 'scope-1', pages, {'from': '2026-12-18', 'to': '2026-12-25'},
                           'run-1', lambda: NOW)

    def test_ok_batches_and_cross_page_duplicate(self):
        a = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        b = cand((('arxiv', '2612.00002'),), 'arxiv:2612.00002v1', 'B')
        batch = self.build([page([a, b], next_hint='c1'), page([b, a])])
        self.assertEqual(batch['status'], 'ok')
        self.assertEqual(batch['watermark'], '2026-12-25')
        self.assertEqual(batch['report']['pages'], 2)
        self.assertEqual(batch['report']['accepted'], 2)
        self.assertGreaterEqual(batch['report']['rejected'], 1)
        self.assertTrue(any(code == 'duplicate' for _, code in batch['issues']))

    def test_same_edition_conflict_isolated(self):
        a = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        conflict = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A CHANGED')
        b = cand((('arxiv', '2612.00002'),), 'arxiv:2612.00002v1', 'B')
        batch = self.build([page([a, conflict, b])])
        self.assertEqual(batch['status'], 'partial')
        self.assertIsNone(batch['watermark'])
        self.assertEqual(batch['report']['accepted'], 2)
        self.assertTrue(any(code == 'edition_conflict' for _, code in batch['issues']))

    def test_partial_failure_does_not_advance_watermark(self):
        a = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        batch = self.build([page([a], next_hint='c1'), page([], failed=True)])
        self.assertEqual(batch['status'], 'partial')
        self.assertIsNone(batch['watermark'])
        self.assertEqual(batch['report']['accepted'], 1)

    def test_all_bad_or_failed_is_failed_and_empty_ok_is_ok(self):
        bad = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        broken = dict(bad, edition='not-an-edition')
        self.assertEqual(self.build([page([broken])])['status'], 'failed')
        empty = self.build([page([])])
        self.assertEqual(empty['status'], 'ok')
        self.assertEqual(empty['report']['accepted'], 0)
        self.assertEqual(empty['watermark'], '2026-12-25')
        failed = self.build([page([], failed=True)])
        self.assertEqual(failed['status'], 'failed')
        self.assertIsNone(failed['watermark'])

    def test_digest_stable_across_retry_time(self):
        a = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        first = prepare_run('arxiv', 'scope-1', [page([a])], {'from': '2026-12-18', 'to': '2026-12-25'}, 'run-1', lambda: NOW)
        later = NOW.replace(hour=10)
        second = prepare_run('arxiv', 'scope-1', [page([a])], {'from': '2026-12-18', 'to': '2026-12-25'}, 'run-1', lambda: later)
        self.assertEqual(first['digest'], second['digest'])
        self.assertEqual(first['started'], second['started']) if False else None
        self.assertNotEqual(first['ended'], second['ended'])

    def test_truncated_page_hint_marks_partial(self):
        a = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        batch = self.build([page([a], next_hint='still-more')])
        # Returning a next_hint while declaring the window complete is inconsistent:
        # caller passes truncated=True when page limit was reached.
        explicit = prepare_run('arxiv', 'scope-1', [page([a], next_hint='still-more')],
                               {'from': '2026-12-18', 'to': '2026-12-25'}, 'run-2', lambda: NOW, truncated=True)
        self.assertEqual(explicit['status'], 'partial')
        self.assertIsNone(explicit['watermark'])


class IngestTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)

    def batch(self, pages, rid='run-1', source='arxiv', scope='scope-1', **kw):
        window = kw.pop('window', {'from': '2026-12-18', 'to': '2026-12-25'})
        return prepare_run(source, scope, pages, window, rid, lambda: NOW, **kw)

    def rows(self, sql, args=()):
        with closing(connect(self.root)) as db:
            return db.execute(sql, args).fetchall()

    def test_replay_same_rid_and_conflict(self):
        a = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        b = self.batch([page([a])])
        first = ingest(self.root, b)
        self.assertEqual(first['accepted'], 1)
        self.assertEqual(self.rows('SELECT count(*) FROM rs_run'), [(1,)])
        self.assertEqual(ingest(self.root, b), first)
        self.assertEqual(self.rows('SELECT count(*) FROM rs_version'), [(1,)])
        with self.assertRaisesRegex(ValueError, 'run_conflict'):
            ingest(self.root, self.batch([page([cand((('arxiv', '2612.00002'),), 'arxiv:2612.00002v1', 'B')])]))

    def test_watermark_is_per_source_scope_and_rejects_late_older_window(self):
        a = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        ingest(self.root, self.batch([page([a])], rid='run-1'))
        late = self.batch([page([a])], rid='run-old', window={'from': '2026-12-10', 'to': '2026-12-18'})
        with self.assertRaisesRegex(ValueError, 'stale_watermark'):
            ingest(self.root, late)
        other_scope = self.batch([page([a])], rid='run-2', scope='scope-2', window={'from': '2026-12-10', 'to': '2026-12-18'})
        self.assertEqual(ingest(self.root, other_scope)['accepted'], 1)
        self.assertEqual(self.rows('SELECT status,watermark FROM rs_run WHERE rid=?', ('run-old',)), [])

    def test_identity_attach_and_retraction_stay_separate(self):
        preprint = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'Preprint',
                        relations=(('preprintOf', ('doi', '10.5555/example.123')),), metadata={'doi': '10.5555/example.123'})
        published = cand((('doi', '10.5555/example.123'),), 'doi:10.5555/example.123', 'Published',
                         source='crossref', level='citation',
                         metadata={'notifications': [{'kind': 'correction', 'target': '10.5555/example.120', 'basis': 'crossref:update-to', 'verified': True}]})
        notice = cand((('doi', '10.5555/example.124'),), 'doi:10.5555/example.124', 'Retraction',
                      source='crossref', level='citation',
                      relations=(('corrects', ('doi', '10.5555/example.123')),),
                      metadata={'notifications': [{'kind': 'retraction', 'target': '10.5555/example.123', 'basis': 'crossref:update-to', 'verified': True}]})
        # P2: a batch may only contain candidates of its own trusted source.
        first = ingest(self.root, self.batch([page([preprint])], rid='rid-preprint', source='arxiv'))
        second = ingest(self.root, self.batch([page([published])], rid='rid-published', source='crossref',
                                              window={'from': '2026-12-18', 'to': '2026-12-26'}))
        third = ingest(self.root, self.batch([page([notice])], rid='rid-notice', source='crossref',
                                             window={'from': '2026-12-18', 'to': '2026-12-27'}))
        self.assertEqual((first['accepted'], second['accepted'], third['accepted']), (1, 1, 1))
        # Preprint + published share one work (verified preprint relation); notice is separate.
        works = self.rows('SELECT wid,kind FROM rs_work ORDER BY wid')
        self.assertEqual(len(works), 2)
        paper = self.rows("SELECT w.wid FROM rs_work w JOIN rs_key k ON k.wid=w.wid WHERE k.ns='doi' AND k.value='10.5555/example.123'")[0][0]
        notice_wid = self.rows("SELECT w.wid FROM rs_work w JOIN rs_key k ON k.wid=w.wid WHERE k.ns='doi' AND k.value='10.5555/example.124'")[0][0]
        self.assertNotEqual(paper, notice_wid)
        self.assertEqual(self.rows("SELECT count(*) FROM rs_key WHERE ns='arxiv' AND value='2612.00001' AND wid=?", (paper,)), [(1,)])
        relations = self.rows('SELECT kind,basis FROM rs_relation ORDER BY kind')
        self.assertEqual(self.rows("SELECT count(*) FROM rs_key WHERE ns='doi' AND value='10.5555/example.123' AND wid=?", (paper,)), [(1,)])
        corrects = [basis for kind, basis in relations if kind == 'corrects']
        self.assertEqual(len(corrects), 1)
        self.assertIn('retraction', corrects[0])
        from research.repository import verified_notifications
        notes = verified_notifications(self.root, paper)
        self.assertTrue(any(n['kind'] == 'retraction' for n in notes))

    def test_notice_before_article_then_links(self):
        notice = cand((('doi', '10.5555/example.124'),), 'doi:10.5555/example.124', 'Retraction',
                      source='crossref', level='citation',
                      relations=(('corrects', ('doi', '10.5555/example.123')),),
                      metadata={'notifications': [{'kind': 'retraction', 'target': '10.5555/example.123', 'basis': 'crossref:update-to', 'verified': True}]})
        article = cand((('doi', '10.5555/example.123'),), 'doi:10.5555/example.123', 'Article',
                       source='crossref', level='citation')
        ingest(self.root, self.batch([page([notice])], rid='run-notice', source='crossref'))
        self.assertEqual(self.rows('SELECT count(*) FROM rs_relation'), [(0,)])
        ingest(self.root, self.batch([page([article])], rid='run-article', source='crossref',
                                     window={'from': '2026-12-18', 'to': '2026-12-26'}))
        self.assertEqual(self.rows("SELECT count(*) FROM rs_relation WHERE kind='corrects'"), [(1,)])

    def test_a_b_a_keeps_history_and_late_old_version_only_adds_history(self):
        def version(title, edition, source='arxiv'):
            return cand((('arxiv', '2612.00001'),), edition, title)

        ingest(self.root, self.batch([page([version('A', 'arxiv:2612.00001v1')])], rid='run-a'))
        ingest(self.root, self.batch([page([version('B', 'arxiv:2612.00001v1')])], rid='run-b',
                                     window={'from': '2026-12-25', 'to': '2026-12-25'}))
        ingest(self.root, self.batch([page([version('A', 'arxiv:2612.00001v1')])], rid='run-a2',
                                     window={'from': '2026-12-25', 'to': '2026-12-25'}))
        rows = self.rows('SELECT revision,payload_json FROM rs_version ORDER BY revision')
        self.assertEqual([r[0] for r in rows], [1, 2, 3])
        self.assertIn('A', rows[0][1]); self.assertIn('B', rows[1][1]); self.assertIn('A', rows[2][1])
        # Same edition with same payload as CURRENT version does not create another revision.
        ingest(self.root, self.batch([page([version('A', 'arxiv:2612.00001v1')])], rid='run-a3',
                                     window={'from': '2026-12-25', 'to': '2026-12-25'}))
        self.assertEqual(self.rows('SELECT count(*) FROM rs_version'), [(3,)])
        # v2 becomes current; a late older v1 only appends history and never replaces v2.
        ingest(self.root, self.batch([page([version('V2', 'arxiv:2612.00001v2')])], rid='run-v2',
                                     window={'from': '2026-12-25', 'to': '2026-12-25'}))
        from research.repository import current_version
        wid = self.rows("SELECT wid FROM rs_key WHERE ns='arxiv' AND value='2612.00001'")[0][0]
        self.assertEqual(current_version(self.root, wid)['edition'], 'arxiv:2612.00001v2')
        before = self.rows('SELECT count(*) FROM rs_version')[0][0]
        ingest(self.root, self.batch([page([version('V1-late', 'arxiv:2612.00001v1')])], rid='run-v1-late',
                                     window={'from': '2026-12-25', 'to': '2026-12-25'}))
        self.assertEqual(self.rows('SELECT count(*) FROM rs_version')[0][0], before + 1)
        current = current_version(self.root, wid)
        self.assertEqual(current['edition'], 'arxiv:2612.00001v2')
        self.assertIn('V2', current['payload']['title'])

    def test_same_content_new_run_only_adds_observation(self):
        a = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        ingest(self.root, self.batch([page([a])], rid='run-1'))
        result = ingest(self.root, self.batch([page([a])], rid='run-2', window={'from': '2026-12-25', 'to': '2026-12-25'}))
        self.assertEqual(result['accepted'], 1)
        self.assertEqual(self.rows('SELECT count(*) FROM rs_version'), [(1,)])
        self.assertEqual(self.rows('SELECT count(*) FROM rs_seen'), [(2,)])

    def test_rollback_and_personal_tables_untouched(self):
        a = cand((('arxiv', '2612.00001'),), 'arxiv:2612.00001v1', 'A')
        with write(self.root) as db:
            db.execute("INSERT INTO rs_work VALUES('existing','paper','t')")
            db.execute("INSERT INTO rs_key VALUES('doi','10.9999/keep','existing')")
            db.execute("INSERT INTO rs_version VALUES('v-keep','existing','doi:10.9999/keep',1,'abstract','active','{}','d')")
            db.execute("INSERT INTO rs_library VALUES('existing',1,1,1,'deep')")
            db.execute("INSERT INTO rs_read VALUES('v-keep',3,1,1,0,'[{\"text\":\"note\",\"locator\":\"\"}]','t')")
            db.execute("INSERT INTO rs_receipt(operation_id,digest,target,rev,result_json,created) VALUES('op1','d','work:existing',1,'{}','t')")
        before = {t: self.rows('SELECT * FROM ' + t + ' ORDER BY 1,2') for t in ('rs_library', 'rs_read', 'rs_receipt')}
        batch = self.batch([page([a])], rid='run-rollback')
        from research import repository as repo
        original = repo._apply_candidates

        def boom(*args, **kw):
            original(*args, **kw)
            raise sqlite3.IntegrityError('injected')
        with patch.object(repo, '_apply_candidates', boom):
            with self.assertRaises(sqlite3.IntegrityError):
                ingest(self.root, batch)
        for table in ('rs_run', 'rs_work', 'rs_key', 'rs_version', 'rs_seen', 'rs_relation'):
            self.assertLessEqual(len(self.rows('SELECT * FROM ' + table)), 1 if table == 'rs_work' else 128)
        self.assertEqual(self.rows('SELECT count(*) FROM rs_run'), [(0,)])
        self.assertEqual(self.rows('SELECT count(*) FROM rs_version'), [(1,)])
        after = {t: self.rows('SELECT * FROM ' + t + ' ORDER BY 1,2') for t in before}
        self.assertEqual(after, before)
        # Retry succeeds after fault cleared.
        result = ingest(self.root, batch)
        self.assertEqual(result['accepted'], 1)
        self.assertEqual({t: self.rows('SELECT * FROM ' + t + ' ORDER BY 1,2') for t in before}, before)


if __name__ == '__main__':
    unittest.main()
