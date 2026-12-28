/**
 * Issue #4306: a weight or bias near 9e15 in a large creature is almost free
 * under the magnitude penalty, and the regularised mutation path snaps it to the
 * limit in one jump, which changes the output and is rejected by selection.
 * ModWeight and ModBias therefore walk an out-of-range value down one decade
 * per repair step, never below the limit, and skip frozen values.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { Creature, type CreatureExport } from "../../mod.ts";
import { ModWeight } from "@mutate/ModWeight.ts";
import { ModBias } from "@mutate/ModBias.ts";
import { pickOutlier, shrinkOutlier } from "@mutate/MagnitudeOutlierRepair.ts";
import {
  DEFAULT_BIAS_REGULARISATION_CONFIG,
  type RequiredBiasRegularisationConfig,
} from "@config/BiasRegularisationConfig.ts";
import {
  DEFAULT_WEIGHT_REGULARISATION_CONFIG,
  type RequiredWeightRegularisationConfig,
} from "@config/WeightRegularisationConfig.ts";
import {
  createSeededRng,
  resetGlobalRandomNumberGeneratorForTesting,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { calculate } from "@architecture/Score.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";

/** The value reported in Issue #4306. */
const OUTLIER = 8986517513291761;
/** Default `maxAbsoluteWeight` and `maxAbsoluteBias`. */
const LIMIT = 100;
/** Number of inputs wired to the output, one of which carries the outlier. */
const INPUTS = 2000;
/** The fleet's production growth cost, as in the magnitude corpus test. */
const GROWTH_COST = 1e-7;
const ERROR = 0.1;

