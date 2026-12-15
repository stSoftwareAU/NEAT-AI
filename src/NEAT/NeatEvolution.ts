/**
 * NeatEvolution.ts - Core evolution loop for the NEAT algorithm.
 *
 * Extracted from Neat.ts (Issue #1599) to keep the Neat class
 * under 500 lines and each module focused on a single responsibility.
 */

import { assert } from "@std/assert";
import { addTag, getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { trimPopulationToSize } from "@neat/PopulationCap.ts";
import { injectRandomImmigrants } from "@neat/RandomImmigrants.ts";
import { DeDuplicator } from "@architecture/DeDuplicator.ts";
import {
  computeAverageScore,
  makeElitists,
  sortCreaturesByScore,
} from "@architecture/ElitismUtils.ts";
import {
  FindTunePopulation,
  fineTuneWork,
} from "@blackbox/FineTunePopulation.ts";
import { Breed } from "@breed/Breed.ts";
import { ParallelBreeding } from "@breed/ParallelBreeding.ts";
import { buildCohortStdContext } from "@breed/ParentSelection.ts";
import { recordLineage } from "@archive/CreatureLineage.ts";
import { AddConnection } from "@mutate/AddConnection.ts";
import { allocateBreedingQuotas } from "@neat/BreedingQuotas.ts";
import { applyStagnationToQuotas } from "@neat/SpeciesPlateauDetector.ts";
import { Genus } from "@neat/Genus.ts";
import { checkMemoryAndEvict, logMemoryUsage } from "@neat/MemoryMonitor.ts";
import { createMemoryPressureSink } from "@neat/createMemoryPressureSink.ts";
import { computePerTaskTimeoutMinutes } from "@neat/PerTaskTrainingTimeout.ts";
import { flushTrainingGainLog } from "@neat/NeatScheduling.ts";
import { Mutator } from "@neat/Mutator.ts";
import { mutateCooperatively } from "@neat/CooperativeMutation.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import type { EventLoopWatchdogPhase } from "@neat/EventLoopWatchdog.ts";
import { CRISPR } from "@reconstruct/CRISPR.ts";
import { CrisprError } from "@errors/CrisprError.ts";
import { simplify } from "@optimize/Simplify.ts";
import { appendAll } from "@utils/ArrayAppend.ts";
import { validateOrDiagnose } from "@utils/Diagnostics.ts";
import { getLogger } from "@utils/Logger.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import {
  computeSquashHistogram,
  type SquashHistogram,
} from "@neat/SquashHistogram.ts";
import {
  computeTopologyAverages,
  type TopologyAverages,
} from "@neat/TopologyAverages.ts";
import {
  MULTI_OPERATOR_ATTRIBUTION_NOTE,
  type MutationOperatorReport,
} from "@neat/MutationOperatorReport.ts";
import { formatMutationOperatorReport } from "@neat/MutationOperatorLog.ts";
import type {
  GenerationPhaseTiming,
  GenerationThroughputMetrics,
  PhaseWorkerUtilisation,
  WorkerUtilisationSnapshot,
} from "@config/TrainingEvent.ts";
import type { Neat } from "@neat/Neat.ts";
import { computeThroughputMetrics } from "@neat/ThroughputMetrics.ts";
import { emitTrainingEvent } from "@neat/TrainingEventEmitter.ts";
import { preWarmWasmCache } from "@wasm/WasmCachePreWarmer.ts";
import { computeAdaptivePopulationSize } from "@neat/AdaptivePopulationSizer.ts";
import {
  captureUtilisationSnapshot,
  computeOverallCpuUtilisation,
} from "@neat/CpuUtilisation.ts";
import { assemblePopulationWithinBudget } from "@neat/PopulationBudget.ts";
import { HARD_DEADLINE_WATCHDOG_INTERVAL_MS } from "@neat/HardDeadline.ts";
import {
  type MergedExternalResults,
  processCompletedResults,
} from "@neat/ProcessCompletedResults.ts";
import {
  countRankableCreatures,
  selectRankedTrainingCandidates,
} from "@neat/TrainingCandidates.ts";
import {
  applySeedWarmupTagsAtSave,
  isSeedWarmupStructuralLockActive,
} from "@architecture/CreatureFactory.ts";

/**
 * The result returned by a single call to `evolve()`.
 *
 * Issue #2330: Named export so that `Neat.ts` can reference it explicitly,
 * avoiding potential circular-type-resolution issues that arise from using
 * `ReturnType<typeof evolution.evolve>` across a circular module boundary.
 */
export interface EvolveResult {
  fittest: Creature;
  averageScore: number;
  plateau: {
    onPlateau: boolean;
    generationsOnPlateau: number;
    improvementRate: number | null;
    mutationMultiplier: number;
  };
  phaseTiming: GenerationPhaseTiming;
  /** Compact throughput counters for this generation. Issue #2330. */
  throughput: GenerationThroughputMetrics;
  /**
   * Issue #3263: canonical squash name → count across the population after
   * this generation's breeding/mutation. Diagnostic telemetry for the
   * squash-budget A/B experiment.
   */
  squashHistogram: SquashHistogram;
  /**
   * Issue #3402: mean neuron and synapse counts across the population after
   * this generation. Forwarded onto `generation_complete` events so a
   * memory-profile line can attribute heap growth to topology growth.
   */
  topologyAverages: TopologyAverages;
  /**
   * Issue #3971: per-operator mutation outcome telemetry for this generation —
   * proposals, no-changes, evaluations, selection outcomes, score-delta
   * distributions and depth buckets, per mutation operator.
   */
  mutationOperators: MutationOperatorReport;
  /**
   * Set only when construction (breeding, mutation or deduplication) was
   * abandoned past the hard deadline. The generation did not complete, so
   * callers must not bank it. A fitness-abandoned result (Issue #4052) leaves
   * this unset and is still adopted by `finishGeneration`.
   */
  constructionAbandoned?: true;
}

/**
 * Issue #4052: the result for a generation abandoned by the hard deadline.
 * Callers that await `evolve()` directly (`evolveRL`, and
 * `evolveDir` when the in-fitness watchdog beats its race poll) feed a
 * fitness-abandoned result straight into `finishGeneration`, so it must stay
 * real: the champion and the averages are read from a sorted *copy* of
 * `neat.population` — the live array teardown's checkpoint write is iterating
 * is never reordered. Breeding and mutation did not run, so the mutation
 * report, squash histogram and breeding/result phase timings are empty.
 *
 * After selection, a construction abandon passes a private snapshot instead:
 * teardown may already have disposed the committed population while a worker
 * reply was pending. That result is marked `constructionAbandoned` and callers
 * do not bank it.
 */
function abandonedGenerationResult(
  neat: Neat,
  previousFittest: Creature | undefined,
  fitnessMs: number,
  totalMs: number,
  snapshot?: Pick<
    EvolveResult,
    "fittest" | "averageScore" | "topologyAverages"
  >,
): EvolveResult {
  let fittest = snapshot?.fittest;
  if (!fittest) {
    const ranked = sortCreaturesByScore([...neat.population]);
    let champion = ranked[0];
    assert(champion?.uuid, "Fittest creature has no UUID");
    assert(champion.score, "No fittest creature score found");
    // Same rule as the normal path: a tie keeps the previous champion.
    if (previousFittest?.score !== undefined) {
      if (previousFittest.score >= champion.score) champion = previousFittest;
    }
    fittest = champion.shallowClone();
    fittest.score = champion.score;
  }
  addTag(fittest, "score", fittest.score!.toString());
  applySeedWarmupTagsAtSave(
    fittest,
    neat.warmupGenerations,
    neat.currentGeneration,
  );
  return {
    fittest,
    averageScore: snapshot?.averageScore ??
      computeAverageScore(neat.population),
    plateau: {
      onPlateau: neat.plateauDetector.isOnPlateau(),
      generationsOnPlateau: neat.plateauDetector.getGenerationsOnPlateau(),
      improvementRate: neat.plateauDetector.getImprovementRate(),
      mutationMultiplier: neat.plateauDetector.getMutationMultiplier(),
    },
    phaseTiming: {
      fitnessMs,
      breedingMs: 0,
      resultProcessingMs: 0,
      totalMs,
    },
    throughput: computeThroughputMetrics({
      wallClockMs: totalMs,
      fitnessMs,
      fastWorkerCount: 0,
      heavyWorkerCount: 0,
      fastBusyMs: 0,
      heavyBusyMs: 0,
      fastQueueMaxDepth: 0,
      heavyQueueMaxDepth: 0,
    }),
    squashHistogram: {},
    topologyAverages: snapshot?.topologyAverages ??
      computeTopologyAverages(neat.population),
    mutationOperators: {
      operators: {},
      mcmc: { proposed: 0, accepted: 0, rejected: 0 },
      attribution: {
        resolvedOffspring: 0,
        multiOperatorOffspring: 0,
        discardedOffspring: 0,
        evaluationMs: 0,
        note: MULTI_OPERATOR_ATTRIBUTION_NOTE,
      },
    },
  };
}

/**
 * Evaluates, selects, breeds and mutates the population.
 *
 * @param neat - The Neat instance to evolve
 * @param previousFittest - The fittest creature from the previous generation
 * @returns Evolution results including fittest creature, average score, and plateau status
 */
