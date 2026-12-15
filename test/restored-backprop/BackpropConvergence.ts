/**
 * Restored from test/propagate/BackpropConvergence.ts, deleted with the
 * TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step move).
 * It now runs on the Rust trainer through the public `trainDir`.
 *
 * For each standard squash, a 1 → hidden → 1 creature trains on 200 copies of
 * one record (input 0.5, target 0.3) for one epoch at learning rate 1, and the
 * output must move closer to the target (or end within 0.1) and stay finite.
 *
 * Changes from the original, each because the TypeScript-only path is gone:
 * - The original retried up to 50 times because the TypeScript trainer's
 *   elastic distribution and sparse selection were random. The Rust trainer
 *   is deterministic here, so one attempt must pass.
 * - The original set `generations: 0` and `batchSize: 1`. `trainDir` does
 *   not forward either to the Rust trainer.
 */
import { assert } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import { creatureFrom, type Sample, trainOn } from "./_helpers.ts";

/**
 * All standard (non-aggregate, non-deprecated) squash function names, as the
 * original listed them. Aggregate functions (IF, MAXIMUM, MINIMUM) need
 * several inputs per neuron and are tested elsewhere.
 */
const STANDARD_SQUASH_NAMES = [
  "ABSOLUTE",
  "ArcTan",
  "BENT_IDENTITY",
  "BIPOLAR",
  "BIPOLAR_SIGMOID",
  "COMPLEMENT",
  "Cosine",
  "Cube",
  "ELU",
  "Exponential",
  "GAUSSIAN",
  "GELU",
  "HARD_TANH",
  "IDENTITY",
  "ISRU",
  "LeakyReLU",
  "LOGISTIC",
  "LogSigmoid",
  "Mish",
  "ReLU",
  "ReLU6",
  "SELU",
  "SINE",
  "SOFTSIGN",
  "Softplus",
  "SQRT",
  "SQUARE",
  "STEP",
  "StdInverse",
  "Swish",
  "TAN",
  "TANH",
];

function makeCreature(squashName: string) {
  const json: CreatureExport = {
    neurons: [
      { type: "hidden", uuid: "hidden-0", squash: squashName, bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.5 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 0.5 },
    ],
    input: 1,
    output: 1,
  };
  return creatureFrom(json);
}

const INPUT = 0.5;
const TARGET = 0.3;

for (const squashName of STANDARD_SQUASH_NAMES) {
  Deno.test(`restored Backprop convergence: ${squashName}`, () => {
    const creature = makeCreature(squashName);
    const input = new Float32Array([INPUT]);
    const initialError = Math.abs(creature.activate(input, false)[0] - TARGET);

    // If the network already produces the target, that's fine.
    if (initialError < 0.01) return;

    const samples: Sample[] = Array(200).fill({
      input: [INPUT],
      output: [TARGET],
    });
    trainOn(creature, samples, { iterations: 1, learningRate: 1 });

    const finalOutput = creature.activate(input, false)[0];
    const finalError = Math.abs(finalOutput - TARGET);

    assert(
      Number.isFinite(finalOutput),
      `${squashName}: output must be finite, got ${finalOutput}`,
    );
    assert(
      finalError < initialError || finalError < 0.1,
      `${squashName}: backpropagation did not converge: error ${
        initialError.toFixed(4)
      } -> ${finalError.toFixed(4)}`,
    );
  });
}
