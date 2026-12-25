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
        # Add enough works to exceed 30 items.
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
        before = inv(self.root)
        first = page(self.root, {'view': 'active', 'limit': 30}, NOW_DT)
        self.assertEqual(len(first['items']), 30)
        self.assertIsNotNone(first['next'])
        second = page(self.root, {'view': 'active', 'limit': 30}, NOW_DT, first['next'])
        self.assertGreaterEqual(len(second['items']), 5)
        self.assertIsNone(second['next'])
        ids = {(i['wid'], i['vid']) for i in first['items']} | {(i['wid'], i['vid']) for i in second['items']}
        self.assertEqual(len(ids), len(first['items']) + len(second['items']))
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
