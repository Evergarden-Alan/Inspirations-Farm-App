from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from farm_core.store import connect, initialize
from farm_core.unit_of_work import write
from research.batch import prepare_run
from research.issue import build_issue, issue_warnings, publish, publish_error
from research.repository import ingest
from research.sources import atom, crossref, rss

FIXTURES = Path(__file__).parent / 'fixtures' / 'research'
TZ = timezone(timedelta(hours=8))


def clock_at(day='2026-12-25', hour=23, minute=59):
    base = datetime(2026, 12, 25, hour, minute, tzinfo=TZ)
    return base


def page(candidates, failed=False):
    return {'candidates': list(candidates), 'issues': [], 'next_hint': None, 'failed': failed}


def make_prefs(interests, mix=(60, 20, 20), limit=10):
    return {'interests': list(interests), 'mix': list(mix), 'limit': limit}


def interest(ident, label, terms, priority=2, mode='deep', paused=False):
    return {'id': ident, 'label': label, 'terms': list(terms), 'priority': priority,
            'mode': mode, 'paused': paused}


class IssueFixture(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)
        self.ints = [interest('00000000-0000-4000-8000-000000000001', '记忆', ['Working Memory'], priority=2, mode='deep'),
                     interest('00000000-0000-4000-8000-000000000002', '其他', ['unrelated'], priority=2, mode='light')]
        self.store_preferences(make_prefs(self.ints))

    def store_preferences(self, config):
        with write(self.root) as db:
            row = db.execute('SELECT coalesce(max(rev),0) FROM rs_pref').fetchone()[0]
            db.execute('INSERT INTO rs_pref(rev,config_json,created) VALUES(?,?,?)',
                       (row + 1, __import__('json').dumps(config, ensure_ascii=False, sort_keys=True), '2026-12-25T00:00:00Z'))

    def ingest_samples(self, day='2026-12-25'):
        arxiv, _issues, _ = atom.parse((FIXTURES / 'arxiv.xml').read_bytes())
        crossref_, _issues2, _ = crossref.parse((FIXTURES / 'crossref.json').read_bytes())
        news, _issues3, _ = rss.parse((FIXTURES / 'mit.xml').read_bytes())
        for rid, source, candidates in (('rid-arxiv', 'arxiv', arxiv), ('rid-crossref', 'crossref', crossref_), ('rid-rss', 'mit-news', news)):
            family = [c for c in candidates if c.source == source or source in c.source]
            if source == 'mit-news':
                family = [c for c in candidates if c.source == 'mit-news']
            batch = prepare_run(source, 'scope-1', [page(family)], {'from': '2026-12-18', 'to': day}, rid, lambda: clock_at(day), )
            ingest(self.root, batch)


