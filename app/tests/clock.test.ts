// A1：跨日时区换算。她 UTC+9，他 UTC+8，她恒快一小时。
import { test } from "node:test";
import assert from "node:assert/strict";
import { herNow, TZ_HER, TZ_USER } from "../runtime/clock.ts";

test("A1 跨日：她 00:51 / 他 23:51，日期差一天", () => {
  // 东京 2026-10-28 00:51 = UTC 2026-10-27 15:51
  const ms = Date.parse("2026-10-27T15:51:00Z");
  const her = herNow(TZ_HER, ms);
  const him = herNow(TZ_USER, ms);

  assert.equal(her.dateStr, "2026-10-28");
  assert.equal(her.timeStr, "00:51");
  assert.equal(him.dateStr, "2026-10-27");
  assert.equal(him.timeStr, "23:51");
});

test("A1 方向：她永远比他在前（同一绝对时刻下，时区偏移 +1h）", () => {
  const ms = Date.parse("2026-06-01T00:00:00Z");
  const her = herNow(TZ_HER, ms);
  const him = herNow(TZ_USER, ms);
  const diff = (her.minutes - him.minutes + 1440) % 1440;
  assert.equal(diff, 60);
});

test("A1 周三判定（短课日依赖 weekday）", () => {
  const ms = Date.parse("2026-10-27T15:51:00Z"); // 东京 10-28 周三
  assert.equal(herNow(TZ_HER, ms).weekday, 3);
});
