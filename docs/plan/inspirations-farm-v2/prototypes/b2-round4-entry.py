"""Offline pre-UI checks at 5eb4878. From the repo root: python3 -B this-file -v.

Temp SQLite and existing synthetic sources only. The Node adapter receives JSON
on stdin, NOT a network request. These checks complement the real loopback.
"""
import io
import json
from datetime import timedelta
from pathlib import Path
import subprocess
import sys
import unittest
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[4]
CORE = ROOT / 'personal-core'
sys.path[:0] = [str(CORE), str(CORE / 'tests')]
from farm_core.unit_of_work import write
from research.commands import parse_command, apply
from research.contract import validate_page
from research.issue import publish
from research.reader import detail, page
from research.sources import crossref
from service.research_app import make_research_app
from test_research_round2_fixes import AX, CR, FIX, NOW, Round2FixFixture, replace_candidate

NODE = r'''
import {readFileSync} from 'node:fs';
import {handleResearch} from './src/lib/research-handler.ts';
const {target, response, command, query} = JSON.parse(readFileSync(0,'utf8'));
const path = {page:'', detail:'/works/'+target.wid, commands:'/commands', receipt:'/operations/'+target.operationId}[target.kind];
const body = command ? JSON.stringify(command) : undefined;
const url = new URL('http://example.invalid/api/research'+path+query);
const req = new Request(url, body ? {method:'POST',headers:{'content-type':'application/json','content-length':String(Buffer.byteLength(body))},body} : {});
req.nextUrl = url;
let calls=0;
const out=await handleResearch(req,target,{enabled:true,writeEnabled:true,guard:()=>null,
  adapter:async()=>{calls++;return Response.json(response)}});
console.log(JSON.stringify([out.status,calls]));
'''


def web(target, response, *, command=None, query=''):
    data = json.dumps(dict(target=target, response=response, command=command, query=query))
    result = subprocess.run(['node', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
                             '--experimental-strip-types', '--import', './tests/register-hooks.mjs',
                             '--input-type=module', '-e', NODE], cwd=ROOT/'inspirations-farm-app',
                            input=data, text=True, check=True, capture_output=True, timeout=15)
    return json.loads(result.stdout)