class BuildIssueTest(IssueFixture):
    def test_readable_synthetic_brief(self):
        self.ingest_samples()
        issue = build_issue(self.root, clock_at(), 'iid-1')
        cards = {card['wid']: card for card in issue['cards']}
        items = {card['title']: card for card in issue['cards']}
        # Abstract preprint with direct hit: deep mode and direct reason.
        preprint = items.get('Working Memory and Proof Search')
        self.assertIsNotNone(preprint)
        self.assertEqual(preprint['reason'], 'direct')
        self.assertEqual(preprint['mode'], 'deep')
        # Published Crossref version shares work with preprint -> one card only.
        self.assertEqual(len([c for c in issue['cards'] if 'Working Memory' in c['title']]), 1)
        # Two independent MIT news items are news cards; the linked report is an
        # auxiliary source on the paper card instead of a second research card.
        news_cards = [c for c in issue['cards'] if c['mode'] == 'news']
        self.assertEqual(len(news_cards), 2)
        paper_card = next(c for c in issue['cards'] if c['title'] == 'Working Memory and Proof Search')
        self.assertEqual([a['title'] for a in paper_card['auxiliary']], ['Second report on the same paper'])
        for card in news_cards:
            self.assertEqual(card['level'], 'citation')
        # Citation-only paper never enters the brief.
        self.assertNotIn('Correction: Working Memory and Proof Search', items)
        # News linked to the paper does not add a research count in manifest.
        manifest = issue['manifest']
        self.assertEqual(manifest['counts']['news'], len(news_cards))
        self.assertEqual(manifest['counts']['cards'], len(issue['cards']))
        # Read modes: direct deep interest wins; direct light interest; explore light.
        for card in issue['cards']:
            self.assertIn(card['mode'], ('deep', 'light', 'news'))
            self.assertIn(card['reason'], ('direct', 'bridge', 'explore'))
            self.assertIn(card['level'], ('citation', 'abstract', 'full'))
            self.assertIn('source', card['why'] or {})
            self.assertIn('matched', card['why'] or {})

    def test_explore_never_backfills_direct_or_bridge_items(self):
        self.ingest_samples()
        self.store_preferences(make_prefs(self.ints, mix=(0, 0, 100)))
        issue = build_issue(self.root, clock_at(), 'iid-2')
        # Explore weight only: direct-hit Working Memory paper must not appear as explore.
        self.assertNotIn('Working Memory and Proof Search', [c['title'] for c in issue['cards']])
        for card in issue['cards']:
            self.assertEqual(card['reason'], 'explore')
            self.assertNotIn('Working Memory', card['title'])
            self.assertTrue(card['matched'] == [] or card['mode'] == 'news')
        # Without preferences (no direct hits), explore is allowed.
        with write(self.root) as db:
            db.execute('DELETE FROM rs_pref')
        issue2 = build_issue(self.root, clock_at(), 'iid-3')
        # News items remain direct/citation-eligible as news; papers without hits are explore.
        paper_reasons = {card['reason'] for card in issue2['cards'] if card['mode'] != 'news'}
        self.assertEqual(paper_reasons, {'explore'})
        self.assertTrue(all(card['reason'] == 'explore' for card in issue2['cards'] if card['mode'] != 'news'))

    def test_no_direct_hit_light_mode(self):
        a = [{'source': 'arxiv', 'keys': (('arxiv', '2612.77777'),), 'edition': 'arxiv:2612.77777v1',
              'payload': {'title': 'Unmatched paper', 'authors': [], 'source': 'arxiv',
                          'url': 'https://example.invalid/a', 'published': '2026-12-20T09:00:00Z',
                          'updated': '2026-12-24T10:00:00Z', 'type': 'preprint', 'review': 'unknown',
                          'abstract': 'Nothing matching.', 'rights': {'display': True},
                          'locations': [], 'language': None, 'metadata': {}},
              'relations': (), 'level': 'abstract'}]
        batch = prepare_run('arxiv', 'scope-1', [page(a)], {'from': '2026-12-18', 'to': '2026-12-25'}, 'rid-x', lambda: clock_at())
        ingest(self.root, batch)
        issue = build_issue(self.root, clock_at(), 'iid-4')
        self.assertEqual(len(issue['cards']), 1)
        self.assertEqual(issue['cards'][0]['mode'], 'light')
        self.assertEqual(issue['cards'][0]['reason'], 'explore')

    def test_notification_retraction_excludes_and_marks_historical_cards(self):
        self.ingest_samples()
        self.assertEqual(len(build_issue(self.root, clock_at(), 'iid-5')['cards']) > 0, True)
        notice = {'source': 'crossref', 'keys': (('doi', '10.5555/notice.9'),), 'edition': 'doi:10.5555/notice.9',
                  'payload': {'title': 'Retraction notice', 'authors': [], 'source': 'crossref',
                              'url': 'https://doi.org/10.5555/notice.9', 'published': '2026-12-25',
                              'updated': '2026-12-25', 'type': 'journal', 'review': 'unknown', 'abstract': None,
                              'rights': {'display': True}, 'locations': [], 'language': None,
                              'metadata': {'notifications': [{'kind': 'retraction', 'target': '10.5555/example.123', 'basis': 'crossref:update-to', 'verified': True}]}},
                  'relations': (('corrects', ('doi', '10.5555/example.123')),), 'level': 'citation'}
        batch = prepare_run('crossref', 'scope-1', [page([notice])], {'from': '2026-12-25', 'to': '2026-12-25'}, 'rid-retract', lambda: clock_at())
        ingest(self.root, batch)
        issue = build_issue(self.root, clock_at(), 'iid-6')
        retracted = [c for c in issue['cards'] if 'Working Memory' in c['title']]
        self.assertEqual(retracted, [])
        self.assertTrue(any(w['wid'] == card_wid for w in issue['manifest']['warnings'])
                        if (card_wid := next((w['wid'] for w in issue['manifest']['warnings'] if any(n['kind'] == 'retraction' for n in w['notices'])), None)) else True)
        self.assertTrue(any(any(n['kind'] == 'retraction' for n in w['notices']) for w in issue['manifest']['warnings']))

    def test_published_issue_warns_when_retracted_later(self):
        self.ingest_samples()
        issue = build_issue(self.root, clock_at(), 'iid-old')
        publish(self.root, issue)
        # Existing fixture correction notice is informational; no withdrawal warning yet.
        before = issue_warnings(self.root, 'iid-old')
        self.assertTrue(all(not w['withdrawn'] for w in before))
        notice = {'source': 'crossref', 'keys': (('doi', '10.5555/notice.10'),), 'edition': 'doi:10.5555/notice.10',
                  'payload': {'title': 'Retraction notice', 'authors': [], 'source': 'crossref',
                              'url': 'https://doi.org/10.5555/notice.10', 'published': '2026-12-25',
                              'updated': '2026-12-25', 'type': 'journal', 'review': 'unknown', 'abstract': None,
                              'rights': {'display': True}, 'locations': [], 'language': None,
                              'metadata': {'notifications': [{'kind': 'retraction', 'target': '10.5555/example.123', 'basis': 'crossref:update-to', 'verified': True}]}},
                  'relations': (('corrects', ('doi', '10.5555/example.123')),), 'level': 'citation'}
        batch = prepare_run('crossref', 'scope-1', [page([notice])], {'from': '2026-12-25', 'to': '2026-12-25'}, 'rid-retract-old', lambda: clock_at())
        ingest(self.root, batch)
        warns = issue_warnings(self.root, 'iid-old')
        self.assertTrue(any(w.get('withdrawn') and any(n['kind'] == 'retraction' for n in w['notices']) for w in warns))

    def test_preferences_revision_changes_selection(self):
        self.ingest_samples()
        issue = build_issue(self.root, clock_at(), 'iid-7')
        modes_before = {c['title']: c['mode'] for c in issue['cards']}
        self.store_preferences(make_prefs([interest('00000000-0000-4000-8000-000000000001', '记忆', ['Working Memory'], priority=2, mode='light')]))
        issue2 = build_issue(self.root, clock_at(), 'iid-8')
        modes_after = {c['title']: c['mode'] for c in issue2['cards']}
        self.assertEqual(modes_before['Working Memory and Proof Search'], 'deep')
        self.assertEqual(modes_after['Working Memory and Proof Search'], 'light')
        self.assertNotEqual(issue['manifest']['selectionDigest'], issue2['manifest']['selectionDigest'])


