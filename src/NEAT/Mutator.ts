import { continueEvolution, type EvolutionWork } from "@neat/EvolutionWork.ts";
import { assert } from "@std/assert";
import { removeTag } from "@stsoftware/tags/mod";
import { type Creature, Mutation } from "../../mod.ts";
import { restoreCreatureFromSnapshot } from "@architecture/RestoreCreatureSnapshot.ts";
import { discover } from "@blackbox/Discover.ts";
import { memeticUpdate } from "@blackbox/MemeticUpdate.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import { pruneOrphanMemeticReferences } from "@compact/MemeticCleanup.ts";
import { coreMutationOptions } from "@mutate/CoreOptions.ts";
import {
  type MutationTurn,
  type PlannedMutation,
  takeMutationTurn,
} from "@mutate/MutationTurn.ts";
import type { CoreMutationName } from "@wasm/WasmMutateCreature.ts";
import { getLogger } from "@utils/Logger.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import {
  computeCreatureWeightBiasPenalty,
  isTopologyMutation,
  metropolisHastingsAccept,
  resolveMcmcAcceptanceDelta,
} from "@neat/MetropolisHastings.ts";
import type { MCMCDiagnostics } from "@neat/MCMCDiagnostics.ts";
import { computeLayerBucket } from "@neat/LayerBucket.ts";
import { MutationOperatorTelemetry } from "@neat/MutationOperatorTelemetry.ts";
import { RankShapingWindow } from "@neat/RankShaping.ts";
import { SquashEffectivenessTracker } from "@neat/SquashEffectivenessTracker.ts";
import {
  runProducerCompileProbe,
  setProducerStep,
} from "@wasm/ProducerCompileGuard.ts";
import { writeDiagnostics } from "@utils/Diagnostics.ts";
import { exportJSONUnchecked } from "@creature/CreatureSerialization.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";

/**
 * Cache entry for valid mutation candidates.
 * Stores both the filtered candidates and pre-computed weight/bias count.
 */
interface MutationCacheEntry {
  /** Filtered mutation methods that are valid for this creature state. */
  candidates: ReadonlyArray<{ name: string }>;
  /** Count of weight/bias mutations in candidates (for weighted selection). */
  weightBiasCount: number;
  /** Issue #2125: Pre-computed non-expansion candidates for large creature selection. */
  nonExpansionCandidates: ReadonlyArray<{ name: string }>;
}

export class Mutator {
  private config: NeatConfig;

  /**
   * Issue #2200: Current MCMC temperature for Metropolis-Hastings acceptance.
   * When undefined or when mcmc.enabled is false, all mutations are accepted
   * unconditionally (preserving existing behaviour).
   */
  private mcmcTemperature?: number;

  /**
   * Issue #2201: Optional diagnostics tracker for recording M-H acceptance decisions.
   */
  private mcmcDiagnostics?: MCMCDiagnostics;

  /**
   * Issue #2527: Per-creature cohort std lookup for `groupRelative`
   * MCMC acceptance. When the creature's UUID is missing from this map
   * (or the map itself is undefined), `mcmcCohortFallbackStd` is used.
   * Set by `setMcmcCohortContext()` once per generation by
   * `NeatEvolution`.
   */
  private mcmcCohortStdByUuid?: ReadonlyMap<string, number>;
  private mcmcCohortFallbackStd = 0;

  /**
   * Issue #3909: Run-wide reference cohort of recent raw cost deltas for
   * `mcmcAdvantageMode: "rankShaped"`. Owned by `MCMCState` and injected by
   * `NeatEvolution` so it spans generations. When absent (single-population
   * callers, or any other mode) the acceptance path falls back to a private
   * per-Mutator window so the shaped delta is still well defined.
   */
  private rankShapingWindow?: RankShapingWindow;

  /**
   * Seed warm-up: when `warmupGenerations > 0` and
   * `currentGeneration <= warmupGenerations`, structural-reduction and
   * squash-changing mutations are excluded from candidate selection.
   */
  private warmupGenerations = 0;
  private currentGeneration = 0;

