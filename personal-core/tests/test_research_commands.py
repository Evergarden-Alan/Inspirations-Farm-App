from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
import json
import unittest

from farm_core.store import connect, initialize
from farm_core.unit_of_work import write
from research.commands import apply, parse_command
from research.preferences import validate_config

NOW = '2026-12-25T04:00:00Z'
OID = '00000000-0000-4000-8000-000000000010'
OID2 = '00000000-0000-4000-8000-000000000011'
OID3 = '00000000-0000-4000-8000-000000000012'
OBJ = '00000000-0000-4000-8000-000000000020'
OBJ2 = '00000000-0000-4000-8000-000000000021'


def uuid():
    return str(uuid4())


def config():
    return {'interests': [], 'mix': [0, 0, 100], 'limit': 10}


class CommandFixture(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        initialize(self.root)

    def rows(self, sql, args=()):
        with closing(connect(self.root)) as db:
            return db.execute(sql, args).fetchall()

    def run_cmd(self, data):
        cmd = parse_command(data)
        with write(self.root) as db:
            return apply(db, cmd, NOW)


class ParseTest(unittest.TestCase):
    def test_valid_preferences_and_objects(self):
        cmd = parse_command({'operationId': OID, 'target': 'preferences', 'expectedRevision': 0,
                             'action': 'replacePreferences', 'payload': {'config': config()}})
        self.assertEqual(cmd['target'], 'preferences')
        cmd = parse_command({'operationId': OID, 'target': f'object:{OBJ}', 'expectedRevision': 0,
                             'action': 'createObject', 'payload': {'kind': 'question', 'label': '为什么？'}})
        self.assertEqual(cmd['payload']['label'], '为什么？')
        parse_command({'operationId': OID, 'target': f'object:{OBJ}', 'expectedRevision': 1,
                       'action': 'renameObject', 'payload': {'label': '新问题'}})

    def test_rejects_bad_shapes_and_types(self):
        base = {'operationId': OID, 'target': 'preferences', 'expectedRevision': 0,
                'action': 'replacePreferences', 'payload': {'config': config()}}
        bads = [
            {**base, 'operationId': 'not-a-uuid'},
            {**base, 'target': 'table:users'},
            {**base, 'action': 'dropTable'},
            {**base, 'expectedRevision': True},
            {**base, 'expectedRevision': -1},
            {**base, 'extra': 1},
            {'operationId': OID, 'target': 'preferences', 'expectedRevision': 0,
             'action': 'replacePreferences', 'payload': {'config': config(), 'x': 1}},
            {'operationId': OID, 'target': 'preferences', 'expectedRevision': 0,
             'action': 'replacePreferences', 'payload': {'config': dict(config(), limit=True)}},
            {'operationId': OID, 'target': 'preferences', 'expectedRevision': 0,
             'action': 'replacePreferences', 'payload': {'config': dict(config(), mix=[60, 20, 19])}},
            {'operationId': OID, 'target': 'preferences', 'expectedRevision': 0,
             'action': 'replacePreferences', 'payload': {'config': dict(config(), interests=[
                 {'id': OID, 'label': 'A', 'terms': ['x'], 'priority': 2, 'mode': 'deep', 'paused': False},
                 {'id': OID2, 'label': 'a', 'terms': ['y'], 'priority': 2, 'mode': 'deep', 'paused': False}])}},
        ]
        for data in bads:
            with self.subTest(data=data):
                with self.assertRaises(ValueError):
                    parse_command(data)

    def test_rejects_bad_work_and_reading_actions(self):
        wid, vid, oid = uuid(), uuid(), uuid()
        bads = [
            {'operationId': OID, 'target': f'work:{wid}', 'expectedRevision': 0,
             'action': 'setFlags', 'payload': {'saved': True, 'later': False, 'mode': 'deep'}},
            {'operationId': OID, 'target': f'work:{wid}', 'expectedRevision': 0,
             'action': 'setFlags', 'payload': {'saved': 1, 'later': False}},
            {'operationId': OID, 'target': f'work:{wid}', 'expectedRevision': 0,
             'action': 'setMode', 'payload': {'mode': 'news'}},
            {'operationId': OID, 'target': f'work:{wid}', 'expectedRevision': 0,
             'action': 'setLink', 'payload': {'vid': 'bad', 'oid': oid, 'linked': True}},
            {'operationId': OID, 'target': f'work:{wid}', 'expectedRevision': 0,
             'action': 'checkpoint', 'payload': {'vid': vid, 'stage': 7, 'text': 'x', 'locator': ''}},
            {'operationId': OID, 'target': f'work:{wid}', 'expectedRevision': 0,
             'action': 'checkpoint', 'payload': {'vid': vid, 'stage': 3, 'text': 'x' * 2001, 'locator': ''}},
            {'operationId': OID, 'target': f'work:{wid}', 'expectedRevision': 0,
             'action': 'setStage', 'payload': {'vid': vid, 'stage': 7}},
            {'operationId': OID, 'target': f'work:{wid}', 'expectedRevision': 0,
             'action': 'setFinished', 'payload': {'vid': vid, 'value': 1}},
            {'operationId': OID, 'target': f'object:{oid}', 'expectedRevision': 0,
             'action': 'createObject', 'payload': {'kind': 'bad', 'label': 'x'}},
            {'operationId': OID, 'target': f'object:{oid}', 'expectedRevision': 0,
             'action': 'createObject', 'payload': {'kind': 'topic', 'label': ''}},
        ]
        for data in bads:
            with self.subTest(data=data):
                with self.assertRaises(ValueError):
                    parse_command(data)


class PreferencesCommandTest(CommandFixture):
    def test_replace_preferences_revision_replay_conflict_bool_and_cas(self):
        data = {'operationId': OID, 'target': 'preferences', 'expectedRevision': 0,
                'action': 'replacePreferences', 'payload': {'config': config()}}
        receipt = self.run_cmd(data)
        self.assertEqual(receipt, {'operationId': OID, 'target': 'preferences', 'revision': 1,
                                   'action': 'replacePreferences', 'appliedAt': NOW})
        self.assertEqual(self.run_cmd(data), receipt)
        # Same operation id with changed body conflicts.
        changed = dict(data, payload={'config': dict(config(), limit=5)})
        with self.assertRaisesRegex(ValueError, 'operation_conflict'):
            self.run_cmd(changed)
        # Two operations with same expected revision: only first succeeds.
        second = {'operationId': OID2, 'target': 'preferences', 'expectedRevision': 0,
                  'action': 'replacePreferences', 'payload': {'config': config()}}
        with self.assertRaisesRegex(ValueError, 'revision_conflict'):
            self.run_cmd(second)
        third = {'operationId': OID2, 'target': 'preferences', 'expectedRevision': 1,
                 'action': 'replacePreferences', 'payload': {'config': dict(config(), limit=5)}}
        result = self.run_cmd(third)
        self.assertEqual(result['revision'], 2)
        rows = self.rows('SELECT rev,config_json FROM rs_pref ORDER BY rev')
        self.assertEqual([r[0] for r in rows], [1, 2])
        self.assertEqual(json.loads(rows[1][1])['limit'], 5)
        # Replaying the first receipt still returns old result after revision advanced.
        self.assertEqual(self.run_cmd(data), receipt)


class ObjectCommandTest(CommandFixture):
    def test_create_rename_replay_and_cas(self):
        create = {'operationId': OID, 'target': f'object:{OBJ}', 'expectedRevision': 0,
                  'action': 'createObject', 'payload': {'kind': 'question', 'label': ' 为什么  '}}
        receipt = self.run_cmd(create)
        self.assertEqual(receipt['revision'], 1)
        self.assertEqual(self.rows('SELECT oid,kind,label,rev FROM rs_object'), [(OBJ, 'question', '为什么', 1)])
        self.assertEqual(self.run_cmd(create), receipt)
        rename = {'operationId': OID2, 'target': f'object:{OBJ}', 'expectedRevision': 1,
                  'action': 'renameObject', 'payload': {'label': '新标题'}}
        r2 = self.run_cmd(rename)
        self.assertEqual(r2['revision'], 2)
        self.assertEqual(self.rows('SELECT label,rev FROM rs_object'), [('新标题', 2)])
        # Rename on missing object is not found.
        missing = {'operationId': OID3, 'target': f'object:{OBJ2}', 'expectedRevision': 0,
                   'action': 'renameObject', 'payload': {'label': 'x'}}
        with self.assertRaisesRegex(ValueError, 'not_found'):
            self.run_cmd(missing)
        # Create twice at same object id conflicts.
        dup = {'operationId': OID3, 'target': f'object:{OBJ}', 'expectedRevision': 0,
               'action': 'createObject', 'payload': {'kind': 'topic', 'label': 'x'}}
        with self.assertRaisesRegex(ValueError, 'revision_conflict'):
            self.run_cmd(dup)


class TransactionTest(CommandFixture):
    def test_requires_transaction_and_rolls_back_on_failure(self):
        cmd = parse_command({'operationId': OID, 'target': 'preferences', 'expectedRevision': 0,
                             'action': 'replacePreferences', 'payload': {'config': config()}})
        with closing(connect(self.root, writable=True)) as db:
            with self.assertRaises(RuntimeError):
                apply(db, cmd, NOW)
        # Inject receipt insertion failure: state rolls back with receipt.
        from research import commands as module
        original = module._insert_receipt

        def boom(*a, **kw):
            original(*a, **kw)
            raise RuntimeError('injected')
        from unittest.mock import patch
        with patch.object(module, '_insert_receipt', boom):
            with self.assertRaises(RuntimeError):
                self.run_cmd({'operationId': OID, 'target': 'preferences', 'expectedRevision': 0,
                              'action': 'replacePreferences', 'payload': {'config': config()}})
        self.assertEqual(self.rows('SELECT COUNT(*) FROM rs_pref'), [(0,)])
        self.assertEqual(self.rows('SELECT COUNT(*) FROM rs_receipt'), [(0,)])

    def test_validate_config_defaults(self):
        parsed = validate_config(config())
        self.assertEqual(parsed['limit'], 10)
        with self.assertRaises(ValueError):
            validate_config({'interests': [], 'mix': [0, 0, 0], 'limit': 10})
        with self.assertRaises(ValueError):
            validate_config({'interests': [], 'mix': [0, 0, 100], 'limit': 0})


if __name__ == '__main__':
    unittest.main()
