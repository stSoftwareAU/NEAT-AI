/**
 * The finalisation window check (Issue #4119) and the three ways training
 * finalisation ends: compacted, stopped by the deadline, or returning the
 * input creature (Issue #4394). Deadlines are fixed epoch constants; no clock
 * is read.
 */

import { assert, assertEquals } from "@std/assert";
import { addTag, type TagsInterface } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import {
  finaliseDeadlineStopped,
  finaliseTraining,
  returnInputCreature,
} from "@architecture/training/TrainingTeardown.ts";
import {
  NEWBORN_GRACE_TAG,
  newbornGraceRemaining,
} from "@architecture/NewbornGrace.ts";
import {
  isPastTrainingDeadline,
  TRAINING_TASK_WATCHDOG_GRACE_MS,
} from "@neat/PerTaskTrainingTimeout.ts";
import { initWasmForTests } from "../../_initWasm.ts";

const DEADLINE = 1_800_000_000_000;

Deno.test("finalisation window: open up to deadline plus grace, spent after", () => {
  const edge = DEADLINE + TRAINING_TASK_WATCHDOG_GRACE_MS;
  assertEquals(isPastTrainingDeadline(DEADLINE, DEADLINE), false);
  assertEquals(isPastTrainingDeadline(DEADLINE, edge), false);
  assertEquals(isPastTrainingDeadline(DEADLINE, edge + 1), true);
});

Deno.test("finalisation window: a task with no deadline is never spent", () => {
  assertEquals(isPastTrainingDeadline(0, Number.MAX_SAFE_INTEGER), false);
});