  /** Mutation names allowed during seed warm-up. */
  private static readonly warmupAllowedMutations = new Set([
    Mutation.ADD_NODE.name,
    Mutation.ADD_CONN.name,
    Mutation.MOD_WEIGHT.name,
    Mutation.MOD_BIAS.name,
  ]);

  /**
   * Issue #2457: Per-role squash effectiveness tracker. Persists across
   * generations within a run so ModSquash can bias toward squashes that
   * historically improved fitness in similar roles. When omitted, the
   * Mutator constructs an internal tracker from `config.squashEffectiveness`
   * so single-population callers (e.g. `Neat.populatePopulation`) still
   * benefit.
   */
  private readonly squashTracker: SquashEffectivenessTracker;

  /**
   * Issue #3971: per-operator mutation outcome telemetry. Owned by `Neat` so
   * attributions survive the per-generation Mutator rebuild; a private
   * instance is created when no shared tracker is supplied, so the recording
   * calls below never need a null check.
   */
  private readonly mutationTelemetry: MutationOperatorTelemetry;

  private isMutationTopologyForwardOnly(creature: Creature): boolean {
    return creature.forwardOnly === true;
  }

  /**
   * Cache for valid mutation candidates.
   * Key format: "neurons|synapses|input|output|forwardOnly"
   * Issue #1028: Avoid repeated filtering in selectMutationMethod().
   */
  private mutationCache: Map<string, MutationCacheEntry> = new Map();

  /**
   * @param config - The NEAT configuration
   * @param mcmcTemperature - Issue #2200: Optional current temperature for M-H acceptance
   * @param mcmcDiagnostics - Issue #2201: Optional diagnostics for recording M-H decisions
   * @param squashTracker - Issue #2457: Optional shared per-role squash
   *   effectiveness tracker. When omitted, an internal tracker is created
   *   from `config.squashEffectiveness`.
   * @param mutationTelemetry - Issue #3971: Optional shared per-operator
   *   mutation outcome telemetry. When omitted, a private instance is used.
   */
  constructor(
    config: NeatConfig,
    mcmcTemperature?: number,
    mcmcDiagnostics?: MCMCDiagnostics,
    squashTracker?: SquashEffectivenessTracker,
    mutationTelemetry?: MutationOperatorTelemetry,
  ) {
    this.config = config;
    this.mcmcTemperature = mcmcTemperature;
    this.mcmcDiagnostics = mcmcDiagnostics;
    this.squashTracker = squashTracker ??
      new SquashEffectivenessTracker(config.squashEffectiveness);
    this.mutationTelemetry = mutationTelemetry ??
      new MutationOperatorTelemetry();
  }

  /**
   * Issue #3971: Expose the per-operator telemetry so the evolution loop can
   * finalise the generation's report.
   */
  public getMutationOperatorTelemetry(): MutationOperatorTelemetry {
    return this.mutationTelemetry;
  }

  /**
   * Issue #2457: Expose the tracker so the evolution loop can commit
   * pending entries after fitness re-evaluation.
   */
  public getSquashEffectivenessTracker(): SquashEffectivenessTracker {
    return this.squashTracker;
  }

  /**
   * Issue #2527: Provide the per-creature cohort std lookup used by the
   * groupRelative M-H acceptance signal. The fallback std is used when
   * a creature has no entry (e.g. species size below `minCohortSize`).
   * No-op when `mcmcAdvantageMode === "absolute"`.
   *
   * @param stdByUuid - Map from creature UUID to its species cohort std
   * @param fallbackStd - Std of the full generation cohort, used when
   *   the per-creature lookup misses
   */
  public setMcmcCohortContext(
    stdByUuid: ReadonlyMap<string, number> | undefined,
    fallbackStd: number,
  ): void {
    this.mcmcCohortStdByUuid = stdByUuid;
    this.mcmcCohortFallbackStd = Number.isFinite(fallbackStd) && fallbackStd > 0
      ? fallbackStd
      : 0;
  }

