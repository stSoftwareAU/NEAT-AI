/**
 * SubBackCon removes a connection from a later neuron to an earlier one
 * (`from > to`), and only such a connection (Issue #4464).
 */
import { assert, assertEquals, assertFalse } from "@std/assert";
import { Creature } from "@creature";
import { SubBackCon } from "@mutate/SubBackCon.ts";
import { creatureValidate } from "@architecture/CreatureValidate.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import {
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

type Synapse = {
  from: number;
  to: number;
  weight: number;
  type?: "condition" | "positive" | "negative";
  frozen?: boolean;
};

/** Two inputs, `hidden` neurons from index 2, then one output. */
function build(synapses: Synapse[], squashes = ["LOGISTIC", "LOGISTIC"]) {
  const creature = Creature.fromJSON({
    neurons: [
      ...squashes.map((squash, i) => ({
        type: "hidden" as const,
        squash,
        bias: 0.5 - i * 0.2,
        index: 2 + i,
      })),
      {
        type: "output" as const,
        squash: "LOGISTIC",
        bias: 0.1,
        index: 2 + squashes.length,
      },
    ],
    synapses,
    input: 2,
    output: 1,
  });
  creatureValidate(creature);
  return creature;
}

/** Hidden 2 and 3 joined both ways; neither is stranded by losing either. */
function bothWays(): Synapse[] {
  return [
    { from: 0, to: 2, weight: 1.0 },
    { from: 1, to: 3, weight: 0.9 },
    { from: 2, to: 3, weight: 0.7 },
    { from: 2, to: 4, weight: 0.8 },
    { from: 3, to: 2, weight: 0.6 },
    { from: 3, to: 4, weight: 0.4 },
  ];
}

/** `from>to/role=weight` of every synapse. */
function wiring(creature: Creature): string[] {
  return creature.synapses.map((s) =>
    `${s.from}>${s.to}/${s.type ?? ""}=${s.weight}`
  );
}

function backward(creature: Creature) {
  return creature.synapses.filter((s) => s.from > s.to);
}

function withDraw<T>(draw: number, body: () => T): T {
  const generator = getRandomNumberGenerator();
  setRandomNumberGenerator({ ...generator, random: () => draw });
  try {
    return body();
  } finally {
    setRandomNumberGenerator(generator);
  }
}

/** Nothing to remove: answers false and leaves the creature as it was. */
function assertLeftAlone(creature: Creature, focusList?: number[]) {
  const before = creature.exportJSON();
  const mutator = new SubBackCon(creature);

  assertFalse(mutator.mutate(focusList));
  assertEquals(creature.exportJSON(), before);
  assertEquals(mutator.lastMutationSiteIndex, -1);
  creatureValidate(creature);
}

Deno.test("SubBackCon - should return false when no eligible connections exist", () => {
  // A self-connection (from === to) belongs to SubSelfCon, not here.
  const creature = Creature.fromJSON({
    neurons: [
      { type: "output", squash: "LOGISTIC", bias: 0.1, index: 2 },
    ],
    synapses: [{ from: 2, to: 2, weight: 0.5 }],
    input: 2,
    output: 1,
  });
  creatureValidate(creature);

  assertLeftAlone(creature);
});

Deno.test("SubBackCon - leaves forward connections alone", () => {
  const creature = build([
    { from: 0, to: 2, weight: 1.0 },
    { from: 1, to: 3, weight: 1.0 },
    { from: 2, to: 3, weight: 0.7 },
    { from: 2, to: 4, weight: 0.8 },
    { from: 3, to: 4, weight: 0.9 },
  ]);

  assertLeftAlone(creature);
});

Deno.test("SubBackCon - removes the backward connection, never the forward one", () => {
  for (const draw of [0, 0.5, 0.999]) {
    const creature = build(bothWays());
    const expected = wiring(creature).filter((s) => !s.startsWith("3>2/"));
    const mutator = new SubBackCon(creature);

    assert(withDraw(draw, () => mutator.mutate()), `draw ${draw}`);
    creatureValidate(creature);

    assertEquals(wiring(creature), expected, `draw ${draw}`);
    assertEquals(mutator.lastMutationSiteIndex, 2);
  }
});

