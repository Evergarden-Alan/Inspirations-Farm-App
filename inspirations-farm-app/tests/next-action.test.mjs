import test from "node:test";
import assert from "node:assert/strict";
import { rankCandidates, candidateKey, isSnoozed } from "../src/features/daily/next-action.ts";

test("优先级相同时按原文行号，排除已完成及暂缓",()=>{
  const items=['p2','p1','p1','p0','p0'].map((priority,i)=>({key:String(i),priority,lineNumber:5-i,done:i===4}));
  assert.deepEqual(rankCandidates(items,new Set(['3'])).map(x=>x.key),['2','1','0']);
  assert.equal(items[0].key,'0');
});

test("候选过滤已完成，snooze 过期后可重新参与",()=>{
  const items = [
    { key: 'a', priority: 'p1', lineNumber: 2, done: true },
    { key: 'b', priority: 'p2', lineNumber: 3, done: false },
    { key: 'c', priority: 'p0', lineNumber: 9, done: false },
  ];
  assert.deepEqual(rankCandidates(items).map((x) => x.key), ['c', 'b']);
  assert.deepEqual(rankCandidates(items, new Set(['c'])).map((x) => x.key), ['b']);
  assert.equal(isSnoozed({ snoozedUntil: 1000 }, 999), true);
  assert.equal(isSnoozed({ snoozedUntil: 1000 }, 1000), false);
});

test("稳定键使用日期+任务ID，旧任务使用日期+sha+严格定位",()=>{
  const task = { id: 0, parentId: null, text: 't', displayText: 't', sourceIdeaId: null, done: false, indentLevel: 0, indent: '', lineNumber: 3, priority: 'p2', focusDuration: null, taskId: null };
  const locator = { lineNumber: 3, text: 't', indent: '', indentLevel: 0, parentText: null, parentOccurrence: null, occurrence: 0, siblingCount: 1, taskId: null };
  assert.equal(candidateKey('2026-12-24', 'a'.repeat(40), { ...task, taskId: '11111111-1111-4111-8111-111111111111' }, locator), '2026-12-24:id:11111111-1111-4111-8111-111111111111');
  assert.equal(candidateKey('2026-12-24', 'a'.repeat(40), task, locator), `2026-12-24:${'a'.repeat(40)}:3:0:0:t:null`);
});