  /**
   * Issue #3909: Inject the run-wide rank-shaping reference window used by
   * `mcmcAdvantageMode: "rankShaped"`. `NeatEvolution` passes the window
   * owned by `MCMCState` so the reference cohort survives the per-generation
   * Mutator rebuild. No-op for the other advantage modes.
   *
   * @param window - The shared window, or `undefined` to use a private one
   */
  public setRankShapingWindow(window: RankShapingWindow | undefined): void {
    this.rankShapingWindow = window;
  }

  /**
   * The rank-shaping reference window in force, creating a private one on
   * first use when no shared window was injected.
   */
  private getRankShapingWindow(): RankShapingWindow {
    if (!this.rankShapingWindow) {
      this.rankShapingWindow = new RankShapingWindow(
        this.config.mcmc.rankShapingWindow,
      );
    }
    return this.rankShapingWindow;
  }

  /**
   * Configure seed warm-up mutation gating for the current generation.
   * No-op when `warmupGenerations` is 0 (default — unchanged behaviour).
   */
  public setWarmupContext(
    warmupGenerations: number,
    currentGeneration: number,
  ): void {
    this.warmupGenerations = Number.isFinite(warmupGenerations) &&
        warmupGenerations > 0
      ? Math.floor(warmupGenerations)
      : 0;
    this.currentGeneration = Number.isFinite(currentGeneration) &&
        currentGeneration > 0
      ? Math.floor(currentGeneration)
      : 0;
  }

  private isSeedWarmupActive(): boolean {
    return this.warmupGenerations > 0 &&
      this.currentGeneration > 0 &&
      this.currentGeneration <= this.warmupGenerations;
  }

  private applySeedWarmupFilter<T extends { name: string }>(
    candidates: readonly T[],
  ): readonly T[] {
    if (!this.isSeedWarmupActive()) return candidates;
    return candidates.filter((c) => Mutator.warmupAllowedMutations.has(c.name));
  }

  /**
   * Clears the mutation candidates cache.
   * Call this if the config changes (though config is typically immutable).
   */
  public clearMutationCache(): void {
    this.mutationCache.clear();
  }

  /**
   * Mutates the given (or current) population
   */
  mutate(creatures: Creature[]): void {
    const steps = this.mutationSteps(creatures);
    while (!steps.next().done) {
      /* synchronous callers drain the same batch */
    }
  }

  /**
   * Yield within batches, preserving normal mutation and MCMC semantics.
   * On cancellation return false; callers must discard the partial creatures.
   */
  async mutateAsync(
    creatures: Creature[],
    work?: EvolutionWork,
  ): Promise<boolean> {
    const steps = this.mutationSteps(creatures, work);
    try {
      for (;;) {
        if (work?.abandoned()) return false;
        const step = steps.next();
        if (step.done) return !work?.abandoned();
        // deno-lint-ignore no-await-in-loop
        if (!await continueEvolution(work)) return false;
        work?.report(
          step.value.operation,
          step.value.creature,
          step.value.progress,
        );
      }
    } finally {
      steps.return();
    }
  }

  /** Creatures whose latest batch changed them and ended in a good repair. */
  private readonly repairedByLastBatch = new WeakSet<Creature>();

  /**
   * True when the creature's latest mutation batch changed it and ended in a
   * successful {@link repairAfterMutation}, with no revert since (Issue #4281).
   * Such a creature has already been through `fix()` with the same options a
   * caller would use, so a second pass would repeat the work for nothing.
   */
  wasRepairedByLastBatch(creature: Creature): boolean {
    return this.repairedByLastBatch.has(creature);
  }