function withSeed<T>(seed: number, body: () => T): T {
  setRandomNumberGenerator(createSeededRng(seed));
  try {
    return body();
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
}

/**
 * INPUTS inputs each wired to one IDENTITY output at weight 0.5, plus
 * `input-2000` wired at `outlierWeight`. The outlier synapse can be frozen.
 */
function createWeightCreature(
  outlierWeight: number,
  outlierFrozen = false,
): Creature {
  const synapses: CreatureExport["synapses"] = [];
  for (let i = 0; i <= INPUTS; i++) {
    const isOutlier = i === INPUTS;
    synapses.push({
      fromUUID: `input-${i}`,
      toUUID: "output-0",
      weight: isOutlier ? outlierWeight : 0.5,
      ...(isOutlier && outlierFrozen ? { frozen: true } : {}),
    });
  }
  const json: CreatureExport = {
    input: INPUTS + 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses,
  };
  return Creature.fromJSON(json);
}

function outlierSynapseWeight(creature: Creature): number {
  const synapse = creature.synapses.find((s) => s.from === INPUTS);
  assert(synapse, "the outlier synapse must exist");
  return synapse.weight;
}

Deno.test("MagnitudeOutlierRepair #4306: shrinkOutlier drops one decade, never below the limit, keeping the sign", () => {
  assertEquals(shrinkOutlier(OUTLIER, LIMIT), 898651751329176.1);
  assertEquals(shrinkOutlier(-5000, LIMIT), -500);
  assertEquals(shrinkOutlier(500, LIMIT), 100);
  assertEquals(shrinkOutlier(-150, LIMIT), -100);
});

Deno.test("MagnitudeOutlierRepair #4306: ModWeight walks a positive 9e15 weight into range", () => {
  withSeed(4306, () => {
    const creature = createWeightCreature(OUTLIER);
    const modWeight = new ModWeight(creature);

    for (let i = 0; i < 20; i++) modWeight.mutate();
    const early = outlierSynapseWeight(creature);
    assert(
      early > 0 && early < OUTLIER,
      `after 20 calls the outlier must be walked down, got ${early}`,
    );
    assert(
      early > LIMIT,
      `after 20 calls the outlier must not be snapped to the limit, got ${early}`,
    );

    for (let i = 20; i < 200; i++) modWeight.mutate();
    assertEquals(
      outlierSynapseWeight(creature),
      LIMIT,
      "after 200 calls the outlier must be fully walked into range",
    );
  });
});

Deno.test("MagnitudeOutlierRepair #4306: ModWeight walks a negative -9e15 weight into range", () => {
  withSeed(4307, () => {
    const creature = createWeightCreature(-OUTLIER);
    const modWeight = new ModWeight(creature);

    for (let i = 0; i < 20; i++) modWeight.mutate();
    const early = outlierSynapseWeight(creature);
    assert(
      early < 0 && early > -OUTLIER,
      `after 20 calls the outlier must be walked down, got ${early}`,
    );

    for (let i = 20; i < 200; i++) modWeight.mutate();
    assertEquals(
      outlierSynapseWeight(creature),
      -LIMIT,
      "after 200 calls the outlier must be fully walked into range",
    );
  });
});

Deno.test("MagnitudeOutlierRepair #4306: ModWeight never repairs a frozen outlier", () => {
  withSeed(4308, () => {
    const creature = createWeightCreature(OUTLIER, true);
    const modWeight = new ModWeight(creature);
    const others = () => creature.synapses.filter((s) => s.from !== INPUTS);
    const othersBefore = others().map((s) => s.weight);

    for (let i = 0; i < 200; i++) modWeight.mutate();

    assertEquals(
      outlierSynapseWeight(creature),
      OUTLIER,
      "a frozen outlier must stay where it is",
    );
    const othersChanged = others().some((s, i) => s.weight !== othersBefore[i]);
    assert(
      othersChanged,
      "control: unfrozen synapses must still mutate, proving mutation ran",
    );
  });
});

Deno.test("MagnitudeOutlierRepair #4306: ModWeight does no targeted repair when regularisation is disabled", () => {
  withSeed(4309, () => {
    const creature = createWeightCreature(OUTLIER);
    const config: RequiredWeightRegularisationConfig = {
      ...DEFAULT_WEIGHT_REGULARISATION_CONFIG,
      enabled: false,
    };
    const modWeight = new ModWeight(creature, config);

    for (let i = 0; i < 20; i++) modWeight.mutate();

    // The unregularised path moves a value by at most one quantum (1e15) per
    // draw, so a targeted decade repair (to ~9e14) cannot have happened.
    const weight = outlierSynapseWeight(creature);
    assert(
      Math.abs(weight) > 1e15,
      `with regularisation disabled the outlier must not be repaired, got ${weight}`,
    );
  });
});

Deno.test("MagnitudeOutlierRepair #4306: a repaired creature scores higher than the outlier", () => {
  withSeed(4310, () => {
    const original = createWeightCreature(OUTLIER);
    const originalScore = calculate(original, ERROR, GROWTH_COST);

    const repaired = createWeightCreature(OUTLIER);
    const modWeight = new ModWeight(repaired);
    for (let i = 0; i < 200; i++) modWeight.mutate();
    assertEquals(outlierSynapseWeight(repaired), LIMIT);

    const repairedScore = calculate(repaired, ERROR, GROWTH_COST);
    assert(
      repairedScore > originalScore,
      `repaired creature (${repairedScore}) must score above the outlier ` +
        `(${originalScore})`,
    );
  });
});

/**
 * 200 IDENTITY hidden neurons at bias 0.1, each fed by input-0 and feeding
 * output-0, plus one hidden neuron at `outlierBias`. The outlier can be frozen.
 */
function createBiasCreature(
  outlierBias: number,
  outlierFrozen = false,
): Creature {
  const neurons: CreatureExport["neurons"] = [];
  const synapses: CreatureExport["synapses"] = [];
  for (let i = 0; i < 200; i++) {
    neurons.push({
      type: "hidden",
      uuid: `hidden-${i}`,
      squash: "IDENTITY",
      bias: 0.1,
    });
    synapses.push({ fromUUID: "input-0", toUUID: `hidden-${i}`, weight: 1 });
    synapses.push({ fromUUID: `hidden-${i}`, toUUID: "output-0", weight: 1 });
  }
  neurons.push({
    type: "hidden",
    uuid: "hidden-outlier",
    squash: "IDENTITY",
    bias: outlierBias,
    ...(outlierFrozen ? { frozen: true } : {}),
  });
  synapses.push({
    fromUUID: "input-0",
    toUUID: "hidden-outlier",
    weight: 1,
  });
  synapses.push({
    fromUUID: "hidden-outlier",
    toUUID: "output-0",
    weight: 1,
  });
  neurons.push({
    type: "output",
    uuid: "output-0",
    squash: "IDENTITY",
    bias: 0,
  });

  return Creature.fromJSON({
    input: 1,
    output: 1,
    neurons,
    synapses,
  });
}

function outlierNeuronBias(creature: Creature): number {
  const neuron = creature.neurons.find((n) => n.uuid === "hidden-outlier");
  assert(neuron, "the outlier neuron must exist");
  return neuron.bias;
}

function withRepairDraws(body: () => void): void {
  const rng = createSeededRng(4340);
  const draws = [0.25, 0.75, 0.875];
  rng.random = () => {
    const draw = draws.shift();
    assert(draw !== undefined, "mutation exhausted the supplied random draws");
    return draw;
  };
  setRandomNumberGenerator(rng);
  try {
    body();
    assertEquals(
      rng.random(),
      0.875,
      "repair consumes the policy draw, then the pick draw",
    );
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
}

Deno.test("MagnitudeOutlierRepair: ModWeight keeps focus, identity and seeded draw contracts", () => {
  const creature = Creature.fromJSON({
    input: 2,
    output: 2,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 10000 },
      { fromUUID: "input-1", toUUID: "output-1", weight: OUTLIER },
    ],
  });
  CreatureUtil.makeUUID(creature);
  assert(creature.uuid, "control: the creature has a cached content identity");
  const neuronUuids = creature.neurons.map((n) => n.uuid);
  withRepairDraws(() => {
    assertEquals(new ModWeight(creature).mutate([0]), true);
    assertEquals(creature.synapses.map((s) => s.weight), [1000, OUTLIER]);
    assertEquals(creature.uuid, undefined);
    assertEquals(creature.neurons.map((n) => n.uuid), neuronUuids);
  });
});

