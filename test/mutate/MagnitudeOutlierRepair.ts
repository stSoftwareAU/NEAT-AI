/**
 * Issue #4306: a weight or bias near 9e15 in a large creature is almost free
 * under the magnitude penalty, and the regularised mutation path snaps it to the
 * limit in one jump, which changes the output and is rejected by selection.
 * ModWeight and ModBias therefore walk an out-of-range value down one decade
 * per repair step, never below the limit, and skip frozen values.
 */
import { assert, assertEquals } from "@std/assert";
import { Creature, type CreatureExport } from "../../mod.ts";
import { ModWeight } from "@mutate/ModWeight.ts";
import { ModBias } from "@mutate/ModBias.ts";
import { shrinkOutlier } from "@mutate/MagnitudeOutlierRepair.ts";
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
    const others = creature.synapses.filter((s) => s.from !== INPUTS);
    const othersBefore = others.map((s) => s.weight);

    for (let i = 0; i < 200; i++) modWeight.mutate();

    assertEquals(
      outlierSynapseWeight(creature),
      OUTLIER,
      "a frozen outlier must stay where it is",
    );
    const othersChanged = others.some((s, i) => s.weight !== othersBefore[i]);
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
