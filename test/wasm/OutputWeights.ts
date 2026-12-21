/** The published core ABI, exercised through the real WASM bundle. */
import { assertEquals, assertStringIncludes } from "@std/assert";

const bundle = await import("../../wasm_activation/pkg/wasm_activation.js");
await bundle.default();
const validate = (bundle as unknown as {
  validate_output_weights: (weights: Float32Array, outputs: number) => string;
}).validate_output_weights;

Deno.test("core output weights: count and numeric failures cross the WASM boundary", () => {
  assertEquals(JSON.parse(validate(new Float32Array([1, 0.5]), 2)), {
    ok: true,
  });
  // Core supports zero-output calculations; configuration lists must be non-empty.
  assertEquals(JSON.parse(validate(new Float32Array(), 0)), { ok: true });
  for (const [weights, outputs] of [[[], 1], [[1], 2], [[1, 2], 1]] as const) {
    const result = JSON.parse(validate(new Float32Array(weights), outputs));
    assertEquals(result.ok, false);
    assertEquals(result.kind, "wrongCount");
    assertEquals(result.weights, weights.length);
    assertEquals(result.outputs, outputs);
    assertStringIncludes(result.message, "give exactly one weight per output");
  }
  for (
    const bad of [0, -0, -1, NaN, Infinity, -Infinity, 2 ** -150, 2 ** 128]
  ) {
    const result = JSON.parse(validate(new Float32Array([1, bad]), 2));
    assertEquals(result.ok, false);
    assertEquals(result.kind, "notPositive");
    assertEquals(result.index, 1);
    assertStringIncludes(result.message, "positive, finite number");
  }
  assertEquals(
    JSON.parse(
      validate(new Float32Array([2 ** -149, 3.4028234663852886e38]), 2),
    ),
    { ok: true },
  );
});
