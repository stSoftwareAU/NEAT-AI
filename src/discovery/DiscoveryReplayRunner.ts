/**
 * Tries again, on one creature, what helped others before:
 * `Creature.discoveryReplayDir()`.
 *
 * All of it runs in the Rust library, see `neat-ai/src/discovery/replay.rs`.
 * This file passes the options on, and when to stop.
 *
 * @module DiscoveryReplayRunner
 */

import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import type {
  DiscoveryReplayDirInput,
  DiscoveryReplayDirResult,
  DiscoveryReplayRunnerLike,
} from "@discovery/DiscoveryReplayRunnerTypes.ts";
import { longCall } from "@discovery/LongCall.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { callNeatAiAboutAsync } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

export type {
  DiscoveryReplayDirInput,
  DiscoveryReplayDirResult,
  DiscoveryReplayEvaluationSummary,
  DiscoveryReplayRunnerLike,
} from "@discovery/DiscoveryReplayRunnerTypes.ts";

const MINUTE = 60_000;

/** Replays the success cache in the Rust library. */
export class DiscoveryReplayRunner implements DiscoveryReplayRunnerLike {
  async replayDir(
    input: DiscoveryReplayDirInput,
  ): Promise<DiscoveryReplayDirResult> {
    const { creature, dataDir, options, signal } = input;
    // The time starts here, not when the library gets to it.
    const deadline = earliestDeadline(input);
    const config = createNeatConfig(options);
    const successCache = config.discoverySuccessCacheDir;
    if (!successCache) {
      throw new ConfigurationError(
        "discoverySuccessCacheDir must be set to use discoveryReplayDir().",
        "INVALID_TYPE",
      );
    }
    const verify = config.discoveryReplayVerifyScores;
    const { answer: { outcome }, creatures } = await longCall(
      (run) =>
        callNeatAiAboutAsync<
          { outcome: DiscoveryReplayDirResult }
        >(
          "discovery.replay",
          exportJSON(creature),
          {
            run,
            id: CreatureUtil.makeUUID(creature),
            data: dataDir,
            successCache,
            threads: verify
              ? config.discoveryReplayConcurrency
              : config.threads,
            feedbackLoop: config.feedbackLoop,
            outputWeights: config.outputWeights,
            costName: config.costName,
            costOfGrowth: config.costOfGrowth,
            most: config.discoveryReplayMaxSingles,
            verify,
            rescore: config.discoveryReplayRescoreBaseline,
            deadline,
            seed: seedForElsewhere(),
          },
        ),
      { signal },
    );
    const { improvement, verifiedImprovement } = outcome;
    for (const better of [improvement, verifiedImprovement]) {
      if (better) better.creature = creatures.next().value;
    }
    return outcome;
  }
}

/** When to stop, in milliseconds since 1970, if there is a time for it. */
function earliestDeadline(
  { timeoutMinutes = 0, deadlineTS }: DiscoveryReplayDirInput,
): number | undefined {
  if (timeoutMinutes <= 0) return deadlineTS;
  const timeout = Date.now() + timeoutMinutes * MINUTE;
  return Math.min(timeout, deadlineTS ?? timeout);
}
