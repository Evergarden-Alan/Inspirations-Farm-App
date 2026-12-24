import test from 'node:test';
import assert from 'node:assert/strict';
import {captureTarget} from '../src/lib/capture-target.ts';
const d='2026-12-24';
const snap={status:'ready',date:d,path:`Journal/Daily/${d}.md`,sha:'a'.repeat(40),content:'',tasks:[]};
test('notes require a proven snapshot, not merely a missing sha',()=>{
  for(const status of ['loading','error']) assert.equal(captureTarget({...snap,status},d,'addNote'),null);
  assert.equal(captureTarget(snap,'2026-12-25','addNote'),null);
  assert.equal(captureTarget({...snap,path:'different'},d,'addNote'),null);
  assert.equal(captureTarget({...snap,sha:''},d,'addNote'),null);
  assert.equal(captureTarget({date:d,status:'missing'},d,'attachImage'),null);
  assert.deepEqual(captureTarget({date:d,status:'missing'},d,'addNote'),{targetDate:d,baseRevision:null});
  assert.deepEqual(captureTarget(snap,d,'attachImage'),{targetDate:d,baseRevision:snap.sha});
});
test('unconfirmed statuses and non-uuid hashes are rejected',()=>{
  assert.equal(captureTarget({date:d,status:'ready'},d,'addNote'),null);
  assert.equal(captureTarget({...snap,sha:'not-a-sha'},d,'addNote'),null);
  assert.equal(captureTarget({...snap,status:'missing'},d,'attachImage'),null);
});