Deno.test("MagnitudeOutlierRepair: ModBias keeps focus, constant, activation and seeded draw contracts", () => {
  const creature = Creature.fromJSON({
    input: 1,
    output: 2,
    neurons: [
      { type: "constant", uuid: "constant", bias: 2 ** 30 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: -10000 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: -OUTLIER },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
      { fromUUID: "input-0", toUUID: "output-1", weight: 1 },
      // Keep the constant an outlier, with an exact contribution of 1024 so
      // floating-point rounding cannot hide the repaired output bias.
      { fromUUID: "constant", toUUID: "output-0", weight: 2 ** -20 },
    ],
  });
  CreatureUtil.makeUUID(creature);
  assert(creature.uuid, "control: the creature has a cached content identity");
  const input = new Float32Array([2]);
  assertEquals(creature.activate(input)[0], -8974);
  const neuronUuids = creature.neurons.map((n) => n.uuid);
  withRepairDraws(() => {
    // The constant is in focus too, but cannot be selected for bias repair.
    assertEquals(new ModBias(creature).mutate([1, 2]), true);
    assertEquals(creature.neurons.slice(1).map((n) => n.bias), [
      2 ** 30,
      -1000,
      -OUTLIER,
    ]);
    assertEquals(creature.uuid, undefined);
    assertEquals(creature.activate(input)[0], 26);
    assertEquals(creature.neurons.map((n) => n.uuid), neuronUuids);
  });
});

Deno.test("MagnitudeOutlierRepair #4306: ModBias walks a -9e15 bias into range", () => {
  withSeed(4311, () => {
    const creature = createBiasCreature(-OUTLIER);
    const modBias = new ModBias(creature);

    // Walk until the outlier first enters range. Once in range the ordinary
    // ModBias path may nudge it by up to maxBiasChange, so the check is taken
    // at the moment of entry, where a repair lands exactly on the limit.
    modBias.mutate();
    assert(
      outlierNeuronBias(creature) !== -LIMIT,
      "one call must not snap the outlier straight to the limit",
    );
    let calls = 1;
    while (Math.abs(outlierNeuronBias(creature)) > LIMIT && calls < 200) {
      modBias.mutate();
      calls++;
    }

    assert(
      Math.abs(outlierNeuronBias(creature)) <= LIMIT,
      `the outlier bias must be walked into range within 200 calls`,
    );
    assertEquals(
      outlierNeuronBias(creature),
      -LIMIT,
      "the outlier bias must land exactly on the limit, not overshoot it",
    );
  });
});