  private *mutationSteps(
    creatures: Creature[],
    work?: EvolutionWork,
  ): Generator<
    { operation: string; creature: Creature; progress?: string },
    void
  > {
    const rng = getRandomNumberGenerator();
    const mcmcEnabled = this.config.mcmc.enabled &&
      this.mcmcTemperature !== undefined;

    for (let i = creatures.length; i--;) {
      yield {
        operation: "mutation-prepare",
        creature: creatures[i],
        progress: `${creatures.length - i}/${creatures.length}`,
      };
      this.repairedByLastBatch.delete(creatures[i]);
      if (rng.random() <= this.config.mutationRate) {
        const creature = creatures[i];
        let original: Creature | undefined;
        if (creature.score !== undefined || creature.memetic) {
          // Issue #1586: Use shallowClone() instead of JSON serialisation
          // for a 2-3x performance improvement during evolution.
          original = creature.shallowClone();
        }

        // Issue #2200: MCMC snapshot — needed even when there's no
        // score/memetic, so we can revert on M-H rejection.
        let mcmcSnapshot: Creature | undefined;
        let preMutationPenalty: number | undefined;
        if (mcmcEnabled) {
          mcmcSnapshot = original ?? creature.shallowClone();
          preMutationPenalty = computeCreatureWeightBiasPenalty(creature);
        }

        let changed = false;

        // Issue #2200: Track whether any topology mutations were applied.
        // Topology mutations are always accepted; M-H only applies to
        // weight/bias-only mutation batches.
        let hasTopologyMutation = false;

        // Issue #4453: the whole turn is chosen first and made in one call,
        // because copying a large creature costs far more than changing it.
        const planned: PlannedMutation[] = [];
        for (let j = this.config.mutationAmount; j--;) {
          yield {
            operation: "mutation-select",
            creature,
            progress: `${
              this.config.mutationAmount - j
            }/${this.config.mutationAmount}`,
          };
          planned.push({
            operator: this.selectMutationMethod(creature)
              .name as CoreMutationName,
            focus: rng.random() < this.config.focusRate
              ? this.config.focusList
              : undefined,
          });
        }

        yield { operation: "mutation-turn", creature };
        const { applied, before } = this.takeTurn(
          creature,
          planned,
          work,
        );
        changed = applied.length > 0;
        // Issue #2200: Track topology mutations for M-H gating
        hasTopologyMutation = applied.some(isTopologyMutation);

        // Issue #2636: when the repaired creature still fails to compile to WASM,
        // revert to the pre-mutation snapshot so the bad topology does not
        // propagate into evolution.
        if (changed) {
          yield { operation: "mutation-compile", creature };
          if (!this.compiles(creature, before, applied.at(-1), work)) {
            const snapshot = mcmcSnapshot ?? original;
            if (snapshot) {
              this.revertCreature(creature, snapshot);
            }
            // Issue #3971: the batch never reaches evaluation, so its
            // operators are rolled back rather than rejected by selection.
            this.mutationTelemetry.recordReverted(creature);
            changed = false;
            hasTopologyMutation = false;
          }
        }

        yield { operation: "mutation-finalise", creature };

        // Issue #2200: Metropolis-Hastings acceptance criterion.
        // For weight/bias-only mutations, compare pre/post penalty and
        // probabilistically accept or reject. Topology mutations are always
        // accepted since they are discrete structural changes.
        if (
          changed && mcmcEnabled && mcmcSnapshot &&
          preMutationPenalty !== undefined && !hasTopologyMutation
        ) {
          const postMutationPenalty = computeCreatureWeightBiasPenalty(
            creature,
          );
          const rawDelta = postMutationPenalty - preMutationPenalty;

          // Issue #2527: When `groupRelative` mode is active, normalise
          // the delta by the cohort std before feeding M-H. Per-creature
          // species std falls back to the generation-wide std when the
          // species is small (set by NeatEvolution).
          const advantageMode = this.config.mcmc.mcmcAdvantageMode;
          let cohortStd = 0;
          if (advantageMode === "groupRelative") {
            const uuid = creature.uuid;
            const speciesStd = uuid
              ? this.mcmcCohortStdByUuid?.get(uuid)
              : undefined;
            cohortStd =
              speciesStd !== undefined && Number.isFinite(speciesStd) &&
                speciesStd > 0
                ? speciesStd
                : this.mcmcCohortFallbackStd;
          }

          // Issue #3909: In `rankShaped` mode the delta is replaced by its
          // quantile among recent worsening proposals. The proposal is
          // recorded *after* shaping so it never ranks against itself, and
          // recorded whether or not it is accepted — the reference cohort
          // describes what evolution proposed, not what it kept.
          const rankWindow = advantageMode === "rankShaped"
            ? this.getRankShapingWindow()
            : undefined;

          const deltaCost = rankWindow
            ? rankWindow.shape(rawDelta)
            : resolveMcmcAcceptanceDelta(
              rawDelta,
              advantageMode,
              cohortStd,
              {
                eps: this.config.mcmc.advantageEps,
                clip: this.config.mcmc.advantageClip,
              },
            );
          rankWindow?.record(rawDelta);

          const accepted = metropolisHastingsAccept(
            deltaCost,
            this.mcmcTemperature!,
            rng.random(),
          );

          // Issue #2201: Record the M-H decision for diagnostics
          this.mcmcDiagnostics?.recordDecision(accepted);
          // Issue #3971: the same decision, attributed to every operator in
          // the batch. The aggregate half reconciles with MCMCDiagnostics.
          this.mutationTelemetry.recordMcmcDecision(creature, accepted);

          if (!accepted) {
            // Rejected: revert creature to pre-mutation snapshot
            this.revertCreature(creature, mcmcSnapshot);
            this.mutationTelemetry.recordReverted(creature);
            changed = false;

            if (this.config.verbose) {
              getLogger().info(
                `[MCMC] Mutation rejected (δ=${deltaCost.toFixed(6)}, T=${
                  this.mcmcTemperature!.toFixed(6)
                })`,
              );
            }
          }
        }

        // Issue #1097: Prebuild inward index for large creatures after mutation batch.
        // This optimises subsequent inward connection lookups by avoiding
        // linear scans before the lazy index build threshold is reached.
        creature.prebuildInwardIndexIfLarge();

        if (changed) {
          removeTag(creature, "approach");
          removeTag(creature, "approach-logged");
          removeTag(creature, "trainID");
          removeTag(creature, "trained");

          creature.clearState();
          delete creature.memetic;
          delete creature.uuid;
          this.repairedByLastBatch.add(creature);
          if (original) {
            // Issue #2322: Only call memeticUpdate when original has a memetic.
            // shallowClone() (Issue #2308) copies score onto the clone, which
            // causes `original` to be set even when there is no memetic. Calling
            // memeticUpdate with an undefined memetic violates its precondition
            // (assert(parent.memetic)) and throws an AssertionError.
            const memetic = original.memetic
              ? memeticUpdate(original, creature)
              : undefined;
            if (memetic) {
              creature.memetic = memetic;
            } else {
              discover(original, creature);
            }
          }
        }
      }
    }
  }

