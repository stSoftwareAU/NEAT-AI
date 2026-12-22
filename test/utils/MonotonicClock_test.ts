import { assert, assertEquals } from "@std/assert";
import { stub } from "@std/testing/mock";
import { monotonicMs } from "@utils/MonotonicClock.ts";

Deno.test("monotonicMs: whole milliseconds that never go backwards when the wall clock does", () => {
  const realNow = Date.now.bind(Date);
  let offsetMs = 0;
  const nowStub = stub(Date, "now", () => {
    offsetMs -= 705;
    return realNow() + offsetMs;
  });
  try {
    let previous = monotonicMs();
    for (let i = 0; i < 100; i++) {
      Date.now();
      const current = monotonicMs();
      assertEquals(Number.isInteger(current), true);
      assert(current >= previous, `went back from ${previous} to ${current}`);
      previous = current;
    }
  } finally {
    nowStub.restore();
  }
});