Deno.test("MagnitudeOutlierRepair #4306: ModBias never repairs a frozen outlier", () => {
  withSeed(4312, () => {
    const creature = createBiasCreature(-OUTLIER, true);
    const modBias = new ModBias(creature);
    const hiddenBefore = creature.neurons
      .filter((n) => n.uuid !== "hidden-outlier" && n.type === "hidden")
      .map((n) => n.bias);

    for (let i = 0; i < 200; i++) modBias.mutate();

    assertEquals(
      outlierNeuronBias(creature),
      -OUTLIER,
      "a frozen outlier bias must stay where it is",
    );
    const hiddenAfter = creature.neurons
      .filter((n) => n.uuid !== "hidden-outlier" && n.type === "hidden")
      .map((n) => n.bias);
    assert(
      hiddenAfter.some((b, i) => b !== hiddenBefore[i]),
      "control: unfrozen neurons must still mutate, proving mutation ran",
    );
  });
});

Deno.test("MagnitudeOutlierRepair #4306: ModBias does no targeted repair when regularisation is disabled", () => {
  withSeed(4313, () => {
    const creature = createBiasCreature(-OUTLIER);
    const config: RequiredBiasRegularisationConfig = {
      ...DEFAULT_BIAS_REGULARISATION_CONFIG,
      enabled: false,
    };
    const modBias = new ModBias(creature, config);

    for (let i = 0; i < 20; i++) modBias.mutate();

    // The unregularised path moves a value by at most one quantum (1e15) per
    // draw, so a targeted decade repair (to ~-9e14) cannot have happened.
    const bias = outlierNeuronBias(creature);
    assert(
      Math.abs(bias) > 1e15,
      `with regularisation disabled the outlier must not be repaired, got ${bias}`,
    );
  });
});

/**
 * `mildCount` inputs wired at 150 (just above the limit), INPUTS at 0.5, and
 * one input wired at OUTLIER, all into one IDENTITY output.
 */
function createMixedWeightCreature(mildCount: number): Creature {
  const synapses: CreatureExport["synapses"] = [];
  for (let i = 0; i < INPUTS; i++) {
    synapses.push({ fromUUID: `input-${i}`, toUUID: "output-0", weight: 0.5 });
  }
  for (let i = INPUTS; i < INPUTS + mildCount; i++) {
    synapses.push({ fromUUID: `input-${i}`, toUUID: "output-0", weight: 150 });
  }
  const big = INPUTS + mildCount;
  synapses.push({
    fromUUID: `input-${big}`,
    toUUID: "output-0",
    weight: OUTLIER,
  });
  return Creature.fromJSON({
    input: big + 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses,
  });
}

/** Mild outliers per integration test, enough that a uniform pick all but never reaches the lone 9e15. */
const MILD_COUNT = 1000;

function mixedWeightOutcome(seed: number, calls: number): number {
  return withSeed(seed, () => {
    const creature = createMixedWeightCreature(MILD_COUNT);
    const modWeight = new ModWeight(creature);
    for (let i = 0; i < calls; i++) modWeight.mutate();
    const big = creature.synapses.find((s) => s.from === INPUTS + MILD_COUNT);
    assert(big, "the outlier synapse must exist");
    return big.weight;
  });
}

Deno.test("MagnitudeOutlierRepair #4306: ModWeight reaches a lone 9e15 weight among many mild outliers", () => {
  const weight = mixedWeightOutcome(1, 200);
  // Repair steps shrink by a decade and never snap; the ordinary path snaps an
  // out-of-range value straight to the limit. Strictly between the two means
  // the weighted pick chose the big weight and walked it several decades.
  assert(
    weight > LIMIT,
    `the 9e15 weight must not be snapped to the limit by the ordinary path, got ${weight}`,
  );
  assert(
    weight < OUTLIER / 1000,
    `the 9e15 weight must be walked down at least 3 decades by repair steps, got ${weight}`,
  );
});

