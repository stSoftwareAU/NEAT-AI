/**
 * Saves the population of a run through `neat-ai/src/checkpoint.rs`, which owns
 * the files: what they hold, how a new population takes the place of the last one
 * and what happens when that fails.
 *
 * What is here is about live creatures: which of them can still be exported, and
 * how many are in memory as JSON at once (Issue #3436).
 */

import { resolve } from "@std/path";
import type { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { getLogger } from "@utils/Logger.ts";
import {
  callNeatAi,
  callNeatAiAsync,
  callNeatAiOnEachAsync,
} from "@utils/NeatAiLibrary.ts";

/**
 * Default number of creatures exported and written at once. Small enough to bound
 * peak heap, large enough to keep the filesystem busy.
 */
export const DEFAULT_CHECKPOINT_WRITE_BATCH_SIZE = 8;

/** The population state a checkpoint write needs — satisfied by `Neat`. */
export interface CheckpointSource {
  readonly population: Creature[];
  readonly warmupGenerations: number;
  readonly currentGeneration: number;
}

/** Optional overrides; production callers pass none. */
export interface CheckpointWriteOptions {
  /**
   * Maximum number of creatures held as JSON at once.
   * Defaults to {@link DEFAULT_CHECKPOINT_WRITE_BATCH_SIZE}.
   */
  batchSize?: number;
}

/**
 * True when `creature` has been disposed (`Creature.dispose()`): every live
 * creature has at least `input` neurons. Checked before the export, so that a
 * mistake in the export of a live creature is never taken for disposal (Issue
 * #4050 review).
 */
function isDisposedCreature(creature: Creature): boolean {
  return creature.neurons.length < creature.input;
}

/**
 * Saves every population member to `dir` as `1.json`, `2.json`, … in bounded
 * batches. The last saved population stays until all of the new one is on disk,
 * and when anything fails.
 *
 * A generation that was abandoned past the hard deadline may still be running. So
 * the members and their order are those at entry (Issue #4052), and a member that
 * it disposes in the meantime is named and left out (Issue #4050). So is one that
 * could not be read again, because a weight is not a number for example.
 *
 * @throws RangeError when `batchSize` is not a positive integer.
 */
export async function writeCreatures(
  source: CheckpointSource,
  dir: string,
  options: CheckpointWriteOptions = {},
): Promise<void> {
  const batchSize = options.batchSize ?? DEFAULT_CHECKPOINT_WRITE_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError(
      `batchSize must be a positive integer, got ${batchSize}`,
    );
  }
  const population = [...source.population];
  const { warmupGenerations, currentGeneration } = source;
  const save = crypto.randomUUID();
  let leftOut = 0;
  try {
    await callNeatAiAsync("checkpoint.begin", {
      save,
      folder: resolve(dir),
      warmupGenerations,
      currentGeneration,
    });
    for (let start = 0; start < population.length; start += batchSize) {
      const batch: { place: number; name?: string }[] = [];
      const creatures: CreatureExport[] = [];
      population.slice(start, start + batchSize).forEach((creature, index) => {
        if (isDisposedCreature(creature)) {
          leftOut++;
          getLogger().warn(
            `[CheckpointWriter] Skipping disposed creature ${creature.uuid} ` +
              `(neurons.length=${creature.neurons.length} < input=${creature.input}) ` +
              `— Issue #4050`,
          );
          return;
        }
        creatures.push(creature.exportJSON());
        batch.push({ place: start + index + 1, name: creature.uuid });
      });
      if (batch.length === 0) continue;
      // One batch after the other keeps the number of creatures held as JSON low.
      // deno-lint-ignore no-await-in-loop
      const { leftOut: unsavable, lines } = await callNeatAiOnEachAsync<
        { leftOut: number; lines: { level: "warn"; text: string }[] }
      >("checkpoint.add", creatures, { save, candidates: batch });
      leftOut += unsavable;
      for (const { level, text } of lines) getLogger()[level](text);
    }
    await callNeatAiAsync("checkpoint.commit", { save, leftOut });
  } finally {
    callNeatAi("checkpoint.end", { save });
  }
  if (leftOut > 0) {
    getLogger().warn(
      `[CheckpointWriter] Skipped ${leftOut} of ${population.length} ` +
        `creature(s); wrote ${population.length - leftOut}`,
    );
  }
}