function trainedCreature(): Creature {
  return Creature.fromJSON({
    neurons: [
      { type: "hidden", uuid: "hidden-0", squash: "TANH", bias: 0.3 },
      { type: "hidden", uuid: "hidden-1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.1 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.5 },
      { fromUUID: "hidden-0", toUUID: "hidden-1", weight: 0.8 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 1 },
    ],
    input: 1,
    output: 1,
    forwardOnly: true,
  });
}

function loopFor(creature: Creature) {
  return {
    iteration: 1,
    bestError: 0.5,
    bestTraceJSON: creature.traceJSON(),
    sparseConfig: { traceNeeded: () => true } as never,
  };
}

function finalise(creature: Creature, loop = loopFor(creature)) {
  return finaliseTraining(
    creature,
    loop,
    // deno-lint-ignore no-explicit-any
    { plankConstant: 1e-7 } as any,
    false,
    undefined,
    "full-id",
    () => false,
  );
}

Deno.test("finaliseTraining: a traced creature gets a compacted copy", async () => {
  await initWasmForTests();
  const creature = trainedCreature();
  const loop = loopFor(creature);
  loop.bestTraceJSON.neurons[0].trace = {
    count: 1,
    totalBias: 0,
    totalAdjustedBias: 0,
    hintValue: 0,
    maximumActivation: 1,
    minimumActivation: 0,
  };
  const compact = finalise(creature, loop).compact;
  assert(compact !== undefined);
  // The traced, unused `hidden-0` is folded away, leaving `hidden-1` constant.
  assertEquals(compact.neurons.map((n) => `${n.uuid}:${n.type}`), [
    "hidden-1:constant",
    "output-0:output",
  ]);
  assertEquals(compact.synapses.map((s) => `${s.fromUUID}->${s.toUUID}`), [
    "hidden-1->output-0",
  ]);
});

Deno.test("finaliseTraining: a bias-0 IDENTITY hidden is compacted by the variant fallback", async () => {
  await initWasmForTests();
  const json = trainedCreature().exportJSON();
  json.neurons[0].squash = "IDENTITY";
  json.neurons[0].bias = 0;
  const compact = finalise(Creature.fromJSON(json)).compact;
  assert(compact !== undefined);
  assertEquals(compact.neurons.map((n) => n.uuid), ["hidden-0", "output-0"]);
  assertEquals(
    compact.synapses.map((s) => `${s.fromUUID}->${s.toUUID}@${s.weight}`),
    ["input-0->hidden-0@0.5", "hidden-0->output-0@0.8"],
  );
});

/** A trained creature whose first hidden neuron has two rounds of grace. */
function gracedCreature(): Creature {
  const creature = trainedCreature();
  const neuron = creature.neurons.find((n) => n.uuid === "hidden-0");
  assert(neuron !== undefined);
  addTag(neuron, NEWBORN_GRACE_TAG, "2");
  return creature;
}

function graceOf(
  holder: { neurons: readonly (TagsInterface & { uuid?: string })[] },
  uuid = "hidden-0",
): number {
  const neuron = holder.neurons.find((n) => n.uuid === uuid);
  assert(neuron !== undefined);
  return newbornGraceRemaining(neuron);
}

Deno.test("finaliseDeadlineStopped: returns the trained result without a compacted copy and ages grace", async () => {
  await initWasmForTests();
  const creature = gracedCreature();
  const result = finaliseDeadlineStopped(
    creature,
    loopFor(creature),
    1e-7,
    undefined,
    "stopped-id",
  );
  assertEquals(result.ID, "stopped-id");
  assertEquals(result.error, 0.5);
  assertEquals(result.compact, undefined);
  assertEquals(graceOf(creature), 1);
  assertEquals(graceOf(result.trace), 1);
});

Deno.test("returnInputCreature: no training round completed, so grace does not age", async () => {
  await initWasmForTests();
  const creature = gracedCreature();
  const result = returnInputCreature(creature, undefined, {
    ID: "input-id",
    iteration: 1,
    error: 0.5,
  });
  assertEquals(result.ID, "input-id");
  assertEquals(result.compact, undefined);
  assertEquals(graceOf(creature), 2);
  assertEquals(graceOf(result.trace), 2);
});

/**
 * A creature with an untrained (zero weight) `input-0 -> hidden-1` probe. The
 * grace is on the output, so it does not protect a neuron from compaction.
 */
function probedFixture() {
  const creature = trainedCreature();
  const output = creature.neurons.find((n) => n.uuid === "output-0");
  assert(output !== undefined);
  addTag(output, NEWBORN_GRACE_TAG, "2");
  creature.connect(0, 2, 0);
  const loop = loopFor(creature);
  loop.bestTraceJSON.neurons[0].trace = {
    count: 1,
    totalBias: 0,
    totalAdjustedBias: 0,
    hintValue: 0,
    maximumActivation: 1,
    minimumActivation: 0,
  };
  return { creature, loop, syntheticKeys: new Set(["0-2"]) };
}

function finaliseProbed(
  { creature, loop, syntheticKeys }: ReturnType<typeof probedFixture>,
  expired: boolean,
) {
  return finaliseTraining(
    creature,
    loop,
    // deno-lint-ignore no-explicit-any
    { plankConstant: 1e-7 } as any,
    false,
    syntheticKeys,
    "probed-id",
    () => expired,
  );
}

function edges(
  holder: {
    synapses: readonly {
      fromUUID?: string;
      toUUID?: string;
      weight?: number;
    }[];
  },
): string[] {
  return holder.synapses.map((s) => `${s.fromUUID}->${s.toUUID}@${s.weight}`);
}

const TRAINED_EDGES = [
  "input-0->hidden-0@0.5",
  "hidden-0->hidden-1@0.8",
  "hidden-1->output-0@1",
];

Deno.test("finaliseTraining: a deadline already passed disconnects the untrained synthetic probe (Issue #4489)", async () => {
  await initWasmForTests();
  const fixture = probedFixture();
  const { creature } = fixture;
  const biases = () => creature.exportJSON().neurons.map((n) => n.bias);
  const trainedBiases = biases();
  assert(edges(creature.exportJSON()).includes("input-0->hidden-1@0"));

  const result = finaliseProbed(fixture, true);

  assertEquals(edges(creature.exportJSON()), TRAINED_EDGES);
  assertEquals(edges(result.trace), TRAINED_EDGES);
  assertEquals(biases(), trainedBiases);
  assertEquals(result.compact, undefined);
  assertEquals(result.error, 0.5);
  assertEquals(graceOf(creature, "output-0"), 1);
  assertEquals(graceOf(result.trace, "output-0"), 1);
});

Deno.test("finaliseTraining: with time left, the same probed creature gets a compacted copy (Issue #4489)", async () => {
  await initWasmForTests();
  const result = finaliseProbed(probedFixture(), false);

  assert(result.compact !== undefined);
  assertEquals(result.compact.neurons.map((n) => `${n.uuid}:${n.type}`), [
    "hidden-1:constant",
    "output-0:output",
  ]);
});
