/**
 * What a first creature looks like is tested in NEAT-AI-core
 * (`neat-core/tests/first_creature.rs`), and the calls in
 * `neat-ai/src/calls/first_creature.rs` (Issue #4653). These tests check that what
 * a caller asks for gets there, and that the creature and errors come back.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import {
  creatureForDataset,
  creatureForProblem,
} from "@architecture/CreatureFactory.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import {
  createSeededRng,
  resetGlobalRandomNumberGeneratorForTesting,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

/** The squashes of the hidden neurons and of the outputs. */
function squashes(creature: Creature) {
  const of = (type: string) =>
    creature.neurons.filter((n) => n.type === type).map((n) => n.squash);
  return { hidden: of("hidden"), output: of("output") };
}

/** Input 1 is the same in every record, and the mean of what is wanted is 15. */
const RECORDS: DataRecordInterface[] = [1, 2, 3, 4].map((i) => ({
  input: new Float32Array([i, 7, 1 / i]),
  output: new Float32Array([10 + 2 * i]),
}));

Deno.test("new Creature: layers, their squashes and those of the outputs", () => {
  const creature = new Creature(3, 2, {
    layers: [{ count: 2, squash: "TANH" }, { count: 1, squash: "IDENTITY" }],
    outputLayer: { squash: "LOGISTIC" },
  });
  creature.validate();
  assertEquals(squashes(creature), {
    hidden: ["TANH", "TANH", "IDENTITY"],
    output: ["LOGISTIC", "LOGISTIC"],
  });
  assertEquals(creature.synapses.length, 3 * 2 + 2 + 2);
});

Deno.test("new Creature: the outputs suit the cost unless the caller chose", () => {
  const costName = "CROSS_ENTROPY";
  const outputs = (options: ConstructorParameters<typeof Creature>[2]) =>
    squashes(new Creature(2, 3, options)).output;
  assertEquals(outputs({ costName }), ["SOFTMAX", "SOFTMAX", "SOFTMAX"]);
  assertEquals(
    outputs({ costName, outputLayer: { squash: "TANH" } }),
    ["TANH", "TANH", "TANH"],
  );
});

Deno.test("new Creature: keeps the version it was given and may loop", () => {
  const creature = new Creature(1, 1, {
    semanticVersion: "1.2.3",
    feedbackEnabled: true,
  });
  assertEquals(creature.semanticVersion, "1.2.3");
  assertEquals(creature.forwardOnly, false);
  assertEquals(new Creature(1, 1).forwardOnly, true);
  assertEquals(new Creature(1, 1, { lazyInitialization: true }).neurons, []);
});

Deno.test("new Creature: a run with a seed gives the same creature again", () => {
  const make = (seed: number) => {
    setRandomNumberGenerator(createSeededRng(seed));
    return JSON.stringify(
      new Creature(2, 2, { layers: [{ count: 3 }] }).exportJSON(),
    );
  };
  try {
    assertEquals(make(5), make(5));
    assert(make(5) !== make(6));
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
});

Deno.test("new Creature: what cannot be made is a TopologyError", () => {
  const make = (squash: string) =>
    new Creature(2, 1, { layers: [{ count: 1, squash }] });
  assertThrows(() => make("WOBBLE"), TopologyError, "WOBBLE");
  assertThrows(() => make("IF"), TopologyError, "at least 3 connections");
});

Deno.test("creatureForProblem: every field counts", () => {
  const creature = creatureForProblem({
    inputs: 4,
    outputs: 1,
    cost: "MSE",
    outputRange: { min: 0, max: 1 },
    hiddenCapacity: 3,
    hiddenSquash: "IF",
    feedbackEnabled: true,
    warmupGenerations: 25,
  });
  creature.validate();
  assertEquals(squashes(creature), {
    hidden: ["IF", "IF", "IF"],
    output: ["LOGISTIC"],
  });
  assert(!creature.forwardOnly);
  assertEquals(getTag(creature, "warmupGenerations"), "25");
  assertEquals(
    creature.synapses.slice(0, 3).map((s) => s.type),
    ["condition", "condition", "condition"],
  );
});

Deno.test("Creature.forProblem: sizes itself to a problem of 3000 inputs", () => {
  const creature = Creature.forProblem({
    inputs: 3000,
    outputs: 1,
    cost: "MSE",
    outputRange: { min: -1, max: 1 },
  });
  assertEquals(squashes(creature), {
    hidden: Array(55).fill("RELU"),
    output: ["TANH"],
  });
});

Deno.test("creatureForProblem: what cannot be made is a TopologyError", () => {
  assertThrows(
    () => creatureForProblem({ inputs: 0, outputs: 1 }),
    TopologyError,
  );
  assertThrows(
    () => creatureForProblem({ inputs: 2, outputs: 1, hiddenSquash: "IF" }),
    TopologyError,
    "IF",
  );
  assertThrows(
    () => creatureForProblem({ inputs: 1, outputs: 1, warmupGenerations: -1 }),
    TopologyError,
    "warmupGenerations",
  );
});

Deno.test("creatureForDataset: starts at the mean, without the input that never changes", () => {
  for (const make of [creatureForDataset, Creature.forDataset]) {
    const creature = make(RECORDS, { cost: "MSE" });
    creature.validate();
    assertEquals(creature.neurons.at(-1)!.squash, "IDENTITY");
    assertEquals(creature.neurons.at(-1)!.bias, 15);
    assertEquals(creature.outwardConnections(1), []);
    assert(creature.outwardConnections(0).length > 0);
    const [answer] = creature.activate(RECORDS[0].input);
    assert(Number.isFinite(answer));
  }
});

Deno.test("creatureForDataset: with a warm-up the dead input keeps its connections", () => {
  const creature = creatureForDataset(RECORDS, { warmupGenerations: 3 });
  const dead = creature.outwardConnections(1);
  assert(dead.length > 0);
  assert(dead.every((synapse) => synapse.weight === 0));
});

Deno.test("creatureForDataset: leaves no folder behind", () => {
  const tmp = Deno.makeTempDirSync({ prefix: "factory-" });
  const before = Deno.env.get("TMPDIR");
  Deno.env.set("TMPDIR", tmp);
  try {
    creatureForDataset(RECORDS);
    assertThrows(
      () => creatureForDataset(RECORDS, { hiddenSquash: "WOBBLE" }),
      TopologyError,
    );
    assertEquals([...Deno.readDirSync(tmp)], []);
  } finally {
    if (before === undefined) Deno.env.delete("TMPDIR");
    else Deno.env.set("TMPDIR", before);
    Deno.removeSync(tmp, { recursive: true });
  }
});

Deno.test("creatureForDataset: refuses no records and uneven ones", () => {
  assertThrows(() => creatureForDataset([]), ValidationError, "one record");
  const short = { ...RECORDS[0], input: new Float32Array([1]) };
  assertThrows(() => creatureForDataset([...RECORDS, short]), ValidationError);
});
