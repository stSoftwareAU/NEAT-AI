/**
 * Evolution against a simulator: the run in {@link evolveToTheEnd}, with creatures
 * that are scored here by the episodes they play.
 */

import { createNeatConfig, type NeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type { TrainingEvent } from "@config/TrainingEvent.ts";
import { refuseOutputWeights } from "@costs/OutputWeights.ts";
import { Creature } from "@creature";
import type { EpisodeAdapter } from "@creature/EpisodeAdapter.ts";
import { type EpisodeScore, EpisodeScorer } from "@creature/EpisodeScorer.ts";
import type { EpisodeTrialsEvent } from "@creature/EpisodeTrials.ts";
import { EpisodeWorkerPool } from "@creature/EpisodeWorkerPool.ts";
import type { AdapterDescription } from "@creature/EpisodeWorkerProtocol.ts";
import { type Candidate, evolveToTheEnd } from "@creature/EvolveRun.ts";
import type { EvolveResult } from "@creature/EvolveRunStatistics.ts";
import { buildRLSeedSet } from "@creature/EvolveRLSeedSet.ts";
import {
  type EvolveRLMilestone,
  MilestoneRecorder,
} from "@creature/EvolveRLStatistics.ts";
import { assertEvolveCallerUsable } from "@creature/EvolveCaller.ts";
import { emitTrainingEvent } from "@neat/TrainingEventEmitter.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";
import { clearWasmCompilationCache } from "@wasm/WasmCompilationCache.ts";

/**
 * Caller-tunable options for {@link evolveRL} (Issue #2628).
 *
 * Layered on top of {@link NeatOptions} so the same evolutionary stop
 * conditions and lifecycle events used by `evolveDir()` apply here too.
 */
export interface EvolveRLOptions extends NeatOptions {
  /**
   * Number of episodes per creature per generation; per-creature fitness is
   * the mean return across these episodes. Default: `3`.
   */
  episodesPerCreature?: number;
  /**
   * Base seed mixed into the per-generation seed set. When omitted, a
   * time-based default is used so the seed set still rotates between
   * generations and across runs. Pin this when you need reproducibility.
   */
  seed?: number;
  /**
   * When `true`, every generation uses `seedSet(0)` instead of rotating with
   * the generation counter. Tests / regression only — real evolution should
   * keep this `false` so creatures cannot over-fit one map. Default: `false`.
   */
  fixedSeedSet?: boolean;
  /**
   * Issue #2629: when `true`, `evolveRL()` collects a per-milestone payload
   * (best-creature score / topology, mean episode steps, generation
   * wall-clock) at generations `1, 2, 5, 10, 20, 50, 100, 200, 500, 1000`
   * and beyond at powers of ten. Each payload is emitted on
   * `onTrainingEvent` as an `evolverl_milestone` event and the full sequence
   * is returned as `milestones` on the run summary. Default `false` keeps
   * the collection cost (best-creature topology snapshot, per-episode step
   * counts) off the hot path.
   *
   * Issue #2647: when the run terminates between two scheduled milestones,
   * a synthetic final-generation milestone is appended so the last entry of
   * `milestones` always matches `result.generation`.
   */
  statistics?: boolean;
  /**
   * Optional callback fired once per scored creature per generation with the
   * per-episode reward breakdown so callers can chart variance. Fired
   * synchronously inside the fitness phase; throwing here aborts the
   * generation, so wrap any noisy I/O.
   */
  onEpisodeTrials?: (event: EpisodeTrialsEvent) => void;
  /**
   * Optional {@link AbortSignal} that allows the caller to interrupt the
   * evolution run externally without sending an OS signal. When the signal is
   * aborted, `evolveRL()` exits the generation loop after the current
   * generation completes and returns the best result found so far. Prefer
   * this over sending `SIGTERM` in tests: `Deno.kill(Deno.pid, "SIGTERM")`
   * from a worker thread reaches the main process and can abort the whole
   * parallel test runner.
   */
  signal?: AbortSignal;
  /**
   * Issue #2612: Adapter description used to spin up the parallel
   * episode-rollout pool. When omitted, every rollout runs inline on the
   * main thread regardless of `config.threads` — the worker pool needs an
   * importable URL since adapter instances themselves cannot cross the
   * worker boundary (they may close over functions, sockets, etc.).
   *
   * When supplied alongside `threads > 1`, every creature is dispatched to
   * a worker pool of size `threads`. The main-thread `adapter` argument
   * passed to `Creature.evolveRL()` is still used for type checking and
   * graceful fallback, so authors should make sure both produce identical
   * trajectories given the same seed.
   */
  adapterDescription?: AdapterDescription;
}

/** What {@link evolveRL} came to. */
export type EvolveRLResult = EvolveResult & {
  /**
   * Issue #2629: per-milestone payloads collected when `statistics === true`.
   * Omitted entirely when statistics are disabled so the return shape stays
   * unchanged from #2628 for callers that did not opt in.
   */
  milestones?: EvolveRLMilestone[];
};

/**
 * Evolves `creature` in the simulator behind `adapter`, and leaves the best creature
 * in it.
 *
 * The run is the one of `evolveDir`: it stops for the same reasons (`targetError`,
 * `timeoutMinutes`, `iterations`, SIGTERM), has the same deadlines and tells the same
 * events. Only the scoring differs. Each creature plays `episodesPerCreature`
 * episodes, and the mean of what they return becomes its error with
 * {@link defaultRewardToError}, so `targetError` keeps its meaning.
 *
 * All creatures of a generation play the same seeds, so they can be compared, and
 * each generation has other seeds, so none gets used to one map.
 */
export async function evolveRL<S, A>(
  creature: Creature,
  adapter: EpisodeAdapter<S, A>,
  options: EvolveRLOptions,
  deps?: { startTimeMS?: number },
): Promise<EvolveRLResult> {
  assertEvolveCallerUsable(creature, "evolveRL");
  if (creature.input !== adapter.observationLength) {
    throw new Error(
      `Creature input ${creature.input} does not match adapter ` +
        `observationLength ${adapter.observationLength}`,
    );
  }
  const start = deps?.startTimeMS ?? Date.now();
  const config = createNeatConfig(options);
  refuseOutputWeights(config.outputWeights, "evolveRL");
  const recorder = options.statistics ? new MilestoneRecorder() : undefined;
  const scorer = new EpisodeScorer({
    adapter,
    onEpisodeTrials: options.onEpisodeTrials,
    workerPool: await episodeWorkers(options, config),
  });
  const seeds = seedsOf(options);

  let run: number | undefined;
  let fault: { error: unknown } | undefined;
  const judge = async (generation: number, candidates: Candidate[]) => {
    try {
      const scores = await play(scorer, generation, seeds, candidates);
      if (!scores) return;
      recorder?.scored(generation, candidates, scores);
      callNeatAi("evolve.scored", {
        run,
        generation,
        verdicts: scores.map(({ error, tags }) => ({ error, tags })),
      });
    } catch (error) {
      if (scorer.isStopped) return;
      fault = { error };
      callNeatAi("evolve.fail", { run, why: String(error) });
    }
  };
  const tell = (milestone: EvolveRLMilestone | undefined) => {
    if (!milestone) return;
    emitTrainingEvent(config.onTrainingEvent, {
      kind: "evolverl_milestone",
      timestamp: Temporal.Now.instant().toString(),
      ...milestone,
    });
  };
  const interrupt = () => {
    getLogger().info("AbortSignal received, stopping evolveRL...");
    callNeatAi("evolve.stop", { run });
  };
  const { signal } = options;
  try {
    const result = await evolveToTheEnd(creature, options, config, {
      label: "evolveRL",
      start,
      onStart: (number) => {
        run = number;
        if (signal?.aborted) interrupt();
        else signal?.addEventListener("abort", interrupt);
      },
      onEvent: (event: TrainingEvent) => {
        if (event.kind === "generation_complete") {
          tell(recorder?.complete(event));
        }
      },
      onCandidates: judge,
    });
    if (!recorder) return result;
    tell(recorder.finish());
    return { ...result, milestones: recorder.milestones };
  } catch (error) {
    // The run only knows the words of what went wrong here.
    throw fault ? fault.error : error;
  } finally {
    signal?.removeEventListener("abort", interrupt);
    scorer.stop();
    // The next run compiles creatures of its own.
    clearWasmCompilationCache();
  }
}

/** The threads that play the episodes, if the caller asked for more than one. */
async function episodeWorkers(
  { adapterDescription }: EvolveRLOptions,
  { threads }: NeatConfig,
): Promise<EpisodeWorkerPool | undefined> {
  if (threads <= 1) return;
  if (adapterDescription) {
    return await EpisodeWorkerPool.create({
      adapter: adapterDescription,
      threads,
      direct: adapterDescription.direct === true,
    });
  }
  // Another thread cannot get an adapter, only the address of a module to load.
  getLogger().warn(
    "[evolveRL] config.threads > 1 but no adapterDescription supplied; " +
      "falling back to single-threaded inline rollouts. Pass " +
      "options.adapterDescription = { url, config } to enable the parallel pool.",
  );
}

/** The seeds of the episodes in each generation. */
function seedsOf(
  { episodesPerCreature = 3, seed, fixedSeedSet }: EvolveRLOptions,
): (generation: number) => number[] {
  const episodes = Math.max(1, Math.floor(episodesPerCreature));
  // Without a seed two runs differ.
  const base = Math.floor(seed ?? Date.now()) >>> 0;
  return (generation) =>
    buildRLSeedSet(base, generation, episodes, fixedSeedSet === true);
}

async function play<S, A>(
  scorer: EpisodeScorer<S, A>,
  generation: number,
  seeds: (generation: number) => number[],
  candidates: Candidate[],
): Promise<EpisodeScore[] | undefined> {
  const creatures = candidates.map(({ uuid, creature }) => {
    const player = Creature.fromJSON(creature);
    player.uuid = uuid;
    return player;
  });
  try {
    return await scorer.score(generation, seeds(generation), creatures);
  } finally {
    for (const player of creatures) player.dispose();
  }
}
