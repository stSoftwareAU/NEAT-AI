/**
 * Tests for cost → output squash coupling (Issue #2793).
 *
 * Acceptance criteria covered:
 *  - Multi-output classification cost (CROSS_ENTROPY) ⇒ SOFTMAX outputs.
 *  - Single-output probability (BINARY_CROSS_ENTROPY) ⇒ LOGISTIC outputs.
 *  - Margin classifier (HINGE) ⇒ TANH outputs.
 *  - Regression (MSE / MAE / unknown) ⇒ undefined (preserves the legacy
 *    random-per-output behaviour the rest of the project relies on).
 */
import { assertEquals } from "@std/assert";
import "@wasm/WasmAutoInit.ts";
import { wasmCostOutputSquash } from "@wasm/WasmStandaloneFunctions.ts";

Deno.test("output squash - CROSS_ENTROPY with >=2 outputs uses SOFTMAX", () => {
  assertEquals(wasmCostOutputSquash("CROSS_ENTROPY", 10), "SOFTMAX");
  assertEquals(wasmCostOutputSquash("CROSS_ENTROPY", 2), "SOFTMAX");
});

Deno.test("output squash - CROSS_ENTROPY with single output falls back to LOGISTIC", () => {
  assertEquals(wasmCostOutputSquash("CROSS_ENTROPY", 1), "LOGISTIC");
});

Deno.test("output squash - BINARY_CROSS_ENTROPY uses LOGISTIC", () => {
  assertEquals(wasmCostOutputSquash("BINARY_CROSS_ENTROPY", 1), "LOGISTIC");
  // Multi-output independent binary tasks also use LOGISTIC.
  assertEquals(wasmCostOutputSquash("BINARY_CROSS_ENTROPY", 5), "LOGISTIC");
});

Deno.test("output squash - HINGE uses TANH (bounded bipolar)", () => {
  assertEquals(wasmCostOutputSquash("HINGE", 1), "TANH");
});

Deno.test("output squash - MSE/MAE leave the output squash unset", () => {
  // MSE and MAE expect unbounded linear-ish outputs; the caller may pick
  // IDENTITY or fall back to the existing random-per-output behaviour. We
  // do not force an activation so the regression path is unchanged.
  assertEquals(wasmCostOutputSquash("MSE", 1), undefined);
  assertEquals(wasmCostOutputSquash("MAE", 1), undefined);
});

Deno.test("output squash - unknown / undefined cost leaves output squash unset", () => {
  assertEquals(wasmCostOutputSquash(undefined, 10), undefined);
  assertEquals(wasmCostOutputSquash("CUSTOM_COST", 10), undefined);
});

Deno.test("output squash - zero/invalid output count returns undefined", () => {
  assertEquals(wasmCostOutputSquash("CROSS_ENTROPY", 0), undefined);
  assertEquals(wasmCostOutputSquash("CROSS_ENTROPY", -1), undefined);
});