export async function evolve(
  neat: Neat,
  previousFittest?: Creature,
): Promise<EvolveResult> {
  // Issue #4050: capture the abandon token before this generation's first
  // await. A hard-deadline abandon (Neat.abandonInFlightPastHardDeadline)
  // can fire on the watchdog's own timer while this generation is
  // suspended on any await below. isRunAbandonedSince(scheduledEpoch) lets
  // this generation detect that on resume and refuse to commit its
  // population changes — see the guard before the population commit below,
  // which is what stops an abandoned generation disposing creatures that
  // teardown's checkpoint write may still be exporting.
  //
  // Issue #4052: the same check runs again the moment fitness returns, before
  // anything sorts or otherwise rewrites neat.population in place — that
  // array is the one teardown's checkpoint write is iterating.
  const scheduledEpoch = neat.abandonEpoch;
  const abandoned = () => neat.isRunAbandonedSince(scheduledEpoch);
  const workFor = (phase: EventLoopWatchdogPhase): EvolutionWork =>
    neat.evolutionWork(phase, scheduledEpoch);

  // Issue #2239: Per-generation timing diagnostics
  const evolveStartMs = Date.now();

  neat.currentGeneration++;

  // Issue #2947: log the warm-up → warm transition exactly once per run, when
  // the structural lock lifts (currentGeneration first exceeds
  // warmupGenerations). Greppable marker for the warm-up window ending.
  if (
    neat.warmupGenerations > 0 &&
    !neat.warmupLockLiftLogged &&
    neat.currentGeneration > neat.warmupGenerations
  ) {
    neat.warmupLockLiftLogged = true;
    // Issue #4267: the lock has lifted for this seed, so finalise the zeroed
    // dead-input edges `creatureForDataset` deferred (Issue #2828) before this
    // generation is scored. A seed the run has already replaced is skipped —
    // its offspring were finalised by the breeding boundary.
    neat.finaliseDeferredWarmupSeeds();
    getLogger().info(
      `warm-up: structural lock lifted at currentGeneration=` +
        `${neat.currentGeneration} (warmupGenerations=${neat.warmupGenerations})`,
    );
  }

  neat.additionalGenerationCount--;

  // Issue #2263: Proactive pre-fitness memory monitoring.
  // Check heap pressure BEFORE the fitness phase so that WASM caches are
  // evicted proactively rather than reactively per-creature inside
  // CreatureActivation.ts. This reduces GC pauses during fitnessMs.
  // Issue #3431: broadcast reduced WASM cache caps to worker isolates and
  // surface live worker count in diagnostics when heap pressure is detected.
  const memoryPressureSink = createMemoryPressureSink(neat.workers);

  const preFitnessMemoryStartMs = Date.now();
  const preFitnessMemory = checkMemoryAndEvict(
    neat.config.memory,
    getLogger(),
    undefined,
    undefined,
    memoryPressureSink,
  );
  const preFitnessMemoryMs = Date.now() - preFitnessMemoryStartMs;
  if (preFitnessMemory.evicted) {
    emitTrainingEvent(neat.config.onTrainingEvent, {
      kind: "memory_pressure",
      timestamp: Temporal.Now.instant().toString(),
      heapUsed: preFitnessMemory.heapUsed,
      heapLimit: preFitnessMemory.heapLimit,
      evicted: true,
      pressureLevel: preFitnessMemory.pressureLevel as "warning" | "critical",
    });
  }

  // Issue #2312: Capture worker pool references for utilisation snapshots.
  const fastPool = neat.fastWorkerPool;
  const heavyPool = neat.heavyWorkerPool;

  // Issue #2330: Snapshot cumulative worker busy time so we can derive the
  // per-generation delta without per-task hooks in hot paths.
  const fastBusyStartMs = fastPool.getTotalBusyMs();
  const heavyBusyStartMs = heavyPool === fastPool
    ? fastBusyStartMs
    : heavyPool.getTotalBusyMs();

  // Issue #2330: Track peak heavy-pool backlog across the generation. The
  // backlog is the sum of in-flight discovery and training tasks, which are
  // long-running and may persist across generations.
  let heavyQueueMaxDepth = neat.discoveryInProgress.size +
    neat.trainingInProgress.size;

  // Issue #2313: Borrow idle heavy workers for fitness evaluation.
  // Heavy workers that have no pending discovery or training tasks can
  // temporarily assist the fast pool, improving CPU utilisation. This is
  // safe because discovery/training are scheduled AFTER fitness completes,
  // so borrowed workers are naturally returned before any heavy task begins.
  const idleHeavyForFitness = (fastPool !== heavyPool)
    ? heavyPool.getIdleWorkers()
    : [];
  if (idleHeavyForFitness.length > 0 && neat.config.verbose) {
    getLogger().info(
      `[DynamicPool] ${idleHeavyForFitness.length} idle heavy worker(s) ` +
        `assisting fitness evaluation`,
    );
  }

  // Issue #3931: decide this generation's fidelity before anything is
  // evaluated. With the default `strategy: "none"` this is always an exact
  // sweep, which is what every generation before this issue already ran.
  neat.evolutionControl.beginGeneration(neat.currentGeneration);

  // Issue #3929: stamp this generation's records and measure the descriptor's
  // genetic-distance slot against the fittest creature the run has so far.
  neat.evaluationArchive?.beginGeneration(
    neat.currentGeneration,
    previousFittest,
  );

  // Issue #3934: append the training events that settled since the last
  // generation. Training is asynchronous, so a generation boundary is the point
  // at which the run has both halves of an event — the dispatch and its
  // outcome — for every task it went on to consume.
  await flushTrainingGainLog(neat);

  // Issue #2239: Time fitness evaluation phase
  // GRQ #4141: name the in-fitness phase so the hard-deadline watchdog can
  // report a stall *while it is happening* and interrupt it. An
  // `abandoning 0 in-flight task(s)` line after the fact is the failure mode.
  const fitnessStartMs = Date.now();
  // Issue #4096: name the phase for the off-main-thread watchdog breach line.
  neat.markPhase("fitness");
  const fitnessSignal = neat.enterInFlightPhase("fitness");
  let fitnessWatchdogId: ReturnType<typeof setInterval> | undefined;
  try {
    fitnessWatchdogId = setInterval(() => {
      neat.pollHardDeadlineWatchdog();
    }, HARD_DEADLINE_WATCHDOG_INTERVAL_MS);
    await neat.fitness.calculate(
      neat.population,
      idleHeavyForFitness,
      fitnessSignal,
    );
  } finally {
    if (fitnessWatchdogId !== undefined) {
      clearInterval(fitnessWatchdogId);
    }
    neat.leaveInFlightPhase();
    // Issue #4096: fitness has returned; the main thread is between phases.
    neat.markPhase("untracked");
  }
  const fitnessMs = Date.now() - fitnessStartMs;

  // Issue #4052: fitness returned after the hard deadline abandoned this
  // generation. Teardown's checkpoint write is iterating neat.population, so
  // bail out before anything below sorts, scores-to-disk or commits it. The
  // generation is not banked (generationsCompleted), but its scored result is
  // still handed back from a sorted copy: callers awaiting evolve() directly
  // (evolveRL) go on to adopt its champion.
  if (neat.isRunAbandonedSince(scheduledEpoch)) {
    getLogger().warn(
      `[Neat] Generation ${neat.currentGeneration} abandoned past the ` +
        `hard deadline while fitness was in flight — leaving the ` +
        `population untouched (Issue #4052)`,
    );
    return abandonedGenerationResult(
      neat,
      previousFittest,
      fitnessMs,
      Date.now() - evolveStartMs,
    );
  }

  // Issue #3931: every generation states its fidelity and how many exact
  // evaluations it paid for, so a run's trace can be read after the fact. An
  // active policy says so at info; an unmanaged run keeps it to debug rather
  // than repeating "exact" on every line of a default run.
  const fidelitySummary = neat.evolutionControl.summarise(neat.population);
  const fidelityLine = neat.evolutionControl.describe(fidelitySummary);
  if (neat.evolutionControl.active) getLogger().info(fidelityLine);
  else getLogger().debug(fidelityLine);
  // A plan the sweep did not honour is stated once, loudly, rather than left
  // to be inferred from a trace that says "approximate" beside an
  // all-exact count.
  const unhonoured = neat.evolutionControl.unhonouredPlanWarning(
    fidelitySummary,
  );
  if (unhonoured) getLogger().warn(unhonoured);

  // Issue #3932: a screen that learns from exact scores is taught here, on the
  // only scores in the run that are ground truth. A screened-out creature
  // never reaches this point, so nothing the screen rejected can teach it.
  neat.preSelection.observe(neat.population, neat.currentGeneration);

  // Issue #3933: the residuals of this generation, differenced against what
  // the surrogate predicted before it was paid for. A one-directional bias is
  // the false-optimum signature, and the monitor disables the surrogate path
  // for the rest of the run when it sees one.
  const driftLine = neat.preSelection.describeDrift();
  if (driftLine) {
    if (neat.preSelection.surrogateGuard?.disabled === true) {
      getLogger().warn(driftLine);
    } else {
      getLogger().info(driftLine);
    }
  }

  // Issue #2457: Commit any squash-mutation outcomes captured last generation
  // now that the freshly evaluated fitness is available. Each creature is
  // a no-op unless it is carrying a pending entry recorded by ModSquash.
  if (neat.config.squashEffectiveness.enabled) {
    for (const creature of neat.population) {
      neat.squashEffectivenessTracker.commit(creature, creature.score);
    }
  }
  // Issue #2312: Snapshot after fitness — workers should be heavily utilised
  const fitnessUtilisation = captureUtilisationSnapshot(fastPool, heavyPool);

  // Issue #2330: Heavy pool may have picked up new discovery/training tasks
  // scheduled from previous generations during fitness; refresh the peak.
  heavyQueueMaxDepth = Math.max(
    heavyQueueMaxDepth,
    neat.discoveryInProgress.size + neat.trainingInProgress.size,
  );

  // Issue #2274: Time score sorting phase
  // Issue #4096: name the phase for the off-main-thread watchdog breach line.
  neat.markPhase("sort");
  const sortStartMs = Date.now();
  sortCreaturesByScore(neat.population);
  const sortMs = Date.now() - sortStartMs;
  // Issue #2312: Snapshot after sort — main thread only, all workers idle
  const sortUtilisation = captureUtilisationSnapshot(fastPool, heavyPool);

  // Issue #2315: Start writeScores I/O in the background and overlap it with
  // speciation. writeScores only writes files to disk; speciation only reads
  // in-memory creature data. The two phases are independent, so running them
  // concurrently hides the I/O latency behind useful CPU work.
  // Issue #4096: name the phase for the off-main-thread watchdog breach line.
  neat.markPhase("write-scores");
  const writeScoresStartMs = Date.now();
  const writeScoresPromise = neat.writeScores(neat.population);
  // Issue #4096 (PR #4101 review): speciation below is not write-scores work.
  neat.markPhase("untracked");

  // Issue #2274: Time speciation phase (Genus.addCreature for each creature)
  const speciationStartMs = Date.now();
  const genus = new Genus();

  // The population is already sorted in the desired order.
  // Issue #2214: Creatures that suffered a WASM panic during evaluation
  // receive -Infinity scores (set by Fitness.ts, Issue #2211). These
  // creatures are excluded from the genus so natural selection removes
  // them, but they remain in the population array so elitism and
  // breeding still have a full-size pool to work with.
  for (const creature of neat.population) {
    assert(creature.uuid, "UUID missing");
    assert(
      creature.score !== undefined && creature.score !== null,
      "Score missing",
    );

    if (!Number.isFinite(creature.score)) {
      getLogger().warn(
        `Creature ${creature.uuid.substring(0, 8)} has non-finite score ` +
          `(${creature.score}), excluding from genus`,
      );
      continue;
    }
    genus.addCreature(creature);
  }
  const speciationMs = Date.now() - speciationStartMs;

  // Issue #2315: Await writeScores to ensure all file writes complete before
  // proceeding. Timing captures the full I/O cost (overlapped with speciation).
  // Issue #4096: only the await is write-scores time; clear it once it settles.
  neat.markPhase("write-scores");
  await writeScoresPromise;
  neat.markPhase("untracked");
  const writeScoresMs = Date.now() - writeScoresStartMs;
  // Issue #2312: Snapshot after writeScores+speciation — both now complete
  const writeScoresUtilisation = captureUtilisationSnapshot(
    fastPool,
    heavyPool,
  );
  // Issue #2312: Snapshot after speciation — main thread only
  const speciationUtilisation = captureUtilisationSnapshot(
    fastPool,
    heavyPool,
  );
  if (neat.population.length === 0) {
    getLogger().warn("All creatures died, using zombies");
  }

  // Issue #2452: Compute per-species rolling statistics once per
  // generation, after fitness evaluation and before parent selection,
  // so downstream consumers can see size, best/mean raw fitness, and
  // adjusted (fitness-shared) fitness for every species.
  genus.updateSpeciesStatistics();

  // Issue #2454: Record per-species best fitness for stagnation
  // detection. The detector is a no-op when
  // `speciesStagnation.enabled` is false. Prune history for species
  // that have disappeared so memory does not leak across long runs.
  neat.speciesPlateauDetector.recordGeneration(genus);
  neat.speciesPlateauDetector.pruneAbsent(genus.speciesMap.keys());

  // Issue #1615 / #2452: Emit species_adjusted event with per-species
  // summary for diversity-aware features and external observability.
  emitTrainingEvent(neat.config.onTrainingEvent, {
    kind: "species_adjusted",
    timestamp: Temporal.Now.instant().toString(),
    speciesCount: genus.speciesMap.size,
    compatibilityThreshold: neat.config.geneticCompatibilityThreshold,
    speciesSummary: genus.speciesSummary(),
  });

  const numberOfElitists = neat.config.elitism > 1
    ? neat.config.elitism
    : previousFittest
    ? neat.config.elitism
    : 2;

  /* Elitism: we need at least 2 on the first run */
  const results = makeElitists(
    neat.population,
    numberOfElitists,
    neat.config.verbose,
  );
  const elitists = results.elitists;

  // Issue #3931: the elite band and `previousFittest` are always exact. The
  // assertion below compares the two scores, and satisfying it with an
  // approximate number would let the lineage proceed from a false premise —
  // Jin (2011) §4's false optimum, arrived at silently.
  //
  // Only an *active* policy enforces it, because only an active policy is
  // entitled to change what a run does. With `strategy: "none"` the guarantee
  // is racing's (`RacingRanking.ts` ranks every abandoned creature below every
  // scored one), and behaviour is identical to every build before this issue.
  if (neat.evolutionControl.active) {
    neat.evolutionControl.assertExactAll(elitists, "elitism");
    if (previousFittest) {
      neat.evolutionControl.assertExact(previousFittest, "previousFittest");
    }
  }

  // Issue #3932: the number that decides whether the screen is worth having —
  // where the screen ranked the creatures that went on to become elites. A
  // screen whose elites come from the bottom of its own ordering is
  // anti-correlated with what matters, and this is where that shows up.
  if (neat.preSelection.active) {
    const eliteRanks = neat.preSelection.recordElites(elitists);
    const eliteRankLine = neat.preSelection.describeEliteRanks(eliteRanks);
    if (eliteRankLine) getLogger().info(eliteRankLine);
  }

  let tmpFittest = elitists[0];

  assert(tmpFittest.uuid, "Fittest creature has no UUID");
  assert(tmpFittest.score, "No fittest creature score found");
  let previousFittestUUID = "NONE";
  if (previousFittest) {
    previousFittestUUID = previousFittest.uuid ?? "NONE";
    assert(previousFittest.score, "No previous fittest creature score found");
    assert(previousFittest.uuid, "Previous fittest creature has no UUID");
    assert(
      previousFittest.score <= tmpFittest.score,
      "Previous fittest has a higher score than fittest",
    );
    if (previousFittest.score === tmpFittest.score) {
      if (previousFittest.uuid !== tmpFittest.uuid) {
        getLogger().info(
          `Fittest creature ${
            tmpFittest.uuid.substring(0, 8)
          } has the same score as previous fittest ${
            previousFittest.uuid.substring(0, 8)
          } reuse previous fittest.`,
        );
      }
      tmpFittest = previousFittest;
    }
  }

  // Issue #1025: Use shallowClone() instead of fromJSON(exportJSON())
  const fittest = tmpFittest.shallowClone();
  const cancellationSnapshot = {
    fittest,
    averageScore: results.averageScore,
    topologyAverages: computeTopologyAverages(neat.population),
  };

  fittest.score = tmpFittest.score;
  assert(fittest.score, "No fittest score found");

  // Issue #3931: no approximate score leaves the run. The clone carries the
  // source creature's tags, so the fidelity travels with the export. Gated on
  // an active policy for the same reason as the elite guard above.
  if (neat.evolutionControl.active) {
    neat.evolutionControl.assertExact(
      fittest,
      "export of the fittest creature",
    );
  }

  // Issue #1039: Record fitness for plateau detection
  neat.plateauDetector.recordFitness(fittest.score);

  // Issue #1323: Record whether fine-tuning produced the new fittest
  if (previousFittest) {
    const approach = getTag(tmpFittest, "approach");
    const fineTuneImproved = approach === "fine" &&
      tmpFittest.uuid !== previousFittest.uuid;
    neat.fineTuneTracker.recordOutcome(fineTuneImproved);
  }

  addTag(fittest, "score", fittest.score.toString());

  const error = getTag(fittest, "error");
  assert(error, "No error tag found");
  let trainingTimeOutMinutes = 0;
  if (neat.endTimeTS) {
    // Issue #4231: `endTimeTS` is anchored on the run's clock, so the time left
    // is read from that same clock. An injected clock far from the wall clock
    // would otherwise hand discovery and training a budget of millions of minutes.
    const diff = neat.endTimeTS - neat.runNow();
    trainingTimeOutMinutes = Math.round(diff / 60_000);

    if (trainingTimeOutMinutes < 1) {
      trainingTimeOutMinutes = -1;
    }
  }

  if (previousFittestUUID !== fittest.uuid) {
    const simplified = simplify(fittest);

    if (simplified) {
      elitists.push(simplified);
    }

    // Issue #2828: while the seed warm-up structural lock is active, skip
    // both inline Discovery and cached-discovery replay — they prune/rewire
    // topology, which must wait until the warm-up window has elapsed so the
    // factory seed can align weights/biases first.
    const warmupLockActive = isSeedWarmupStructuralLockActive(
      neat.warmupGenerations,
      neat.currentGeneration,
    );

    if (warmupLockActive && neat.config.verbose) {
      getLogger().info(
        `Skipping discovery and replay: seed warm-up structural lock ` +
          `active (generation ${neat.currentGeneration}/${neat.warmupGenerations})`,
      );
    }

    if (!warmupLockActive && trainingTimeOutMinutes !== -1) {
      // Estimate if we have enough time for discovery
      const estimatedDiscoveryMinutes = neat.lastDiscoveryDurationMS > 0
        ? Math.ceil(neat.lastDiscoveryDurationMS / 60000) + 1
        : neat.MIN_DISCOVERY_TIME_MINUTES;

      if (trainingTimeOutMinutes >= estimatedDiscoveryMinutes) {
        neat.scheduleDiscovery(fittest, trainingTimeOutMinutes);
      } else {
        if (neat.config.verbose) {
          getLogger().info(
            `Skipping discovery: insufficient time (${trainingTimeOutMinutes}m remaining, ${estimatedDiscoveryMinutes}m estimated)`,
          );
        }
      }
    }

    // Issue #997: Schedule background replay of cached discoveries
    if (!warmupLockActive && neat.dataDir && neat.config.discoveryCacheDir) {
      neat.discoveryReplayQueue.scheduleReplay(
        fittest,
        neat.dataDir,
        neat.config,
        trainingTimeOutMinutes > 0 ? trainingTimeOutMinutes : undefined,
        {
          warmupGenerations: neat.warmupGenerations,
          currentGeneration: neat.currentGeneration,
        },
      );
    }
  }

  if (trainingTimeOutMinutes !== -1) {
    // Issue #2791: schedule per-generation backprop for the top `trainPerGen`
    // creatures of the (already score-sorted) population, not just the
    // elitist slice. With the default `elitism` of 1 the previous loop could
    // only ever train a single creature per generation regardless of
    // `trainPerGen`, starving supervised gradient descent.
    const trainingCandidates = selectRankedTrainingCandidates(
      neat.population,
      neat.config.trainPerGen,
    );
    // Issue #3934: the rank is reported, not acted on — the rule still takes
    // the top `trainPerGen` by score. Counted once per generation rather than
    // per candidate.
    const rankedPopulation = neat.trainingGainLog === undefined
      ? 0
      : countRankableCreatures(neat.population);
    // Issue #3053: cap each task's wall-clock budget so a single stuck task
    // cannot consume the entire remaining run. Discovery scheduling above
    // still uses the full remaining budget; only per-task training is capped.
    const perTaskTimeoutMinutes = computePerTaskTimeoutMinutes(
      trainingTimeOutMinutes,
      neat.config.trainingTaskTimeoutMinutes,
    );
    for (const candidate of trainingCandidates) {
      if (
        neat.doNotStartMore === false &&
        neat.trainingInProgress.size < neat.config.trainPerGen
      ) {
        neat.scheduleTraining(
          candidate.creature,
          perTaskTimeoutMinutes,
          {
            rank: candidate.rank,
            rankedPopulation,
            // The descriptor's one relative slot is measured against the run's
            // fittest, and the record names it — see `referenceUuid`.
            reference: fittest,
          },
        );
      }
    }
  }

  // Issue #1669: Cycle through CRISPRs instead of permanently consuming them.
  // cleaveDNA() has a built-in idempotency guard (CRISPR tags on neurons/synapses)
  // that prevents the same DNA from being applied twice to the same creature.
  const dnaPopulation = [];

  if (neat.CRISPRs.length > 0) {
    const maxPerGen = neat.config.maxCRISPRsPerGeneration;
    let applied = 0;
    let checked = 0;
    let currentBase = fittest;

    while (applied < maxPerGen && checked < neat.CRISPRs.length) {
      const dna = neat.CRISPRs[neat.crisprIndex % neat.CRISPRs.length];
      neat.crisprIndex = (neat.crisprIndex + 1) % neat.CRISPRs.length;
      checked++;

      const crispr = new CRISPR(currentBase);
      let enhanced: Creature;
      try {
        enhanced = crispr.cleaveDNA(dna);
      } catch (error) {
        if (error instanceof CrisprError) {
          getLogger().warn(
            `Skipping invalid CRISPR '${dna.id}' (${error.code}): ${error.message}`,
          );
          continue;
        }
        throw error;
      }
      if (enhanced.uuid !== currentBase.uuid) {
        dnaPopulation.push(enhanced);
        currentBase = enhanced;
        applied++;
      }
    }
  }
  const newPopulation = [];
  if (
    elitists.length > 0
  ) {
    const n = elitists[0];
    // Issue #1040: Use shallowClone() for better performance
    const creativeThinking = n.shallowClone();
    delete creativeThinking.memetic;
    delete creativeThinking.score;
    // Issue #3843: `shallowClone` copies the elite's identity verbatim
    // (`clone.uuid = creature.uuid`), and the `AddConnection` operator below is
    // instantiated directly rather than through `Mutator.mutateCreature`, which
    // is where the usual `delete creature.uuid` lives. Without this the
    // structurally-modified clone would enter the new population wearing the
    // elite's uuid and be deduplicated onto the elite's score by `Fitness`.
    delete creativeThinking.uuid;
    // Issue #4004: the clone is structurally changed below, so it reaches the
    // archive as a new creature. Record the elite it came from *before* the
    // mutations, while `n` still is the creature its UUID describes.
    recordLineage(creativeThinking, n);
    const weightScale = 1 / Math.max(creativeThinking.synapses.length, 1);
    const addConnection = new AddConnection(creativeThinking);
    for (let i = 0; i < neat.config.creativeThinkingConnectionCount; i++) {
      addConnection.mutate(
        getRandomNumberGenerator().random() < neat.config.focusRate
          ? neat.config.focusList
          : undefined,
        {
          weightScale: weightScale,
        },
      );
    }

    assert(!creativeThinking.memetic);
    validateOrDiagnose(
      creativeThinking,
      "creativeThinking",
      creativeThinking.forwardOnly ? { forwardOnly: true } : undefined,
    );
    newPopulation.push(creativeThinking);
  }

  // Issue #4096: the fine-tune population is named so a stall or breach line
  // can point at it. Issue #4231: it yields between candidates and stops
  // admitting work at abandonment or the run's end time.
  neat.markPhase("fine-tune");
  const fineTuneStartMs = Date.now();
  const ftp = new FindTunePopulation(neat, neat.fineTuneTracker);
  const fineTuneAdmission = fineTuneWork(neat, scheduledEpoch);
  const fineTunedPopulation = await ftp.make(
    fittest,
    previousFittest,
    genus,
    fineTuneAdmission,
  );
  neat.markPhase("untracked");
  const fineTuneMs = Date.now() - fineTuneStartMs;
  if (abandoned()) {
    getLogger().warn(
      `[Neat] Generation ${neat.currentGeneration} abandoned past the hard deadline during fine-tune — leaving the committed population untouched (Issue #4231)`,
    );
    return {
      ...abandonedGenerationResult(
        neat,
        previousFittest,
        fitnessMs,
        Date.now() - evolveStartMs,
        cancellationSnapshot,
      ),
      constructionAbandoned: true,
    };
  }
  if (fineTuneAdmission.abandoned()) {
    getLogger().info(
      `[Neat] fine-tune reached the run's end time; kept ${fineTunedPopulation.length} candidate(s) (Issue #4231)`,
    );
  }

  // Issue #2316: Compute effective population size via adaptive sizing.
  // When adaptive sizing is disabled, this returns the base config value.
  const adaptiveConfig = neat.config.adaptivePopulation;
  const previousEffectiveSize = neat.effectivePopulationSize;
  let effectivePopSize = computeAdaptivePopulationSize(
    neat.config.populationSize,
    previousEffectiveSize,
    genus.speciesMap.size,
    neat.plateauDetector.isOnPlateau(),
    adaptiveConfig,
  );

  // Issue #2316: Apply worker-aware floor to ensure enough creatures per
  // worker for good CPU utilisation. On machines with many cores (e.g. 32),
  // a population of 50 means each worker gets ~1.5 creatures — too few for
  // even work distribution when evaluation times vary.
  if (adaptiveConfig.enabled && adaptiveConfig.minCreaturesPerWorker > 0) {
    const workerCount = neat.fastWorkerHandlers.length;
    const workerFloor = workerCount * adaptiveConfig.minCreaturesPerWorker;
    effectivePopSize = Math.max(effectivePopSize, workerFloor);
  }

  neat.effectivePopulationSize = effectivePopSize;

  // Issue #2316: Emit population_resized event and log when size changes.
  if (effectivePopSize !== previousEffectiveSize) {
    const diversityBased = effectivePopSize !==
      neat.config.populationSize;
    const workerFloorApplied = adaptiveConfig.enabled &&
      adaptiveConfig.minCreaturesPerWorker > 0 &&
      effectivePopSize >=
        neat.fastWorkerHandlers.length *
          adaptiveConfig.minCreaturesPerWorker;

    const reason = diversityBased && workerFloorApplied
      ? "combined" as const
      : workerFloorApplied
      ? "worker_floor" as const
      : effectivePopSize > previousEffectiveSize
      ? "low_diversity" as const
      : "high_diversity_plateau" as const;

    emitTrainingEvent(neat.config.onTrainingEvent, {
      kind: "population_resized",
      timestamp: Temporal.Now.instant().toString(),
      previousSize: previousEffectiveSize,
      newSize: effectivePopSize,
      baseSize: neat.config.populationSize,
      reason,
    });

    if (neat.config.verbose) {
      getLogger().info(
        `[Adaptive] Population size ${previousEffectiveSize} → ${effectivePopSize} ` +
          `(base: ${neat.config.populationSize}, reason: ${reason}, ` +
          `species: ${genus.speciesMap.size}, ` +
          `workers: ${neat.fastWorkerHandlers.length})`,
      );
    }
  }

  const newPopSize = effectivePopSize -
    elitists.length -
    dnaPopulation.length -
    neat.trainingComplete.length -
    neat.discoveryComplete.length -
    fineTunedPopulation.length - 1 -
    newPopulation.length;

  // Issue #2313: Borrow idle heavy workers for breeding, same rationale
  // as fitness — heavy tasks are only scheduled after breeding completes.
  const idleHeavyForBreeding = (fastPool !== heavyPool)
    ? heavyPool.getIdleWorkers()
    : [];
  const breedingWorkers = idleHeavyForBreeding.length > 0
    ? [...neat.fastWorkerHandlers, ...idleHeavyForBreeding]
    : neat.fastWorkerHandlers;
  if (idleHeavyForBreeding.length > 0 && neat.config.verbose) {
    getLogger().info(
      `[DynamicPool] ${idleHeavyForBreeding.length} idle heavy worker(s) ` +
        `assisting breeding`,
    );
  }

  // Issue #1026: Use parallel breeding for improved performance
  // Issue #2239: Time parallel breeding phase
  // Issue #4096: name the phase for the off-main-thread watchdog breach line.
  // Ranking and breeding-quota allocation run under this phase. Pairs are
  // pulled lazily from parentPairSource inside the breeding loop. Each worker's
  // first pull does not wait for a timer turn (Issue #2314: workers breed while
  // result processing runs), so it runs inside the breedBatch call and is
  // reported under this phase; later pulls yield first and are reported under
  // `breeding`.
  neat.markPhase("parent-selection");
  const breedingStartMs = Date.now();
  const parallelBreeding = new ParallelBreeding(
    genus,
    neat.config,
    breedingWorkers,
  );

  // Issue #2314: Start breeding as a non-blocking promise so that main-thread
  // work (result processing, plateau detection, MCMC configuration) can run
  // while workers breed. These phases are independent: result processing reads
  // completed task queues from the previous generation; plateau/MCMC reads
  // neat-level state that breeding does not modify.
  // Issue #2323: Wrap the promise to capture when workers actually complete,
  // distinguishing pure breeding duration from wall-clock breedingMs.
  let breedingWorkerEndMs = 0;
  // Issue #2453: When fitness sharing is enabled, allocate per-species
  // breeding quotas in proportion to summed adjusted fitness. The
  // species_adjusted statistics computed earlier this generation are
  // the inputs.
  // Issue #3932: pre-selection asks the breeder for a surplus so the screen
  // has something to reject. With the stage off — or a screen that cannot rank
  // yet — this is `newPopSize`, exactly what the budget calls for.
  const breedingTarget = neat.preSelection.offspringTarget(newPopSize);
  let speciesQuotas = neat.config.fitnessSharing.enabled && breedingTarget > 0
    ? allocateBreedingQuotas(
      genus,
      breedingTarget,
      neat.config.fitnessSharing.minSpeciesSlots,
    )
    : undefined;

  // Issue #2454: Reduce or zero out breeding quotas for species that
  // are flat across the configured windows; reclaimed slots are
  // redistributed proportionally to species that are still
  // progressing. The transformation preserves the total quota count
  // so the breeding budget is unchanged.
  if (speciesQuotas && neat.config.speciesStagnation.enabled) {
    speciesQuotas = applyStagnationToQuotas(
      speciesQuotas,
      neat.speciesPlateauDetector,
    );
  }
  let breedingPhase: EventLoopWatchdogPhase = "parent-selection";
  const rawBreedingPromise = parallelBreeding.breedBatch(
    breedingTarget,
    speciesQuotas,
    // Each worker's first pull runs synchronously inside this call, while the
    // phase is still `parent-selection`; later pulls report once the main
    // thread has entered `breeding`.
    neat.evolutionWork(() => breedingPhase, scheduledEpoch),
  );
  const breedingPromise = rawBreedingPromise.then((result) => {
    breedingWorkerEndMs = Date.now();
    return result;
  });

  const breed = new Breed(genus, neat.config);

  // Issue #2323: Start timing main-thread overlap work (runs concurrently
  // with worker breeding).
  const overlapStartMs = Date.now();

  // Issue #2314: Process completed results while workers breed.
  // Issue #2239: Time result processing phase
  const resultProcessingStartMs = Date.now();
  // Merge the completed training/discovery results while the workers breed.
  neat.markPhase("result-processing");
  // Issue #4107: the training tasks merged this generation are recorded on the
  // Neat instance until the commit, so they are named if the hard deadline
  // abandons it first: here, or by the teardown if this evolve() never resumes.
  const mergedExternal: MergedExternalResults = {
    discoveryIDs: [],
    replayKeys: [],
  };
  const trainedPopulation = processCompletedResults(
    neat,
    fittest,
    genus,
    mergedExternal,
    neat.mergedUncommittedTrainIDs,
  );
  const abandonedConstructionResult = (): EvolveResult => {
    getLogger().warn(
      `[Neat] Generation ${neat.currentGeneration} abandoned past the hard deadline — discarding its uncommitted population changes`,
    );
    neat.discardMergedUncommittedTraining();
    for (const id of mergedExternal.discoveryIDs) {
      getLogger().warn(
        `Discovery ${id} discarded: generation abandoned past the hard deadline`,
      );
    }
    for (const key of mergedExternal.replayKeys) {
      getLogger().warn(
        `Replay ${key} discarded: generation abandoned past the hard deadline`,
      );
    }
    // Between phases: teardown must not be blamed on the last operation.
    neat.markPhase("untracked");
    return {
      ...abandonedGenerationResult(
        neat,
        previousFittest,
        fitnessMs,
        Date.now() - evolveStartMs,
        cancellationSnapshot,
      ),
      constructionAbandoned: true,
    };
  };
  const resultProcessingMs = Date.now() - resultProcessingStartMs;
  // From here to `await breedingPromise` returning, the main thread configures
  // the mutator, selects every later pair and builds its father copy
  // (selectParent, findFather, createCompatibleFatherFromCreatures,
  // Creature.fromJSON), and handles each offspring a worker returns
  // (Creature.fromJSON, memetic discover, the next pair's export). Ranking,
  // quota allocation and, with a worker pool, each worker's first pair ran
  // under `parent-selection`, so a block here is in a later pair's selection,
  // father materialisation or offspring handling.
  breedingPhase = "breeding";
  neat.markPhase("breeding");

  // Issue #2314: Compute plateau and MCMC configuration while workers breed.
  // Issue #1039: Apply plateau stagnation response - increase mutation rate
  const mutationMultiplier = neat.plateauDetector.getMutationMultiplier();
  let mutatorConfig = neat.config;
  if (mutationMultiplier > 1.0) {
    const adjustedMutationRate = Math.min(
      neat.config.mutationRate * mutationMultiplier,
      1.0,
    );
    mutatorConfig = Object.freeze({
      ...neat.config,
      mutationRate: adjustedMutationRate,
    });
    if (neat.config.verbose) {
      getLogger().info(
        `[Plateau] Stagnation detected - mutation rate increased from ` +
          `${(neat.config.mutationRate * 100).toFixed(1)}% to ` +
          `${(adjustedMutationRate * 100).toFixed(1)}% ` +
          `(${neat.plateauDetector.getGenerationsOnPlateau()} generations on plateau)`,
      );
    }
  }

  // Issue #2200: Pass MCMC temperature to the mutator when enabled.
  // Issue #2201: Pass diagnostics for acceptance rate tracking.
  // Temperature is cooled once per generation after mutation.
  const mcmcTemperature = neat.config.mcmc.enabled
    ? neat.mcmcState.getTemperature()
    : undefined;
  const mcmcDiagnostics = neat.config.mcmc.enabled
    ? neat.mcmcState.diagnostics
    : undefined;

  const mutator = new Mutator(
    mutatorConfig,
    mcmcTemperature,
    mcmcDiagnostics,
    // Issue #2457: Reuse the run-wide squash effectiveness tracker so its
    // histogram persists across generations.
    neat.squashEffectivenessTracker,
    // Issue #3971: Reuse the run-wide per-operator telemetry so an offspring
    // mutated this generation can still be resolved after it is evaluated in
    // the next one.
    neat.mutationOperatorTelemetry,
  );
  mutator.setWarmupContext(neat.warmupGenerations, neat.currentGeneration);

  // Issue #2527: Provide the per-creature cohort std lookup so the
  // Mutator can run M-H acceptance against the GRPO group-relative
  // delta when `mcmcAdvantageMode === "groupRelative"`. No-op when the
  // mode is `"absolute"` so existing behaviour is unchanged.
  if (
    neat.config.mcmc.enabled &&
    neat.config.mcmc.mcmcAdvantageMode === "groupRelative"
  ) {
    const cohortContext = buildCohortStdContext(
      genus,
      neat.config.mcmc.minCohortSize,
    );
    mutator.setMcmcCohortContext(
      cohortContext.stdByUuid,
      cohortContext.fallbackStd,
    );
  }

  // Issue #3909: Share the run-wide rank-shaping reference cohort so the
  // window survives the per-generation Mutator rebuild. No-op in the other
  // advantage modes.
  if (
    neat.config.mcmc.enabled &&
    neat.config.mcmc.mcmcAdvantageMode === "rankShaped"
  ) {
    mutator.setRankShapingWindow(neat.mcmcState.rankShaping);
  }

  // Issue #1099: Single-pass de-duplication (constructed early so it is ready
  // when needed after mutation, without waiting for breeding to complete).
  const deDuplicator = new DeDuplicator(breed, mutator);

  // Issue #2323: End main-thread overlap measurement before awaiting workers.
  const mainThreadOverlapMs = Date.now() - overlapStartMs;

  // Issue #2314: Await breeding results now that all overlapped main-thread
  // work is complete.
  const offspringBatch = await breedingPromise;
  if (abandoned()) {
    return abandonedConstructionResult();
  }
  // Issue #3932: where the bred slice starts, so pre-selection screens the
  // offspring and nothing else. The creative-thinking clone ahead of it is
  // derived from an elite and is never a screening candidate.
  const bredSliceStart = newPopulation.length;
  // Issue #2897: Stack-safe in-place append. Spreading an unbounded
  // offspringBatch into push() arguments throws RangeError once the batch
  // exceeds V8's argument/stack limit; appendAll uses an indexed loop instead.
  appendAll(newPopulation, offspringBatch);
  const breedingMs = Date.now() - breedingStartMs;
  // Issue #2323: Compute pure worker breeding duration. If the .then()
  // callback has not fired yet (breedingWorkerEndMs is still 0), the worker
  // completed synchronously with the await — use the current time.
  const breedingWorkerMs =
    (breedingWorkerEndMs > 0 ? breedingWorkerEndMs : Date.now()) -
    breedingStartMs;
  // Issue #2312: Snapshot after breeding — fast workers should be active
  const breedingUtilisation = captureUtilisationSnapshot(fastPool, heavyPool);

  // Issue #2284: Capture breeding sub-phase timing (non-worker path only)
  const breedingSubPhases = parallelBreeding.lastBreedingSubPhases;

  // Issue #2274: Time mutation phase
  // Issue #4096: name the phase for the off-main-thread watchdog breach line.
  neat.markPhase("mutation");
  const mutationStartMs = Date.now();
  // Issue #3971: a bred offspring has no score of its own, so the telemetry
  // measures its mutations against the score of the parent it came from.
  neat.mutationOperatorTelemetry.setParentBaselines(
    parallelBreeding.lastParentBaselines,
  );
  const mutationWork = workFor("mutation");
  const mutationCompleted = await mutateCooperatively(
    newPopulation,
    (creature) => mutator.mutateAsync([creature], mutationWork),
    abandoned,
  );
  if (!mutationCompleted) {
    return abandonedConstructionResult();
  }
  // Issue #4096 (PR #4101 review): selection, assembly and trimming follow.
  neat.markPhase("untracked");
  const mutationMs = Date.now() - mutationStartMs;

  // Issue #3932: screen the surplus down to the population budget, after
  // mutation so the screen judges the creature fitness will actually be asked
  // to evaluate. A screened-out creature is dropped here and never scored, so
  // it reaches neither the archive, nor species statistics, nor an export.
  if (mutationCompleted && neat.preSelection.active) {
    const bred = newPopulation.slice(bredSliceStart);
    const outcome = await neat.preSelection.select(
      bred,
      newPopSize,
      neat.currentGeneration,
    );
    newPopulation.length = bredSliceStart;
    appendAll(newPopulation, outcome.survivors);
    getLogger().info(neat.preSelection.describe(outcome.summary));
    // Issue #3933: where this generation's exact evaluations went — refusals,
    // the uncertainty floor, and the acquisition rule — followed by the
    // run-to-date totals. The run line is cumulative and is emitted every
    // generation rather than at the end: a run that is killed by its deadline,
    // or that never reaches a clean finish, still leaves its signed bias,
    // uncertainty allocation and out-of-distribution rate in the trace.
    const allocationLine = neat.preSelection.describeAllocation();
    if (allocationLine) {
      getLogger().info(allocationLine);
      const runLine = neat.preSelection.describeSurrogateRun();
      if (runLine) getLogger().info(runLine);
    }
  }
  // Issue #4202: the batch breeding returned, excluding the creative-thinking
  // clone and measured before pre-selection, so the budget line compares like
  // with like against `breedingTarget`.
  const offspringCount = offspringBatch.length;
  // Issue #2312: Snapshot after mutation — main thread only
  const mutationUtilisation = captureUtilisationSnapshot(fastPool, heavyPool);

  // Issue #2200: Cool the MCMC temperature after each generation.
  // Issue #2201: cool() now also finalises generation diagnostics
  // and applies adaptive temperature tuning.
  // Issue #2456: Pass the live diversity snapshot so cool() can reheat
  // temperature when diversity collapses below threshold. The species
  // count comes from the speciation pass run earlier this generation;
  // mean within-species compatibility is reserved for a future telemetry
  // signal (the diversity-aware reheat fires on either branch).
  if (neat.config.mcmc.enabled) {
    neat.mcmcState.cool(neat.config.verbose, {
      speciesCount: genus.speciesMap.size,
    });
  }

  /** make sure we do at least one more loop */
  if (trainedPopulation.length > 0 && neat.additionalGenerationCount <= 0) {
    neat.additionalGenerationCount = 1;
  }

  // Issue #1568: Save reference to old population before replacement
  const oldPopulation = neat.population;

  // Issue #3508: cap the assembled population at the effective population
  // size. Only the bred slice was budgeted, and its budget was computed
  // before the completed heavy-pool results were drained, so a burst of
  // training/discovery/replay results could push the population — and the
  // next generation's fitness queue — well past `populationSize`.
  const budgeted = assemblePopulationWithinBudget({
    elitists,
    trained: trainedPopulation,
    fineTuned: fineTunedPopulation,
    bred: newPopulation,
    dna: dnaPopulation,
  }, effectivePopSize);

  // Issue #4050: once the hard deadline has abandoned this generation (the
  // epoch captured at entry no longer matches), neat.population may
  // already be mid-read by BoundedEvolveTeardown's checkpoint write, which
  // captures its own reference to oldPopulation and exports it across
  // several `await` boundaries. Swapping neat.population here — and worse,
  // disposing oldPopulation members the checkpoint writer has not yet
  // exported — would mutate that same array and its creatures out from
  // under the in-flight write: the root cause of the RangeError this issue
  // reports. Skip the whole commit and leave the previous, stable
  // population and its members untouched; nothing reads this generation's
  // result once it has been abandoned. The guard is checked here, before the
  // commit, and again before disposal (Issue #4061), because the dedup await
  // below can span a hard-deadline abandon.
  const wasAbandoned = abandoned();
  // PR #4051 review: both are only ever read after being reassigned in the
  // `!abandoned` branch below, so no placeholder initial value is needed.
  let trim: ReturnType<typeof trimPopulationToSize>;
  let preWarmResult: ReturnType<typeof preWarmWasmCache>;
  let preWarmMs = 0;
  let preWarmUtilisation: WorkerUtilisationSnapshot | undefined;
  let deduplicationMs = 0;
  let deduplicationUtilisation: WorkerUtilisationSnapshot | undefined;

  if (wasAbandoned) {
    return abandonedConstructionResult();
  } else {
    // Build and deduplicate privately until every asynchronous step settles.
    const nextPopulation = budgeted.population;

    if (budgeted.dropped.length > 0 && neat.config.verbose) {
      getLogger().info(
        `[PopulationBudget] Dropped ${budgeted.dropped.length} creature(s) to ` +
          `stay within the effective population size of ${effectivePopSize} ` +
          `(elitists=${elitists.length}, trained=${trainedPopulation.length}, ` +
          `fineTuned=${fineTunedPopulation.length}, bred=${newPopulation.length} ` +
          `(offspring=${offspringCount} of ` +
          `breedingTarget=${breedingTarget}), dna=${dnaPopulation.length})`,
      );
    }

    // Issue #3508: Only the bred slice above was budgeted against
    // `effectivePopSize`; the elite, trained/discovered, fine-tuned and CRISPR
    // slices were concatenated uncapped. Several heavy-pool tasks completing in
    // the same generation therefore grew the population — and with it the next
    // generation's fitness queue — well past the configured size (a queue depth
    // of 48 for `populationSize: 15` on a contended CI runner). Trim back to the
    // budget, dropping the weakest non-elite creatures.
    trim = trimPopulationToSize(
      nextPopulation,
      elitists.length,
      effectivePopSize,
    );
    if (trim.removed > 0 && neat.config.verbose) {
      getLogger().info(
        `[PopulationCap] Trimmed ${trim.removed} creature(s) to the effective ` +
          `population size of ${effectivePopSize} ` +
          `(preserving ${elitists.length} elite(s))`,
      );
    }

    // Issue #2933: On a sustained plateau, inject fresh genomes (random
    // immigrants) in place of the weakest non-elite creatures. Elites (the
    // leading `elitists.length` entries) are always preserved. This adds new
    // genetic material — complementing the mutation-rate boost above — to help
    // the population escape a stagnation trap. OFF by default: a no-op unless
    // `randomImmigrants.enabled`.
    if (
      neat.randomImmigrants.shouldInject(
        neat.plateauDetector.getGenerationsOnPlateau(),
        neat.currentGeneration,
      )
    ) {
      const immigrantCount = neat.randomImmigrants.immigrantCount(
        nextPopulation.length,
        elitists.length,
      );
      const feedbackEnabled = fittest.forwardOnly === false;
      const makeImmigrant = (): Creature => {
        const immigrant = new Creature(fittest.input, fittest.output, {
          feedbackEnabled,
        });
        CreatureUtil.makeUUID(immigrant);
        return immigrant;
      };
      const injection = injectRandomImmigrants(
        nextPopulation,
        elitists.length,
        immigrantCount,
        makeImmigrant,
      );
      if (injection.injected > 0) {
        neat.randomImmigrants.recordInjection(neat.currentGeneration);
        if (neat.config.verbose) {
          getLogger().info(
            `[RandomImmigrants] Injected ${injection.injected} fresh genome(s) ` +
              `on plateau ` +
              `(${neat.plateauDetector.getGenerationsOnPlateau()} generations), ` +
              `preserving ${elitists.length} elite(s)`,
          );
        }
      }
    }

    // Issue #1099: Single-pass de-duplication on the combined population
    // Issue #2274: Time de-duplication phase
    // Issue #2314: Start dedup as a non-blocking promise and overlap it with
    // WASM pre-warming. Dedup's async I/O (previousExperiment file checks via
    // Deno.stat) yields to the event loop, letting pre-warming run during those
    // pauses. Pre-warming on the pre-dedup population is safe because:
    //   • Duplicate creatures share the same topology as another creature already
    //     in the population, so no extra WASM templates are compiled for them.
    //   • Replacement creatures from dedup are small mutations of existing
    //     topologies and often share the same WASM template.
    //   • At worst, a few replacement templates are compiled lazily during
    //     fitness — a harmless cache overshoot.
    const deduplicationStartMs = Date.now();
    // Name the pass before registration yields to cancellation.
    neat.markPhase("deduplication");
    if (abandoned()) {
      return abandonedConstructionResult();
    }
    const dedupPromise = deDuplicator.perform(
      nextPopulation,
      workFor("deduplication"),
    );

    // Issue #2287: Pre-warm WASM compilation cache before the next generation's
    // fitness evaluation. Pre-computes topology hashes on all unevaluated
    // creatures and pre-compiles WASM templates for unique topologies.
    // Issue #2314: Runs concurrently with dedup I/O to hide latency.
    // Issue #4096: name the phase for the off-main-thread watchdog breach line.
    neat.markPhase("pre-warm");
    const preWarmStartMs = Date.now();
    preWarmResult = preWarmWasmCache(nextPopulation);
    preWarmMs = Date.now() - preWarmStartMs;
    // Issue #2312: Snapshot after pre-warming — main thread only
    preWarmUtilisation = captureUtilisationSnapshot(fastPool, heavyPool);

    // Issue #4096: dedup is in flight again from here until its await returns.
    neat.markPhase("deduplication");
    // Issue #2314: Await dedup completion after pre-warming finishes.
    await dedupPromise;
    deduplicationMs = Date.now() - deduplicationStartMs;
    // Issue #2312: Snapshot after deduplication
    deduplicationUtilisation = captureUtilisationSnapshot(
      fastPool,
      heavyPool,
    );
    // Issue #4096: dedup has settled; the main thread is between phases.
    neat.markPhase("untracked");

    // Issue #4061: the dedup await above yields to the event loop, so a
    // hard-deadline abandon can land after the check before the commit. Re-check
    // immediately before disposal: once abandoned, the checkpoint writer may
    // still be exporting oldPopulation's members, so they are left undisposed.
    if (abandoned()) {
      return abandonedConstructionResult();
    } else {
      neat.population = nextPopulation;
      neat.commitMergedTraining();
      // Issue #1568: Dispose old population creatures not carried forward
      // Issue #3508: also dispose creatures dropped by the population budget.
      // Issue #4050: also dispose creatures dropped by the population cap (trimPopulationToSize).
      // A Set de-duplicates the sources so nothing is disposed twice.
      const carriedForward = new Set(nextPopulation);
      const toDispose = new Set<Creature>();
      for (const creature of oldPopulation) {
        if (!carriedForward.has(creature)) {
          toDispose.add(creature);
        }
      }
      for (const creature of budgeted.dropped) {
        if (!carriedForward.has(creature)) {
          toDispose.add(creature);
        }
      }
      for (const creature of trim.removedCreatures) {
        if (!carriedForward.has(creature)) {
          toDispose.add(creature);
        }
      }
      for (const creature of toDispose) {
        creature.dispose();
      }
    }

    if (neat.config.verbose && preWarmResult.newTemplatesCompiled > 0) {
      getLogger().info(
        `[PreWarm] ${preWarmResult.newTemplatesCompiled} new templates, ` +
          `${preWarmResult.cachedTemplates} cached, ` +
          `${preWarmResult.uniqueTopologies} unique topologies ` +
          `(${preWarmMs}ms)`,
      );
    }
  }

  // Issue #1565: Post-evolution heap memory monitoring
  const postFitnessMemoryStartMs = Date.now();
  const memoryResult = checkMemoryAndEvict(
    neat.config.memory,
    getLogger(),
    undefined,
    undefined,
    memoryPressureSink,
  );
  if (memoryResult.evicted) {
    if (memoryResult.pressureLevel === "warning") {
      neat.memoryWarningEvictionCount = (neat.memoryWarningEvictionCount ?? 0) +
        1;
      if (neat.memoryWarningEvictionCount % 10 === 1) {
        logMemoryUsage(memoryResult, getLogger());
      }
    } else if (memoryResult.pressureLevel === "critical") {
      neat.memoryCriticalEvictionCount =
        (neat.memoryCriticalEvictionCount ?? 0) + 1;
      if (neat.memoryCriticalEvictionCount % 10 === 1) {
        logMemoryUsage(memoryResult, getLogger());
      }
    }

    // Issue #1615: Emit memory_pressure event
    emitTrainingEvent(neat.config.onTrainingEvent, {
      kind: "memory_pressure",
      timestamp: Temporal.Now.instant().toString(),
      heapUsed: memoryResult.heapUsed,
      heapLimit: memoryResult.heapLimit,
      evicted: true,
      pressureLevel: memoryResult.pressureLevel as "warning" | "critical",
    });
  }

  // Issue #2263: Accumulate total memory eviction time (pre + post fitness).
  const postFitnessMemoryMs = Date.now() - postFitnessMemoryStartMs;
  const memoryEvictionMs = preFitnessMemoryMs + postFitnessMemoryMs;

  // Issue #3971: resolve this generation's mutation attributions against the
  // population that survived. Offspring mutated *this* generation have not
  // been evaluated yet and stay pending until they are.
  const mutationOperators = neat.mutationOperatorTelemetry.finaliseGeneration(
    neat.population,
  );

  // Issue #2239: Compute total generation time and build phase timing
  const totalMs = Date.now() - evolveStartMs;

  // Issue #2312: Build per-phase worker utilisation breakdown.
  const phaseEntries: Array<{
    durationMs: number;
    snapshot?: WorkerUtilisationSnapshot;
  }> = [
    { durationMs: fitnessMs, snapshot: fitnessUtilisation },
    { durationMs: sortMs, snapshot: sortUtilisation },
    { durationMs: writeScoresMs, snapshot: writeScoresUtilisation },
    { durationMs: speciationMs, snapshot: speciationUtilisation },
    { durationMs: breedingMs, snapshot: breedingUtilisation },
    { durationMs: mutationMs, snapshot: mutationUtilisation },
    { durationMs: deduplicationMs, snapshot: deduplicationUtilisation },
    { durationMs: preWarmMs, snapshot: preWarmUtilisation },
    { durationMs: resultProcessingMs },
  ];

  const workerUtilisation: PhaseWorkerUtilisation = {
    fitness: fitnessUtilisation,
    breeding: breedingUtilisation,
    sort: sortUtilisation,
    writeScores: writeScoresUtilisation,
    speciation: speciationUtilisation,
    mutation: mutationUtilisation,
    deduplication: deduplicationUtilisation,
    preWarm: preWarmMs > 0 ? preWarmUtilisation : undefined,
    overallCpuUtilisationPct: computeOverallCpuUtilisation(
      phaseEntries,
      totalMs,
    ),
  };

  // Issue #2314: Compute pipeline overlap. Three concurrent phase pairs:
  //   1. resultProcessingMs runs during breedingMs (worker breeding overlaps
  //      main-thread result processing).
  //   2. speciationMs runs during writeScoresMs (speciation is synchronous
  //      while writeScores is async I/O — Issue #2315 pipeline).
  //   3. preWarmMs runs during deduplicationMs (pre-warming overlaps dedup I/O).
  // The overlap is the sum of the shorter phases that ran concurrently with
  // longer ones, representing wall-clock time saved by the pipelining.
  const pipelineOverlapMs = resultProcessingMs + speciationMs + preWarmMs;

  const phaseTiming: GenerationPhaseTiming = {
    fitnessMs,
    breedingMs,
    // Issue #2323: Split breeding timing into worker vs main-thread overlap
    breedingWorkerMs,
    mainThreadOverlapMs,
    resultProcessingMs,
    totalMs,
    memoryEvictionMs: memoryEvictionMs > 0 ? memoryEvictionMs : undefined,
    // Issue #2274: New per-phase timing fields — always reported since
    // these phases run every generation (even if 0ms on fast iterations).
    writeScoresMs,
    mutationMs,
    deduplicationMs,
    speciationMs,
    sortMs,
    // Issue #2284: Breeding sub-phase breakdown (non-worker path only)
    breedingSubPhases,
    // Issue #2287: WASM cache pre-warming time
    preWarmMs: preWarmMs > 0 ? preWarmMs : undefined,
    // Issue #2314: Pipeline overlap from concurrent phases
    pipelineOverlapMs: pipelineOverlapMs > 0 ? pipelineOverlapMs : undefined,
    // Issue #2312: Per-phase worker utilisation
    workerUtilisation,
  };

  // Issue #2330: Compute per-generation throughput metrics. All inputs are
  // cheap aggregates captured at phase/generation boundaries — there is no
  // per-creature hook in the hot path.
  const fastBusyEndMs = fastPool.getTotalBusyMs();
  const heavyBusyEndMs = heavyPool === fastPool
    ? fastBusyEndMs
    : heavyPool.getTotalBusyMs();
  const fastBusyDeltaMs = Math.max(0, fastBusyEndMs - fastBusyStartMs);
  const heavyBusyDeltaMs = Math.max(0, heavyBusyEndMs - heavyBusyStartMs);

  // Peak fast-pool backlog is the larger of fitness or breeding queues —
  // both use the same handler set, so the max is representative of the pool.
  const fastQueueMaxDepth = Math.max(
    neat.fitness.lastQueueMaxDepth,
    parallelBreeding.lastQueueMaxDepth,
  );

  // Final heavy-backlog sample after any late scheduling events.
  heavyQueueMaxDepth = Math.max(
    heavyQueueMaxDepth,
    neat.discoveryInProgress.size + neat.trainingInProgress.size,
  );

  const throughput = computeThroughputMetrics({
    wallClockMs: totalMs,
    fitnessMs,
    fastWorkerCount: fastPool.getWorkerCount(),
    heavyWorkerCount: heavyPool.getWorkerCount(),
    fastBusyMs: fastBusyDeltaMs,
    heavyBusyMs: heavyBusyDeltaMs,
    fastQueueMaxDepth,
    heavyQueueMaxDepth,
    // Issue #2424: Scorer runtime telemetry captured inside Fitness.calculate.
    scoredCreatureCount: neat.fitness.lastScoredCreatureCount,
    scorerMs: neat.fitness.lastScorerMs,
    // Issue #2523: corrupt parent skips during the breed phase.
    corruptParentSkips: parallelBreeding.lastCorruptParentSkips,
  });

  // Issue #2239: Log per-phase timing when verbose is enabled
  if (neat.config.verbose) {
    const memTag = memoryEvictionMs > 0
      ? ` memoryEviction=${memoryEvictionMs}ms`
      : "";
    const preWarmTag = preWarmMs > 0 ? ` preWarm=${preWarmMs}ms` : "";
    const overlapTag = pipelineOverlapMs > 0
      ? ` pipelineOverlap=${pipelineOverlapMs}ms`
      : "";
    getLogger().info(
      `[Timing] fitness=${fitnessMs}ms breeding=${breedingMs}ms` +
        ` breedingWorker=${breedingWorkerMs}ms` +
        ` mainThreadOverlap=${mainThreadOverlapMs}ms` +
        ` resultProcessing=${resultProcessingMs}ms${memTag}${preWarmTag}` +
        `${overlapTag}` +
        ` sort=${sortMs}ms writeScores=${writeScoresMs}ms fineTune=${fineTuneMs}ms` +
        ` mutation=${mutationMs}ms deduplication=${deduplicationMs}ms` +
        ` speciation=${speciationMs}ms total=${totalMs}ms`,
    );
    // Issue #2312: Log worker utilisation summary
    getLogger().info(
      `[Utilisation] fitness=${fitnessUtilisation.fastUtilisationPct}%fast/${fitnessUtilisation.heavyUtilisationPct}%heavy` +
        ` breeding=${breedingUtilisation.fastUtilisationPct}%fast/${breedingUtilisation.heavyUtilisationPct}%heavy` +
        ` overall=${workerUtilisation.overallCpuUtilisationPct}%`,
    );
    // Issue #3971: Log the per-operator mutation outcome summary alongside
    // the existing per-generation diagnostics.
    const mutationOperatorLine = formatMutationOperatorReport(
      mutationOperators,
    );
    if (mutationOperatorLine) {
      getLogger().info(mutationOperatorLine);
    }
    // Issue #2330: Log throughput summary
    // Issue #2424: Include scorer runtime telemetry (creatures/sec, scorer
    // wall time, and unique-scored creature count) so operators can compare
    // batch-mode scoring gains across different hardware.
    getLogger().info(
      `[Throughput] wall=${throughput.wallClockMs}ms` +
        ` nonFitness=${throughput.nonFitnessMs}ms` +
        ` gensPerHour=${throughput.generationsPerHour.toFixed(1)}` +
        ` fast=busy${throughput.fastBusyMs}ms/idle${throughput.fastIdleMs}ms` +
        `/depth${throughput.fastQueueMaxDepth}/wait${throughput.fastWaitMs}ms` +
        ` heavy=busy${throughput.heavyBusyMs}ms/idle${throughput.heavyIdleMs}ms` +
        `/depth${throughput.heavyQueueMaxDepth}/wait${throughput.heavyWaitMs}ms` +
        ` scorer=${throughput.scorerMs.toFixed(1)}ms` +
        `/scored${throughput.scoredCreatureCount}` +
        // Issue #3234: per-backend scorer-utilisation split, so how much of
        // the population the batch scorer served is visible on the verbose log
        // line, not just in the result.
        `/batchScored${neat.fitness.lastCreaturesBatchScored}` +
        `/perCreatureScored${neat.fitness.lastCreaturesPerCreatureScored}` +
        `/batchInvocations${neat.fitness.lastBatchScorerInvocations}` +
        `/creaturesPerSec${throughput.creaturesPerSec.toFixed(1)}` +
        // Issue #2523: surface corrupt-parent skip count in the
        // throughput summary so operators can alert on producer
        // corruption.
        ` corruptParentSkips=${throughput.corruptParentSkips}`,
    );
  }

  // Issue #4096: generation work is done; the main thread is between phases.
  neat.markPhase("untracked");

  // Issue #2909: stamp warm-up tags only at this save boundary while warming,
  // and strip both once warm (or when warm-up was never configured) so the
  // returned fittest never carries stale warm-up state. The fittest is already
  // a clone, so tagging it directly is safe.
  applySeedWarmupTagsAtSave(
    fittest,
    neat.warmupGenerations,
    neat.currentGeneration,
  );

  // Issue #3940: the generation is evaluated and its fittest is in hand — bank
  // it. The hard-deadline cap stays disarmed until this first increment, so a
  // slow first generation is completed rather than abandoned unscored.
  neat.generationsCompleted++;

  return {
    fittest: fittest,
    averageScore: results.averageScore,
    plateau: {
      onPlateau: neat.plateauDetector.isOnPlateau(),
      generationsOnPlateau: neat.plateauDetector.getGenerationsOnPlateau(),
      improvementRate: neat.plateauDetector.getImprovementRate(),
      mutationMultiplier: neat.plateauDetector.getMutationMultiplier(),
    },
    phaseTiming,
    throughput,
    // Issue #3263: population squash mix after this generation, for the
    // squash-budget A/B experiment.
    squashHistogram: computeSquashHistogram(neat.population),
    // Issue #3402: population topology averages for memory-profile diagnosis.
    topologyAverages: computeTopologyAverages(neat.population),
    // Issue #3971: per-operator mutation outcome telemetry.
    mutationOperators,
  };
}