Deno.test("SubBackCon - should remove back connection successfully", () => {
  const creature = build(bothWays());

  assert(new SubBackCon(creature).mutate());
  creatureValidate(creature);

  assertEquals(creature.getSynapse(3, 2), null);
  assertEquals(creature.synapses.length, bothWays().length - 1);
});

Deno.test("SubBackCon - should remove or convert disconnected hidden neuron after mutation", () => {
  // Hidden 3's only outward connection is the backward one.
  const creature = build([
    { from: 0, to: 2, weight: 1.0 },
    { from: 0, to: 4, weight: 0.9 },
    { from: 1, to: 3, weight: 0.7 },
    { from: 2, to: 4, weight: 0.8 },
    { from: 3, to: 2, weight: 0.6 },
  ]);
  const stranded = creature.neurons[3].uuid;

  assert(new SubBackCon(creature).mutate());
  creatureValidate(creature);

  assertFalse(creature.neurons.some((n) => n.uuid === stranded));
  assertEquals(backward(creature).length, 0);
});

Deno.test("SubBackCon - mutation always produces valid creature even when neuron loses inward connections", () => {
  // Hidden 2's only inward connection is the backward one.
  const creature = build([
    { from: 0, to: 3, weight: 1.0 },
    { from: 2, to: 4, weight: 0.8 },
    { from: 3, to: 2, weight: 0.7 },
    { from: 3, to: 4, weight: 0.9 },
  ]);
  const deaf = creature.neurons[2].uuid;

  assert(new SubBackCon(creature).mutate());
  creatureValidate(creature);

  assertEquals(
    creature.neurons.find((n) => n.uuid === deaf)?.type,
    "constant",
    "a neuron that hears nothing is a constant",
  );
  assertEquals(backward(creature).length, 0);
  assertEquals(creature.synapses.length, 3);
});

Deno.test("SubBackCon - focus list restricts which connections can be removed", () => {
  // The output feeds nothing, so neither end of 3->2 is in its focus.
  assertLeftAlone(build(bothWays()), [4]);

  // What neuron 3 feeds is in its focus, so both ends are.
  const creature = build(bothWays());
  assert(new SubBackCon(creature).mutate([3]));
  creatureValidate(creature);
  assertEquals(creature.getSynapse(3, 2), null);
});

Deno.test("SubBackCon - needs both ends of a connection in focus", () => {
  // Neuron 2 feeds only the output, so 3 is not in its focus: only the target
  // of 3->2 is.
  const creature = build([
    { from: 0, to: 2, weight: 1.0 },
    { from: 1, to: 3, weight: 0.9 },
    { from: 2, to: 4, weight: 0.8 },
    { from: 3, to: 2, weight: 0.6 },
    { from: 3, to: 4, weight: 0.4 },
  ]);

  assertLeftAlone(creature, [2]);
});

Deno.test("SubBackCon - removes one role of a backward connection into an IF", () => {
  const synapses: Synapse[] = [
    { from: 0, to: 2, weight: 1.0, type: "condition" },
    { from: 0, to: 3, weight: 0.9 },
    { from: 1, to: 2, weight: 0.8, type: "negative" },
    { from: 1, to: 2, weight: 0.7, type: "positive" },
    { from: 2, to: 4, weight: 0.6 },
    { from: 3, to: 2, weight: 0.5, type: "negative" },
    { from: 3, to: 2, weight: 0.4, type: "positive" },
    { from: 3, to: 4, weight: 0.3 },
  ];
  for (const draw of [0, 0.999]) {
    const creature = build(synapses, ["IF", "LOGISTIC"]);
    const before = wiring(creature);
    const mutator = new SubBackCon(creature);

    assert(withDraw(draw, () => mutator.mutate()), `draw ${draw}`);
    creatureValidate(creature);

    const after = wiring(creature);
    const gone = before.filter((s) => !after.includes(s));
    assertEquals(gone.length, 1, `draw ${draw}`);
    assert(gone[0].startsWith("3>2/"), gone[0]);
    assertEquals(after.length, before.length - 1);
  }
});

