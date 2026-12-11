import { generationCheckpoint } from "@neat/GenerationCheckpoint.ts";
import { DEFAULT_STALL_REPORT_MS } from "@neat/EventLoopWatchdog.ts";
import { continueEvolution, type EvolutionWork } from "@neat/EvolutionWork.ts";
import { assert } from "@std/assert";
import { removeTag } from "@stsoftware/tags/mod";
import type { TagInterface } from "@stsoftware/tags/mod";
import { type Creature, CreatureUtil, Mutation } from "../../mod.ts";
import { Neuron } from "@architecture/Neuron.ts";
import { lineageOf, recordDerivedFrom } from "@archive/CreatureLineage.ts";
import { discover } from "@blackbox/Discover.ts";
import { memeticUpdate } from "@blackbox/MemeticUpdate.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import { AddBackCon } from "@mutate/AddBackCon.ts";
import { AddConnection } from "@mutate/AddConnection.ts";
import { AddNeuron } from "@mutate/AddNeuron.ts";
import { AddSelfCon } from "@mutate/AddSelfCon.ts";
import { AddSkipConnection } from "@mutate/AddSkipConnection.ts";
import { ModBias } from "@mutate/ModBias.ts";
import { ModActivation as ModSquash } from "@mutate/ModSquash.ts";
import { ModWeight } from "@mutate/ModWeight.ts";
import type { RadioactiveInterface } from "@mutate/RadioactiveInterface.ts";
import { computeMutationBias } from "@predictiveCoding/PredictionErrorGuidedMutation.ts";
import type { MutationBias } from "@predictiveCoding/PredictionErrorGuidedMutation.ts";
import { SubBackCon } from "@mutate/SubBackCon.ts";
import { SubConnection } from "@mutate/SubConnection.ts";
import { SubNeuron } from "@mutate/SubNeuron.ts";
import { SubSelfCon } from "@mutate/SubSelfCon.ts";
import { SwapNeurons } from "@mutate/SwapNeurons.ts";
import type { DeepChainSquashOptions } from "@mutate/DeepChainSquashOptions.ts";
import type { SkipConnectionOptions } from "@mutate/SkipConnectionOptions.ts";
import type { StructuralMutationOptions } from "@mutate/StructuralMutationOptions.ts";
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
import type { MutationDepthBucket } from "@neat/MutationOperatorReport.ts";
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

/**
 * Issue #3970: reads the identity-initialised structural mutation knobs off
 * the run config for `AddNeuron` / `AddConnection`.
 */
function structuralOptionsFrom(config: NeatConfig): StructuralMutationOptions {
  return {
    structuralWeightScale: config.structuralWeightScale,
    structuralNewbornGraceRounds: config.structuralNewbornGraceRounds,
  };
}

/**
 * Issue #3973: reads the targeted skip-connection knobs off the run config for
 * `AddSkipConnection`. The bypass weight is #3970's structural scale — a full
 * random bypass around a tuned run is the perturbation that issue describes.
 */
function skipOptionsFrom(config: NeatConfig): SkipConnectionOptions {
  return {
    structuralWeightScale: config.structuralWeightScale,
    skipMinRunLength: config.skipMinRunLength,
  };
}

/**
 * Issue #3974: reads the depth-aware squash-bias knobs off the run config for
 * `ModSquash`. A bias of `0` — the default — leaves the operator drawing from
 * the historical pool.
 */
