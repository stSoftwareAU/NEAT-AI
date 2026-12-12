/**
 * Test finite value protections for observations, weights, biases, and activations.
 *
 * Issue #1314 - All observations, weights, biases & activations must be finite.
 *
 * These tests verify that the system properly handles and prevents non-finite values
 * (Infinity, -Infinity, NaN) from propagating through the network during training.
 */

import { assertEquals, assertThrows } from "@std/assert";
import { Creature } from "@creature";
import { NeuronState } from "@architecture/CreatureState.ts";

/**
 * Tests for NeuronState.traceActivation finite value protection.
 * The traceActivation method must handle non-finite activation values gracefully.
 */
Deno.test("NeuronState.traceActivation - handles Infinity gracefully", () => {
  const ns = new NeuronState();

  // This should NOT corrupt the state
  ns.traceActivation(Infinity);

  // After tracing non-finite value, the totals should remain usable
  // (either skipped, clamped, or handled appropriately)
  assertEquals(
    Number.isFinite(ns.totalActivation),
    true,
    "totalActivation should remain finite after tracing Infinity",
  );
});

Deno.test("NeuronState.traceActivation - handles -Infinity gracefully", () => {
  const ns = new NeuronState();

  ns.traceActivation(-Infinity);

  assertEquals(
    Number.isFinite(ns.totalActivation),
    true,
    "totalActivation should remain finite after tracing -Infinity",
  );
});

Deno.test("NeuronState.traceActivation - handles NaN gracefully", () => {
  const ns = new NeuronState();

  ns.traceActivation(NaN);

  assertEquals(
    Number.isFinite(ns.totalActivation),
    true,
    "totalActivation should remain finite after tracing NaN",
  );
});

/**
 * Test that training data validation catches non-finite observations.
 */
Deno.test("Training - rejects non-finite input observations", () => {
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "IDENTITY" }],
  });

  // Attempting to activate with Infinity should be rejected
  assertThrows(
    () => {
      const input = new Float32Array([Infinity, 0.5]);
      creature.activate(input);
    },
    Error,
    "finite",
    "Should reject non-finite input observations",
  );
});

Deno.test("Training - rejects NaN input observations", () => {
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "IDENTITY" }],
  });

  assertThrows(
    () => {
      const input = new Float32Array([NaN, 0.5]);
      creature.activate(input);
    },
    Error,
    "finite",
    "Should reject NaN input observations",
  );
});
