/**
 * What `takeMutationTurn` tells core of the live creature, and what it leaves
 * behind (Issue #4453). What each operator does is tested in NEAT-AI-core.
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { creatureValidate } from "@architecture/CreatureValidate.ts";
import { DEFAULT_BIAS_REGULARISATION_CONFIG } from "@config/BiasRegularisationConfig.ts";
import { DEFAULT_WEIGHT_REGULARISATION_CONFIG } from "@config/WeightRegularisationConfig.ts";
import {
  coreBiasRegularisation,
  coreWeightRegularisation,
} from "@mutate/CoreOptions.ts";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { initWasmActivation } from "@wasm/mod.ts";

await initWasmActivation();

/** Two hidden neurons, where `h-2` feeds `h-1` backward. */
function creature(extra: Partial<CreatureExport> = {}): Creature {
  return Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { uuid: "h-1", type: "hidden", squash: "TANH", bias: 0.5 },
      { uuid: "h-2", type: "hidden", squash: "TANH", bias: 0.5 },
      { uuid: "output-0", type: "output", squash: "LOGISTIC", bias: 0.5 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h-1", weight: 1 },
      { fromUUID: "input-1", toUUID: "h-2", weight: 1 },
      { fromUUID: "h-1", toUUID: "output-0", weight: 1 },
      { fromUUID: "h-2", toUUID: "h-1", weight: 1 },
      { fromUUID: "h-2", toUUID: "output-0", weight: 1 },
    ],
    ...extra,
  } as CreatureExport);
}

const biases = (c: Creature) => c.neurons.slice(c.input).map((n) => n.bias);

Deno.test("a focus is by index, and one the creature does not have is left out", () => {
  // `h-1` feeds the output, so both are near it. `h-2` is not.
  for (let i = 0; i < 20; i++) {
    const c = creature();
    const focus = [c.input, 99];
    const { changed, mutations } = takeMutationTurn(c, [
      { operator: "ADD_SELF_CONN", focus },
    ]);
    assert(changed);
    assertNotEquals(mutations[0].site, "h-2");
    assertEquals(
      c.neurons[mutations[0].siteIndex].uuid,
      mutations[0].site,
    );
  }
});

Deno.test("a frozen neuron is frozen to core", () => {
  const c = creature();
  for (const neuron of c.neurons.slice(c.input, -1)) neuron.frozen = true;
  for (let i = 0; i < 50; i++) {
    takeMutationTurn(c, [{ operator: "MOD_BIAS" }]);
  }
  const [first, second, last] = biases(c);
  assertEquals([first, second], [0.5, 0.5]);
  assertNotEquals(last, 0.5);
});

Deno.test("the limits a run sets on weights and biases reach core", () => {
  const c = creature();
  const options = {
    weightRegularisation: coreWeightRegularisation({
      ...DEFAULT_WEIGHT_REGULARISATION_CONFIG,
      maxAbsoluteWeight: 0.1,
    }),
    biasRegularisation: coreBiasRegularisation({
      ...DEFAULT_BIAS_REGULARISATION_CONFIG,
      maxAbsoluteBias: 0.1,
    }),
  };
  for (let i = 0; i < 100; i++) {
    takeMutationTurn(
      c,
      [{ operator: "MOD_WEIGHT" }, { operator: "MOD_BIAS" }],
      options,
    );
  }
  for (const value of [...biases(c), ...c.synapses.map((s) => s.weight)]) {
    assert(Math.abs(value) <= 0.1, `${value} is over the limit`);
  }
});

Deno.test("the memetic record goes with a change, and without a stale-file warning (#4062)", () => {
  const c = creature({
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
  } as unknown as Partial<CreatureExport>);
  const memetic = c.memetic;
  assert(memetic, "the fixture needs a record to lose");
  assertEquals(
    takeMutationTurn(c, [{ operator: "SUB_SELF_CONN" }]).changed,
    false,
  );
  assertEquals(c.memetic, memetic);

  const warnings: string[] = [];
  const previous = getLogger();
  setLogger({
    ...previous,
    warn: (...args: unknown[]) => warnings.push(args.map(String).join(" ")),
  });
  try {
    assert(takeMutationTurn(c, [{ operator: "SUB_BACK_CONN" }]).changed);
  } finally {
    setLogger(previous);
  }
  creatureValidate(c);
  assertEquals(warnings.filter((w) => w.includes("Issue #4062")), []);
  assertEquals(c.memetic, undefined);
});
