/**
 * Shared helpers for the back-propagation tests restored against the Rust
 * trainer (Issue #4241, step 1 of the two-step move). The originals were
 * deleted with the TypeScript trainer in 65b1766 (#4252); each restored file
 * names its original. They drive the public `trainDir`, which runs only on
 * `libneat_ai_backpropagation`.
 */
import { Creature, type CreatureExport } from "../../mod.ts";
import { Costs } from "@costs";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import { trainDir } from "@architecture/Training.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";

/** One training record. */
export interface Sample {
  input: number[];
  output: number[];
}

/**
 * Defaults every restored test trains with: deterministic sampling, the whole
 * data set each epoch, and no early stop. The originals drove the TypeScript
 * trainer directly, which had no target error, so the restored tests train
 * every epoch they ask for unless a test sets `targetError` itself.
 */
export const DETERMINISTIC: TrainOptions = {
  disableRandomSamples: true,
  trainingSampleRate: 1,
  targetError: 0,
};

const STEP_SCALE = "NEAT_AI_BACKPROP_STEP_SCALE";

/**
 * Train `creature` in place on `samples` through `trainDir` (MSE) and return
 * the result. The creature holds the trained weights afterwards.
 */
export function trainOn(
  creature: Creature,
  samples: Sample[],
  options: TrainOptions,
): TrainingResult {
  const dataSet = samples.map((s) => ({
    input: new Float32Array(s.input),
    output: new Float32Array(s.output),
  }));
  const dataDir = makeDataDir(dataSet, dataSet.length, {
    input: creature.input,
    output: creature.output,
  });
  // The TypeScript trainer applied each update whole. The Rust trainer
  // applies `NEAT_AI_BACKPROP_STEP_SCALE` of it (0.01 unless set), so the
  // restored tests ask for the whole step, as the originals had.
  const previousStep = Deno.env.get(STEP_SCALE);
  Deno.env.set(STEP_SCALE, "1");
  try {
    return trainDir(
      creature,
      dataDir,
      { ...DETERMINISTIC, ...options },
      Costs.find("MSE"),
    );
  } finally {
    if (previousStep === undefined) Deno.env.delete(STEP_SCALE);
    else Deno.env.set(STEP_SCALE, previousStep);
    Deno.removeSync(dataDir, { recursive: true });
  }
}

/** Mean squared error of `creature` over `samples`, measured in TypeScript. */
export function mse(creature: Creature, samples: Sample[]): number {
  let total = 0;
  let count = 0;
  for (const s of samples) {
    const out = creature.activate(new Float32Array(s.input), false);
    for (let i = 0; i < s.output.length; i++) {
      const d = out[i] - s.output[i];
      total += d * d;
      count++;
    }
  }
  return total / count;
}

/**
 * A forward-only creature from JSON, validated. The Rust trainer refuses
 * recurrent creatures, so every restored test trains forward-only.
 */
export function creatureFrom(json: CreatureExport): Creature {
  const creature = Creature.fromJSON(json);
  creature.forwardOnly = true;
  creature.validate();
  return creature;
}

/** Deterministic pseudo-random numbers in [-1, 1) (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

/** The weight of the synapse `from → to` in `creature`'s export. */
export function weightOf(creature: Creature, from: string, to: string): number {
  const synapse = creature.exportJSON().synapses.find((s) =>
    s.fromUUID === from && s.toUUID === to
  );
  if (synapse === undefined) throw new Error(`no synapse ${from} → ${to}`);
  return synapse.weight;
}

/** The bias of neuron `uuid` in `creature`'s export. */
export function biasOf(creature: Creature, uuid: string): number {
  const neuron = creature.exportJSON().neurons.find((n) => n.uuid === uuid);
  if (neuron === undefined) throw new Error(`no neuron ${uuid}`);
  return neuron.bias;
}

/** True when every weight and bias in `creature` is finite. */
export function allFinite(creature: Creature): boolean {
  const json = creature.exportJSON();
  return json.neurons.every((n) => Number.isFinite(n.bias)) &&
    json.synapses.every((s) => Number.isFinite(s.weight));
}