function deepChainSquashOptionsFrom(
  config: NeatConfig,
): DeepChainSquashOptions {
  return {
    deepChainSquashBias: config.deepChainSquashBias,
    deepChainMinLength: config.deepChainMinLength,
  };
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
   * Issue #1103: WeakMap-based cache for mutation operator instances per creature.
   * Issue #1396: Consolidated from 12 separate WeakMaps into a single cache.
   * Using WeakMap allows garbage collection of unused creatures while caching
   * their mutation instances. This reduces object allocations during evolution.
   */
  private operatorCache = new WeakMap<
    Creature,
    Map<string, RadioactiveInterface>
  >();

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
   * Issue #1103: Gets a cached mutator instance for a creature and mutation type.
   * Issue #1396: Consolidated from 12 separate switch cases into a single
   * cache lookup with a factory method.
   *
   * @param creature - The creature to get a mutator for.
   * @param methodName - The name of the mutation method.
   * @returns The cached (or newly created) mutator instance.
   */
  public getMutatorInstance(
    creature: Creature,
    methodName: string,
  ): RadioactiveInterface {
    let creatureOps = this.operatorCache.get(creature);
    if (!creatureOps) {
      creatureOps = new Map();
      this.operatorCache.set(creature, creatureOps);
    }

    let instance = creatureOps.get(methodName);
    if (!instance) {
      instance = this.createOperator(creature, methodName);
      creatureOps.set(methodName, instance);
    }
    return instance;
  }

  /**
   * Issue #2220: Static factory map replacing the switch statement in createOperator().
   * Maps mutation method names to factory functions that instantiate the correct operator.
   * This follows the Open/Closed Principle — adding a new mutation type only requires
   * a new map entry, not modifying a switch statement.
   */
  private static readonly operatorFactories = new Map<
    string,
    (creature: Creature, config: NeatConfig) => RadioactiveInterface
  >([
    // Issue #3970: structural operators receive the identity-initialisation
    // knobs; the defaults reproduce the historical full random weight.
    [
      Mutation.ADD_NODE.name,
      (c, cfg) => new AddNeuron(c, structuralOptionsFrom(cfg)),
    ],
    [Mutation.SUB_NODE.name, (c, _cfg) => new SubNeuron(c)],
    [
      Mutation.ADD_CONN.name,
      (c, cfg) => new AddConnection(c, structuralOptionsFrom(cfg)),
    ],
    [Mutation.SUB_CONN.name, (c, _cfg) => new SubConnection(c)],
    // Issue #1309: Pass weight regularisation config to ModWeight
    [
      Mutation.MOD_WEIGHT.name,
      (c, cfg) => new ModWeight(c, cfg.weightRegularisation),
    ],
    // Issue #1416: Pass bias regularisation config to ModBias
    [
      Mutation.MOD_BIAS.name,
      (c, cfg) => new ModBias(c, cfg.biasRegularisation),
    ],
    // Issue #2457: ModSquash is built by `createOperator`, which short-circuits
    // before this map so the operator can receive the per-role tracker held on
    // the instance. It deliberately has no entry here — a second construction
    // would be a shadow path that silently dropped the tracker and, since
    // #3974, the depth-aware bias with it.
    [Mutation.ADD_SELF_CONN.name, (c, _cfg) => new AddSelfCon(c)],
    [Mutation.SUB_SELF_CONN.name, (c, _cfg) => new SubSelfCon(c)],
    [Mutation.ADD_BACK_CONN.name, (c, _cfg) => new AddBackCon(c)],
    // Issue #3973: the targeted bypass operator, selected by
    // `skipConnectionRate` rather than by membership of `config.mutation`.
    [
      Mutation.ADD_SKIP_CONN.name,
      (c, cfg) => new AddSkipConnection(c, skipOptionsFrom(cfg)),
    ],
    [Mutation.SUB_BACK_CONN.name, (c, _cfg) => new SubBackCon(c)],
    [Mutation.SWAP_NODES.name, (c, _cfg) => new SwapNeurons(c)],
  ]);

  /**
   * Issue #2220: Factory method that creates the correct mutation operator
   * for a given method name using the static factory map.
   */
  private createOperator(
    creature: Creature,
    methodName: string,
  ): RadioactiveInterface {
    // Issue #2457: ModSquash needs the per-role effectiveness tracker, which
    // is held on the Mutator instance and therefore cannot live on the
    // static factory map.
    if (methodName === Mutation.MOD_SQUASH.name) {
      return new ModSquash(
        creature,
        this.squashTracker,
        deepChainSquashOptionsFrom(this.config),
      );
    }
    const factory = Mutator.operatorFactories.get(methodName);
    if (!factory) {
      throw new ValidationError(
        `Unknown mutation method: ${methodName}`,
        "OTHER",
      );
    }
    return factory(creature, this.config);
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
   * Offspring are private until commit, so abandoned partial mutations can be discarded.
   */
  async mutateOffspring(
    creature: Creature,
    abandoned: () => boolean,
  ): Promise<void> {
    for (const step of this.mutationSteps([creature])) {
      // The branch checkpoints after each mutation round. `mutation-prepare`
      // and `mutation-select` are emitted before that round's synchronous
      // work, so skipping them keeps the original "one round completes
      // before the first deadline turn" behaviour while every completed
      // round is still checked.
      if (
        step.operation === "mutation-prepare" ||
        step.operation === "mutation-select"
      ) {
        continue;
      }
      // deno-lint-ignore no-await-in-loop
      if (!await generationCheckpoint(abandoned)) return;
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
      if (rng.random() <= this.config.mutationRate) {
        const creature = creatures[i];
        // Issue #4004: the identity this creature would have been archived
        // under, captured **before** anything mutates it. A mutated clone is a
        // new creature derived from exactly this one, and the hash is a
        // content hash — taking it after the mutation would name a creature
        // that never existed, which is a wrong link rather than a missing one.
        //
        // Materialising the hash here would buy nothing: only a creature that
        // has already been evaluated is in the archive, and the evaluation path
        // archives by UUID, so an evaluated creature always carries one.
        const preMutationUuid = creature.uuid;
        // Whether that identity is one the archive actually holds. `Fitness`
        // records a creature the moment it takes a finite full-corpus score, so
        // a finite score is the signal that the pre-mutation identity resolves.
        const preMutationEvaluated = Number.isFinite(creature.score);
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

        // Issue #2672 / #3472: Provide a pre-mutation snapshot for the
        // producer-gate diagnostic dump *without* an extra clone on the happy
        // path. Reuse whichever pre-mutation snapshot was already allocated
        // (score/memetic → `original`; MCMC → `mcmcSnapshot`). Only clone
        // specifically for diagnostics when none exists AND per-creature debug
        // is enabled. For the common new-offspring case (no score, MCMC off,
        // debug off) this makes no clone at all, removing an
        // O(neurons+synapses) allocation per mutated creature per generation.
        const diagnosticPreMutationSnapshot: Creature | undefined = original ??
          mcmcSnapshot ??
          (creature.DEBUG ? creature.shallowClone() : undefined);

        // Issue #2200: Track whether any topology mutations were applied.
        // Topology mutations are always accepted; M-H only applies to
        // weight/bias-only mutation batches.
        let hasTopologyMutation = false;

        // Issue #2672: Record the last mutation method name applied during
        // the batch so the diagnostic dump can attribute the WASM trap to a
        // specific operator.
        let lastAppliedMutationName: string | undefined;

        // Issue #1100: Track focus list across mutations to preserve focus cache.
        // Only clear focus cache when the focus list changes between mutations.
        let lastFocusList: number[] | undefined;

        // Issue #1557: Compute prediction-error-guided mutation bias when
        // Predictive Coding is enabled. The bias is computed once per creature
        // and reused across all mutation rounds for that creature.
        const mutationBias = this.config.predictiveCoding.enabled
          ? computeMutationBias(creature)
          : undefined;

        for (let j = this.config.mutationAmount; j--;) {
          yield {
            operation: "mutation-select",
            creature,
            progress: `${
              this.config.mutationAmount - j
            }/${this.config.mutationAmount}`,
          };
          const mutationMethod = this.selectMutationMethod(creature);

          const currentFocusList = rng.random() < this.config.focusRate
            ? this.config.focusList
            : undefined;

          // Issue #1100: Clear focus cache only when focus list changes.
          // This preserves focus cache across mutations with constant focus list,
          // avoiding expensive recalculation of focus status.
          if (!this.arrayEquals(currentFocusList, lastFocusList)) {
            creature.clearFocusCache();
            lastFocusList = currentFocusList;
          }

          const started = performance.now();
          const flag = this.mutateCreature(
            creature,
            mutationMethod,
            currentFocusList,
            mutationBias,
            work,
          );
          const elapsed = performance.now() - started;
          if (elapsed >= DEFAULT_STALL_REPORT_MS) {
            getLogger().warn(
              `[Mutation] ${mutationMethod.name} took ${
                Math.round(elapsed)
              }ms (neurons=${creature.neurons.length}, synapses=${creature.synapses.length})`,
            );
          }
          // Branch checkpoint after the round's synchronous mutation: the
          // deadline/watchdog can interrupt before the next round starts.
          yield { operation: "mutation-applied", creature };
          if (flag) {
            changed = true;
            lastAppliedMutationName = mutationMethod.name;
            // Issue #2200: Track topology mutations for M-H gating
            if (isTopologyMutation(mutationMethod.name)) {
              hasTopologyMutation = true;
            }
          }
        }

        // Issue #1583: Run fix() once after the entire mutation loop rather than
        // per-mutation. Mutations must keep the creature valid; we do not run full
        // structural validation on every batch (use Creature.DEBUG / validate() when
        // diagnosing bugs).
        // Issue #2636: repairAfterMutation now returns false when the post-repair
        // creature still fails to compile to WASM. Revert to the pre-mutation
        // snapshot so the bad topology does not propagate into evolution.
        if (changed) {
          yield { operation: "mutation-repair", creature };
          const repairOk = this.repairAfterMutation(creature, {
            preMutationSnapshot: diagnosticPreMutationSnapshot,
            mutationName: lastAppliedMutationName,
          }, work);
          if (!repairOk) {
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
          // Issue #4004: the mutate-a-clone path — a clone of a scored
          // creature, mutated in place, is most of the population and used to
          // reach the archive naming nobody.
          //
          // The pre-mutation identity is named when the archive holds it, or
          // when nothing better is on record. It is *not* allowed to displace
          // an inherited link: an un-mutated bred offspring was never
          // evaluated, so naming it would trade the two scored parents it was
          // crossed from for an identity no archive record carries.
          if (
            preMutationUuid !== undefined &&
            (preMutationEvaluated || lineageOf(creature).length === 0)
          ) {
            recordDerivedFrom(creature, preMutationUuid);
          }
          creature.state.preparedNeurons = false;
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
    // Restore neurons — create fresh instances so neuron.creature points to
    // `creature`, not to the snapshot (`original`). The `creature` property is
    // readonly, so we cannot reassign it on existing neuron objects (Issue #2644).
    creature.neurons.length = 0;
    for (let i = 0; i < original.neurons.length; i++) {
      const src = original.neurons[i];
      let n: Neuron;
      if (src.type === "input") {
        n = new Neuron(src.id, "input", 0, creature);
      } else {
        n = new Neuron(
          src.id,
          src.type,
          src.bias,
          creature,
          src.squash,
          src.uuid,
        );
        if (src.frozen) n.frozen = true;
      }
      n.index = i;
      const srcTags = src.tags as TagInterface[] | undefined;
      if (srcTags) {
        (n as { tags: TagInterface[] | undefined }).tags = [...srcTags];
      }
      creature.neurons.push(n);
    }

    // Restore synapses array
    creature.synapses.length = 0;
    for (const synapse of original.synapses) {
      creature.synapses.push(synapse);
    }

    // Restore key properties
    creature.score = original.score;
    creature.memetic = original.memetic;
    creature.uuid = original.uuid;
    creature.forwardOnly = original.forwardOnly;

    creature.clearState();
    creature.state.preparedNeurons = false;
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
   * Compare two focus lists for equality.
   *
   * Issue #1100: Used to determine if focus cache should be cleared.
   * Returns true if both arrays contain the same elements in the same order,
   * or if both are undefined/empty.
   *
   * @param a - First focus list (or undefined)
   * @param b - Second focus list (or undefined)
   * @returns true if the lists are equal
   */
  private arrayEquals(
    a: number[] | undefined,
    b: number[] | undefined,
  ): boolean {
    // Both undefined or empty - equal
    if (!a || a.length === 0) {
      return !b || b.length === 0;
    }
    if (!b || b.length === 0) {
      return false;
    }
    // Different lengths - not equal
    if (a.length !== b.length) {
      return false;
    }
    // Compare elements
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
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
   * Repair a creature after mutation by running fix() and forward-only
   * validation. Call this once after applying one or more mutations via
   * mutateCreature().
   *
   * Issue #1583: Extracted from mutateCreature() so that fix() can be batched —
   * called once after the entire mutation loop rather than after every individual
   * mutation. Structural validation is not run here; mutations must preserve a
   * valid creature.
   */
  public repairAfterMutation(
    creature: Creature,
    diagnosticContext?: {
      /** Issue #2672: snapshot of the creature taken **before** mutate() ran. */
      preMutationSnapshot?: Creature;
      /** Issue #2672: name of the mutation operator that was just applied. */
      mutationName?: string;
    },
    work?: EvolutionWork,
  ): boolean {
    const enforceForwardOnly = creature.forwardOnly === true ||
      (this.config.feedbackLoop !== true && creature.forwardOnly !== false);

    // Issue #2672: Capture the post-mutation creature JSON *before* fix()
    // runs so the diagnostic dump records the raw mutation output, not the
    // repaired-but-still-broken intermediate.
    let preFixCreatureExport: CreatureExport | string | undefined;
    try {
      work?.report("repair-export", creature);
      preFixCreatureExport = exportJSONUnchecked(creature);
    } catch {
      preFixCreatureExport =
        "(pre-fix export failed — creature too corrupted to serialise)";
    }

    // Issue #2685: Attribute any gate rejection arising from the fix() pass
    // to the `Mutator.repairAfterMutation:fix` step. The `mutationName` (set
    // by the caller in `mutate()`) is still recorded in the dump context.
    work?.report("repair-fix", creature);
    setProducerStep("Mutator.repairAfterMutation:fix");
    try {
      if (enforceForwardOnly) {
        creature.fix({ forwardOnly: true });
        creature.forwardOnly = true;
      } else {
        creature.fix();
      }
    } finally {
      setProducerStep(undefined);
    }

    // Issue #2636: WASM compile sanity gate. The mutation loop has historically
    // emitted creatures that pass `fix()` but still trap inside the WASM
    // constructor (GRQ-3 scorer logged this twice with neurons=2156, inputs=2054,
    // outputs=3). The probe attempts a real compile and one fix-retry; on
    // failure callers should revert the creature to its pre-mutation snapshot
    // rather than letting the bad topology contaminate training.
    //
    // Issue #2685: Re-set the step around the probe itself so the rejection
    // record names the gate sub-step rather than leaving `currentProducerStep`
    // unset between the fix() pass and the probe.
    work?.report("repair-compile", creature);
    setProducerStep("Mutator.repairAfterMutation:gate");
    let compileResult: ReturnType<typeof runProducerCompileProbe>;
    try {
      compileResult = runProducerCompileProbe(creature);
    } finally {
      setProducerStep(undefined);
    }
    if (!compileResult.ok) {
      const trapMessage = compileResult.trapMessage ?? "unknown trap";
      // Issue #2685: prefer the operator name supplied by the caller as the
      // attributable step; fall back to whatever the gate captured.
      const producerStep = diagnosticContext?.mutationName
        ? `Mutator.${diagnosticContext.mutationName}`
        : compileResult.producerStep ?? "Mutator.repairAfterMutation";
      // Issue #2672: enrich diagnostic dump for replay-ready debugging.
      const rng = getRandomNumberGenerator();
      const mutationName = diagnosticContext?.mutationName ?? "unknown";
      const creatureUuid = creature.uuid ?? "no-uuid";
      let preMutationExport: CreatureExport | string | undefined;
      if (diagnosticContext?.preMutationSnapshot) {
        try {
          preMutationExport = exportJSONUnchecked(
            diagnosticContext.preMutationSnapshot,
          );
        } catch {
          preMutationExport =
            "(pre-mutation export failed — snapshot too corrupted to serialise)";
        }
      }
      let postRepairExport: CreatureExport | string;
      try {
        postRepairExport = exportJSONUnchecked(creature);
      } catch {
        postRepairExport =
          "(post-repair export failed — creature too corrupted to serialise)";
      }
      writeDiagnostics({
        error: new Error(
          `WASM compile failed after ${mutationName} mutation: ${trapMessage}`,
        ),
        // Standardised dump prefix so post-mortem tooling can grep
        // `.diagnostics/` for `mutator-wasm-compile-trap-*` files.
        prefix: `mutator-wasm-compile-trap-${mutationName}-${creatureUuid}`,
        creature: typeof postRepairExport === "string"
          ? undefined
          : postRepairExport,
        context: {
          mutationName,
          // Issue #2685: surface the attributable producer step in the
          // diagnostic context block.
          producerStep,
          creatureUuid,
          prngSeed: rng.seed ?? "n/a (unseeded RNG)",
          prngSeeded: rng.seeded,
          trapMessage,
          preMutationCreature: preMutationExport,
          preFixCreature: preFixCreatureExport,
          postRepairSerialisationError: typeof postRepairExport === "string"
            ? postRepairExport
            : undefined,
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
    return true;
  }

  /**
   * Mutate the creature using a specific method.
   *
   * Issue #1583: No longer calls fix() internally. Callers must call
   * repairAfterMutation() after one or more mutations to normalise topology.
   *
   * @param {Object} method - The mutation method.
   * @param {string} method.name - The name of the mutation method.
   * @param {number[]} [focusList] - The list of focus indices.
   * @param {MutationBias} [mutationBias] - Issue #1557: Optional bias to
   *   guide structural mutations.
   * @returns {boolean} true if the creature was changed by this mutation.
   */
  public mutateCreature(
    creature: Creature,
    method: { name: string },
    focusList?: number[],
    mutationBias?: MutationBias,
    work?: EvolutionWork,
  ): boolean {
    assert(method.name, "Mutate name is required");
    // Issue #3971: every invocation is a proposal, whether or not it lands.
    this.mutationTelemetry.recordProposed(method.name);
    work?.report(`mutation-hash-before:${method.name}`, creature);
    const startUUID = CreatureUtil.makeUUID(creature);

    // Issue #1103: Use cached mutator instances via getMutatorInstance().
    // This avoids recreating mutation class instances for each mutation call,
    // significantly reducing object allocations during evolution.
    const mutator = this.getMutatorInstance(creature, method.name);

    // Issue #2685: Tag the mutate operator so the producer gate, on
    // rejection, can attribute the bad topology to the specific operator
    // (e.g. `AddNeuron`, `ModWeight`). Clear on success/failure so the
    // surrounding repair phase reports its own step.
    setProducerStep(`Mutator.${method.name}`);
    let changed: boolean;
    try {
      work?.report(`mutation-operator:${method.name}`, creature);
      changed = mutator.mutate(focusList, mutationBias);
    } finally {
      setProducerStep(undefined);
    }

    // Issue #2383: Demote the "didn't mutate" diagnostic. An unfocused
    // mutation that cannot produce a change (e.g. every draw is clamped at
    // the boundary for ModWeight) is not a warning-worthy event — it is a
    // best-effort operator returning false. Only surface it when the
    // creature is being debugged.
    if (!changed && (!focusList || focusList.length === 0) && creature.DEBUG) {
      getLogger().debug(
        `${method.name} didn't mutate the creature. ${creature.input} observations, ${
          creature.neurons.length - creature.input - creature.output
        } neurons, ${creature.output} outputs, ${creature.synapses.length} synapses`,
      );
    }

    if (changed) {
      delete creature.uuid;
      creature.state.preparedNeurons = false;
    }

    work?.report(`mutation-hash-after:${method.name}`, creature);
    const endUUID = CreatureUtil.makeUUID(creature);
    if (startUUID === endUUID) {
      // Issue #2383: Only warn when the operator claimed a change but the
      // UUID did not rotate — that indicates a real bug (a mutation that
      // altered state without invalidating the UUID cache). When the
      // operator returned false the UUID is expected to be stable, so no
      // diagnostic is needed.
      if (changed) {
        getLogger().warn(
          `UUID didn't change after ${method.name} mutation despite operator reporting a change`,
        );
      }
      // Issue #3971: an operator that changed nothing costs nothing — it is
      // never a rejection, and counting it as one would flatter the baseline.
      this.mutationTelemetry.recordNoChange(method.name);
      return false;
    } else {
      this.mutationTelemetry.recordApplied(creature, method.name, {
        depthBucket: this.resolveDepthBucket(creature, method.name, mutator),
      });
      return true;
    }
  }

  /**
   * Issue #3971: depth bucket of the mutation site, for the per-operator
   * telemetry.
   *
   * Only structural mutations are bucketed: `computeLayerBucket` walks the
   * whole topology, which is per-synapse work that must not ride on every
   * weight/bias mutation. Everything else reports `unknown`.
   *
   * @param creature - The freshly mutated creature.
   * @param methodName - Name of the operator that was applied.
   * @param operator - The operator instance, which names its own site.
   * @returns The depth bucket, or `unknown` when there is no usable site.
   */
  private resolveDepthBucket(
    creature: Creature,
    methodName: string,
    operator: RadioactiveInterface,
  ): MutationDepthBucket {
    if (!isTopologyMutation(methodName)) return "unknown";
    const site = operator.lastMutationSiteIndex;
    if (site === undefined || site < 0) return "unknown";
    const lastIndex = creature.neurons.length - 1;
    if (lastIndex < 0) return "unknown";
    try {
      return computeLayerBucket(creature, Math.min(site, lastIndex));
    } catch (error) {
      // A creature mid-batch has not been through `fix()` yet, so a stale
      // synapse index can defeat the layer walk. Telemetry must not abort a
      // mutation batch, so the site is reported as unknown — loudly, because a
      // topology this broken is a real bug worth chasing.
      getLogger().warn(
        `[MutationTelemetry] depth bucket unavailable after ${methodName}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return "unknown";
    }
  }
}