class UIEntry(Round2FixFixture):
    def command(self, target, action, payload, rev=0):
        cmd = dict(operationId=str(uuid4()), target=target, action=action,
                   payload=payload, expectedRevision=rev)
        with write(self.root) as db:
            apply(db, parse_command(cmd), '2026-12-25T04:00:00Z')

    def seed(self, record=AX[1]):
        self.add('arxiv', [record])
        issue = self.build()
        publish(self.root, issue)
        card, = issue['cards']
        return card

    def accepts_page(self, data):
        self.assertEqual(web({'kind': 'page'}, data), [200, 1])
        validate_page(data)

    def test_fresh_library_not_in_progress(self):
        card = self.seed()
        self.assertEqual(page(self.root, {'view':'active'}, NOW)['items'], [])
        self.command('work:'+card['wid'], 'checkpoint', dict(vid=card['vid'],stage=2,text='我的判断',locator=''))
        self.assertEqual([i['vid'] for i in page(self.root, {'view':'active'}, NOW)['items']], [card['vid']])

    def test_frozen_deep_mode(self):
        config = dict(interests=[dict(id=str(uuid4()),label='记忆',terms=['Working Memory'],
                                      priority=3,mode='deep',paused=False)],mix=[100,0,0],limit=10)
        self.command('preferences', 'replacePreferences', {'config':config})
        card = self.seed(AX[0])
        self.assertEqual(card['mode'], 'deep')
        self.assertEqual(page(self.root, {}, NOW)['items'][0]['mode'], 'deep')

    def test_detail_not_given_another_versions_card(self):
        card = self.seed()
        self.add('arxiv', [replace_candidate(AX[1], abstract='Changed evidence.')], 1)
        new_vid, = self.rows('SELECT vid FROM rs_version WHERE revision=2')[0]
        self.assertNotEqual(card['vid'], new_vid)
        self.assertIsNone(detail(self.root, card['wid'], vid=new_vid)['card'])

    def test_detail_snapshot_after_write(self):
        card = self.seed()
        snap = page(self.root, {}, NOW)['snapshot']
        app = make_research_app(self.root, lambda env: {'research:read'}, lambda: NOW)
        def get():
            env = {'REQUEST_METHOD':'GET','PATH_INFO':'/v1/research/works/'+card['wid'],
                   'QUERY_STRING':'vid='+card['vid']+'&snapshot='+snap,'wsgi.input':io.BytesIO()}
            response = []
            raw = b''.join(app(env,lambda s,h:response.append(int(s.split()[0]))))
            return response[0], json.loads(raw)
        self.assertEqual(get()[0], 200)
        self.command('work:'+card['wid'], 'setFlags', dict(saved=True,later=False))
        status, result = get()
        self.assertEqual(status, 409)
        self.assertEqual(result['code'], 'SNAPSHOT_CHANGED')

    def test_failed_day_fallback_reaches_browser(self):
        self.seed()
        self.add('arxiv', [], 1, failed=True)
        data = page(self.root, {}, NOW+timedelta(days=1))
        self.assertEqual(data['latest']['status'], 'failed')
        self.assertEqual(data['issue']['day'], '2026-12-25')
        self.accepts_page(data)

    def test_saved_without_recommendation_reaches_browser(self):
        self.add('arxiv', [AX[1]])
        wid, = self.rows('SELECT wid FROM rs_work')[0]
        self.command('work:'+wid,'setFlags',dict(saved=True,later=False))
        data = page(self.root, {'view':'saved'}, NOW)
        self.assertIsNone(data['items'][0]['reason'])
        self.accepts_page(data)

    def test_retracted_card_reaches_browser(self):
        self.add('crossref', [CR[0]])
        card = self.seed(AX[0])
        raw = (FIX/'crossref.json').read_bytes().replace(b'"correction"', b'"retraction"')
        self.add('crossref', [crossref.parse(raw)[0][1]], 1)
        data = page(self.root, {}, NOW)
        self.assertEqual(data['items'][0]['vid'], card['vid'])
        self.assertEqual(data['items'][0]['status'], 'withdrawn')
        self.assertIsNone(data['items'][0]['why'])
        self.accepts_page(data)

    def test_new_rights_revision_hides_old_source_not_notes(self):
        card = self.seed()
        self.command('work:'+card['wid'], 'checkpoint',dict(vid=card['vid'],stage=1,text='本人笔记',locator=''))
        self.add('arxiv', [replace_candidate(AX[1], rights={'display':False})],1)
        old = detail(self.root,card['wid'],vid=card['vid'])
        self.assertEqual(old['reading']['notes'][0]['text'], '本人笔记')
        self.assertIsNone(old['current']['payload'])
        self.assertIsNone(old['card'])
        self.assertFalse(page(self.root, {}, NOW)['items'][0]['title'])

    def test_command_receipt_matches_request(self):
        fixture = json.loads((FIX/'contract.json').read_text())
        cmd = fixture['command']
        valid = dict(fixture['receipt'],operationId=cmd['operationId'],target=cmd['target'],
                     revision=cmd['expectedRevision']+1, action=cmd['action'])
        def send(receipt):
            return web({'kind':'commands'}, receipt, command=cmd)
        self.assertEqual(send(valid), [200,1])
        for key, value in [('operationId',str(uuid4())),('target','work:'+str(uuid4())),
                           ('action','setFlags'),('revision',valid['revision']+1)]:
            with self.subTest(key=key):
                self.assertEqual(send({**valid,key:value}), [503,1])

    def test_receipt_query_matches_request(self):
        receipt = json.loads((FIX/'contract.json').read_text())['receipt']
        self.assertEqual(web(dict(kind='receipt',operationId=str(uuid4())), receipt), [503,1])

    def test_detail_response_matches_request(self):
        data = json.loads((FIX/'contract.json').read_text())['detail']
        self.assertEqual(web(dict(kind='detail',wid=str(uuid4())), data), [503,1])


if __name__ == '__main__':
    unittest.main(verbosity=2)