  /**
   * Issue #2200: Reverts a creature to its pre-mutation snapshot state.
   * Restores neurons, synapses, and key properties from the original.
   */
  private revertCreature(creature: Creature, original: Creature): void {
    restoreCreatureFromSnapshot(creature, original);
  }

  /**
   * Calculate the theoretical maximum number of synapses for a given number of neurons,
   * considering that observation neurons do not connect to each other.
   * @param observations - Number of observation (input) neurons.
   * @param hidden - Number of hidden neurons.
   * @param outputs - Number of output neurons.
   * @returns The maximum number of synapses.
   */
  calculateMaxSynapses(
    observations: number,
    hidden: number,
    outputs: number,
  ): number {
    // Observations to hidden connections
    const obsToHidden = observations * hidden;

    // Observations to outputs connections
    const obsToOutputs = observations * outputs;

    // Hidden to hidden connections (no cycles)
    const hiddenToHidden = (hidden * (hidden - 1)) / 2;

    // Hidden to outputs connections
    const hiddenToOutputs = hidden * outputs;

    // Total possible synapses
    return obsToHidden + obsToOutputs + hiddenToHidden + hiddenToOutputs;
  }

  /**
   * Generates a cache key for mutation candidates based on creature state.
   * Issue #1028: Cache valid mutations between selection calls.
   */
  private getMutationCacheKey(
    creature: Creature,
    forwardOnly: boolean,
  ): string {
    return `${creature.neurons.length}|${creature.synapses.length}|${creature.input}|${creature.output}|${forwardOnly}`;
  }

