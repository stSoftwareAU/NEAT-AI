/**
 * Scores the creatures of an `evolveRL` run: each plays the same episodes, and the
 * mean of what they returned says how good it is.
 */

import type { Creature } from "@creature";
import type { EpisodeAdapter } from "@creature/EpisodeAdapter.ts";
import { runEpisode } from "@creature/EpisodeRunner.ts";
import {
  defaultRewardToError,
  type EpisodeTrialsEvent,
} from "@creature/EpisodeTrials.ts";
import type { EpisodeWorkerPool } from "@creature/EpisodeWorkerPool.ts";
import { ActivationError } from "@errors/ActivationError.ts";
import { WasmError } from "@errors/WasmError.ts";
import { getLogger } from "@utils/Logger.ts";

/** How long episodes may keep this thread before anything else gets a turn. */
const TURN_MS = 100;

/** What one episode came to. */
interface Trial {
  readonly reward: number;
  readonly steps: number;
}

/** What all episodes of one creature came to. */
export interface EpisodeScore {
  /** `null` for a creature that is of no use. */
  readonly error: number | null;
  readonly meanReward: number;
  readonly episodes: number;
  /** The steps of all its episodes together. */
  readonly steps: number;
  readonly tags: { readonly trialRewards: string; readonly meanReward: string };
}

export interface EpisodeScorerDeps<S, A> {
  readonly adapter: EpisodeAdapter<S, A>;
  readonly onEpisodeTrials?: (event: EpisodeTrialsEvent) => void;
  /** Plays the episodes on other threads. Without it they are played on this one. */
  readonly workerPool?: EpisodeWorkerPool;
}

/** Plays the episodes of a run, and stops when the run no longer waits for them. */
export class EpisodeScorer<S, A> {
  readonly #adapter: EpisodeAdapter<S, A>;
  readonly #onEpisodeTrials?: (event: EpisodeTrialsEvent) => void;
  readonly #workerPool?: EpisodeWorkerPool;
  #isStopped = false;

  constructor(deps: EpisodeScorerDeps<S, A>) {
    this.#adapter = deps.adapter;
    this.#onEpisodeTrials = deps.onEpisodeTrials;
    this.#workerPool = deps.workerPool;
  }

  get isStopped(): boolean {
    return this.#isStopped;
  }

  /** Nobody waits for the scores any more: no other episode starts. */
  stop(): void {
    this.#isStopped = true;
    this.#workerPool?.terminate();
  }

  /**
   * Has each of `creatures` play one episode for each of `seeds`, and scores it in
   * the same order. Answers with nothing if it was stopped before all had played.
   *
   * A creature that cannot be activated gets the worst score (Issue #2669). Any other
   * error is a fault in the adapter or in this package, so it goes to the caller.
   */
  async score(
    generation: number,
    seeds: readonly number[],
    creatures: readonly Creature[],
  ): Promise<EpisodeScore[] | undefined> {
    const played = this.#workerPool
      ? await Promise.all(
        creatures.map((creature) =>
          this.#workerPool!.runEpisodes(creature, seeds).catch((error) => {
            const trial = worst(creature, error);
            return seeds.map(() => trial);
          })
        ),
      )
      : await this.#playHere(seeds, creatures);
    if (this.#isStopped) return;
    return played.map((trials, index) =>
      this.#judge(generation, creatures[index], trials)
    );
  }

  async #playHere(
    seeds: readonly number[],
    creatures: readonly Creature[],
  ): Promise<Trial[][]> {
    const played: Trial[][] = [];
    let turn = performance.now();
    for (const creature of creatures) {
      const trials: Trial[] = [];
      played.push(trials);
      for (const seed of seeds) {
        if (this.#isStopped) return played;
        try {
          // An adapter plays one episode at a time.
          // deno-lint-ignore no-await-in-loop
          const { returnValue, steps } = await runEpisode(
            this.#adapter,
            creature,
            seed,
          );
          trials.push({ reward: returnValue, steps });
        } catch (error) {
          trials.push(worst(creature, error));
        }
        if (performance.now() - turn < TURN_MS) continue;
        // A signal, or the end of the run, would otherwise wait for all episodes.
        // deno-lint-ignore no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve));
        turn = performance.now();
      }
    }
    return played;
  }

  #judge(
    generation: number,
    creature: Creature,
    trials: readonly Trial[],
  ): EpisodeScore {
    const trialRewards = trials.map(({ reward }) => reward);
    const meanReward = mean(trialRewards);
    const isUsable = Number.isFinite(meanReward);
    const error = isUsable ? defaultRewardToError(meanReward) : null;
    if (error !== null) {
      this.#onEpisodeTrials?.({
        generation,
        creatureUuid: creature.uuid,
        trialRewards,
        meanReward,
        stdReward: Math.sqrt(
          mean(trialRewards.map((reward) => (reward - meanReward) ** 2)),
        ),
        error,
      });
    }
    return {
      error,
      meanReward,
      episodes: trials.length,
      steps: trials.reduce((total, { steps }) => total + steps, 0),
      tags: {
        trialRewards: trialRewards.join(","),
        meanReward: String(meanReward),
      },
    };
  }
}

function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

/** The episode of a creature that cannot be activated. Throws any other `error`. */
function worst(creature: Creature, error: unknown): Trial {
  const isWasm = error instanceof WasmError;
  if (!isWasm && !(error instanceof ActivationError)) throw error;
  getLogger().warn(
    `[EpisodeScorer] ${isWasm ? "WASM" : "Activation"} failure on creature ` +
      `${creature.uuid?.substring(0, 8) ?? "unknown"}: ${error.message}`,
  );
  return { reward: -Infinity, steps: 0 };
}
