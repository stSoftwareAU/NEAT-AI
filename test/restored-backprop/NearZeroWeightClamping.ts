/**
 * Restored from test/propagate/NearZeroWeightClamping.ts, deleted with the
 * TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step move).
 * Each test now runs on the Rust trainer through the public `trainDir`. One
 * `applyLearnings` in the original is one epoch here.
 *
 * Two originals read the internal `totalErrorAbsolute` of the hidden neuron
 * after `propagate` with no apply. The observable outcome of that gradient
 * is a change to the hidden neuron's bias or inbound weight after one epoch,
 * so the restored tests assert that instead.
 *
 * The large-creature test trains the fixture without its self-connections,
 * because the Rust trainer refuses recurrent creatures.
 *
 * DROPPED (Nigel's call, Dec 15): "hidden bias updates through near-zero
 * outbound weight". It asked h1's bias to move when the only path to the
 * output is a 1e-10 weight. The true gradient on that bias is about 1e-10:
 * the clamped target pushed back through the near-zero weight lands at
 * exactly +/-1 for TANH, so the Rust trainer's unsquash returns the hint and
 * the bias delta is 0. The TypeScript trainer only moved it through
 * mini-batch drift, which the full-batch Rust trainer does not have. Making
 * it pass would mean nudging biases on saturated targets, which would change
 * GRQ's training. "gradient reaches hidden neuron through near-zero outbound
 * weight" above still checks that h1 is reached through that weight.
 */
import { assert } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import {
  allFinite,
  biasOf,
  creatureFrom,
  trainOn,
  weightOf,
} from "./_helpers.ts";

const OPTIONS = {
  iterations: 1,
  learningRate: 0.1,
  maximumWeightAdjustmentScale: 1,
  maximumBiasAdjustmentScale: 1,
};

const OUTBOUND_NEAR_ZERO: CreatureExport = {
  input: 1,
  output: 1,
  neurons: [
    { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
    { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
  ],
  synapses: [
    { fromUUID: "input-0", toUUID: "h1", weight: 1.0 },
    { fromUUID: "h1", toUUID: "output-0", weight: 1e-10 },
  ],
};

const CHAIN_NEAR_ZERO: CreatureExport = {
  input: 1,
  output: 1,
  neurons: [
    { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
    { type: "hidden", uuid: "h2", squash: "TANH", bias: 0 },
    { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
  ],
  synapses: [
    { fromUUID: "input-0", toUUID: "h1", weight: 1.0 },
    { fromUUID: "h1", toUUID: "h2", weight: 1e-10 },
    { fromUUID: "h2", toUUID: "output-0", weight: 1.0 },
  ],
};

const SAMPLE = { input: [1.0], output: [0.5] };

/** True when h1's bias or its inbound weight moved during training. */
function h1Moved(json: CreatureExport): boolean {
  const creature = creatureFrom(json);
  trainOn(creature, [SAMPLE], OPTIONS);
  return biasOf(creature, "h1") !== 0 ||
    weightOf(creature, "input-0", "h1") !== 1.0;
}

Deno.test("restored NearZeroWeightClamping - gradient reaches hidden neuron through near-zero outbound weight", () => {
  assert(
    h1Moved(OUTBOUND_NEAR_ZERO),
    "H1 should receive gradient signal through near-zero outbound weight",
  );
});

Deno.test("restored NearZeroWeightClamping - gradient flows through deep near-zero chain", () => {
  assert(
    h1Moved(CHAIN_NEAR_ZERO),
    "H1 should receive gradient through near-zero weight chain",
  );
});

Deno.test("restored NearZeroWeightClamping - no gradient explosion from clamped targets", () => {
  const creature = creatureFrom(CHAIN_NEAR_ZERO);
  trainOn(creature, [SAMPLE], { ...OPTIONS, iterations: 3 });
  for (const synapse of creature.exportJSON().synapses) {
    assert(Number.isFinite(synapse.weight), `weight ${synapse.weight}`);
    assert(
      Math.abs(synapse.weight) < 1e6,
      `Weight should not explode, got ${synapse.weight}`,
    );
  }
  const out = creature.activate(new Float32Array([1.0]), false);
  assert(Number.isFinite(out[0]), `Output must be finite, got ${out[0]}`);
});

Deno.test("restored NearZeroWeightClamping - large creature finite values with near-zero paths", () => {
  const json = JSON.parse(
    Deno.readTextFileSync("test/propagate/large/creature.json"),
  ) as CreatureExport;
  // The Rust trainer trains forward-only creatures, so the fixture's 21
  // self-connections are left out; every other synapse is kept.
  const creature = creatureFrom({
    ...json,
    synapses: json.synapses.filter((s) => s.fromUUID !== s.toUUID),
  });
  const td = JSON.parse(
    Deno.readTextFileSync("test/propagate/large/td.json"),
  ) as { input: number[]; output: number[] }[];
  trainOn(creature, [td[0]], {
    ...OPTIONS,
    learningRate: 0.01,
  });
  const out = creature.activate(new Float32Array(td[0].input), false);
  for (let i = 0; i < out.length; i++) {
    assert(Number.isFinite(out[i]), `Output ${i} should be finite`);
  }
  assert(allFinite(creature), "every weight and bias must be finite");
});