  /**
   * Computes the filtered mutation candidates and weight/bias count.
   * Issue #1028: Separated from selectMutationMethod for caching.
   */
  private computeMutationCandidates(
    creature: Creature,
    forwardOnly: boolean,
  ): MutationCacheEntry {
    const mutationMethods = this.config.mutation;
    const feedbackLoop = this.config.feedbackLoop;

    // Pre-compute max synapses once for ADD_CONN check
    const maxSynapses = this.calculateMaxSynapses(
      creature.input,
      creature.neurons.length - creature.input - creature.output,
      creature.output,
    );

    // Avoid infinite loops: pre-filter for methods that can actually run under
    // the current constraints.
    const candidates = mutationMethods.filter((method) => {
      switch (method.name) {
        case Mutation.ADD_CONN.name:
          return creature.synapses.length < maxSynapses;
        case Mutation.SUB_NODE.name:
          return creature.neurons.length > creature.input + creature.output;
        case Mutation.SWAP_NODES.name:
          return creature.neurons.length > creature.input + creature.output + 1;
        case Mutation.ADD_BACK_CONN.name:
        case Mutation.SUB_BACK_CONN.name:
        case Mutation.ADD_SELF_CONN.name:
        case Mutation.SUB_SELF_CONN.name:
          // Self/back connections are only valid in feedback/memory mode and never
          // for semanticVersion 4.x forward-only creatures.
          return feedbackLoop !== false && forwardOnly === false;
        default:
          return true;
      }
    });

    const warmupFiltered = this.applySeedWarmupFilter(candidates);
    let weightBiasCount = 0;
    for (const candidate of warmupFiltered) {
      if (
        candidate.name === Mutation.MOD_BIAS.name ||
        candidate.name === Mutation.MOD_WEIGHT.name
      ) {
        weightBiasCount++;
      }
    }
    const nonExpansionCandidates = warmupFiltered.filter((c) =>
      !this.isTopologyExpansionMutation(c.name)
    );

    return {
      candidates: warmupFiltered,
      weightBiasCount,
      nonExpansionCandidates,
    };
  }

  /**
   * Determines if a mutation is a topology expansion mutation.
   * These mutations increase structural complexity (ADD_NODE, ADD_CONN).
   */
  private isTopologyExpansionMutation(name: string): boolean {
    return name === Mutation.ADD_NODE.name || name === Mutation.ADD_CONN.name;
  }