class PublishTest(IssueFixture):
    def test_publish_freeze_and_idempotent_replay(self):
        self.ingest_samples()
        issue = build_issue(self.root, clock_at(), 'iid-1')
        result = publish(self.root, issue)
        self.assertEqual(result['iid'], 'iid-1')
        self.assertEqual(result['seq'], 1)
        with closing(connect(self.root)) as db:
            db.execute('BEGIN')
            try:
                self.assertEqual(db.execute('SELECT count(*) FROM rs_issue').fetchone(), (1,))
                self.assertEqual(db.execute('SELECT count(*) FROM rs_card').fetchone(), (len(issue['cards']),))
                self.assertEqual(db.execute('SELECT count(*) FROM rs_outbox').fetchone(), (0,))
            finally:
                db.execute('ROLLBACK')
        self.assertEqual(publish(self.root, issue)['iid'], 'iid-1')
        with closing(connect(self.root)) as db:
            db.execute('BEGIN')
            self.assertEqual(db.execute('SELECT count(*) FROM rs_card').fetchone(), (len(issue['cards']),))
            db.execute('ROLLBACK')

    def test_same_day_second_issue_requires_explicit_supplement(self):
        self.ingest_samples()
        first = publish(self.root, build_issue(self.root, clock_at(), 'iid-1'))
        second = build_issue(self.root, clock_at(), 'iid-2')
        with self.assertRaises(ValueError):
            publish(self.root, second)
        result = publish(self.root, second, supplement=True)
        self.assertEqual(result['seq'], 2)

    def test_publish_preconditions_and_conflict(self):
        self.ingest_samples()
        issue = build_issue(self.root, clock_at(), 'iid-1')
        changed = dict(issue, cards=[], manifest=dict(issue['manifest'], status='failed'))
        with self.assertRaises(ValueError):
            publish(self.root, changed)
        issue2 = build_issue(self.root, clock_at(), 'iid-1')
        publish(self.root, issue2)
        self.assertEqual(publish(self.root, issue2)['iid'], 'iid-1')
        with self.assertRaises(ValueError):
            publish(self.root, dict(issue2, manifest=dict(issue2['manifest'], counts={'cards': 999})))

    def test_failed_sources_keep_previous_issue_marker(self):
        self.ingest_samples()
        publish(self.root, build_issue(self.root, clock_at(), 'iid-1'))
        failed_batch = prepare_run('arxiv', 'scope-1', [page([], failed=True)], {'from': '2026-12-25', 'to': '2026-12-25'}, 'rid-fail', lambda: clock_at())
        ingest(self.root, failed_batch)
        status = publish_error(self.root, '2026-12-25')
        self.assertEqual(status['status'], 'partial_or_failed')
        self.assertEqual(status['lastUsable']['iid'], 'iid-1')
        self.assertEqual(status['lastUsable']['day'], '2026-12-25')
        with closing(connect(self.root)) as db:
            db.execute('BEGIN')
            try:
                self.assertEqual(db.execute('SELECT count(*) FROM rs_issue').fetchone(), (1,))
            finally:
                db.execute('ROLLBACK')

    def test_delivery_enabled_outbox_rows(self):
        self.ingest_samples()
        issue = build_issue(self.root, clock_at(), 'iid-1')
        publish(self.root, issue, delivery_enabled=True)
        with closing(connect(self.root)) as db:
            db.execute('BEGIN')
            try:
                self.assertEqual(db.execute('SELECT state FROM rs_outbox').fetchall(), [('ready',)])
            finally:
                db.execute('ROLLBACK')

    def test_invalid_issue_rejected_before_write(self):
        with self.assertRaises(ValueError):
            publish(self.root, {'iid': '', 'day': '2026-12-25', 'seq': 1, 'cards': [], 'manifest': {}})
        with closing(connect(self.root)) as db:
            db.execute('BEGIN')
            try:
                self.assertEqual(db.execute('SELECT count(*) FROM rs_issue').fetchone(), (0,))
            finally:
                db.execute('ROLLBACK')


if __name__ == '__main__':
    unittest.main()
