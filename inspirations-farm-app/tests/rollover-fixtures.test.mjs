import test from 'node:test';
import assert from 'node:assert/strict';
import { sample, verifyRollover } from './rollover-preflight.mjs';

// A reference passing is NOT proof that the deployed cron produced it.
test('S3 synthetic reference: preserve explicit parent/children and skip unrelated task', () => {
  verifyRollover(sample('expected'), 'create');
  verifyRollover(sample('expected'), 'merge');
});
test('S3 negative controls: no tasks, dropped, regenerated, duplicated and swapped IDs', () => {
  const good = sample('expected');
  const [parent, first, second] = good.match(/\^if-[\da-f-]+/g);
  for (const bad of [sample('empty'), good.replace(` ${first}`, ''),
    good.replace(first, '^if-77000000-0000-4000-8000-000000000099'),
    good.replace(first, parent), good.replace(first, second).replace(`待校对 B #p2 ${second}`, `待校对 B #p2 ${first}`),
    good.replace('\t-', '  -'), good.replace('[ ]', '[x]')]) {
    assert.throws(() => verifyRollover(bad, 'create'));
  }
});
test('S3 merge rejects a rewrite of an existing note, even if IDs match', () => {
  const changed = sample('expected').replace('保留测试备注', '改动了备注');
  verifyRollover(changed, 'create');
  assert.throws(() => verifyRollover(changed, 'merge'), /outside schedule/);
});
test('S3 rejects another date or implicit carry-over of an unfinished extra task', () => {
  const good = sample('expected');
  assert.throws(() => verifyRollover(good.replace('2026-12-23', '2026-12-22'), 'create'), /target date/);
  const extra = sample('previous').split('\n').find(line => line.includes('另存插图'));
  assert.throws(() => verifyRollover(good.replace('# 当日日程', `# 当日日程\n${extra}`), 'merge'), /exactly/);
});
test('S3 preflight: detect ID loss in both original isolated Hermes outputs (not a gate pass)', () => {
  for (const mode of ['create', 'merge']) {
    const actual = sample(`hermes-${mode}`);
    assert.throws(() => verifyRollover(actual, mode), /missing original ID/);
  }
});
test('S3 candidate rule: isolated Hermes preserved IDs, priorities, and the prior note', () => {
  for (const mode of ['create', 'merge']) {
    const result = sample(`candidate-${mode}`);
    verifyRollover(result, mode);
    const carried = text => text.split('\n').filter(line => line.includes(' ^if-'));
    assert.deepEqual(carried(result), carried(sample('previous')).slice(0, 3));
  }
});
