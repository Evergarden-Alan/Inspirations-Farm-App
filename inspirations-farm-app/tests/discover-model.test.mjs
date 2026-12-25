import test from 'node:test';
import assert from 'node:assert/strict';
import {summary, sourceLink, previewNote} from '../src/features/discover/model.ts';
const day='2026-12-25', head={reportDay:day,status:'complete',delivery:'failed',reported:0};
test('explicit zero only; delivery is orthogonal',()=>{
  assert.match(summary(day,head,0),/明确/);
  assert.match(summary(day,head,2),/曾提及 2/);
  for(const h of [null,{...head,status:'failed'},{...head,status:'partial'},{...head,reportDay:'2026-12-24'}])
    assert.doesNotMatch(summary(day,h,0),/明确/);
});
test('links are passive and original',()=>{
  for (const bad of ['file:///demo','https://a:b@example.invalid','not a url','//example.invalid'])
    assert.equal(sourceLink(bad),null);
  let ok='https://example.invalid/?x=%2f&y=2';assert.equal(sourceLink(ok),ok);
});
test('preview does not set an application status',()=>{
  const text=previewNote({positionId:'00000000-0000-4000-8000-000000000123',
    source:'https://example.invalid/ad/1',city:'A:\n---\nB',deadlineDate:null});
  assert.equal(text.split('\n').filter(s=>s==='---').length,2);
  assert.match(text,/application_status: null/);assert.match(text,/deadline: null/);
});
