/**
 * The biased squash draw must only offer squashes that evolution may select
 * (and that the Rust scorer understands), never the retired ones.
 */
import { assert, assertEquals } from "@std/assert";
import { uniqueSquashCandidates } from "@mutate/ModSquash.ts";
import { Activations } from "@methods/activations/Activations.ts";

Deno.test("uniqueSquashCandidates omits retired squashes", () => {
  const names = uniqueSquashCandidates(undefined);
  for (const retired of ["HYPOT", "HYPOTv2", "SOFTMAX"]) {
    assert(!names.includes(retired), `${retired} must not be a candidate`);
  }
  assert(names.includes("TANH"), "selectable squashes stay candidates");
});

Deno.test("uniqueSquashCandidates excludes the current squash", () => {
  assertEquals(uniqueSquashCandidates("TANH").includes("TANH"), false);
});

Deno.test("uniqueSquashCandidates offers only squashes with a mutation probability", () => {
  const selectable = new Set(
    Activations.list().filter((a) => a.mutationProbability > 0).map((a) =>
      a.getName()
    ),
  );
  for (const name of uniqueSquashCandidates(undefined)) {
    assert(selectable.has(name), `${name} is not selectable`);
  }
});
