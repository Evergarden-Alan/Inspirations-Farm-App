import test from 'node:test';
import assert from 'node:assert/strict';
import {readCoreToday} from '../src/lib/core-client.ts';
const date='2026-12-24';
const load=request=>readCoreToday(date,{request,signal:new AbortController().signal,budgetMs:40});
test('wrong date and bad identity cannot become empty data',async()=>{
  for(const status of [200,401,403,503]) await assert.rejects(load(async()=>Response.json({
    date:'2026-12-25',revision:'s0',coverage:'complete',slots:[]},{status})));
});
test('one attempt and bounded wait even when transport ignores abort',async()=>{
  let calls=0;
  await assert.rejects(load(()=>{calls++;return new Promise(()=>{})}),/unavailable/);
  assert.equal(calls,1);
});

test('oversized stream, bad UTF-8 and abort are rejected', async () => {
  const big = new Uint8Array(131073).fill(0x61);
  const streamOf = (chunks) => new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  await assert.rejects(load(async () => new Response(streamOf([big]), { status: 200 })), /unavailable/);
  await assert.rejects(load(async () => new Response(streamOf([new Uint8Array([0xff])]), { status: 200 })), /unavailable/);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(readCoreToday(date, { request: async () => new Response('{}'), signal: aborted.signal }), /unavailable/);
});

test('slow stream exceeding budget is cancelled', async () => {
  let cancelled = false;
  const slow = new ReadableStream({
    pull() { return new Promise(() => {}); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(load(async () => new Response(slow, { status: 200 })), /unavailable/);
  assert.equal(cancelled, true);
});
