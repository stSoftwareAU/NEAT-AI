import { assertEquals } from "@std/assert";
import { createCooperativeYield } from "@neat/EvolutionWork.ts";

/** Queue a timer and report whether it has been serviced yet. */
function queueTimer(): { fired: () => boolean; done: Promise<void> } {
  let fired = false;
  const done = new Promise<void>((resolve) =>
    setTimeout(() => {
      fired = true;
      resolve();
    }, 0)
  );
  return { fired: () => fired, done };
}

Deno.test("a cooperative yield services a queued timer before work continues", async () => {
  const cooperate = createCooperativeYield();
  const timer = queueTimer();
  await cooperate();
  assertEquals(timer.fired(), true);
  await timer.done;
});

Deno.test("a consumed time slice services a timer queued during the work", async () => {
  let elapsed = 0;
  const cooperate = createCooperativeYield(() => elapsed);
  await cooperate();

  // Work inside the slice runs on without waiting for the event loop.
  elapsed = 5;
  const early = queueTimer();
  await cooperate();
  assertEquals(early.fired(), false);

  // Once the slice is spent the next boundary lets the queued timer run.
  elapsed = 20;
  await cooperate();
  assertEquals(early.fired(), true);
  await early.done;
});
