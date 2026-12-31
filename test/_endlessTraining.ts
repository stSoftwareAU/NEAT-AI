/** A training run that goes on until its deadline, for tests of what happens meanwhile. */
import type { TrainOptions } from "@config/TrainOptions.ts";
import { Creature } from "@creature";
import { makeDataDir } from "@architecture/DataSet.ts";

/** One record, which asks for 100,000. The caller removes the folder. */
export function distantData(): string {
  return makeDataDir([{
    input: new Float32Array([1]),
    output: new Float32Array([100_000]),
  }], 1);
}

/** Answers 1 to {@link distantData}. */
export function distantCreature(): Creature {
  return Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 1 }],
  });
}

/**
 * With {@link distantData}, each epoch brings the answer nearer by a small
 * step. The target is millions of them away, and the ordinary trainer stops
 * sooner only when an epoch does not help.
 */
export const ENDLESS: Partial<TrainOptions> = {
  trainer: "ordinary",
  iterations: Number.MAX_SAFE_INTEGER,
  targetError: 0,
  // Left out, the strategy is drawn, and some bring the rate down to nothing.
  learningRateStrategy: "fixed",
};
