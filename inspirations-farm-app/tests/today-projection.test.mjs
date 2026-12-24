import test from "node:test";
import assert from "node:assert/strict";
import {parseTasks, locateTask, createTaskLocator} from "../src/lib/markdown-utils.ts";
import {dailySections} from "../src/lib/daily-sections.ts";
import {projectToday} from "../src/features/daily/today-projection.ts";

const md = ['# 近期计划','- [ ] 同名','','---','','# 当日日程','## 项目','- [ ] 同名',
  '\t- [x] 已做','\t- [ ] 继续','','---','','# 本日总结','## 今日杂记','- [ ] 同名'].join('\n');

test('区内投影不改变整文定位',()=>{
  const all=parseTasks(md), before=JSON.stringify(all), view=projectToday(md,all);
  assert.equal(view.status,'ready');
  assert.deepEqual(view.rows.map(x=>x.originalIndex),[1,2,3]);
  assert.deepEqual(view.leaves.map(x=>x.task.displayText),['已做','继续']);
  assert.equal(view.doneCount,1);
  assert.equal(locateTask(all,view.rows[0].locator)?.lineNumber,7);
  assert.equal(JSON.stringify(all),before);
});

test('只认唯一真实 H1',()=>{
  for(const [text,want] of [['```md\n# 当日日程\n```','missing'],['> # 当日日程','missing'],
      ['## 当日日程','missing'],[md+'\n# 当日日程','ambiguous']]){
    const view=projectToday(text,parseTasks(text));
    assert.equal(view.status,want); assert.deepEqual(view.rows,[]);
  }
});

test('## 小标题不截断日程区，任务不应被后续 # 或 --- 吞掉',()=>{
  const content = ['# 当日日程','## 上午','- [ ] 任务 A','## 下午','- [ ] 任务 B','---','# 本日总结','- [ ] 总结任务'].join('\n');
  const view = projectToday(content, parseTasks(content));
  assert.equal(view.status, 'ready');
  assert.deepEqual(view.rows.map((r) => r.task.displayText), ['任务 A', '任务 B']);
  assert.equal(view.recentText, '');
});

test('伪标题、围栏和引用不改变真实章节边界',()=>{
  const content = ['# 当日日程','```md','# 当日日程','- [ ] 围栏任务','```','> # 当日日程','- [ ] 真实任务'].join('\n');
  const sections = dailySections(content);
  assert.equal(sections.schedule.status, 'ready');
  const view = projectToday(content, parseTasks(content));
  assert.deepEqual(view.rows.map((r) => r.task.displayText), ['真实任务']);
});

test('无末尾换行、CRLF 与根级分隔均可投影',()=>{
  const lf = ['# 当日日程','- [ ] 甲','# 本日总结','- [ ] 乙'].join('\n');
  assert.deepEqual(projectToday(lf, parseTasks(lf)).rows.map((r) => r.task.displayText), ['甲']);
  const crlf = ['# 当日日程','- [ ] 甲','---','# 本日总结','- [ ] 乙'].join('\r\n');
  const crlfTasks = parseTasks(crlf.replace(/\r\n?/g, '\n'));
  const view = projectToday(crlf, crlfTasks);
  assert.equal(view.status, 'ready');
  assert.deepEqual(view.rows.map((r) => r.task.displayText), ['甲']);
  assert.equal(view.overflowing, undefined);
});

test('跨区父子关系、缺失父级与重复 ID 标记 unsafe 且不改写任务',()=>{
  const cross = ['# 当日日程','- [ ] 父','# 本日总结','  - [ ] 子'].join('\n');
  const crossTasks = parseTasks(cross);
  const before = JSON.stringify(crossTasks);
  const crossView = projectToday(cross, crossTasks);
  assert.equal(crossView.status, 'unsafe');
  assert.deepEqual(crossView.rows, []);
  assert.equal(JSON.stringify(crossTasks), before);

  const orphanTasks = parseTasks('# 当日日程\n- [ ] 孤儿子\n').map((task) => ({ ...task, parentId: 99 }));
  assert.equal(projectToday('# 当日日程\n- [ ] 孤儿子\n', orphanTasks).status, 'unsafe');

  const dup = ['# 当日日程','- [ ] 甲 ^if-11111111-1111-4111-8111-111111111111','- [ ] 乙 ^if-11111111-1111-4111-8111-111111111111'].join('\n');
  assert.equal(projectToday(dup, parseTasks(dup)).status, 'unsafe');
});

test('近期计划只读摘要剥离 Markdown 且不参与今日任务',()=>{
  const content = ['# 近期计划','','- **本周** 整理 [文献](https://example.com)','> 引用行','','---','','# 当日日程','- [ ] 今日任务'].join('\n');
  const view = projectToday(content, parseTasks(content));
  assert.equal(view.rows.length, 1);
  assert.match(view.recentText, /本周 整理 文献/);
  assert.ok(!view.recentText.includes('https://example.com'));
  assert.ok(!view.recentText.includes('#'));
});

test('投影的行与快照不一致时标记 unsafe',()=>{
  const content = '# 当日日程\n- [ ] 实际任务 A\n';
  const staleTasks = parseTasks('# 当日日程\n- [ ] 实际任务 B\n');
  const view = projectToday(content, staleTasks);
  assert.equal(view.status, 'unsafe');
});

test('projectToday 保留原任务引用与完整 locator 供定位',()=>{
  const view = projectToday(md, parseTasks(md));
  assert.equal(view.rows[0].task.displayText, '同名');
  assert.equal(view.rows[0].locator.lineNumber, 7);
  assert.equal(createTaskLocator(view.rows[0].task, parseTasks(md)).taskId, view.rows[0].locator.taskId);
});
