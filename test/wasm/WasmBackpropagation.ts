/**
 * WASM Backpropagation Integration Tests
 *
 * Issue #1143 - WASM Migration Phase 11: Integrate WASM activation methods into backpropagation
 * Issue #1236 - Remove useJs parameter and JS activation fallback paths
 * Issue #1241 - Final cleanup: WASM is unconditional, no feature flags
 *
 * These tests verify that the WASM wrapper functions produce correct results
 * used by the trace and discovery paths.
 */

import { assert, assertAlmostEquals } from "@std/assert";
import { Activations } from "@methods/activations/Activations.ts";
import {
  calculateError,
  initWasmActivation,
  isWasmActivationAvailable,
  isWasmSquashSupported,
  safeZoneAdjustment,
  squash,
  unSquash,
} from "@wasm/mod.ts";

// Tolerance for floating point comparisons (WASM uses f32, JS uses f64)
const TOLERANCE = 1e-5;

// Initialise WASM before tests
Deno.test({
  name: "WASM Backpropagation: Module initialisation",
  async fn() {
    const result = await initWasmActivation();
    assert(result, "WASM module should initialise successfully");
    assert(isWasmActivationAvailable(), "WASM should be available after init");
  },
});

Deno.test({
  name: "WASM Backpropagation: isWasmSquashSupported",
  fn() {
    // Test supported squash functions
    assert(isWasmSquashSupported("TANH"), "TANH should be supported");
    assert(isWasmSquashSupported("ReLU"), "ReLU should be supported");
    assert(isWasmSquashSupported("LOGISTIC"), "LOGISTIC should be supported");
    assert(isWasmSquashSupported("GELU"), "GELU should be supported");
    assert(isWasmSquashSupported("SELU"), "SELU should be supported");
    assert(isWasmSquashSupported("ELU"), "ELU should be supported");
    assert(isWasmSquashSupported("Mish"), "Mish should be supported");
    assert(isWasmSquashSupported("Swish"), "Swish should be supported");
    assert(isWasmSquashSupported("IDENTITY"), "IDENTITY should be supported");

    // Test aggregate functions
    assert(isWasmSquashSupported("MINIMUM"), "MINIMUM should be supported");
    assert(isWasmSquashSupported("MAXIMUM"), "MAXIMUM should be supported");
    assert(isWasmSquashSupported("IF"), "IF should be supported");
  },
});

Deno.test({
  name: "WASM Backpropagation: squash function produces correct results",
  fn() {
    // Test various squash functions against known reference values
    const testCases = [
      { name: "TANH", value: 0.5, jsRef: Math.tanh(0.5) },
      { name: "ReLU", value: 0.5, jsRef: 0.5 },
      { name: "ReLU", value: -0.5, jsRef: 0 },
      { name: "LOGISTIC", value: 0.0, jsRef: 0.5 },
      { name: "IDENTITY", value: 1.23, jsRef: 1.23 },
    ];

    for (const tc of testCases) {
      const result = squash(tc.name, tc.value);

      assertAlmostEquals(
        result,
        tc.jsRef,
        TOLERANCE,
        `squash ${tc.name}(${tc.value}) should match expected`,
      );
    }
  },
});

Deno.test({
  name: "WASM Backpropagation: unSquash function produces correct results",
  fn() {
    // Test unSquash for squash functions that support it
    const testCases = [
      { name: "TANH", activation: 0.5 },
      { name: "LOGISTIC", activation: 0.7 },
      { name: "IDENTITY", activation: 1.23 },
    ];

    for (const tc of testCases) {
      const result = unSquash(tc.name, tc.activation);

      assert(
        Number.isFinite(result),
        `unSquash ${tc.name}(${tc.activation}) should be finite`,
      );

      // Round-trip test: squash(unSquash(a)) ≈ a
      const roundTrip = squash(tc.name, result);
      assertAlmostEquals(
        roundTrip,
        tc.activation,
        TOLERANCE,
        `Round-trip ${tc.name}: squash(unSquash(${tc.activation}))`,
      );
    }
  },
});

