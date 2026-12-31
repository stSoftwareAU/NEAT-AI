/**
 * WASM Ownership Recovery Tests
 *
 * Issue #2207 - Verify that WASM activation handles ownership errors
 * gracefully. When a WASM function panics (RuntimeError: unreachable),
 * the Rust borrow counter may not be decremented, leaving the
 * CompiledNetwork in a permanently borrowed state. Subsequent calls to
 * free() must not propagate the ownership error — instead, the
 * activation should be invalidated and the JS reference released for GC.
 *
 * These tests verify both normal disposal behaviour and recovery from
 * real WASM traps that leave the borrow count dangling.
 */

import { assertEquals, assertThrows } from "@std/assert";
import { Creature } from "@creature";
import { WasmError } from "@errors/WasmError.ts";
import { WasmCreatureActivation } from "@wasm/WasmActivation.ts";
import { compileCreatureToWasm } from "@wasm/CompileToWasm.ts";
import { initWasmActivation } from "@wasm/WasmModuleLoader.ts";

await initWasmActivation();

function createTestCreature(): Creature {
  const creature = new Creature(2, 1);
  creature.fix();
  return creature;
}

function createActivation(): WasmCreatureActivation {
  const creature = createTestCreature();
  const compiled = compileCreatureToWasm(creature);
  const activation = WasmCreatureActivation.create(compiled);
  if (!activation) throw new Error("Failed to create WasmCreatureActivation");
  return activation;
}

/**
 * Asks for more outputs than the network has neurons, which panics in WASM. The
 * borrow that wasm-bindgen counts is left behind, because nothing runs any more
 * that would give it back.
 */
function triggerWasmTrap(activation: WasmCreatureActivation) {
  const { network } = activation as unknown as {
    network: { activate(input: Float32Array, outputs: number): Float32Array };
  };
  assertThrows(() => network.activate(new Float32Array(2), 100));
}

// ── Normal disposal tests ─────────────────────────────────────────────

Deno.test("WasmOwnershipRecovery: free is idempotent — multiple calls do not throw", () => {
  const activation = createActivation();
  activation.free();
  // Second free should be a no-op, not an error
  activation.free();
  activation.free();
});

Deno.test("WasmOwnershipRecovery: after free, neurons and synapses return zero", () => {
  const activation = createActivation();
  activation.free();
  assertEquals(activation.neurons, 0, "neurons should be 0 after free");
  assertEquals(activation.synapses, 0, "synapses should be 0 after free");
});

Deno.test("WasmOwnershipRecovery: Symbol.dispose frees without throwing", () => {
  const activation = createActivation();
  activation[Symbol.dispose]();
  // Should be freed — activate should throw ACTIVATION_FAILED
  assertThrows(
    () => activation.activate(new Float32Array([0.5, 0.3])),
    WasmError,
  );
});

Deno.test("WasmOwnershipRecovery: Creature.dispose handles WASM cleanup without throwing", () => {
  const creature = createTestCreature();
  const input = new Float32Array([0.5, 0.3]);
  creature.activate(input);
  creature.dispose();
  assertEquals(creature.neurons.length, 0);
  assertEquals(creature.synapses.length, 0);
});

Deno.test("WasmOwnershipRecovery: Creature.clearState disposes WASM and allows reuse", () => {
  const creature = createTestCreature();
  const input = new Float32Array([0.5, 0.3]);
  creature.activate(input);
  creature.clearState();
  const output = creature.activate(input);
  assertEquals(output.length, 1, "should produce 1 output after clearState");
});

Deno.test("WasmOwnershipRecovery: double Creature.dispose does not throw", () => {
  const creature = createTestCreature();
  creature.activate(new Float32Array([0.5, 0.3]));
  creature.dispose();
  creature.dispose();
});

// ── WASM trap recovery tests ──────────────────────────────────────────

Deno.test("WasmOwnershipRecovery: free() recovers after WASM trap leaves borrow dangling", () => {
  const activation = createActivation();

  triggerWasmTrap(activation);

  // Critical: free() must not throw even though the CompiledNetwork's
  // wasm-bindgen borrow count is stuck at 1. Before the fix, this threw:
  //   "attempted to take ownership of Rust value while it was borrowed"
  activation.free();

  assertThrows(
    () => activation.activate(new Float32Array([0.5, 0.3])),
    WasmError,
  );
});

Deno.test("WasmOwnershipRecovery: double free after WASM trap is safe", () => {
  const activation = createActivation();
  triggerWasmTrap(activation);

  activation.free();
  activation.free();

  assertEquals(activation.neurons, 0, "Should report 0 neurons after free");
});

Deno.test("WasmOwnershipRecovery: Symbol.dispose works after WASM trap", () => {
  const activation = createActivation();
  triggerWasmTrap(activation);

  activation[Symbol.dispose]();

  assertThrows(
    () => activation.activate(new Float32Array([0.5, 0.3])),
    WasmError,
  );
});

Deno.test("WasmOwnershipRecovery: a call after a WASM trap gives the activation up", () => {
  const activation = createActivation();
  triggerWasmTrap(activation);

  // The borrow that is left behind makes the next call fail as well.
  assertThrows(() => activation.activate(new Float32Array([0.5, 0.3])));
  assertEquals(activation.neurons, 0);
  activation.free();
});
