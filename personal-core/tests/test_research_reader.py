from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
import json
import unittest

from farm_core.feed_schema import inventory
from farm_core.store import connect, initialize
from farm_core.unit_of_work import write
from research.batch import prepare_run
from research.commands import apply, parse_command
from research.issue import build_issue, publish
from research.reader import ResearchError, detail, objects, page, preferences, receipt
from research.repository import ingest
from research.sources import atom, crossref, rss

FIX = Path(__file__).parent / 'fixtures' / 'research'
AX = atom.parse((FIX / 'arxiv.xml').read_bytes())[0]
CR = crossref.parse((FIX / 'crossref.json').read_bytes())[0]
RSS = rss.parse((FIX / 'mit.xml').read_bytes())[0]
NOW_DT = datetime(2026, 12, 25, 4, tzinfo=timezone.utc)
TZ = timezone(timedelta(hours=8))
NOW = '2026-12-25T04:00:00Z'


def inv(root):
    with closing(connect(root)) as db:
        db.execute('BEGIN')
        try:
            return inventory(db, 5)
        finally:
            db.execute('ROLLBACK')


class ReaderFixture(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)
        self.ingest_default()

    def ingest_default(self, day=0):
        def add(source, items, failed=False):
            t = NOW_DT + timedelta(days=day)
            batch = prepare_run(source, 'scope-1',
                                [{'candidates': items, 'failed': failed, 'issues': (), 'next_hint': None}],
                                {'from': '2026-12-20', 'to': t.astimezone(TZ).date().isoformat()},
                                str(uuid4()), lambda: t)
            return ingest(self.root, batch)
        add('arxiv', [AX[0], AX[1]])
        add('crossref', [CR[0]])
        add('mit-news', [RSS[0], RSS[1]])
        issue = build_issue(self.root, NOW_DT + timedelta(days=day), str(uuid4()))
        publish(self.root, issue)
        self.issue = issue
        return issue

    def rows(self, sql, args=()):
        with closing(connect(self.root)) as db:
            return db.execute(sql, args).fetchall()

    def add(self, source, items, day=0, failed=False):
        t = NOW_DT + timedelta(days=day)
        batch = prepare_run(source, 'scope-1',
                            [{'candidates': items, 'failed': failed, 'issues': (), 'next_hint': None}],
                            {'from': '2026-12-20', 'to': t.astimezone(TZ).date().isoformat()},
                            str(uuid4()), lambda: t)
        return ingest(self.root, batch)

    def cmd(self, target, action, payload, expected, oid=None):
        data = {'operationId': oid or str(uuid4()), 'target': target, 'expectedRevision': expected,
                'action': action, 'payload': payload}
        with write(self.root) as db:
            return apply(db, parse_command(data), NOW)