  /**
   * Selects a random mutation method for a genome according to the parameters.
   * Issue #1028: Uses caching to avoid repeated filtering.
   * Issue #1037: Implements adaptive mutation rate based on creature size.
   */
  public selectMutationMethod(creature: Creature) {
    // Issue #3973: the targeted skip-connection operator sits outside
    // `config.mutation` — `skipConnectionRate` is what selects it, and the
    // default of `0` must consume no randomness at all, so a build with the
    // operator present is bit-identical to one without it.
    //
    // Seed warm-up does not exclude it: the warm-up allow-list keeps structural
    // *additions* (`ADD_NODE`, `ADD_CONN`) and drops reductions and squash
    // changes, and a bypass is a specialised addition.
    const skipRate = this.config.skipConnectionRate;
    if (skipRate > 0 && getRandomNumberGenerator().random() < skipRate) {
      return Mutation.ADD_SKIP_CONN;
    }

    const forwardOnly = this.isMutationTopologyForwardOnly(creature);

    // Check cache for pre-filtered candidates (Issue #1028)
    const cacheKey = this.getMutationCacheKey(creature, forwardOnly);
    let cacheEntry = this.mutationCache.get(cacheKey);

    if (!cacheEntry) {
      // Cache miss: compute and store candidates
      cacheEntry = this.computeMutationCandidates(creature, forwardOnly);
      this.mutationCache.set(cacheKey, cacheEntry);
    }

    const { candidates, weightBiasCount } = cacheEntry;

    if (candidates.length === 0) {
      throw new ValidationError(
        `No valid mutation methods available for creature (semanticVersion=${creature.semanticVersion}, forwardOnly=${forwardOnly}) ` +
          `with config.feedbackLoop=${this.config.feedbackLoop}.`,
        "OTHER",
      );
    }

    // Issue #1037: Adaptive mutation rate based on creature size.
    // Large creatures benefit more from weight/bias tuning than topology expansion.
    const neuronCount = creature.neurons.length;
    const thresholds = this.config.adaptiveMutationThresholds;
    const { medium, large, largeTopologyWeight } = thresholds;

    // Determine weight/bias preference based on creature size
    let weightBiasPreference: number;
    if (neuronCount >= large) {
      // Large creatures: heavily favour weight/bias mutations
      // Only allow topology expansion with probability largeTopologyWeight
      weightBiasPreference = 1.0 - largeTopologyWeight;
    } else if (neuronCount >= medium) {
      // Medium creatures: interpolate between standard (0.75) and large preference
      // Linear interpolation from medium threshold to large threshold
      const t = (neuronCount - medium) / (large - medium);
      const standardPreference = 0.75;
      const largePreference = 1.0 - largeTopologyWeight;
      weightBiasPreference = standardPreference +
        t * (largePreference - standardPreference);
    } else {
      // Small creatures: use standard 75% weight/bias preference
      weightBiasPreference = 0.75;
    }

    // Optimized weighted selection (Issue #1009).
    // Prefer weight/bias mutations based on creature size for faster convergence.
    // This replaces the rejection sampling loop that could iterate up to 10,000 times.
    const rng = getRandomNumberGenerator();
    if (rng.random() < weightBiasPreference && weightBiasCount > 0) {
      // Select uniformly from weight/bias mutations
      const targetIndex = Math.floor(rng.random() * weightBiasCount);
      let found = 0;
      for (let i = 0; i < candidates.length; i++) {
        const name = candidates[i].name;
        if (
          name === Mutation.MOD_BIAS.name ||
          name === Mutation.MOD_WEIGHT.name
        ) {
          if (found === targetIndex) {
            return candidates[i];
          }
          found++;
        }
      }
    }

    // For large creatures, further filter to exclude topology expansion mutations
    // unless we explicitly pass the topology weight check above.
    // Issue #2125: Use pre-computed nonExpansionCandidates from cache instead of
    // filtering on every call.
    if (neuronCount >= large && largeTopologyWeight < 1.0) {
      const { nonExpansionCandidates } = cacheEntry;
      if (nonExpansionCandidates.length > 0) {
        return nonExpansionCandidates[
          Math.floor(rng.random() * nonExpansionCandidates.length)
        ];
      }
    }

    // Fallback: select uniformly from all candidates
    return candidates[Math.floor(rng.random() * candidates.length)];
  }

  /**
   * Give a creature its turn to mutate, repair included, in one call to core
   * (Issue #4453), and record what became of each mutation.
   *
   * @returns The names of the mutations that changed it, in order, and the
   *   creature as it was.
   */
  private takeTurn(
    creature: Creature,
    planned: PlannedMutation[],
    work?: EvolutionWork,
  ): { applied: string[]; before: MutationTurn["before"] } {
    const label = planned.map((one) => one.operator).join("+") || "repair";
    // Issue #3971: every invocation is a proposal, whether or not it lands.
    for (const { operator } of planned) {
      this.mutationTelemetry.recordProposed(operator);
    }
    const forwardOnly = creature.forwardOnly === true ||
      (this.config.feedbackLoop !== true && creature.forwardOnly !== false);

    work?.report(`mutation-operator:${label}`, creature);
    const turn = takeMutationTurn(
      creature,
      planned,
      coreMutationOptions(this.config, this.squashTracker),
      { forwardOnly },
    );
    if (forwardOnly && (turn.changed || planned.length === 0)) {
      creature.forwardOnly = true;
    }

    const applied: string[] = [];
    for (const [i, { operator }] of planned.entries()) {
      const { changed, siteIndex, resquash } = turn.mutations[i];
      if (!changed) {
        // Issue #3971: an operator that changed nothing costs nothing — it is
        // never a rejection, and counting it as one would flatter the baseline.
        this.mutationTelemetry.recordNoChange(operator);
        continue;
      }
      applied.push(operator);
      this.squashTracker.recordResquash(creature, resquash);
      this.mutationTelemetry.recordApplied(creature, operator, {
        // Issue #3971: only structural mutations are bucketed, as
        // `computeLayerBucket` walks the whole topology.
        depthBucket: isTopologyMutation(operator) && siteIndex >= 0
          ? computeLayerBucket(creature, siteIndex)
          : "unknown",
      });
    }
    return { applied, before: turn.before };
  }

