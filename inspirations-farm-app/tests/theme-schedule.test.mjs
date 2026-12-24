import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_THEME_HOURS,
  isDarkMinute,
  parseThemeHours,
  serializeThemeHours,
  fieldsToMinute,
  minuteToFields,
} from "../src/lib/theme-schedule.ts";

test('本地 18:00 至 06:00 与同日区间均起含止不含',()=>{
  assert.deepEqual([1079,1080,1439,0,359,360].map(x=>isDarkMinute(x,1080,360)),[false,true,true,true,true,false]);
  assert.equal(isDarkMinute(600,600,660),true); assert.equal(isDarkMinute(660,600,660),false);
  assert.throws(()=>isDarkMinute(60,600,600));
});

test('theme hours storage validates defaults and round trips', () => {
  assert.deepEqual(DEFAULT_THEME_HOURS, { start: 1080, end: 360 });
  assert.deepEqual(parseThemeHours(null), DEFAULT_THEME_HOURS);
  assert.deepEqual(parseThemeHours('{"start":600,"end":660}'), { start: 600, end: 660 });
  for (const raw of ['bad', '{"start":600,"end":600}', '{"start":-1,"end":300}', '{"start":600,"end":1440}', '{"start":"600","end":660}']) {
    assert.deepEqual(parseThemeHours(raw), DEFAULT_THEME_HOURS);
  }
  assert.equal(serializeThemeHours({ start: 600, end: 660 }), '{"start":600,"end":660}');
  assert.equal(fieldsToMinute("18:00"), 1080);
  assert.equal(fieldsToMinute("6:00"), 360);
  assert.equal(fieldsToMinute(" 06:00 "), 360);
  assert.equal(fieldsToMinute(""), null);
  assert.equal(fieldsToMinute("25:00"), null);
  assert.equal(fieldsToMinute("18:60"), null);
  assert.equal(minuteToFields(1080), "18:00");
});
