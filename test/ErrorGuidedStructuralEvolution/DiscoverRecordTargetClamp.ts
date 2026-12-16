/**
 * `record()` clamps the requested activation with the squash class's
 * `range.limit` before computing the discovery error (Issue #4295).
 *
 * The class clamp and neat-core's `limitRange` differ: STEP and BIPOLAR snap
 * a request to their output levels, and Cube is bounded at ±1e6, where
 * `limitRange` passes those values through. The clamped target feeds
 * `calculateError`. For STEP that changes the recorded discovery error, so
 * these cases pin it. For BIPOLAR and Cube, neat-core's `calculateError`
 * returns the same error either way (1.5 and the ±100 clamp), so `record()`
 * shows no difference to test.
 */
import {
  assertAlmostEquals,
  assertEquals,
  assertExists,
  assertNotEquals,
} from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Creature } from "@creature";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { SparseConfig } from "@propagate/sparse/SparseConfig.ts";
import { calculateError } from "@wasm/ActivationMethods.ts";
import { initWasmForTests } from "../_initWasm.ts";

function singleOutputCreature(squash: string, bias: number): Creature {
  const creatureJSON: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { uuid: "output-0", type: "output", squash, bias },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
    ],
  };
  return Creature.fromJSON(creatureJSON);
}

function recordedError(
  creature: Creature,
  input: number,
  requested: number,
): number {
  const config = createBackPropagationConfig({
    sparseRatio: 1,
    disableRandomSamples: true,
    generations: 0,
  });
  const sparseConfig = new SparseConfig(creature.exportJSON(), config);
  creature.activateAndTrace(new Float32Array([input]), false, sparseConfig);
  const discoverMap = creature.record(new Float32Array([requested]));
  const output = creature.neurons[creature.neurons.length - 1];
  const record = discoverMap.get(output.id);
  assertExists(record, "expected a discovery record for output-0");
  assertExists(record.errors[0], "expected a recorded error");
  return record.errors[0];
}

Deno.test("record - STEP snaps a fractional request to its upper level", async () => {
  await initWasmForTests();
  // value = bias -0.5 + 1 * 0 = -0.5, so STEP's activation is 0.
  const creature = singleOutputCreature("STEP", -0.5);
  const error = recordedError(creature, 0, 0.3);

  // Requested 0.3 snaps to 1: the error is the one for target 1 (1.5), not
  // the one for the unclamped 0.3 target (0.8).
  assertAlmostEquals(error, calculateError("STEP", 0, 1, -0.5), 1e-6);
  assertAlmostEquals(error, 1.5, 1e-6);
});

Deno.test("record - STEP snaps a request at its current level to no error", async () => {
  await initWasmForTests();
  // value = bias 0.5, so STEP's activation is already 1.
  const creature = singleOutputCreature("STEP", 0.5);
  const error = recordedError(creature, 0, 0.3);

  // Requested 0.3 snaps to 1, the current activation, so there is nothing to
  // record. An unclamped 0.3 target would record a non-zero error.
  assertEquals(error, 0);
  assertNotEquals(calculateError("STEP", 1, 0.3, 0.5), 0);
});
