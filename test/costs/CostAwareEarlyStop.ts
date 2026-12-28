/**
 * Unit tests for the cost-aware `targetError` early-stop / champion comparison
 * helpers used by `evolveDir`. Issue #2787.
 *
 * The point of these helpers is that a `0.1` `CROSS_ENTROPY` (a unit-range
 * classification metric) and a `0.1` `MSE` (an unbounded
 * regression metric) are no longer treated on the same fixed scale. The
 * helpers consult the cost descriptor (Issue #2786) and apply the threshold
 * in the cost's natural range.
 *
 * For custom JS costs (`OTHER`), the helpers fall back to the legacy
 * `error <= targetError` / `score > bestScore` behaviour as a regression
 * guard.
 */

import { assertEquals } from "@std/assert";
import "@wasm/WasmAutoInit.ts";
import {
  wasmCostShouldStopEarly,
  wasmIsBetterChampion,
} from "@wasm/WasmStandaloneFunctions.ts";

Deno.test("early stop - CROSS_ENTROPY stops on its unit scale", () => {
  // Unit-range cost: stop when error meets the in-range threshold.
  assertEquals(wasmCostShouldStopEarly(0.10, 0.10, "CROSS_ENTROPY"), true);
  assertEquals(wasmCostShouldStopEarly(0.11, 0.10, "CROSS_ENTROPY"), false);
});

Deno.test("early stop - unit-range targetError above 1.0 defers to other stop criteria", () => {
  // CROSS_ENTROPY is bounded in [0, 1]. A targetError of 2.0 is
  // nonsensical on the unit scale and the cost-aware helper refuses to
  // stop on it — the run defers to `iterations` / `timeoutMinutes` rather
  // than halting on a fat-fingered threshold.
  assertEquals(wasmCostShouldStopEarly(0.5, 2.0, "CROSS_ENTROPY"), false);
  assertEquals(wasmCostShouldStopEarly(1.0, 2.0, "CROSS_ENTROPY"), false);
  // Within-range thresholds still work normally.
  assertEquals(wasmCostShouldStopEarly(0.5, 0.5, "CROSS_ENTROPY"), true);
  assertEquals(wasmCostShouldStopEarly(0.5, 0.4, "CROSS_ENTROPY"), false);
});

Deno.test("early stop - MSE is unbounded; threshold passes through", () => {
  // MSE can exceed 1.0. A targetError of 2.0 means "stop when MSE <= 2.0".
  assertEquals(wasmCostShouldStopEarly(2.5, 2.0, "MSE"), false);
  assertEquals(wasmCostShouldStopEarly(2.0, 2.0, "MSE"), true);
  assertEquals(wasmCostShouldStopEarly(0.001, 2.0, "MSE"), true);
});

Deno.test("early stop - calibrated thresholds: CROSS_ENTROPY vs MSE at targetError=1.5", () => {
  // Same user-supplied `targetError = 1.5`, different cost-aware behaviour.
  // For CROSS_ENTROPY (unit), 1.5 is clamped to 1.0, so error=0.5
  // does NOT trigger early stop.
  assertEquals(wasmCostShouldStopEarly(0.5, 1.5, "CROSS_ENTROPY"), false);
  // For MSE (unbounded), 1.5 is a legitimate threshold and error=0.5
  // DOES trigger early stop.
  assertEquals(wasmCostShouldStopEarly(0.5, 1.5, "MSE"), true);
});

Deno.test("early stop - HINGE (signed_unit margin) accepts any positive threshold", () => {
  assertEquals(wasmCostShouldStopEarly(0.0, 0.1, "HINGE"), true);
  assertEquals(wasmCostShouldStopEarly(0.2, 0.1, "HINGE"), false);
});

Deno.test("early stop - positive-range costs reject negative thresholds", () => {
  // MAPE / MSLE error >= 0; a negative threshold means "never stop", not
  // "always stop".
  assertEquals(wasmCostShouldStopEarly(0.0, -1, "MAPE"), false);
  assertEquals(wasmCostShouldStopEarly(0.0, 0, "MAPE"), true);
});

Deno.test("early stop - OTHER (custom JS cost) preserves legacy behaviour", () => {
  // Regression guard from Issue #2787 acceptance criteria.
  assertEquals(wasmCostShouldStopEarly(0.05, 0.1, "MY_CUSTOM_COST"), true);
  assertEquals(wasmCostShouldStopEarly(0.15, 0.1, "MY_CUSTOM_COST"), false);
  // No clamping: a targetError of 2.0 on an unknown cost just acts as the
  // raw comparator.
  assertEquals(wasmCostShouldStopEarly(1.5, 2.0, "MY_CUSTOM_COST"), true);
  // undefined cost name behaves like a custom cost (legacy behaviour).
  assertEquals(wasmCostShouldStopEarly(0.05, 0.1, undefined), true);
});

Deno.test("champion - the higher score wins, and a tie keeps the champion", () => {
  assertEquals(wasmIsBetterChampion(0.9, 0.8), true);
  assertEquals(wasmIsBetterChampion(0.8, 0.9), false);
  assertEquals(wasmIsBetterChampion(0.9, 0.9), false);
});

Deno.test("champion - NaN never wins", () => {
  assertEquals(wasmIsBetterChampion(Number.NaN, 0.5), false);
  assertEquals(wasmIsBetterChampion(0.5, Number.NaN), true);
});
