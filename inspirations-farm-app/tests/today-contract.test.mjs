import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateToday} from '../src/lib/today-contract.ts';
const fixtures=JSON.parse(readFileSync(new URL('../../personal-core/tests/fixtures/today/cases.json',import.meta.url),'utf8'));
assert.equal(fixtures.length,14);
assert.equal(new Set(fixtures.map(x=>x.name)).size,14);
for(const row of fixtures) test(row.name,()=>{
  if(row.accepted) assert.deepEqual(validateToday(row.target,row.body),row.body);
  else assert.throws(()=>validateToday(row.target,row.body));
});

test('edge cases: sorting keeps input immutable and rejects bad values', () => {
  const target = '2026-12-24';
  const body = {
    date: target, revision: 's1', coverage: 'complete',
    slots: [
      { ruleId: 'b', slotId: 'two', localStartDate: target, title: '同名', startsAt: `${target}T10:00:00+08:00`, endsAt: null },
      { ruleId: 'a', slotId: 'one', localStartDate: target, title: '同名', startsAt: `${target}T10:00:00+08:00`, endsAt: null },
    ],
  };
  const original = JSON.stringify(body);
  const result = validateToday(target, body);
  assert.deepEqual(result.slots.map((s) => s.ruleId), ['a', 'b']);
  assert.equal(JSON.stringify(body), original);
  for (const badTarget of ['2026-02-30', '1999-12-31', '2100-01-01', '2026-12-24T00:00:00+08:00']) {
    assert.throws(() => validateToday(badTarget, { date: target, revision: 's1', coverage: 'complete', slots: [] }));
  }
  const base = { date: target, revision: 's1', coverage: 'complete', slots: [] };
  const row = (over) => ({ ruleId: 'a', slotId: 's', localStartDate: target, title: 'x', startsAt: `${target}T10:00:00+08:00`, endsAt: null, ...over });
  for (const badRow of [
    row({ title: '' }), row({ title: ' x ' }), row({ title: 'a'.repeat(121) }), row({ title: 'a\u0007' }),
    row({ startsAt: `${target}T10:00:30+08:00` }), row({ startsAt: `${target}T10:00:00+09:00` }),
    row({ startsAt: `${target}T00:00:00+08:00` }),
  ]) {
    assert.throws(() => validateToday(target, { ...base, slots: [badRow] }));
  }
  assert.throws(() => validateToday(target, { ...base, slots: 'nope' }));
  assert.throws(() => validateToday(target, null));
  assert.equal(validateToday(target, { ...base, slots: [row({ title: '四点', startsAt: `${target}T04:00:00+08:00` })] }).slots[0].title, '四点');
});