Deno.test({
  name: "WASM Backpropagation: calculateError function produces finite results",
  fn() {
    // Test calculateError for various squash functions
    const testCases = [
      {
        name: "TANH",
        currentActivation: 0.5,
        targetActivation: 0.7,
        currentValue: 0.549,
      },
      {
        name: "ReLU",
        currentActivation: 0.5,
        targetActivation: 0.8,
        currentValue: 0.5,
      },
      {
        name: "LOGISTIC",
        currentActivation: 0.5,
        targetActivation: 0.6,
        currentValue: 0.0,
      },
    ];

    for (const tc of testCases) {
      const result = calculateError(
        tc.name,
        tc.currentActivation,
        tc.targetActivation,
        tc.currentValue,
      );

      assert(
        Number.isFinite(result),
        `calculateError ${tc.name} should be finite, got ${result}`,
      );

      // Error should be non-zero when target != current
      assert(
        result !== 0,
        `calculateError ${tc.name} should be non-zero when target != current`,
      );
    }
  },
});

Deno.test({
  name:
    "WASM Backpropagation: safeZoneAdjustment function produces valid results",
  fn() {
    // Test safeZoneAdjustment for various squash functions
    const testCases = [
      { name: "TANH", rawInput: 0.0, error: 0.1 }, // In safe zone
      { name: "TANH", rawInput: 5.0, error: 0.1 }, // Near saturation
      { name: "LOGISTIC", rawInput: 0.0, error: 0.1 }, // In safe zone
      { name: "LOGISTIC", rawInput: 10.0, error: 0.1 }, // Saturated
      { name: "ReLU", rawInput: 0.5, error: 0.1 }, // Active
      { name: "ReLU", rawInput: -0.5, error: 0.1 }, // Dead
    ];

    for (const tc of testCases) {
      const result = safeZoneAdjustment(
        tc.name,
        tc.rawInput,
        tc.error,
        1.0,
      );

      // Result should be in [0, 1] range
      assert(result >= 0, "safeZoneAdjustment should be >= 0");
      assert(result <= 1, "safeZoneAdjustment should be <= 1");
    }
  },
});

Deno.test({
  name:
    "WASM Backpropagation: All standard squash functions work with WASM wrapper",
  fn() {
    const supportedSquashes = [
      "IDENTITY",
      "ReLU",
      "ReLU6",
      "LeakyReLU",
      "SELU",
      "ELU",
      "LOGISTIC",
      "TANH",
      "HARD_TANH",
      "SOFTSIGN",
      "Softplus",
      "Swish",
      "Mish",
      "GELU",
      "SINE",
      "Cosine",
      "TAN",
      "ArcTan",
      "GAUSSIAN",
      "BENT_IDENTITY",
      "BIPOLAR_SIGMOID",
      "BIPOLAR",
      "STEP",
      "COMPLEMENT",
      "ABSOLUTE",
      "SQUARE",
      "Cube",
      "SQRT",
      "StdInverse",
      "Exponential",
      "LogSigmoid",
      "ISRU",
    ];

    for (const squashName of supportedSquashes) {
      // Test that squash produces finite results
      const testValue = 0.5;
      const result = squash(squashName, testValue);

      assert(
        Number.isFinite(result),
        `squash ${squashName}(${testValue}) should be finite, got ${result}`,
      );

      // Test safeZoneAdjustment if the JS implementation has it
      const jsSquash = Activations.find(squashName);
      if (jsSquash.safeZoneAdjustment) {
        const safeResult = safeZoneAdjustment(
          squashName,
          testValue,
          0.1,
          1.0,
        );
        assert(
          Number.isFinite(safeResult),
          `safeZoneAdjustment ${squashName} should be finite`,
        );
        assert(
          safeResult >= 0 && safeResult <= 1,
          `safeZoneAdjustment ${squashName} should be in [0,1]`,
        );
      }
    }
  },
});