function mixedBiasOutcome(seed: number, calls: number): number {
  return withSeed(seed, () => {
    const neurons: CreatureExport["neurons"] = [];
    const synapses: CreatureExport["synapses"] = [];
    for (let i = 0; i < MILD_COUNT; i++) {
      neurons.push({
        type: "output",
        uuid: `output-${i}`,
        squash: "IDENTITY",
        bias: 150,
      });
      synapses.push({
        fromUUID: "input-0",
        toUUID: `output-${i}`,
        weight: 1,
      });
    }
    neurons.push({
      type: "output",
      uuid: `output-${MILD_COUNT}`,
      squash: "IDENTITY",
      bias: -OUTLIER,
    });
    synapses.push({
      fromUUID: "input-0",
      toUUID: `output-${MILD_COUNT}`,
      weight: 1,
    });
    const creature = Creature.fromJSON({
      input: 1,
      output: MILD_COUNT + 1,
      neurons,
      synapses,
    });
    const modBias = new ModBias(creature);
    for (let i = 0; i < calls; i++) modBias.mutate();
    const big = creature.neurons.find((n) => n.uuid === `output-${MILD_COUNT}`);
    assert(big, "the outlier neuron must exist");
    return big.bias;
  });
}

Deno.test("MagnitudeOutlierRepair #4306: ModBias reaches a lone -9e15 bias among many mild outliers", () => {
  const bias = mixedBiasOutcome(1, 200);
  assert(
    bias < -LIMIT,
    `the -9e15 bias must not be snapped to -${LIMIT} by the ordinary path, got ${bias}`,
  );
  assert(
    bias > -OUTLIER / 1000,
    `the -9e15 bias must be walked down at least 3 decades by repair steps, got ${bias}`,
  );
});

// Weights: log10(150/100) = 0.17609, log10(OUTLIER/100) = 13.95359, so the
// total is 14.12968 and the mild value owns draws below 0.17609 / 14.12968 =
// 0.012462.
Deno.test("MagnitudeOutlierRepair #4306: pickOutlier favours the value with more decades left", () => {
  const values = [150, OUTLIER];
  assertEquals(pickOutlier(values, LIMIT, 0.05), 1);
  assertEquals(pickOutlier(values, LIMIT, 0.01), 0);
  assertEquals(pickOutlier(values, LIMIT, 0), 0);
});

Deno.test("MagnitudeOutlierRepair #4306: pickOutlier weights equal decades equally, ignoring sign", () => {
  // One decade each: thirds at 1/3 and 2/3, so 0.5 falls in the middle one.
  assertEquals(pickOutlier([1000, -1000, 1000], LIMIT, 0.5), 1);
  assertEquals(pickOutlier([1000, -1000, 1000], LIMIT, 0.2), 0);
  assertEquals(pickOutlier([1000, -1000, 1000], LIMIT, 0.8), 2);
});

Deno.test("MagnitudeOutlierRepair #4306: pickOutlier returns a valid index at the top of the range", () => {
  assertEquals(pickOutlier([150, OUTLIER], LIMIT, 0.999999999), 1);
  assertEquals(pickOutlier([1000, 1000], LIMIT, 0.999999999), 1);
});

Deno.test("MagnitudeOutlierRepair #4340: core refuses a value inside the limit instead of guessing", () => {
  assertThrows(() => shrinkOutlier(50, LIMIT));
  assertThrows(() => pickOutlier([150, 50], LIMIT, 0.5));
});

Deno.test("MagnitudeOutlierRepair #4340: core refuses a draw outside [0, 1)", () => {
  assertThrows(() => pickOutlier([150, OUTLIER], LIMIT, 1));
  assertThrows(() => pickOutlier([150, OUTLIER], LIMIT, -0.1));
});

Deno.test("MagnitudeOutlierRepair #4340: core refuses an empty candidate set", () => {
  assertThrows(() => pickOutlier([], LIMIT, 0.5));
});
