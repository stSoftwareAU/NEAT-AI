import { assertEquals } from "@std/assert";
import { createCooperativeYield } from "@neat/EvolutionWork.ts";

Deno.test("short work shares a task turn, then yields again when its time slice is consumed", async () => {
  let elapsed = 0;
  const submitted: number[] = [];
  const cooperate = createCooperativeYield(() => elapsed, () => {
    submitted.push(elapsed);
    return Promise.resolve();
  });
  for (let i = 0; i < 100; i++) {
    // deno-lint-ignore no-await-in-loop
    await cooperate();
  }
  assertEquals(submitted, [0]);
  elapsed = 9;
  await cooperate();
  assertEquals(submitted, [0]);
  elapsed = 10;
  await cooperate();
  assertEquals(submitted, [0, 10]);
  elapsed = 25;
  await cooperate();
  assertEquals(submitted, [0, 10, 25]);
});