Deno.test("SubBackCon - leaves a frozen backward connection in place", () => {
  const creature = build(
    bothWays().map((s) => s.from > s.to ? { ...s, frozen: true } : s),
  );
  const memetic = { generation: 1, score: -0.5, biases: {}, weights: [] };
  creature.memetic = memetic;

  assertLeftAlone(creature);
  assertEquals(creature.memetic, memetic, "a refusal keeps the record");
});

Deno.test("SubBackCon - removes connection and reduces synapse count", () => {
  const creature = build([
    { from: 0, to: 2, weight: 1.0 },
    { from: 0, to: 3, weight: 0.7 },
    { from: 1, to: 2, weight: 0.8 },
    { from: 2, to: 3, weight: 0.9 },
    { from: 3, to: 2, weight: 0.5 },
    { from: 3, to: 4, weight: 0.6 },
  ], ["LOGISTIC", "LOGISTIC"]);
  const before = creature.synapses.length;

  assert(new SubBackCon(creature).mutate());
  creatureValidate(creature);

  assertEquals(creature.synapses.length, before - 1);
  assertEquals(backward(creature).length, 0);
});

Deno.test("SubBackCon - stress test single mutation per creature", () => {
  const synapses: Synapse[] = [
    { from: 0, to: 2, weight: 1.0 },
    { from: 1, to: 3, weight: 0.6 },
    { from: 2, to: 3, weight: 0.7 },
    { from: 2, to: 4, weight: 0.9 },
    { from: 3, to: 2, weight: 0.5 },
    { from: 3, to: 4, weight: 0.4 },
    { from: 4, to: 2, weight: 0.3 },
    { from: 4, to: 3, weight: 0.2 },
  ];
  for (let iteration = 0; iteration < 100; iteration++) {
    const creature = build(synapses);
    const before = wiring(creature);

    assert(new SubBackCon(creature).mutate());
    creatureValidate(creature);

    const after = wiring(creature);
    assertEquals(after.length, before.length - 1);
    assertEquals(backward(creature).length, 2);
    assert(after.every((s) => before.includes(s)));
  }
});

Deno.test("SubBackCon - should delete memetic property after mutation", () => {
  const creature = build(bothWays());
  creature.memetic = { test: true } as unknown as typeof creature.memetic;

  assert(new SubBackCon(creature).mutate());
  creatureValidate(creature);

  assertEquals(creature.memetic, undefined, "Memetic should be deleted");
});

Deno.test("SubBackCon - drops the memetic record without a stale-file warning (#4062)", () => {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { uuid: "h-1", type: "hidden", squash: "TANH", bias: 0 },
      { uuid: "h-2", type: "hidden", squash: "TANH", bias: 0 },
      { uuid: "output-0", type: "output", squash: "LOGISTIC", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h-1", weight: 1 },
      { fromUUID: "input-1", toUUID: "h-2", weight: 1 },
      { fromUUID: "h-1", toUUID: "output-0", weight: 1 },
      { fromUUID: "h-2", toUUID: "h-1", weight: 1 },
      { fromUUID: "h-2", toUUID: "output-0", weight: 1 },
    ],
    memetic: {
      generation: 3,
      score: -0.5,
      biases: {},
      weights: [{ fromUUID: "h-2", toUUID: "output-0", weight: 1 }],
      ancestry: [{
        generation: 2,
        score: -0.6,
        biases: {},
        weights: [{ fromUUID: "h-2", toUUID: "h-1", weight: 1 }],
      }],
    },
  } as unknown as CreatureExport);
  const warnings: string[] = [];
  const previous = getLogger();
  setLogger({
    ...previous,
    warn: (...args: unknown[]) => warnings.push(args.map(String).join(" ")),
  });
  try {
    assert(new SubBackCon(creature).mutate());
  } finally {
    setLogger(previous);
  }
  creatureValidate(creature);
  assertEquals(
    warnings.filter((warning) => warning.includes("Issue #4062")),
    [],
  );
  assertEquals(creature.memetic, undefined);
});
