/**
 * Restored from test/propagate/BiasConvergence.ts, deleted with the
 * TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step move).
 *
 * Only "adjustedBias - constant neuron always returns its bias" is restored
 * here. The other tests in that file drove the TypeScript `accumulateBias`,
 * `calculateBias` and `adjustedBias` functions directly (batch boundaries,
 * generational blending, the noChange flag); those functions no longer exist
 * in NEAT-AI and their behaviour lives in the Rust trainer, so they move to
 * Rust in step 2 rather than here.
 *
 * Changes from the original:
 * - It read `creature.neurons[1]`, which in its one-input creature was the
 *   output neuron, not a constant one, and it never trained. The restored
 *   tests check the behaviour it was named for, through `trainDir`.
 * - The Rust trainer's clean-up after training rewrites a constant to the
 *   canonical bias 1 and scales its outbound weight to match, which keeps the
 *   output the same. So the first test uses a constant that is already
 *   canonical, and the second checks a non-canonical constant's contribution
 *   (bias × weight) rather than its bias.
 */
import { assertAlmostEquals, assertEquals } from "@std/assert";
import type { CreatureInternal } from "@architecture/CreatureInterfaces.ts";
import { Creature } from "../../mod.ts";
import { type Sample, trainOn } from "./_helpers.ts";

function makeCreature(constantBias: number): Creature {
  const json: CreatureInternal = {
    neurons: [
      { bias: constantBias, type: "constant", index: 1 },
      { bias: 0, type: "output", squash: "IDENTITY", index: 2 },
    ],
    synapses: [
      { weight: 1, from: 0, to: 2 },
      { weight: 1, from: 1, to: 2 },
    ],
    input: 1,
    output: 1,
  };
  const creature = Creature.fromJSON(json);
  creature.forwardOnly = true;
  creature.validate();
  return creature;
}

/** The constant neuron's bias and the weight of its one outbound synapse. */
function constantOf(creature: Creature): { bias: number; weight: number } {
  const json = creature.exportJSON();
  const neuron = json.neurons.find((n) => n.type === "constant");
  if (neuron === undefined) throw new Error("no constant neuron");
  const synapse = json.synapses.find((s) => s.fromUUID === neuron.uuid);
  if (synapse === undefined) throw new Error("no synapse from the constant");
  return { bias: neuron.bias, weight: synapse.weight };
}

Deno.test("restored adjustedBias - constant neuron always returns its bias", () => {
  const creature = makeCreature(1);

  const samples: Sample[] = Array(50).fill({ input: [1], output: [5] });
  trainOn(creature, samples, { iterations: 20, learningRate: 1 });

  assertEquals(constantOf(creature).bias, 1);
});

Deno.test("restored adjustedBias - constant neuron's contribution is kept when nothing needs learning", () => {
  const creature = makeCreature(0.5);

  // input 1 × 1 + constant 0.5 × 1 = 1.5, so the output already matches.
  const samples: Sample[] = Array(50).fill({ input: [1], output: [1.5] });
  trainOn(creature, samples, { iterations: 1, learningRate: 1 });

  const { bias, weight } = constantOf(creature);
  assertAlmostEquals(bias * weight, 0.5, 1e-9);
});
