import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";

/** What the Rust library needs to score a creature on the data in `data`. */
export function scoringFields(data: string, options: NeatOptions = {}) {
  const { costName, costOfGrowth, feedbackLoop, outputWeights } =
    createNeatConfig(options);
  return { data, costName, costOfGrowth, feedbackLoop, outputWeights };
}
