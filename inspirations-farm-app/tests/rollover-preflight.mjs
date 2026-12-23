// Standalone S3 fixture verifier. Never runs Hermes, uses a token or reads a vault.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { assertUniqueTaskIds, createTaskLocator, locateTask, parseTasks } from '../src/lib/markdown-utils.ts';

export const sample = name => readFileSync(new URL(`./fixtures/rollover/${name}.md`, import.meta.url), 'utf8');
const normalize = text => text.replaceAll('\r\n', '\n');
const section = '# 当日日程\n';

// This pair represents an explicit continuation of a parent & both children,
// not a recurring schedule. The fourth item is deliberately NOT carried.
export function verifyRollover(output, mode) {
  assert.ok(['create', 'merge'].includes(mode), 'choose create or merge');
  const before = normalize(sample('previous'));
  const result = normalize(output);
  const source = parseTasks(before);
  assertUniqueTaskIds(source);
  assert.equal(source.length, 4);
  const day = sample('empty').match(/^date: (\d{4}-\d{2}-\d{2})$/m)[1];
  const header = result.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(header && header[1].split('\n').includes(`date: ${day}`), 'wrong target date');
  assert.equal(result.split(section).length, 2, 'missing or repeated schedule');
  const start = result.indexOf(section) + section.length;
  const end = result.indexOf('\n---\n', start);
  assert.ok(end > start, 'missing schedule boundary');
  const actual = parseTasks(result);
  assertUniqueTaskIds(actual);
  assert.equal(actual.length, 3, 'expected exactly the three explicit continuations');
  const lines = result.split('\n');
  const parent = actual.find(t => t.taskId === source[0].taskId);
  for (const [i, old] of source.slice(0, 3).entries()) {
    const task = locateTask(actual, createTaskLocator(old, source));
    assert.ok(old.taskId && task, `missing original ID at source task ${i + 1}`);
    assert.equal(task.displayText, old.displayText, 'ID assigned to wrong task');
    assert.equal(task.indent, i === 0 ? '' : '\t', 'expected real tab for child');
    assert.equal(task.parentId, i === 0 ? null : parent.id);
    const line = lines[task.lineNumber];
    assert.ok(line.startsWith(`${task.indent}- [ ] `) && line.trimEnd().endsWith(` ^if-${old.taskId}`), 'unchecked, original trailing ID required');
    assert.equal(line.match(/\^if-/g)?.length, 1, 'one ID per task');
  }
  assert.equal(parseTasks(result.slice(start, end)).length, 3, 'task outside schedule');
  if (mode === 'merge') {
    // Ignore only the inserted schedule, not user notes or other sections.
    const blank = text => text.replace(/(# 当日日程\n)[\s\S]*?(?=\n---\n)/, '$1');
    assert.equal(blank(result), blank(normalize(sample('empty'))), 'merge changed text outside schedule');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , mode, file] = process.argv;
  if (!file) throw Error('Usage: rollover-preflight.mjs create|merge <isolated-output.md>');
  verifyRollover(readFileSync(file, 'utf8'), mode);
  console.log(`${mode}: task IDs and structure match. Check provenance separately.`);
}
