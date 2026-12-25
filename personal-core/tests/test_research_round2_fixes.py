"""Formal regression tests for B2.1 round-2 review findings (P1–P4)."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import UUID, uuid4
import sqlite3
import unittest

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

FIX = Path(__file__).parent / 'fixtures' / 'research'
AX = atom.parse((FIX / 'arxiv.xml').read_bytes())[0]
CR = crossref.parse((FIX / 'crossref.json').read_bytes())[0]
RSS = rss.parse((FIX / 'mit.xml').read_bytes())[0]
NOW = datetime(2026, 12, 25, 4, tzinfo=timezone.utc)
SH = timezone(timedelta(hours=8))


def inv(root, version=5):
    with closing(connect(root, version=version)) as db:
        return inventory(db, version)


def raw_ok(edition='arxiv:2612.00001v1', key=('arxiv', '2612.00001'), title='A', abstract='Abstract.'):
    return {
        'source': 'arxiv', 'keys': [list(key)], 'edition': edition,
        'payload': {'title': title, 'authors': ['A'], 'source': 'arxiv',
                    'url': 'https://example.invalid/a', 'published': '2026-12-20T09:00:00Z',
                    'updated': '2026-12-24T10:00:00Z', 'type': 'preprint', 'review': 'unknown',
                    'abstract': abstract, 'rights': {'display': True},
                    'locations': [], 'language': None},
        'relations': [], 'level': 'abstract',
    }


def replace_candidate(c, **payload_patch):
    from research.types import Candidate, payload_json
    payload = payload_json(c)
    payload.update(payload_patch)
    return Candidate(source=c.source, keys=c.keys, edition=c.edition, payload=payload,
                     relations=c.relations, level=c.level)


class Round2FixFixture(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.root = self.base / 'v5'
        self.root.mkdir(mode=0o700)
        initialize(self.root)

    def rows(self, sql, *args):
        if len(args) == 1 and isinstance(args[0], tuple):
            args = args[0]
        with closing(connect(self.root)) as db:
            return db.execute(sql, args).fetchall()

    def add(self, source, items, day=0, failed=False, issues=(), at=None):
        t = at or (NOW + timedelta(days=day))
        page = dict(candidates=items, failed=failed, issues=issues, next_hint=None)
        window = {'from': '2026-12-20', 'to': t.astimezone(SH).date().isoformat()}
        batch = prepare_run(source, 'scope-1', [page], window, str(uuid4()), lambda: t)
        return ingest(self.root, batch)

    def build(self, day=0, at=None):
        return build_issue(self.root, at or (NOW + timedelta(days=day)), str(uuid4()))

    def card_vids(self, day=0):
        day_str = (NOW + timedelta(days=day)).astimezone(SH).date().isoformat()
        return self.rows('SELECT c.vid FROM rs_card c JOIN rs_issue i USING(iid) WHERE i.day=? ORDER BY c.pos', day_str)


class P1IdentityTest(Round2FixFixture):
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
        self.assertEqual(self.rows('SELECT wid,rev,saved,later,mode FROM rs_library'), [(wid, 1, 1, 1, 'deep')])

    def test_late_doi_keeps_key_and_relation_without_moving_private_rows(self):
        self.add('arxiv', [AX[0]])
        wid = self.rows('SELECT wid FROM rs_work')[0][0]
        with write(self.root) as db:
            db.execute("INSERT INTO rs_object VALUES('obj-1','topic','memory',1)")
            db.execute("INSERT INTO rs_link VALUES((SELECT vid FROM rs_version WHERE wid=?),'obj-1')", (wid,))
            db.execute("INSERT INTO rs_read VALUES((SELECT vid FROM rs_version WHERE wid=?),3,1,0,0,'[]','t')", (wid,))
            db.execute("INSERT INTO rs_library VALUES(?,1,0,1,NULL)", (wid,))
        before = {t: self.rows('SELECT * FROM ' + t + ' ORDER BY 1,2') for t in ('rs_work', 'rs_library', 'rs_read', 'rs_link')}
        self.add('crossref', [CR[0]], 1)
        after = {t: self.rows('SELECT * FROM ' + t + ' ORDER BY 1,2') for t in ('rs_work', 'rs_library', 'rs_read', 'rs_link')}
        self.assertEqual(after['rs_library'], before['rs_library'])
        self.assertEqual(after['rs_read'], before['rs_read'])
        self.assertEqual(after['rs_link'], before['rs_link'])
        self.assertEqual(after['rs_work'], before['rs_work'])
        # The DOI key belongs to the existing work; no second work is created.
        self.assertEqual(self.rows("SELECT wid FROM rs_key WHERE ns='doi' AND value='10.5555/example.123'"), [(wid,)])

    def test_both_sides_already_established_keep_both(self):
        # Establish the two sides independently: first an arXiv entry without the
        # later DOI link, then the Crossref work. When the linked arXiv revision
        # arrives both sides already have their own work; identities stay put and
        # a candidate relation asks for human review.
        from research.types import Candidate
        ax0 = AX[0]
        payload = dict(ax0.payload)
        payload.pop('metadata', None)
        standalone = Candidate(source=ax0.source, keys=ax0.keys, edition='arxiv:2612.00001v1',
                               payload=payload, relations=(), level=ax0.level)
        self.add('arxiv', [standalone])
        self.add('crossref', [CR[0]], 1)
        self.assertEqual(self.rows('SELECT count(*) FROM rs_work'), [(2,)])
        before_keys = sorted(self.rows('SELECT ns,value,wid FROM rs_key'))
        self.add('arxiv', [AX[0]], 2)
        works = self.rows('SELECT wid FROM rs_work')
        self.assertEqual(len(works), 2)
        self.assertEqual(sorted(self.rows('SELECT ns,value,wid FROM rs_key')), before_keys)
        self.assertEqual(self.rows("SELECT count(*) FROM rs_relation WHERE kind='candidate'"), [(1,)])
        self.assertEqual(self.rows('PRAGMA foreign_key_check'), [])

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

    def test_late_doi_reverse_arrival_order(self):
        self.add('crossref', [CR[0]])
        publish(self.root, self.build())
        before = self.rows('SELECT * FROM rs_card')
        self.assertEqual(self.add('arxiv', [AX[0]], 1)['accepted'], 1)
        self.assertEqual(self.rows('SELECT * FROM rs_card'), before)
        self.assertEqual(self.rows('PRAGMA foreign_key_check'), [])
        self.assertEqual(self.rows('SELECT COUNT(*) FROM rs_work'), [(1,)])

    def test_both_established_with_private_rows_keep_all(self):
        from research.types import Candidate
        ax0 = AX[0]
        payload = dict(ax0.payload)
        payload.pop('metadata', None)
        standalone = Candidate(source=ax0.source, keys=ax0.keys, edition='arxiv:2612.00001v1',
                               payload=payload, relations=(), level=ax0.level)
        self.add('arxiv', [standalone])
        self.add('crossref', [CR[0]], 1)
        rows = self.rows('SELECT wid FROM rs_work ORDER BY wid')
        self.assertEqual(len(rows), 2)
        arxiv_wid = self.rows("SELECT wid FROM rs_key WHERE ns='arxiv' AND value='2612.00001'")[0][0]
        doi_wid = self.rows("SELECT wid FROM rs_key WHERE ns='doi' AND value='10.5555/example.123'")[0][0]
        self.assertNotEqual(arxiv_wid, doi_wid)
        with write(self.root) as db:
            db.execute("INSERT INTO rs_library VALUES(?,1,1,1,'deep')", (arxiv_wid,))
            db.execute("INSERT INTO rs_library VALUES(?,1,0,1,'light')", (doi_wid,))
            db.execute("INSERT INTO rs_object VALUES('obj-1','topic','memory',1)")
            db.execute("INSERT INTO rs_link VALUES((SELECT vid FROM rs_version WHERE wid=?),'obj-1')", (arxiv_wid,))
            db.execute("INSERT INTO rs_receipt(operation_id,digest,target,rev,result_json,created) VALUES('op-1','d',?,1,'{}','t')", (f'work:{arxiv_wid}',))
        before = {t: self.rows('SELECT * FROM ' + t + ' ORDER BY 1,2') for t in
                  ('rs_library', 'rs_link', 'rs_receipt', 'rs_work', 'rs_key')}
        self.add('arxiv', [AX[0]], 2)
        after = {t: self.rows('SELECT * FROM ' + t + ' ORDER BY 1,2') for t in before}
        for table in before:
            self.assertEqual(after[table], before[table], table)
        self.assertEqual(self.rows("SELECT COUNT(*) FROM rs_relation WHERE kind='candidate'"), [(1,)])
        self.assertEqual(self.rows('PRAGMA foreign_key_check'), [])

    def test_identity_conflict_isolated_without_dropping_neighbours(self):
        self.add('arxiv', [AX[0]])
        from research.types import Candidate
        conflicting = Candidate(source='arxiv', keys=(('arxiv', '2612.00002'), ('doi', '10.5555/example.123')),
                                edition='arxiv:2612.00002v1',
                                payload={'title': 'Conflict', 'authors': [], 'source': 'arxiv',
                                         'url': 'https://example.invalid/c', 'published': '2026-12-20T09:00:00Z',
                                         'updated': '2026-12-24T10:00:00Z', 'type': 'preprint',
                                         'review': 'unknown', 'abstract': 'Conflict.', 'rights': {'display': True},
                                         'locations': [], 'language': None, 'metadata': {}},
                                relations=(), level='abstract')
        result = self.add('arxiv', [AX[1], conflicting, AX[2]], 1)
        self.assertEqual(result['accepted'], 2)
        self.assertEqual(result['rejected'], 1)
        self.assertEqual(self.rows('SELECT COUNT(*) FROM rs_work'), [(3,)])
        self.assertEqual(self.rows('SELECT COUNT(*) FROM rs_key WHERE ns=\'arxiv\' AND value=\'2612.00002\''), [(1,)])

    def test_v9_v10_numeric_and_formal_edition_selection(self):
        from research.types import Candidate
        def edition_candidate(edition, title):
            payload = {'title': title, 'authors': [], 'source': 'arxiv',
                       'url': f'https://arxiv.org/abs/{edition}', 'published': '2026-12-20T09:00:00Z',
                       'updated': '2026-12-24T10:00:00Z', 'type': 'preprint',
                       'review': 'unknown', 'abstract': 'Abstract.', 'rights': {'display': True},
                       'locations': [], 'language': None, 'metadata': {}}
            return Candidate(source='arxiv', keys=(('arxiv', '2612.55555'),), edition=edition,
                             payload=payload, relations=(), level='abstract')
        # Both editions in one batch: numeric v10 wins over v9, not string ordering.
        self.add('arxiv', [edition_candidate('arxiv:2612.55555v9', 'v9'),
                           edition_candidate('arxiv:2612.55555v10', 'v10')])
        issue = self.build(0)
        self.assertEqual([c['title'] for c in issue['cards']], ['v10'])
        # A citation-only published version never displaces an abstract preprint
        # of the same work in the brief.
        self.add('arxiv', [AX[0]], 1)
        self.assertTrue(self.build(1)['cards'])
        self.add('crossref', [CR[0]], 2)
        # The citation-only formal record attaches to the same work but cannot
        # produce a new brief card or displace the abstract-level evidence.
        self.assertEqual(self.build(2)['cards'], [])
        self.assertEqual(self.rows("SELECT COUNT(*) FROM rs_work WHERE kind='paper'"), [(2,)])

    def test_two_pairs_same_batch_remain_independent(self):
        from research.types import Candidate
        def ax(arxiv_id, doi, title):
            payload = {'title': title, 'authors': [], 'source': 'arxiv',
                       'url': f'https://arxiv.org/abs/{arxiv_id}', 'published': '2026-12-20T09:00:00Z',
                       'updated': '2026-12-24T10:00:00Z', 'type': 'preprint',
                       'review': 'unknown', 'abstract': 'Abstract.', 'rights': {'display': True},
                       'locations': [], 'language': None, 'metadata': {'doi': doi}}
            return Candidate(source='arxiv', keys=(('arxiv', arxiv_id),), edition=f'arxiv:{arxiv_id}v1',
                             payload=payload, relations=(('preprintOf', ('doi', doi)),), level='abstract')
        def cr(doi, title):
            payload = {'title': title, 'authors': [], 'source': 'crossref',
                       'url': f'https://doi.org/{doi}', 'published': '2026-12-20',
                       'updated': '2026-12-24', 'type': 'journal', 'review': 'unknown',
                       'abstract': None, 'rights': {'display': True}, 'locations': [],
                       'language': None, 'metadata': {'crossref_type': 'journal-article', 'notifications': []}}
            return Candidate(source='crossref', keys=(('doi', doi),), edition=f'doi:{doi}',
                             payload=payload, relations=(), level='citation')
        result = self.add('arxiv', [ax('2612.70001', '10.5555/pair.a', 'Pair A'),
                                    ax('2612.70002', '10.5555/pair.b', 'Pair B')])
        self.assertEqual(result['accepted'], 2)
        self.assertEqual(self.rows('SELECT COUNT(*) FROM rs_work'), [(2,)])
        self.add('crossref', [cr('10.5555/pair.a', 'Pair A'), cr('10.5555/pair.b', 'Pair B')], 1)
        self.assertEqual(self.rows('SELECT COUNT(*) FROM rs_work'), [(2,)])
        pairs = self.rows("SELECT ns,value,wid FROM rs_key WHERE value IN (?,?,?,?) ORDER BY ns,value",
                          ('2612.70001', '2612.70002', '10.5555/pair.a', '10.5555/pair.b'))
        self.assertEqual(len(pairs), 4)
        by_value = {value: wid for _ns, value, wid in pairs}
        self.assertEqual(by_value['2612.70001'], by_value['10.5555/pair.a'])
        self.assertEqual(by_value['2612.70002'], by_value['10.5555/pair.b'])
        self.assertNotEqual(by_value['2612.70001'], by_value['2612.70002'])

    def test_repeat_notice_and_reports_link_stay_idempotent(self):
        self.add('crossref', [CR[0]])
        self.add('arxiv', [AX[0]], 1)
        self.add('mit-news', [RSS[1]], 2)
        self.assertEqual(self.rows("SELECT COUNT(*) FROM rs_relation WHERE kind='reports'"), [(1,)])
        data = (FIX / 'crossref.json').read_bytes().replace(b'"correction"', b'"retraction"')
        notice = crossref.parse(data)[0][1]
        self.add('crossref', [notice], 3)
        self.add('crossref', [notice], 4)
        self.assertEqual(self.rows("SELECT COUNT(*) FROM rs_relation WHERE kind='corrects'"), [(1,)])
        self.assertEqual(self.rows("SELECT COUNT(*) FROM rs_relation WHERE kind='reports'"), [(1,)])

    def test_public_business_ids_are_uuids(self):
        self.add('arxiv', [AX[1]])
        card, = self.build()['cards']
        for field in ('wid', 'vid'):
            self.assertEqual(str(UUID(card[field])), card[field])
        for (wid,) in self.rows('SELECT wid FROM rs_work'):
            self.assertEqual(str(UUID(wid)), wid)


class P2BatchTest(Round2FixFixture):
    def test_all_bad_is_failed(self):
        bad, issues, _ = atom.parse(b'<feed xmlns="http://www.w3.org/2005/Atom"><error>bad</error></feed>')
        self.assertEqual(self.add('arxiv', bad, issues=issues)['status'], 'failed')

    def test_envelope_and_invalid_rows_status(self):
        def run(pages):
            return prepare_run('arxiv', 'scope-1', pages,
                               {'from': '2026-12-20', 'to': '2026-12-25'}, str(uuid4()), lambda: NOW)
        self.assertEqual(run([{'candidates': [], 'issues': [(0, 'bad_envelope')], 'next_hint': None, 'failed': True}])['status'], 'failed')
        self.assertEqual(run([{'candidates': [raw_ok()], 'issues': [], 'next_hint': None, 'failed': False},
                              {'candidates': [], 'issues': [(0, 'bad_envelope')], 'next_hint': None, 'failed': True}])['status'], 'partial')
        bad_row = raw_ok()
        bad_row['edition'] = 'not-an-edition'
        self.assertEqual(run([{'candidates': [bad_row], 'issues': [], 'next_hint': None, 'failed': False}])['status'], 'failed')
        self.assertEqual(run([{'candidates': [], 'issues': [], 'next_hint': None, 'failed': False}])['status'], 'ok')
        self.assertEqual(run([])['status'], 'failed')
        # Truncated page hint without completion is not an ok run.
        self.assertEqual(run([{'candidates': [raw_ok()], 'issues': [], 'next_hint': 'more', 'failed': False}])['status'], 'partial')


class P2BriefDayTest(Round2FixFixture):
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

    def test_three_consecutive_days(self):
        self.add('arxiv', [AX[1]])
        first = self.build(0)
        publish(self.root, first)
        self.assertEqual(len(first['cards']), 1)
        first_vid = self.card_vids(0)
        self.add('arxiv', [AX[1]], 1)
        second = self.build(1)
        self.assertEqual(second['manifest']['status'], 'ok')
        self.assertEqual(second['cards'], [])
        publish(self.root, second)
        changed = replace_candidate(AX[1], abstract='Revised abstract text.')
        self.add('arxiv', [changed], 2)
        third = self.build(2)
        self.assertEqual(third['manifest']['status'], 'ok')
        self.assertEqual(len(third['cards']), 1)
        self.assertNotEqual(third['cards'][0]['vid'], first_vid[0][0])
        publish(self.root, third)
        self.assertEqual(self.card_vids(0), first_vid)
        self.assertEqual(len(self.rows('SELECT * FROM rs_card')), 2)

    def test_shanghai_midnight_boundary_and_late_old_batch(self):
        late = datetime(2026, 12, 25, 23, 59, tzinfo=SH)
        next_day = datetime(2026, 12, 26, 0, 1, tzinfo=SH)
        self.add('arxiv', [AX[1]], at=late)
        first = self.build(at=late)
        self.assertEqual(first['day'], '2026-12-25')
        publish(self.root, first)
        self.add('arxiv', [], at=next_day)
        second = self.build(at=next_day)
        self.assertEqual(second['day'], '2026-12-26')
        self.assertEqual(second['manifest']['status'], 'ok')
        publish(self.root, second)
        with self.assertRaisesRegex(ValueError, 'stale_watermark'):
            self.add('arxiv', [AX[0]], at=late)
        again = self.build(at=next_day)
        self.assertEqual(again['cards'], [])
        self.assertEqual(self.rows('SELECT count(*) FROM rs_issue'), [(2,)])

    def test_day_uses_only_its_run_set_and_excludes_published_versions(self):
        self.add('arxiv', [AX[1]])
        publish(self.root, self.build(0))
        self.add('arxiv', [AX[0]], 1)
        issue2 = self.build(1)
        self.assertEqual([c['title'] for c in issue2['cards']], [AX[0].payload['title']])
        latest_rid = self.rows('SELECT rid FROM rs_run ORDER BY ended DESC LIMIT 1')[0][0]
        self.assertEqual(issue2['manifest']['runIds'], [latest_rid])

    def test_partial_success_day_has_source_scope_and_recovers_next_day(self):
        self.add('arxiv', [AX[1]])
        publish(self.root, self.build(0))
        self.add('arxiv', [AX[0]], 1, failed=False)
        self.add('crossref', [], 1, failed=True)
        partial = self.build(1)
        self.assertEqual(partial['manifest']['status'], 'partial')
        self.assertEqual(len(partial['manifest']['runIds']), 2)
        self.assertEqual(len(partial['cards']), 1)
        publish(self.root, partial)
        # The next day's ok run does not inherit yesterday's failed source.
        self.add('arxiv', [], 2, failed=False)
        next_day = self.build(2)
        self.assertEqual(next_day['manifest']['status'], 'ok')
        self.assertEqual(len(next_day['manifest']['runIds']), 1)
        self.assertEqual(next_day['cards'], [])

    def test_same_iid_idempotent_retry_and_partial_source_coverage(self):
        self.add('arxiv', [AX[1]])
        first = self.build(0)
        publish(self.root, first)
        retry = self.build(0)
        retry['iid'] = first['iid']
        # Building again on the same day yields zero new cards because the vid is
        # already published; replaying the same iid requires an identical manifest.
        self.assertEqual(retry['cards'], [])
        with self.assertRaises(ValueError):
            publish(self.root, retry)
        self.add('arxiv', [AX[0]], 1)
        second = self.build(1)
        self.assertEqual(second['manifest']['runIds'], [self.rows(
            'SELECT rid FROM rs_run ORDER BY ended DESC LIMIT 1')[0][0]])
        self.assertEqual(len(second['cards']), 1)

    def test_partial_failure_day_has_source_scope_and_does_not_repeat_failure_next_day(self):
        self.add('arxiv', [AX[1]], 0)
        publish(self.root, self.build(0))
        self.add('arxiv', [], 1, failed=True)
        partial = self.build(1)
        self.assertEqual(partial['manifest']['status'], 'failed')
        with self.assertRaises(ValueError):
            publish(self.root, partial)
        changed = replace_candidate(AX[1], abstract='Recovered abstract.')
        self.add('arxiv', [changed], 2, failed=False)
        recovered = self.build(2)
        self.assertEqual([c['title'] for c in recovered['cards']], [changed.payload['title']])
        self.assertEqual(recovered['manifest']['status'], 'ok')


class P3PublicationTest(Round2FixFixture):
    def test_guide_and_position_bound_to_publication(self):
        self.add('arxiv', AX[:2])
        for change in ('pos', 'guide'):
            with self.subTest(change=change):
                issue = self.build()
                a, b = issue['cards']
                if change == 'pos':
                    a['pos'], b['pos'] = b['pos'], a['pos']
                else:
                    a['guide'] = {'origin': 'rule', 'blocks': [{'kind': 'fact', 'text': 'Unsupported', 'refs': []}],
                                  'matches': [], 'modeReason': 'explore'}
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

    def test_bridge_basis_positive_and_negative(self):
        from research.evidence import classify
        rec = {'wid': 'w', 'vid': 'v', 'level': 'abstract', 'status': 'active', 'type': 'preprint',
               'title': 'Method paper', 'abstract': 'A method.', 'rights': {'display': True},
               'trusted_source': True, 'method': True, 'relevance': 0, 'updated': 1}
        self.assertTrue(classify(rec, [], ['method:attention'])['bridge'])
        self.assertFalse(classify(rec, [], [])['bridge'])
        self.assertEqual(classify(rec, ['i1'], ['method:attention'])['reasons'], ['direct', 'bridge'])
        self.assertFalse(classify(dict(rec, method=False), [], ['method:attention'])['bridge'])

    def test_selection_records_bridge_from_controlled_basis(self):
        from research.types import Candidate
        c = Candidate(source='arxiv', keys=(('arxiv', '2612.90001'),), edition='arxiv:2612.90001v1',
                      payload={'title': 'Method Paper', 'authors': [], 'source': 'arxiv',
                               'url': 'https://example.invalid/m', 'published': '2026-12-20T09:00:00Z',
                               'updated': '2026-12-24T10:00:00Z', 'type': 'preprint', 'review': 'unknown',
                               'abstract': 'Synthetic method.', 'rights': {'display': True},
                               'locations': [], 'language': None,
                               'metadata': {'method': True, 'bridgeBasis': ['method:attention']}},
                      relations=(), level='abstract')
        self.add('arxiv', [c])
        with write(self.root) as db:
            db.execute("INSERT INTO rs_pref(rev,config_json,created) VALUES(1,?,'t')",
                       ('{"interests":[],"mix":[0,100,0],"limit":10}',))
        issue = self.build()
        self.assertEqual(len(issue['cards']), 1)
        self.assertEqual(issue['cards'][0]['reason'], 'bridge')
        self.assertEqual(issue['cards'][0]['mode'], 'light')

    def test_projection_boundary_hides_internal_metadata(self):
        from research.repository import current_version
        self.add('arxiv', [AX[0]])
        wid = self.rows("SELECT wid FROM rs_key WHERE ns='arxiv' AND value='2612.00001'")[0][0]
        stored = self.rows('SELECT payload_json FROM rs_version WHERE wid=?', (wid,))[0][0]
        self.assertNotIn('metadata', stored)
        version = current_version(self.root, wid)
        self.assertNotIn('metadata', version['payload'])
        self.assertNotIn('_internal', version['payload'])
        self.add('crossref', [CR[0]], 1)
        self.assertEqual(self.rows('SELECT count(*) FROM rs_work'), [(1,)])

    def test_build_after_preference_change_and_guide_mutation(self):
        self.add('arxiv', [AX[1]])
        issue = self.build()
        # Preference changes after build invalidate the frozen snapshot.
        with write(self.root) as db:
            db.execute("INSERT INTO rs_pref(rev,config_json,created) VALUES(1,?,'t')",
                       ('{"interests":[],"mix":[0,0,100],"limit":5}',))
        with self.assertRaises(ValueError):
            publish(self.root, issue)
        issue2 = self.build()
        publish(self.root, issue2)
        before = self.rows('SELECT * FROM rs_card')
        # Same iid with a changed guide must conflict on replay.
        changed = dict(issue2)
        changed['cards'] = [dict(c, guide={'matches': [], 'modeReason': 'explore',
                                           'blocks': [{'kind': 'explanation', 'text': 'Mutated', 'refs': []}],
                                           'origin': 'rule'}) for c in issue2['cards']]
        with self.assertRaises(ValueError):
            publish(self.root, changed)
        self.assertEqual(self.rows('SELECT * FROM rs_card'), before)

    def test_fact_block_without_refs_cannot_publish(self):
        self.add('arxiv', [AX[1]])
        issue = self.build()
        issue['cards'] = [dict(c, guide={'matches': [], 'modeReason': 'explore',
                                         'blocks': [{'kind': 'fact', 'text': 'Unsupported', 'refs': []}],
                                         'origin': 'rule'}) for c in issue['cards']]
        before = inv(self.root)
        with self.assertRaises(ValueError):
            publish(self.root, issue)
        self.assertEqual(inv(self.root), before)

    def test_retracted_late_notice_keeps_published_snapshot_immutable(self):
        self.add('arxiv', [AX[0]])
        issue = self.build()
        publish(self.root, issue)
        before = self.rows('SELECT * FROM rs_card')
        data = (FIX / 'crossref.json').read_bytes().replace(b'"correction"', b'"retraction"')
        notice = crossref.parse(data)[0][1]
        self.add('crossref', [notice], 1)
        self.assertEqual(self.rows('SELECT * FROM rs_card'), before)
        self.assertTrue(any(w['withdrawn'] for w in issue_warnings(self.root, issue['iid'])))


class P4MigrationTest(Round2FixFixture):
    def test_real_d08_chain(self):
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
        with TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            original = (src / DB).read_bytes()
            old = inv(src, 4)
            self.assertEqual((len(old), old['feed_receipt'][0]), (15, 3))
            target = base / 'migrated'
            upgrade_research(src, base / 'backup4', target)
            self.assertEqual((src / DB).read_bytes(), original)
            self.assertEqual(old, inv(base / 'backup4', 4))
            upgraded = inv(target)
            self.assertEqual(old, {k: upgraded[k] for k in old})
            with closing(connect(base / 'backup4', version=4)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (4,))
            # Continue with research writes/publish, full backup/restore, and replay
            # of job and schedule receipts on the restored v5 copy.
            self.root = target
            self.add('arxiv', [AX[1]])
            publish(self.root, self.build())
            before = inv(self.root)
            self.assertEqual(len(before), 30)
            self.assertEqual(before['rs_card'][0], 1)
            backup(self.root, base / 'backup5')
            case.root = base / 'restored5'
            restore(base / 'backup5', case.root)
            self.assertEqual(before, inv(base / 'backup5'))
            self.assertEqual(before, inv(case.root))
            for n, (action, value) in enumerate(
                    [('save', True), ('position', '新职位'), ('intent', 'intend_apply')], 1):
                case.op(1, n, action, value, source=2, operation_id=f'accept-test-{n:04d}')
            for cmd in (CREATE, CANCEL):
                self.assertEqual(apply(case.root, cmd, d08.NOW)['state'], 'duplicate')
            # Job/schedule command replays do not change the frozen 30-table state.
            self.assertEqual(inv(case.root), before)
            result = case.op(1, 4, 'save', False, source=2, operation_id='accept-test-0004')
            self.assertEqual(result['appliedRevision'], 5)
            self.assertNotEqual(inv(case.root), before)

    def test_reject_nested_target(self):
        with TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            source = base / 'v4'
            make_v4(source)
            with self.assertRaises((ValueError, StoreError, FileExistsError)):
                upgrade_research(source, base / 'bak', source / 'child')
            self.assertFalse((base / 'bak').exists())

    def test_reject_nonprivate_target_parent(self):
        with TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            source = base / 'v4'
            make_v4(source)
            parent = base / 'shared'
            parent.mkdir()
            parent.chmod(0o755)
            with self.assertRaises((ValueError, StoreError, FileExistsError)):
                upgrade_research(source, base / 'bak', parent / 'v5')
            self.assertFalse((base / 'bak').exists())

    def test_preflight_rejections_leave_no_side_effects(self):
        with TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            source = base / 'v4'
            make_v4(source)
            # Target parent missing: no backup directory created.
            with self.assertRaises((ValueError, StoreError, FileExistsError)):
                upgrade_research(source, base / 'bak', base / 'missing' / 'v5')
            self.assertFalse((base / 'bak').exists())
            # Backup overlapping source: rejected before any change.
            with self.assertRaises((ValueError, StoreError, FileExistsError)):
                upgrade_research(source, source / 'bak', base / 'v5')
            self.assertFalse((base / 'v5').exists())
            # Existing non-empty backup rejected.
            nonempty = base / 'nonempty'
            nonempty.mkdir(mode=0o700)
            (nonempty / 'x').write_text('x')
            with self.assertRaises((ValueError, StoreError, FileExistsError)):
                upgrade_research(source, nonempty, base / 'v5')
            self.assertTrue((nonempty / 'x').exists())
            self.assertFalse((base / 'v5').exists())


if __name__ == '__main__':
    unittest.main()