  /**
   * Repair a creature, and check that it compiles to WASM. Evolution repairs a
   * creature in the same call as its mutations.
   *
   * @returns Whether it compiles.
   */
  public repairAfterMutation(creature: Creature): boolean {
    const { before } = this.takeTurn(creature, []);
    // An unchanged creature keeps its record, whatever that names.
    pruneOrphanMemeticReferences(creature);
    return this.compiles(creature, before, undefined);
  }

  /**
   * Issue #2636: WASM compile sanity gate. The mutation loop has historically
   * emitted creatures that pass repair but still trap inside the WASM
   * constructor (GRQ-3 scorer logged this twice with neurons=2156, inputs=2054,
   * outputs=3). The probe attempts a real compile and one fix-retry; on failure
   * callers should revert the creature to its pre-mutation snapshot rather than
   * letting the bad topology contaminate training.
   */
  private compiles(
    creature: Creature,
    before: MutationTurn["before"],
    operator: string | undefined,
    work?: EvolutionWork,
  ): boolean {
    work?.report("repair-compile", creature);
    // Issue #2685: name the step the gate is to blame, unless an operator is.
    const mutationName = operator ?? "unknown";
    const producerStep = operator
      ? `Mutator.${operator}`
      : "Mutator.repairAfterMutation:gate";
    setProducerStep(producerStep);
    let compileResult: ReturnType<typeof runProducerCompileProbe>;
    try {
      compileResult = runProducerCompileProbe(creature);
    } finally {
      setProducerStep(undefined);
    }
    if (compileResult.ok) return true;

    const trapMessage = compileResult.trapMessage ?? "unknown trap";
    // Issue #2672: enrich diagnostic dump for replay-ready debugging.
    const rng = getRandomNumberGenerator();
    const creatureUuid = creature.uuid ?? "no-uuid";
    let postRepairExport: CreatureExport | undefined;
    let postRepairSerialisationError: string | undefined;
    try {
      postRepairExport = exportJSONUnchecked(creature);
    } catch {
      postRepairSerialisationError =
        "(post-repair export failed — creature too corrupted to serialise)";
    }
    writeDiagnostics({
      error: new Error(
        `WASM compile failed after ${mutationName} mutation: ${trapMessage}`,
      ),
      // Standardised dump prefix so post-mortem tooling can grep
      // `.diagnostics/` for `mutator-wasm-compile-trap-*` files.
      prefix: `mutator-wasm-compile-trap-${mutationName}-${creatureUuid}`,
      creature: postRepairExport,
      context: {
        mutationName,
        // Issue #2685: surface the attributable producer step in the
        // diagnostic context block.
        producerStep,
        creatureUuid,
        prngSeed: rng.seed ?? "n/a (unseeded RNG)",
        prngSeeded: rng.seeded,
        trapMessage,
        preMutationCreature: before,
        postRepairSerialisationError,
        neuronCount: creature.neurons.length,
        synapseCount: creature.synapses.length,
        inputCount: creature.input,
        outputCount: creature.output,
        forwardOnly: creature.forwardOnly,
      },
    });
    getLogger().warn(
      `[Mutator] reverting mutation from step=${producerStep} that fails WASM compile (` +
        `mutation=${mutationName}, ` +
        `neurons=${creature.neurons.length}, inputs=${creature.input}, ` +
        `outputs=${creature.output}): ${trapMessage}`,
    );
    return false;
  }

  /**
   * Make one mutation of a chosen kind, and the repair after it.
   *
   * @returns Whether it changed the creature.
   */
  public mutateCreature(
    creature: Creature,
    method: { name: string },
    focus?: number[],
  ): boolean {
    assert(method.name, "Mutate name is required");
    const operator = method.name as CoreMutationName;
    return this.takeTurn(creature, [{ operator, focus }])
      .applied.length > 0;
  }
}
