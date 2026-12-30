/**
 * Gives the creatures of a generation their scores. The Rust library does the
 * scoring, all of it in one job of the run's threads (`neat-ai/src/evolve/`); this
 * side sends the creatures and writes down what came back.
 *
 * @module Fitness
 */
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import {
  markScoreFidelity,
  partialCorpusFidelity,
  refreshExactScoreFidelity,
} from "@architecture/ScoreFidelity.ts";
import { scoreText } from "@blackbox/FineTune.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { Creature } from "@creature";
import type {
  GenerationScores,
  WorkerHandler,
} from "@multithreading/workers/WorkerHandler.ts";
import type { Mutator } from "@neat/Mutator.ts";
import { addTag } from "@stsoftware/tags/mod";
import { getLogger } from "@utils/Logger.ts";

/** What scores a population, and how the newest generation went. */
export abstract class PopulationScorer {
  /** Creatures that waited for a score at the start. */
  lastQueueMaxDepth = 0;
  /** Milliseconds it took to work the scores out from the errors. */
  lastScorerMs = 0;
  /** Creatures that were scored. One that stands for its copies counts once. */
  lastScoredCreatureCount = 0;
  /** Times the scorer program was started. */
  lastBatchScorerInvocations = 0;
  /** Creatures the scorer program scored. */
  lastCreaturesBatchScored = 0;
  /** Creatures that were scored without it. */
  lastCreaturesPerCreatureScored = 0;
  /** How the race went, when there was one. */
  lastRacingSummary?: GenerationScores["race"];

  /**
   * Scores the creatures that have no score yet.
   *
   * @param additionalWorkers - More lanes that have nothing else to do.
   * @param signal - Ends the scoring early. What has no score by then gets the worst.
   */
  abstract calculate(
    population: Creature[],
    additionalWorkers?: WorkerHandler[],
    signal?: AbortSignal,
  ): Promise<void>;

  protected forgetLast(): void {
    this.lastQueueMaxDepth = 0;
    this.lastScorerMs = 0;
    this.lastScoredCreatureCount = 0;
    this.lastBatchScorerInvocations = 0;
    this.lastCreaturesBatchScored = 0;
    this.lastCreaturesPerCreatureScored = 0;
    this.lastRacingSummary = undefined;
  }
}

/** What the scores depend on, apart from the training data. */
export type FitnessConfig = Pick<
  NeatConfig,
  "costOfGrowth" | "elitism" | "feedbackLoop" | "racing" | "rustScorer"
>;

/** Scores a population on the training data of its lanes. */
export class Fitness extends PopulationScorer {
  /**
   * @param workers - The lanes that score.
   * @param mutator - Hears what scoring each creature cost.
   */
  constructor(
    private readonly workers: WorkerHandler[],
    private readonly config: FitnessConfig,
    private readonly mutator?: Mutator,
  ) {
    super();
  }

  override async calculate(
    population: Creature[],
    additionalWorkers?: WorkerHandler[],
    signal?: AbortSignal,
  ): Promise<void> {
    this.forgetLast();
    const copies = Map.groupBy(
      population.filter(({ score }) => score === undefined),
      (creature) => CreatureUtil.makeUUID(creature),
    );
    if (copies.size === 0) return;
    this.lastQueueMaxDepth = copies.size;

    const scores = await this.score(
      [...copies.values()].map(([creature]) => creature),
      population.filter(({ score }) => score !== undefined),
      healthyLanes([...this.workers, ...(additionalWorkers ?? [])]),
      signal,
    );
    [...copies.values()].forEach((same, at) => {
      const scored = scores?.scores[at];
      for (const creature of same) {
        creature.score = Number(scored?.score ?? -Infinity);
        addTag(creature, "error", scored?.error ?? "Infinity");
        addTag(creature, "score", creature.score.toString());
      }
      if (!scored) return;
      const [creature] = same;
      if (scored.givenUpAfter === null) {
        this.mutator?.recordEvaluated(creature, scored.ms);
        refreshExactScoreFidelity(creature);
        return;
      }
      addTag(
        creature,
        "racing",
        `abandoned ${scored.givenUpAfter}/${scores.records}`,
      );
      markScoreFidelity(
        creature,
        partialCorpusFidelity(scored.givenUpAfter, scores.records),
      );
    });
  }

  /** Nothing comes back from a scoring that `signal` ended. */
  private async score(
    creatures: Creature[],
    others: Creature[],
    lanes: WorkerHandler[],
    signal?: AbortSignal,
  ): Promise<GenerationScores | undefined> {
    if (signal?.aborted) return undefined;
    const { costOfGrowth, elitism, feedbackLoop, racing, rustScorer } =
      this.config;
    const [lane] = lanes;
    const { taskID, response } = lane.score(creatures, {
      scored: others.map(({ uuid, score }) => ({
        uuid: uuid ?? "",
        score: scoreText(score),
      })),
      costOfGrowth,
      feedbackLoop,
      rustScorer,
      racing,
      elitism: Math.max(2, Math.floor(elitism)),
      threads: lanes.length,
    });
    const giveUp = () => lane.cancelTask(taskID, "the generation was ended");
    signal?.addEventListener("abort", giveUp, { once: true });
    try {
      const scores = (await response).evaluate!;
      this.lastScorerMs = scores.scoringMs;
      this.lastBatchScorerInvocations = scores.calls;
      this.lastCreaturesBatchScored = scores.byProgram;
      this.lastCreaturesPerCreatureScored = scores.byLibrary;
      this.lastScoredCreatureCount = scores.byProgram + scores.byLibrary;
      this.lastRacingSummary = scores.race;
      return scores;
    } catch (error) {
      if (signal?.aborted) return undefined;
      throw error;
    } finally {
      signal?.removeEventListener("abort", giveUp);
    }
  }
}

function healthyLanes(lanes: WorkerHandler[]): WorkerHandler[] {
  const healthy = lanes.filter((lane) => lane.isHealthy());
  const lost = lanes.length - healthy.length;
  if (lost > 0) {
    getLogger().warn(
      `[Fitness] ${lost} of ${lanes.length} worker(s) are quarantined and ` +
        "cannot evaluate (GRQ #4489)",
    );
  }
  if (healthy.length === 0) {
    throw new Error(
      `none of the ${lanes.length} lanes can score this generation`,
    );
  }
  return healthy;
}