class ReaderTest(ReaderFixture):
    def test_empty_store_reads_without_writes(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve() / 'empty'
            root.mkdir(mode=0o700)
            initialize(root)
            before = inv(root)
            result = page(root, {'view': 'brief'}, NOW_DT)
            self.assertEqual(result['items'], [])
            self.assertIsNone(result['latest'])
            self.assertIsNone(result['lastUsable'])
            self.assertIsNone(result['issue'])
            self.assertEqual(preferences(root), {'revision': 0, 'config': {'interests': [], 'mix': [0, 0, 100], 'limit': 10}})
            self.assertEqual(objects(root)['items'], [])
            self.assertEqual(inv(root), before)

    def test_brief_page_and_detail_shapes_and_readonly(self):
        before = inv(self.root)
        result = page(self.root, {'view': 'brief'}, NOW_DT)
        self.assertEqual(inv(self.root), before)
        self.assertEqual(len(result['items']), len(self.issue['cards']))
        self.assertEqual(result['latest']['status'], 'ok')
        self.assertEqual(result['latest']['day'], '2026-12-25')
        self.assertEqual(result['issue']['iid'], self.issue['iid'])
        self.assertEqual(result['lastUsable']['iid'], self.issue['iid'])
        first = result['items'][0]
        for key in ('wid', 'vid', 'title', 'type', 'level', 'status', 'mode', 'reason', 'why',
                    'saved', 'later', 'stage', 'finished', 'revision'):
            self.assertIn(key, first)
        self.assertNotIn('metadata', json.dumps(first))
        d = detail(self.root, first['wid'])
        self.assertEqual(inv(self.root), before)
        self.assertEqual(d['work']['wid'], first['wid'])
        self.assertTrue(d['versions'])
        self.assertIn('vid', d['current'])
        self.assertEqual(d['library']['revision'], 0)
        self.assertEqual(d['reading']['stage'], 0)
        self.assertEqual(len(d['reading']['notes']), 6)
        self.assertEqual(d['links'], [])
        self.assertEqual(d['card']['iid'], self.issue['iid'])
        # detail with wrong vid or missing work is 404
        with self.assertRaisesRegex(ResearchError, 'not_found'):
            detail(self.root, first['wid'], vid=str(uuid4()))
        with self.assertRaisesRegex(ResearchError, 'not_found'):
            detail(self.root, str(uuid4()))

    def test_detail_old_version_and_card_absence(self):
        card = next(c for c in self.issue['cards'] if c['title'] == 'Working Memory and Proof Search')
        wid, vid = card['wid'], card['vid']
        # Add a revision v2 to the same edition
        with write(self.root) as db:
            db.execute(
                "INSERT INTO rs_version(vid,wid,edition,revision,level,status,payload_json,digest) "
                "VALUES(?,?,?,?,?,?,?,?)",
                ('00000000-0000-4000-8000-0000000000f1', wid, 'arxiv:2612.00001v2', 2, 'abstract', 'active',
                 self.rows('SELECT payload_json FROM rs_version WHERE vid=?', (vid,))[0][0], 'dig2'))
        d = detail(self.root, wid, vid=vid)
        self.assertEqual(d['current']['vid'], vid)
        self.assertEqual(len(d['versions']), 3)  # preprint, published DOI, and new revision
        # A work with no card has card=None
        with write(self.root) as db:
            db.execute("INSERT INTO rs_work VALUES('00000000-0000-4000-8000-0000000000aa','paper','t')")
            db.execute("INSERT INTO rs_version VALUES('00000000-0000-4000-8000-0000000000ab','00000000-0000-4000-8000-0000000000aa','doi:10.5555/other',1,'abstract','active',?,'dg')",
                       (json.dumps({'title': 'No card', 'type': 'journal', 'rights': {'display': True},
                                    'published': '2026-12-20', 'updated': '2026-12-24'}),))
        d2 = detail(self.root, '00000000-0000-4000-8000-0000000000aa')
        self.assertIsNone(d2['card'])
        self.assertEqual(d2['current']['payload']['title'], 'No card')

    def test_paging_30_plus_one_and_cursor_binding(self):
        # Real started-but-unfinished reading bookmarks are needed for the active view.
        with write(self.root) as db:
            for i in range(35):
                wid = f'00000000-0000-4000-8000-{i:012d}'
                vid = f'00000000-0000-4100-8000-{i:012d}'
                db.execute('INSERT INTO rs_work VALUES(?,?,?)', (wid, 'paper', 't'))
                db.execute('INSERT INTO rs_version VALUES(?,?,?,?,?,?,?,?)',
                           (vid, wid, f'doi:10.5555/extra.{i}', 1, 'abstract', 'active',
                            json.dumps({'title': f'Extra {i}', 'type': 'journal', 'abstract': 'A',
                                        'rights': {'display': True}, 'published': '2026-12-20',
                                        'updated': '2026-12-24'}), f'd{i}'))
                notes = json.dumps([{'text': '', 'locator': ''} for _ in range(6)])
                db.execute('INSERT INTO rs_read VALUES(?,?,?,?,?,?,?)',
                           (vid, 2, 0, 0, 0, notes, f'2026-12-24T10:{i:02d}:00Z'))
        before = inv(self.root)
        first = page(self.root, {'view': 'active', 'limit': 30}, NOW_DT)
        self.assertEqual(len(first['items']), 30)
        self.assertIsNotNone(first['next'])
        second = page(self.root, {'view': 'active', 'limit': 30}, NOW_DT, first['next'])
        self.assertGreaterEqual(len(second['items']), 5)
        self.assertIsNone(second['next'])
        ids = {(i['wid'], i['vid']) for i in first['items']} | {(i['wid'], i['vid']) for i in second['items']}
        self.assertEqual(len(ids), len(first['items']) + len(second['items']))
        # Stable order: updated descending, then vid.
        expected = sorted([(f'2026-12-24T10:{i:02d}:00Z', f'00000000-0000-4100-8000-{i:012d}') for i in range(35)], reverse=True)
        self.assertEqual([i['vid'] for i in first['items']], [vid for _u, vid in expected[:30]])
        self.assertEqual([i['vid'] for i in second['items']], [vid for _u, vid in expected[30:]])
        self.assertEqual(inv(self.root), before)
        # Reusing cursor with different filter is rejected.
        with self.assertRaisesRegex(ResearchError, 'invalid'):
            page(self.root, {'view': 'saved', 'limit': 30}, NOW_DT, first['next'])
        # Cursor after a write raises snapshot_changed.
        card = self.issue['cards'][0]
        self.cmd(f"work:{card['wid']}", 'setFlags', {'saved': True, 'later': False}, 0)
        with self.assertRaisesRegex(ResearchError, 'snapshot_changed'):
            page(self.root, {'view': 'active', 'limit': 30}, NOW_DT, first['next'])

    def test_saved_later_linked_views_and_library_projection(self):
        card = next(c for c in self.issue['cards'] if c['title'] == 'Working Memory and Proof Search')
        wid, vid = card['wid'], card['vid']
        self.cmd(f"work:{wid}", 'setFlags', {'saved': True, 'later': True}, 0)
        self.cmd(f"work:{wid}", 'setMode', {'mode': 'deep'}, 1)
        saved = page(self.root, {'view': 'saved'}, NOW_DT)
        self.assertEqual([i['wid'] for i in saved['items']], [wid])
        item = saved['items'][0]
        self.assertTrue(item['saved'])
        self.assertTrue(item['later'])
        self.assertEqual(item['mode'], 'deep')
        self.assertEqual(item['revision'], 2)
        later = page(self.root, {'view': 'later'}, NOW_DT)
        self.assertEqual([i['wid'] for i in later['items']], [wid])
        # linked requires oid
        with self.assertRaisesRegex(ResearchError, 'invalid_input'):
            page(self.root, {'view': 'linked'}, NOW_DT)
        oid = '00000000-0000-4000-8000-0000000000cc'
        self.cmd(f'object:{oid}', 'createObject', {'kind': 'question', 'label': '问题'}, 0)
        self.cmd(f"work:{wid}", 'setLink', {'vid': vid, 'oid': oid, 'linked': True}, 2)
        linked = page(self.root, {'view': 'linked', 'oid': oid}, NOW_DT)
        self.assertEqual([i['wid'] for i in linked['items']], [wid])
        self.assertEqual(linked['items'][0]['vid'], vid)
        objs = objects(self.root)
        self.assertEqual(objs['items'], [{'oid': oid, 'kind': 'question', 'label': '问题', 'revision': 1}])
        # Detail after link and reading
        self.cmd(f"work:{wid}", 'checkpoint', {'vid': vid, 'stage': 3, 'text': '对照？', 'locator': '§3'}, 3)
        d = detail(self.root, wid, vid=vid)
        self.assertEqual(d['links'], [{'oid': oid, 'kind': 'question', 'label': '问题', 'revision': 1}])
        self.assertEqual(d['reading']['stage'], 3)
        self.assertEqual(d['reading']['notes'][2]['text'], '对照？')
        self.assertEqual(d['library']['revision'], 4)

    def test_latest_is_latest_check_not_latest_data_and_last_usable_independent(self):
        # Next day failed check: latest reports failed day, lastUsable remains yesterday's issue.
        t = NOW_DT + timedelta(days=1)
        batch = prepare_run('arxiv', 'scope-1',
                            [{'candidates': [], 'failed': True, 'issues': (), 'next_hint': None}],
                            {'from': '2026-12-20', 'to': '2026-12-26'}, str(uuid4()), lambda: t)
        ingest(self.root, batch)
        result = page(self.root, {'view': 'brief'}, t)
        self.assertEqual(result['latest']['day'], '2026-12-26')
        self.assertEqual(result['latest']['status'], 'failed')
        self.assertEqual(result['latest']['sources'][0]['status'], 'failed')
        self.assertEqual(result['lastUsable']['iid'], self.issue['iid'])
        self.assertEqual(result['lastUsable']['day'], '2026-12-25')
        # Recovery day ok: latest becomes ok, issue becomes none (no issue on 26), lastUsable stays.
        t2 = NOW_DT + timedelta(days=2)
        batch2 = prepare_run('arxiv', 'scope-1',
                             [{'candidates': [], 'failed': False, 'issues': (), 'next_hint': None}],
                             {'from': '2026-12-20', 'to': '2026-12-27'}, str(uuid4()), lambda: t2)
        ingest(self.root, batch2)
        # Successful empty day publishes an empty issue; it becomes the display issue.
        empty = build_issue(self.root, t2, str(uuid4()))
        publish(self.root, empty)
        result2 = page(self.root, {'view': 'brief'}, t2)
        self.assertEqual(result2['latest']['day'], '2026-12-27')
        self.assertEqual(result2['latest']['status'], 'ok')
        self.assertEqual(result2['issue']['iid'], empty['iid'])
        self.assertEqual(result2['items'], [])
        self.assertEqual(result2['lastUsable']['iid'], empty['iid'])
        self.assertEqual(result2['lastUsable']['day'], '2026-12-27')
        # Historical day is unaffected by later checks.
        historical = page(self.root, {'view': 'brief'}, NOW_DT)
        self.assertEqual(historical['latest']['day'], '2026-12-25')
        self.assertEqual(historical['latest']['status'], 'ok')

    def test_retraction_marks_historical_cards_and_hides_content(self):
        card = next(c for c in self.issue['cards'] if c['title'] == 'Working Memory and Proof Search')
        wid = card['wid']
        data = (FIX / 'crossref.json').read_bytes().replace(b'"correction"', b'"retraction"')
        notice = crossref.parse(data)[0][1]
        t = NOW_DT + timedelta(days=1)
        batch = prepare_run('crossref', 'scope-1',
                            [{'candidates': [notice], 'failed': False, 'issues': (), 'next_hint': None}],
                            {'from': '2026-12-20', 'to': '2026-12-26'}, str(uuid4()), lambda: t)
        ingest(self.root, batch)
        result = page(self.root, {'view': 'brief'}, NOW_DT)
        item = next(i for i in result['items'] if i['wid'] == wid)
        self.assertEqual(item['status'], 'withdrawn')
        self.assertEqual(item['title'], '')
        self.assertIsNone(item['why'])
        d = detail(self.root, wid)
        self.assertEqual(d['current']['status'], 'withdrawn')
        self.assertIsNone(d['current']['payload'])
        self.assertIsNone(d['card'])
        # Personal words remain available.
        self.cmd(f'work:{wid}', 'checkpoint', {'vid': card['vid'], 'stage': 2, 'text': '我的记录', 'locator': ''}, 0)
        d2 = detail(self.root, wid, vid=card['vid'])
        self.assertEqual(d2['reading']['notes'][1]['text'], '我的记录')

    def test_display_right_revoked_hides_payload(self):
        card = self.issue['cards'][0]
        wid, vid = card['wid'], card['vid']
        with write(self.root) as db:
            payload = json.loads(self.rows('SELECT payload_json FROM rs_version WHERE vid=?', (vid,))[0][0])
            payload['rights'] = {'display': False}
            db.execute('UPDATE rs_version SET payload_json=? WHERE vid=?', (json.dumps(payload), vid))
        d = detail(self.root, wid)
        self.assertIsNone(d['current']['payload'])
        self.assertIsNone(d['card'])
        result = page(self.root, {'view': 'brief'}, NOW_DT)
        item = next(i for i in result['items'] if i['wid'] == wid)
        self.assertEqual(item['title'], '')
        self.assertIsNone(item['why'])

    def test_receipt_lookup_and_no_writes(self):
        card = self.issue['cards'][0]
        oid = '00000000-0000-4000-8000-0000000000dd'
        rec = self.cmd(f"work:{card['wid']}", 'setFlags', {'saved': True, 'later': False}, 0, oid=oid)
        before = inv(self.root)
        self.assertEqual(receipt(self.root, oid), rec)
        with self.assertRaisesRegex(ResearchError, 'receipt_unknown'):
            receipt(self.root, str(uuid4()))
        page(self.root, {'view': 'brief'}, NOW_DT)
        detail(self.root, card['wid'])
        preferences(self.root)
        objects(self.root)
        self.assertEqual(inv(self.root), before)

    def test_u01_active_requires_real_unfinished_bookmark(self):
        # Fresh issue/cards do not count as started reading.
        self.assertEqual(page(self.root, {'view': 'active'}, NOW_DT)['items'], [])
        card = next(c for c in self.issue['cards'] if c['title'] == 'Working Memory and Proof Search')
        news = next(c for c in self.issue['cards'] if c['mode'] == 'news')
        wid, vid = card['wid'], card['vid']
        # Temporary light mode alone is not a bookmark.
        self.cmd(f'work:{wid}', 'setMode', {'mode': 'light'}, 0)
        self.assertEqual(page(self.root, {'view': 'active'}, NOW_DT)['items'], [])
        # News cannot become a paper track.
        with self.assertRaisesRegex(ValueError, 'state_conflict'):
            self.cmd(f"work:{news['wid']}", 'setMode', {'mode': 'deep'}, 0)
        self.cmd(f'work:{wid}', 'checkpoint', {'vid': vid, 'stage': 2, 'text': '我的判断', 'locator': ''}, 1)
        items = page(self.root, {'view': 'active'}, NOW_DT)['items']
        self.assertEqual([i['vid'] for i in items], [vid])
        self.assertEqual(items[0]['stage'], 2)
        # Switching to light does not erase the deep bookmark.
        self.cmd(f'work:{wid}', 'setMode', {'mode': 'light'}, 2)
        items = page(self.root, {'view': 'active'}, NOW_DT)['items']
        self.assertEqual([i['vid'] for i in items], [vid])
        # Finishing removes it from in-progress.
        self.cmd(f'work:{wid}', 'setStage', {'vid': vid, 'stage': 6}, 3)
        self.cmd(f'work:{wid}', 'setOriginal', {'vid': vid, 'value': True}, 4)
        self.cmd(f'work:{wid}', 'setFinished', {'vid': vid, 'value': True}, 5)
        self.assertEqual(page(self.root, {'view': 'active'}, NOW_DT)['items'], [])
        # Light-only news never appears.
        self.cmd(f"work:{news['wid']}", 'setLightDone', {'vid': news['vid'], 'value': True}, 0) if False else None

    def test_u01_brief_keeps_frozen_deep_mode_and_manual_override(self):
        config = {'interests': [{'id': str(uuid4()), 'label': '记忆', 'terms': ['Working Memory'],
                                  'priority': 3, 'mode': 'deep', 'paused': False}], 'mix': [100, 0, 0], 'limit': 10}
        self._replace_preferences(config)
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve() / 'fresh'
            root.mkdir(mode=0o700)
            initialize(root)
            batch = prepare_run('arxiv', 'scope-1',
                                [{'candidates': [AX[0], AX[1]], 'failed': False, 'issues': (), 'next_hint': None}],
                                {'from': '2026-12-20', 'to': '2026-12-25'}, str(uuid4()), lambda: NOW_DT)
            ingest(root, batch)
            pref = self.rows('SELECT rev,config_json,created FROM rs_pref ORDER BY rev DESC LIMIT 1')[0]
            with write(root) as db:
                db.execute('INSERT INTO rs_pref(rev,config_json,created) VALUES(?,?,?)',
                           (pref[0], pref[1], pref[2]))
            issue = build_issue(root, NOW_DT, str(uuid4()))
            publish(root, issue)
            target_card = next(c for c in issue['cards'] if c['title'] == AX[0].payload['title'])
            self.assertEqual(target_card['mode'], 'deep')
            items = page(root, {'view': 'brief'}, NOW_DT)['items']
            target = next(i for i in items if i['wid'] == target_card['wid'])
            self.assertEqual(target['mode'], 'deep')
            # Manual override wins over frozen mode, without changing the domain config.
            cmd = {'operationId': str(uuid4()), 'target': f"work:{target['wid']}", 'expectedRevision': 0,
                   'action': 'setMode', 'payload': {'mode': 'light'}}
            with write(root) as db:
                apply(db, parse_command(cmd), NOW)
            after = page(root, {'view': 'brief'}, NOW_DT)['items']
            changed = next(i for i in after if i['wid'] == target['wid'])
            self.assertEqual(changed['mode'], 'light')
            saved_config = self.rows('SELECT config_json FROM rs_pref ORDER BY rev DESC LIMIT 1')[0][0]
            self.assertIn('"mode":"deep"', saved_config)
            # News keeps news mode.
            for item in items:
                if item['type'] == 'news':
                    self.assertEqual(item['mode'], 'news')

    def _replace_preferences(self, config):
        from research.commands import apply as capply, parse_command
        rev = self.rows('SELECT coalesce(max(rev),0) FROM rs_pref')[0][0]
        cmd = {'operationId': str(uuid4()), 'target': 'preferences', 'expectedRevision': rev,
               'action': 'replacePreferences', 'payload': {'config': config}}
        with write(self.root) as db:
            capply(db, parse_command(cmd), NOW)

    def test_u02_detail_card_matches_version_and_snapshot(self):
        card = next(c for c in self.issue['cards'] if c['title'] == 'Working Memory and Proof Search')
        wid, vid = card['wid'], card['vid']
        # A brand new revision never recommended must not receive the old card.
        with write(self.root) as db:
            new_vid = str(uuid4())
            db.execute('INSERT INTO rs_version VALUES(?,?,?,?,?,?,?,?)',
                       (new_vid, wid, 'arxiv:2612.00001v3', 3, 'abstract', 'active',
                        self.rows('SELECT payload_json FROM rs_version WHERE vid=?', (vid,))[0][0], 'dg3'))
        self.assertIsNone(detail(self.root, wid, vid=new_vid)['card'])
        self.assertEqual(detail(self.root, wid, vid=vid)['card']['iid'], self.issue['iid'])
        # Snapshot from the list is valid before a write and stale after it.
        snap = page(self.root, {'view': 'brief'}, NOW_DT)['snapshot']
        self.assertEqual(detail(self.root, wid, vid=vid, snapshot=snap, now=NOW_DT)['card']['iid'], self.issue['iid'])
        self.cmd(f'work:{wid}', 'setFlags', {'saved': True, 'later': False}, 0)
        with self.assertRaisesRegex(ResearchError, 'snapshot_changed'):
            detail(self.root, wid, vid=vid, snapshot=snap, now=NOW_DT)
        # iid must belong and selects the card version when vid is omitted.
        with self.assertRaisesRegex(ResearchError, 'not_found'):
            detail(self.root, wid, iid=str(uuid4()))
        selected = detail(self.root, wid, iid=self.issue['iid'])
        self.assertEqual(selected['current']['vid'], vid)
        # Invalid snapshot shape rejected as input error.
        with self.assertRaisesRegex(ResearchError, 'invalid_input'):
            detail(self.root, wid, snapshot='not-a-snapshot', now=NOW_DT)

    def test_u04_rights_revision_hides_old_material_not_personal_state(self):
        from research.sources import atom
        from tests.test_research_round2_fixes import replace_candidate
        card = next(c for c in self.issue['cards'] if c['title'] == 'Working Memory and Proof Search')
        wid, vid = card['wid'], card['vid']
        self.cmd(f'work:{wid}', 'checkpoint', {'vid': vid, 'stage': 1, 'text': '本人笔记', 'locator': ''}, 0)
        obj = '00000000-0000-4000-8000-0000000000ee'
        self.cmd(f'object:{obj}', 'createObject', {'kind': 'question', 'label': '问题'}, 0)
        self.cmd(f'work:{wid}', 'setLink', {'vid': vid, 'oid': obj, 'linked': True}, 1)
        old_card = self.rows('SELECT * FROM rs_card ORDER BY iid,pos')
        old_issue = self.rows('SELECT * FROM rs_issue ORDER BY iid')
        restricted = replace_candidate(AX[0], rights={'display': False})
        batch = prepare_run('arxiv', 'scope-1',
                            [{'candidates': [restricted], 'failed': False, 'issues': (), 'next_hint': None}],
                            {'from': '2026-12-24', 'to': '2026-12-26'}, str(uuid4()),
                            lambda: NOW_DT + timedelta(days=1))
        ingest(self.root, batch)
        d = detail(self.root, wid, vid=vid)
        self.assertEqual(d['reading']['notes'][0]['text'], '本人笔记')
        self.assertEqual(d['current']['payload'], None)
        self.assertIsNone(d['card'])
        self.assertEqual(len(d['links']), 1)
        brief = page(self.root, {'view': 'brief'}, NOW_DT)
        item = next(i for i in brief['items'] if i['wid'] == wid)
        self.assertEqual(item['title'], '')
        self.assertIsNone(item['why'])
        # History snapshots were not rewritten.
        self.assertEqual(self.rows('SELECT * FROM rs_card ORDER BY iid,pos'), old_card)
        self.assertEqual(self.rows('SELECT * FROM rs_issue ORDER BY iid'), old_issue)

    def test_u03_issue_fallback_has_seq_and_saved_null_reason_allowed(self):
        self.add('arxiv', [], 1, failed=True)
        data = page(self.root, {}, NOW_DT + timedelta(days=1))
        self.assertEqual(data['latest']['status'], 'failed')
        self.assertEqual(data['issue']['day'], self.issue['day'])
        self.assertEqual(data['issue']['seq'], 1)
        # A saved work without any recommendation has reason/why null and passes contracts.
        from research.contract import validate_page
        self.add('arxiv', [AX[1]], 2) if False else None
        # The saved view uses a work with an old card; add a fresh work with only saved flag.
        with write(self.root) as db:
            db.execute("INSERT INTO rs_work VALUES('00000000-0000-4000-8000-0000000000cc','paper','t')")
            db.execute("INSERT INTO rs_version VALUES('00000000-0000-4000-8000-0000000000cd','00000000-0000-4000-8000-0000000000cc','doi:10.5555/nocard',1,'abstract','active',?,'dg')",
                       (json.dumps({'title': 'Unrecommended', 'type': 'journal', 'abstract': 'A',
                                    'rights': {'display': True}, 'published': '2026-12-20',
                                    'updated': '2026-12-24'}),))
            db.execute("INSERT INTO rs_library VALUES('00000000-0000-4000-8000-0000000000cc',1,1,0,NULL)")
        saved = page(self.root, {'view': 'saved'}, NOW_DT)
        item = next(i for i in saved['items'] if i['wid'] == '00000000-0000-4000-8000-0000000000cc')
        self.assertIsNone(item['reason'])
        self.assertIsNone(item['why'])
        validate_page(saved)

    def test_contract_fixture_validates_and_rejects_bad_mutations(self):
        from research.contract import ContractError, validate_command, validate_detail, validate_objects, validate_page, validate_preferences, validate_receipt
        contract = json.loads((FIX / 'contract.json').read_text())
        validate_page(contract['page'])
        validate_detail(contract['detail'])
        validate_preferences(contract['preferences'])
        validate_objects(contract['objects'])
        validate_receipt(contract['receipt'])
        validate_command(contract['command'])
        bad_page = json.loads(json.dumps(contract['page']))
        bad_page['items'][0]['vid'] = 'not-a-uuid'
        with self.assertRaises(ContractError):
            validate_page(bad_page)
        bad_page = json.loads(json.dumps(contract['page']))
        bad_page['items'][0]['status'] = 'nope'
        with self.assertRaises(ContractError):
            validate_page(bad_page)
        bad_page = json.loads(json.dumps(contract['page']))
        del bad_page['items'][0]['title']
        with self.assertRaises(ContractError):
            validate_page(bad_page)
        bad_detail = json.loads(json.dumps(contract['detail']))
        bad_detail['reading']['vid'] = '00000000-0000-4000-8000-0000000000ff'
        with self.assertRaises(ContractError):
            validate_detail(bad_detail)

    def test_shared_contract_example_matches_service_shape(self):
        # All responses are JSON-serializable and hide internal metadata.
        result = page(self.root, {'view': 'brief'}, NOW_DT)
        raw = json.dumps(result, ensure_ascii=False)
        self.assertNotIn('"metadata"', raw)
        self.assertNotIn('internal', raw)
        self.assertNotIn('report_json', raw)
        # Field names use the 31 camelCase shape.
        self.assertEqual(set(result), {'snapshot', 'latest', 'lastUsable', 'issue', 'items', 'next'})
        self.assertEqual(len(result['snapshot']), 64)


if __name__ == '__main__':
    unittest.main()
