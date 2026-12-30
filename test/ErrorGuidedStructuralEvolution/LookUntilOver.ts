import { assertEquals, assertThrows } from "@std/assert";
import { lookUntilOver } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";

/** Follows a search that gave up a step which still runs for `looks` looks. */
function follow(looks: number) {
  const seen = { looks: 0, left: 0 };
  lookUntilOver(() => ++seen.looks <= looks, () => seen.left++);
  return seen;
}

Deno.test("A search that left nothing behind is over at the first look", () => {
  assertEquals(follow(0), { looks: 1, left: 1 });
});

Deno.test("A step that a search gave up is looked after until it ends", async () => {
  const seen = follow(2);
  assertEquals(seen, { looks: 1, left: 0 });
  const until = performance.now() + 20_000;
  while (seen.left === 0 && performance.now() < until) {
    // deno-lint-ignore no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assertEquals(seen, { looks: 3, left: 1 });
});

Deno.test("A look that fails holds nobody up", () => {
  let left = 0;
  assertThrows(
    () =>
      lookUntilOver(() => {
        throw new Error("no library");
      }, () => left++),
    Error,
    "no library",
  );
  assertEquals(left, 1);
});
