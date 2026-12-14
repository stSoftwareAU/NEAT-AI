/**
 * Issue #4268: the training boundary leaves no exact-zero edge behind.
 *
 * The Rust trainer commits its weight update through `loadFrom`, and training
 * teardown hands the creature to core's narrow `exactZero` mode once. An
 * update that arithmetically cancels a weight to exact zero (or leaves one at zero
 * due to f32 underflow) must not leave that edge on the trained creature. Core
 * owns the prune and its guards; this suite asserts the boundary wired it.
 */

import { assertEquals, assertFalse } from "@std/assert";
import { Creature } from "@creature";
import { finaliseTraining } from "@architecture/training/TrainingTeardown.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import type { TrainingLoopResult } from "@architecture/training/TrainingLoop.ts";
import { initWasmForTests } from "../../_initWasm.ts";

/** True for the exact zeros core's mode removes: +0, -0 and f32 underflow. */
function isExactZero(weight: number): boolean {
  return Object.is(weight, -0) || weight === 0 || Math.fround(weight) === 0;
}

/**
 * A trained creature whose second inbound synapse cancelled to exact zero, as
 * a backprop weight update can.
 */
function trainedCreature(): Creature {
  return Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-0", squash: "TANH", bias: 0.2 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "hidden-0", weight: 0.25 - 0.25 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 1 },
    ],
  });
}

Deno.test("Issue #4268: training teardown removes an edge the weight update left at exact zero", async () => {
  await initWasmForTests();
  const creature = trainedCreature();
  const loop: TrainingLoopResult = {
    iteration: 2,
    bestError: 0.125,
    bestCreatureJSON: creature.exportJSON(),
    bestTraceJSON: creature.traceJSON(),
    timedOut: false,
  };

  finaliseTraining(
    creature,
    loop,
    createBackPropagationConfig({ plankConstant: 1e-7 }),
    2,
    false,
    undefined,
    "exact-zero-task",
    { skipCompaction: true },
  );

  assertFalse(
    creature.synapses.some((synapse) => isExactZero(synapse.weight)),
    "no exact-zero edge survives the training boundary",
  );
  assertEquals(
    creature.synapses.length,
    2,
    "only the cancelled edge was removed",
  );
});

Deno.test("Issue #4268: the training boundary keeps a creature with no exact-zero edge unchanged", async () => {
  await initWasmForTests();
  const creature = trainedCreature();
  // Drop the cancelled edge: core answers noOp and the trained creature must
  // be exactly what the weight update committed.
  creature.synapses.splice(1, 1);
  const beforeTraining = creature.exportJSON();
  const loop: TrainingLoopResult = {
    iteration: 1,
    bestError: 0.125,
    bestCreatureJSON: beforeTraining,
    bestTraceJSON: creature.traceJSON(),
    timedOut: false,
  };

  finaliseTraining(
    creature,
    loop,
    createBackPropagationConfig({ plankConstant: 1e-7 }),
    1,
    false,
    undefined,
    "clean-task",
    { skipCompaction: true },
  );

  assertEquals(
    creature.exportJSON(),
    beforeTraining,
    "a clean trained creature is untouched",
  );
});
