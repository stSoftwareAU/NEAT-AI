/**
 * CreatureTraining.ts - Scoring and discovery on a folder of training data.
 *
 * Extracted from Creature.ts (Issue #1409) to keep the Creature class
 * under 500 lines and each module focused on a single responsibility.
 */

import type { Creature } from "@creature";
import { calculate as calculateScore } from "@architecture/Score.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Costs } from "@costs";
import {
  type DiscoveryDirResult,
  DiscoveryRunner,
  type DiscoveryRunnerLike,
} from "@discovery/DiscoveryRunner.ts";
import {
  type DiscoveryReplayDirResult,
  DiscoveryReplayRunner,
  type DiscoveryReplayRunnerLike,
} from "@discovery/DiscoveryReplayRunner.ts";

/**
 * Score the creature using a dataset directory.
 */
export async function scoreDir(
  creature: Creature,
  dataDir: string,
  options: NeatOptions,
): Promise<{ score: number; error: number }> {
  const config = createNeatConfig(options);

  const result = await creature.evaluateDir(
    dataDir,
    Costs.find(config.costName),
    config.feedbackLoop,
    undefined,
    undefined,
    // Issue #3865: honour an explicit `rustScorer` option on the direct
    // score path too, layered over `NEAT_AI_RUST_SCORER_*`.
    config.rustScorer,
    config.outputWeights,
  );

  creature.score = calculateScore(
    creature,
    result.error,
    config.costOfGrowth,
  );
  return { error: result.error, score: creature.score };
}

/**
 * Run the discovery process for this creature using a dataset directory.
 */
export async function discoveryDir(
  creature: Creature,
  dataDir: string,
  options: NeatOptions,
  deps?: { runner?: DiscoveryRunnerLike },
): Promise<DiscoveryDirResult> {
  const runner = deps?.runner ?? new DiscoveryRunner();
  return await runner.discoverDir({
    creature,
    dataDir,
    options,
  });
}

/**
 * Replay cached discovery successes against this creature.
 */
export async function discoveryReplayDir(
  creature: Creature,
  dataDir: string,
  options: NeatOptions,
  deps?: { runner?: DiscoveryReplayRunnerLike },
): Promise<DiscoveryReplayDirResult> {
  const runner = deps?.runner ?? new DiscoveryReplayRunner();
  return await runner.replayDir({
    creature,
    dataDir,
    options,
  });
}
