import test from 'node:test';
import assert from 'node:assert/strict';
import {selectAgenda} from '../src/features/daily/agenda-action.ts';
test('半小时提醒、单点、区间及重叠不改变输入',()=>{
  const t=Date.parse('2027-01-07T08:00:00+08:00'), m=60_000;
  const a={key:'a',start:t,end:null},b={key:'b',start:t+30*m,end:t+210*m};
  const input=[a,b];
  assert.equal(selectAgenda(t-31*m,input),null);
  assert.equal(selectAgenda(t-30*m,input).minutes,30);
  assert.equal(selectAgenda(t-24*m,input).minutes,24);
  assert.equal(selectAgenda(t,input).kind,'current');
  assert.equal(selectAgenda(t+m,input).minutes,29);
  assert.equal(selectAgenda(t+30*m,input).kind,'current');
  assert.equal(selectAgenda(t+210*m,input),null);
  assert.equal(selectAgenda(t,[a,{...a,key:'c'}]).kind,'overlap');
  assert.deepEqual(input,[a,b]);
});
