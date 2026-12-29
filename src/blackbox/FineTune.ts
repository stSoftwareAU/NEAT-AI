/**
 * Quantum-step fine-tuning (memetic evolution) of the fittest creature.
 *
 * This module performs the local fine-tune step: it compares the current
 * fittest creature against a previous fittest, nudges biases and weights by an
 * adaptive quantum step (`quantumAdjust` / `calculateEffectiveStep`), and emits
 * a population of fine-tuned candidates (`fineTuneImprovementCooperatively`)
 * for selection. Adjustments are biased by trajectory momentum and recorded in
 * each candidate's memetic record. Pairings of the same fittest creature can
 * share one compaction of it (`createCompactOnce`), whose core call can run in
 * a worker isolate while the main thread waits (Issue #4316).
 *
 * @module
 */
import { assert } from "@std/assert";
import { addTag, removeTag } from "@stsoftware/tags/mod";
import type { CreatureExport } from "../../mod.ts";
import { Creature } from "@creature";
import type { Approach } from "@neat/LogApproach.ts";
import type { CompactVariants } from "@compact/CompactVariants.ts";
import {
  type EvolutionWork,
  runStepsCooperatively,
  waitUnlessAbandoned,
} from "@neat/EvolutionWork.ts";
import type { CompactOffThread } from "@compact/OffThreadCompaction.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { NeuronExport } from "@architecture/NeuronInterfaces.ts";
import type { SynapseExport } from "@architecture/SynapseInterfaces.ts";
import { synapseTripleKey } from "@architecture/SynapseKey.ts";
import { pruneOrphanMemeticReferences } from "@compact/CompactUtils.ts";
import {
  DEFAULT_QUANTUM_STEP_CONFIG,
  type RequiredQuantumStepConfig,
} from "@config/QuantumStepConfig.ts";
import { CreatureExportBuilder } from "@utils/CreatureExportBuilder.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import {
  coordinateBiasWeightAdjustments,
  type NeuronAdjustmentPlan,
  type SynapseAdjustmentPlan,
} from "@blackbox/BiasWeightCoordination.ts";
import type { MemeticInterface } from "@blackbox/MemeticInterface.ts";
import { convertMemeticToIntIds } from "@creature/CreatureSerialization.ts";
import {
  convertMemeticExportToWireJson,
  memeticNeuronNames,
} from "@creature/MemeticWireExport.ts";
import { coreMemeticHistory, type CoreMomentum } from "@wasm/WasmMemetic.ts";
import {
  type CoreCompactProbeSynapse,
  finaliseExactZero,
} from "@wasm/WasmCompactCreature.ts";

export const MIN_STEP = DEFAULT_QUANTUM_STEP_CONFIG.minStep;

/**
 * The exact-zero finalisation an accepted candidate goes through. Isolated so
 * a fake-clock test can charge it time, as it charges `fix()` and
 * `compactVariants()` (Issue #4316); production always uses
 * {@link finaliseExactZero}.
 */
let finaliseCandidate: (
  creature: Creature,
  probes: CoreCompactProbeSynapse[],
) => void = finaliseExactZero;

/**
 * Test seam: wrap the exact-zero finalisation fine-tune runs on each accepted
 * candidate that carries alignment probes (Issue #4316). The wrapper receives
 * the real {@link finaliseExactZero}, so a test can charge a fake clock and
 * still run the real finalisation. Pass nothing to restore it.
 */
export function __setFineTuneFinaliseExactZeroForTests(
  wrap?: (
    real: typeof finaliseExactZero,
  ) => (creature: Creature, probes: CoreCompactProbeSynapse[]) => void,
): void {
  finaliseCandidate = wrap ? wrap(finaliseExactZero) : finaliseExactZero;
}

/**
 * Optional adaptive parameters for quantum adjustment.
 * When provided, the step size adapts based on score improvement.
 */
export interface AdaptiveQuantumParams {
  quantumStepConfig: RequiredQuantumStepConfig;
  previousScore: number;
  currentScore: number;
}

/**
 * Calculates the effective quantum step size based on error magnitude.
 *
 * Uses the formula: effectiveStep = minStep * (1 + errorScale * normalisedError)
 * where normalisedError = |error| / (1 + |error|) to keep it bounded in [0, 1).
 *
 * The result is clamped between minStep and maxStep.
 *
 * @param {number} error - The error magnitude (e.g., score difference).
 * @param {RequiredQuantumStepConfig} config - The quantum step configuration.
 * @returns {number} The effective step size, clamped to [minStep, maxStep].
 */
export function calculateEffectiveStep(
  error: number,
  config: RequiredQuantumStepConfig,
): number {
  const absError = Math.abs(error);
  const normalisedError = absError / (1 + absError);
  const effectiveStep = config.minStep *
    (1 + config.errorScale * normalisedError);
  return Math.min(effectiveStep, config.maxStep);
}

/**
 * Adjusts the best value based on the difference between the current best and previous best value.
 * Uses trajectory momentum to bias adjustments in the direction of consistent historical improvement.
 *
 * @param {number} currentBest - The current fittest value.
 * @param {number} previousBest - The previous fittest value.
 * @param {boolean} forwardOnly - Mode to adjust values; true for forward only, false for randomize.
 * @param {boolean} backtrack - Whether to backtrack (use smaller scale).
 * @param {number} momentumFactor - Optional momentum factor (0.5-2.0) from trajectory analysis.
 *                                  Higher values bias adjustment more strongly in the direction of change.
 * @param {number} suggestedDirection - Optional suggested direction from trajectory (-1, 0, or 1).
 * @param {AdaptiveQuantumParams} adaptiveParams - Optional adaptive parameters for step sizing.
 * @returns {number} - The adjusted best value.
 */
export function quantumAdjust(
  currentBest: number,
  previousBest: number,
  forwardOnly: boolean,
  backtrack: boolean,
  momentumFactor?: number,
  suggestedDirection?: number,
  adaptiveParams?: AdaptiveQuantumParams,
): { value: number; changed: boolean } {
  // Calculate effective step size based on training progress
  const stepSize = adaptiveParams
    ? calculateEffectiveStep(
      adaptiveParams.currentScore - adaptiveParams.previousScore,
      adaptiveParams.quantumStepConfig,
    )
    : MIN_STEP;

  const diff = currentBest - previousBest;
  if (Math.abs(diff) >= stepSize - stepSize / 10) {
    const scale = backtrack ? 1 : 2;
    let delta: number;

    // Apply momentum factor when available
    const effectiveMomentum = momentumFactor ?? 1.0;
    const rng = getRandomNumberGenerator();

    if (forwardOnly) {
      delta = diff * rng.random() * scale;
    } else {
      delta = diff * rng.random() * (scale + 1) - diff;
    }

    // Apply momentum: if we have a strong consistent trajectory, bias towards it
    if (
      effectiveMomentum > 1.0 && suggestedDirection !== undefined &&
      suggestedDirection !== 0
    ) {
      // Increase adjustment magnitude in the suggested direction
      const momentumBoost = (effectiveMomentum - 1.0) * Math.abs(diff);
      if (Math.sign(delta) === suggestedDirection) {
        // Already moving in suggested direction, amplify
        delta *= effectiveMomentum;
      } else if (rng.random() < 0.5) {
        // Moving against suggested direction, sometimes flip
        delta = Math.abs(delta) * suggestedDirection +
          momentumBoost * suggestedDirection;
      }
    } else if (effectiveMomentum < 1.0) {
      // Low consistency, be more conservative
      delta *= effectiveMomentum;
    }

    const adjustedValue = currentBest + delta;
    const currentQuantum = Math.round(currentBest / stepSize);
    let quantum = Math.round(adjustedValue / stepSize);

    /* Ensure the quantum value is at least one step different in the correct direction */
    if (currentQuantum === quantum) {
      quantum += Math.sign(delta);
    }

    const quantizedValue = quantum * stepSize;

    return { value: quantizedValue, changed: true };
  }
  return { value: currentBest, changed: false };
}

/**
 * Copy synapses the target lacks from `from` into `to` as zero-weight
 * alignment probes, so the two genomes line up for the quantum diff.
 *
 * Returns the probes added to `to` in wire terms (Issue #4268), so the
 * fine-tune acceptance can hand them to core's exact-zero finalisation: an
 * edge the optimiser leaves at zero is temporary alignment scaffolding, not a
 * connection the candidate should carry. The probes stay visible to the
 * optimiser exactly as before — only the accepted candidate is finalised.
 */
function addMissingSynapses(
  from: CreatureExport,
  to: CreatureExport,
  options: { forwardOnly: boolean },
): CoreCompactProbeSynapse[] {
  const forwardOnly = options.forwardOnly === true;
  const probes: CoreCompactProbeSynapse[] = [];

  // In forward-only mode, a synapse is valid only when its source neuron appears
  // earlier than its destination neuron in the *target* creature's ordering.
  //
  // Important (Australian English): neuron UUIDs do not encode ordering; two valid
  // forward-only creatures can share the same neurons but have different index
  // orders. Copying a synapse by UUID across those orderings can create a
  // recurrent/backward connection in the target, corrupting the creature.
  const toIndexById = new Map<number, number>();
  for (let i = 0; i < to.input; i++) {
    toIndexById.set(i, i);
  }
  for (let i = 0; i < to.neurons.length; i++) {
    toIndexById.set(to.neurons[i].id!, to.input + i);
  }

  const toNeuronsMap = new Map<
    number,
    { type: string; squash?: string } | null
  >();
  to.neurons.forEach((n) => {
    toNeuronsMap.set(n.id!, n);
  });

  const fromNeuronsMap = new Map<number, NeuronExport>();
  from.neurons.forEach((n) => {
    fromNeuronsMap.set(n.id!, n);
  });

  for (let indx = 0; indx < to.input; indx++) {
    toNeuronsMap.set(indx, null);
  }

  const synapsesSet = new Set<string>();

  to.synapses.forEach((s) => {
    synapsesSet.add(synapseTripleKey(s.fromId!, s.toId!, s.type));
  });

  from.synapses.forEach((s) => {
    if (toNeuronsMap.has(s.fromId!) && toNeuronsMap.has(s.toId!)) {
      if (forwardOnly) {
        const fromIndex = toIndexById.get(s.fromId!);
        const toIndex = toIndexById.get(s.toId!);
        // If we cannot resolve indices, do not attempt to add the synapse.
        if (fromIndex === undefined || toIndex === undefined) return;
        // Reject self-loops and backward/recurrent connections in forward-only mode.
        if (fromIndex >= toIndex) return;
      }
      if (!synapsesSet.has(synapseTripleKey(s.fromId!, s.toId!, s.type))) {
        const toSynapse: SynapseExport = JSON.parse(JSON.stringify(s));
        toSynapse.weight = 0;
        to.synapses.push(toSynapse);
        probes.push({
          fromUUID: toSynapse.fromUUID!,
          toUUID: toSynapse.toUUID!,
          type: toSynapse.type,
        });
        const neuron = toNeuronsMap.get(s.toId!);
        if (neuron) {
          if (neuron.type === "constant") {
            const fromNeuron = fromNeuronsMap.get(s.toId!);
            if (fromNeuron) {
              neuron.squash = fromNeuron.squash;
            }
            neuron.type = "hidden";
          }
        }
      }
    }
  });

  return probes;
}

/** What core makes of a memetic record's past, by runtime neuron id. */
interface MemeticHistory {
  biases: Map<number, CoreMomentum>;
  /** By `synapseTripleKey` with no role: a record does not say which it means. */
  weights: Map<string, CoreMomentum>;
  ancestry: MemeticInterface["ancestry"];
}

function memeticHistory(
  creature: Creature,
  memetic: MemeticInterface,
): MemeticHistory {
  const names = memeticNeuronNames(creature);
  const ids = new Map(Array.from(names, ([id, name]) => [name, id]));
  const { biases, weights, ancestry } = coreMemeticHistory(
    convertMemeticExportToWireJson(creature, memetic, names),
  );
  return {
    biases: new Map(
      Object.entries(biases).map(([uuid, way]) => [ids.get(uuid)!, way]),
    ),
    weights: new Map(
      weights.map((
        way,
      ) => [
        synapseTripleKey(ids.get(way.fromUUID)!, ids.get(way.toUUID)!),
        way,
      ]),
    ),
    ancestry: ancestry.map((past) =>
      convertMemeticToIntIds(past, ids).memetic as MemeticInterface
    ),
  };
}

function tuneRandomize(
  fittest: Creature,
  previousFittest: Creature,
  forwardOnly?: boolean,
  backtrack?: boolean,
  quantumStepConfig?: RequiredQuantumStepConfig,
) {
  const effectiveForwardOnly = forwardOnly ?? false;
  const effectiveBacktrack = backtrack ?? false;
  const previousJSON = new CreatureExportBuilder(previousFittest).build(true);
  const fittestJSON = new CreatureExportBuilder(fittest).build(true);

  let memetic: MemeticInterface;
  let history: MemeticHistory | undefined;

  if (fittestJSON.memetic) {
    history = memeticHistory(fittest, fittestJSON.memetic);
    // Create a deep copy of the existing memetic data
    memetic = JSON.parse(JSON.stringify(fittestJSON.memetic));
  } else {
    memetic = {
      generation: 0,
      score: previousFittest.score ?? -1,
      biases: {},
      weights: {},
    };
  }

  // Build adaptive quantum params from creature scores and config
  const adaptiveParams: AdaptiveQuantumParams | undefined = quantumStepConfig &&
      Number.isFinite(fittest.score) &&
      Number.isFinite(previousFittest.score)
    ? {
      quantumStepConfig,
      previousScore: previousFittest.score!,
      currentScore: fittest.score!,
    }
    : undefined;

  addMissingSynapses(fittestJSON, previousJSON, {
    forwardOnly: effectiveForwardOnly,
  });
  // Only the probes added to the tuned copy travel with an accepted candidate;
  // those added to `previousJSON` align the diff and go no further.
  const probes = addMissingSynapses(previousJSON, fittestJSON, {
    forwardOnly: effectiveForwardOnly,
  });

  const idNodeMap = new Map<number, NeuronExport>();

  previousJSON.neurons.forEach((n) => {
    idNodeMap.set(n.id!, n);
  });

  // Build a lookup for previous synapses by (fromId, toId, type)
  const previousSynapseMap = new Map<string, SynapseExport>();
  for (const ps of previousJSON.synapses) {
    previousSynapseMap.set(
      synapseTripleKey(ps.fromId!, ps.toId!, ps.type),
      ps,
    );
  }

  // Phase 1: Compute candidate bias adjustments per neuron
  const candidateBiases = new Map<
    number,
    { original: number; candidate: number; previousBias: number }
  >();

  for (let i = fittestJSON.neurons.length; i--;) {
    const fittestNeuron = fittestJSON.neurons[i];
    const previousNeuron = idNodeMap.get(fittestNeuron.id!);

    if (previousNeuron && fittestNeuron.squash === previousNeuron.squash) {
      const momentum = history?.biases.get(fittestNeuron.id!);
      const result = quantumAdjust(
        fittestNeuron.bias,
        previousNeuron.bias,
        effectiveForwardOnly,
        effectiveBacktrack,
        momentum?.factor,
        momentum?.suggestedDirection,
        adaptiveParams,
      );
      candidateBiases.set(fittestNeuron.id!, {
        original: fittestNeuron.bias,
        candidate: result.changed ? result.value : fittestNeuron.bias,
        previousBias: previousNeuron.bias,
      });
    }
  }

  // Phase 2: Compute candidate weight adjustments, grouped by target neuron
  const candidateWeights = new Map<
    number,
    {
      synapseIndex: number;
      fromId: number;
      toId: number;
      original: number;
      candidate: number;
      previousWeight: number;
    }[]
  >();

  for (let i = fittestJSON.synapses.length; i--;) {
    const fittestSynapse = fittestJSON.synapses[i];
    const key = synapseTripleKey(
      fittestSynapse.fromId!,
      fittestSynapse.toId!,
      fittestSynapse.type,
    );
    const previousSynapse = previousSynapseMap.get(key);

    if (previousSynapse) {
      const momentum = history?.weights.get(
        synapseTripleKey(fittestSynapse.fromId!, fittestSynapse.toId!),
      );
      const result = quantumAdjust(
        fittestSynapse.weight,
        previousSynapse.weight,
        effectiveForwardOnly,
        effectiveBacktrack,
        momentum?.factor,
        momentum?.suggestedDirection,
        adaptiveParams,
      );

      const entry = {
        synapseIndex: i,
        fromId: fittestSynapse.fromId!,
        toId: fittestSynapse.toId!,
        original: fittestSynapse.weight,
        candidate: result.changed ? result.value : fittestSynapse.weight,
        previousWeight: previousSynapse.weight,
      };

      const existing = candidateWeights.get(fittestSynapse.toId!);
      if (existing) {
        existing.push(entry);
      } else {
        candidateWeights.set(fittestSynapse.toId!, [entry]);
      }
    }
  }

  // Phase 3: Coordinate bias and weight adjustments per neuron
  let changeBiasCount = 0;
  let changeWeightCount = 0;

  for (const [neuronId, biasInfo] of candidateBiases) {
    const weightEntries = candidateWeights.get(neuronId) ?? [];

    const synapsePlans: SynapseAdjustmentPlan[] = weightEntries.map((w) => ({
      fromId: w.fromId,
      toId: w.toId,
      originalWeight: w.original,
      candidateWeight: w.candidate,
    }));

    const plan: NeuronAdjustmentPlan = {
      neuronId,
      originalBias: biasInfo.original,
      candidateBias: biasInfo.candidate,
      synapses: synapsePlans,
    };

    const coordinated = coordinateBiasWeightAdjustments(plan);

    if (!coordinated.changed) continue;

    // Apply coordinated bias
    if (coordinated.adjustedBias !== biasInfo.original) {
      const neuron = fittestJSON.neurons.find((n) => n.id === neuronId);
      if (neuron) {
        neuron.bias = coordinated.adjustedBias;
        changeBiasCount++;
        if (!memetic.biases[neuronId]) {
          memetic.biases[neuronId] = biasInfo.previousBias;
        }
      }
    }

    // Apply coordinated weights
    for (let wi = 0; wi < coordinated.adjustedWeights.length; wi++) {
      const coordWeight = coordinated.adjustedWeights[wi];
      const weightEntry = weightEntries[wi];

      if (coordWeight.weight !== weightEntry.original) {
        const fittestSynapse = fittestJSON.synapses[weightEntry.synapseIndex];
        fittestSynapse.weight = coordWeight.weight;
        assert(
          Number.isFinite(fittestSynapse.weight),
          "weight must be a number",
        );
        changeWeightCount++;
        if (!memetic.weights[weightEntry.fromId]) {
          memetic.weights[weightEntry.fromId] = [];
        }
        const existingWeight = memetic.weights[weightEntry.fromId].find(
          (w) => w.toId === weightEntry.toId,
        );
        if (!existingWeight) {
          memetic.weights[weightEntry.fromId].push({
            toId: weightEntry.toId,
            weight: weightEntry.previousWeight,
          });
        }
      }
    }
  }

  // Handle weights for neurons that had no bias candidate (e.g., input neurons as targets)
  for (const [neuronId, weightEntries] of candidateWeights) {
    if (candidateBiases.has(neuronId)) continue; // Already coordinated above

    for (const weightEntry of weightEntries) {
      if (weightEntry.candidate !== weightEntry.original) {
        const fittestSynapse = fittestJSON.synapses[weightEntry.synapseIndex];
        fittestSynapse.weight = weightEntry.candidate;
        assert(
          Number.isFinite(fittestSynapse.weight),
          "weight must be a number",
        );
        changeWeightCount++;
        if (!memetic.weights[weightEntry.fromId]) {
          memetic.weights[weightEntry.fromId] = [];
        }
        const existingWeight = memetic.weights[weightEntry.fromId].find(
          (w) => w.toId === weightEntry.toId,
        );
        if (!existingWeight) {
          memetic.weights[weightEntry.fromId].push({
            toId: weightEntry.toId,
            weight: weightEntry.previousWeight,
          });
        }
      }
    }
  }

  if (changeBiasCount === 0 && changeWeightCount === 0) {
    return {
      changeBiasCount: changeBiasCount,
      changeWeightCount: changeWeightCount,
      tuned: null,
      probes,
    };
  }

  // The next generation's ancestry starts with the record it continues.
  if (history && memetic.generation > 0) memetic.ancestry = history.ancestry;

  memetic.generation++;

  const tuned = Creature.fromJSON(fittestJSON);
  tuned.memetic = memetic;
  addTag(tuned, "approach", "fine" as Approach);
  removeTag(tuned, "approach-logged");
  let adjustedDesc = "";
  if (changeWeightCount > 0) {
    adjustedDesc += changeWeightCount + " weight" +
      (changeWeightCount > 1 ? "s" : "");
  }
  if (changeBiasCount > 0) {
    if (adjustedDesc.length > 0) {
      adjustedDesc += ", ";
    }
    adjustedDesc += changeBiasCount + " bias" +
      (changeBiasCount > 1 ? "es" : "");
  }

  addTag(
    tuned,
    "adjusted",
    adjustedDesc,
  );

  return {
    changeBiasCount: changeBiasCount,
    changeWeightCount: changeWeightCount,
    tuned: tuned,
    probes,
  };
}

/**
 * A sub-step of one fine-tune pairing, named for the watchdog (Issue #4316).
 * `fineTuneSteps` yields the name of a sub-step immediately before it runs it.
 */
export type FineTuneSubStep =
  | "fine-tune-compact"
  | "fine-tune-tune"
  | "fine-tune-fix"
  | "fine-tune-exact-zero"
  | "fine-tune-prune"
  | "fine-tune-uuid";

/**
 * A compaction of one `fittest`, shared by every pairing of that creature
 * ({@link createCompactOnce}).
 */
export interface CompactOnce {
  /**
   * Sends the compaction to a worker, at most once, and returns the promise of
   * its answer. Undefined when there is nothing to wait for: the result is
   * already in hand, or no off-thread route can take it.
   */
  start(): Promise<void> | undefined;
  /**
   * The candidates, as clones of the caller's own. Compacts inline unless
   * {@link CompactOnce.start}'s answer has arrived.
   */
  take(): CompactVariants;
}

/**
 * A compaction of one `fittest`, run at most once and shared by every pairing
 * of that creature (Issue #4316). `compactVariants()` without an MCMC
 * temperature takes no random draws, so its result is the same for each
 * pairing and repeating it only holds the main thread again. With `offThread`,
 * {@link CompactOnce.start} sends the core call to a worker; without it, or
 * when no worker can take it, the compaction runs at the first
 * {@link CompactOnce.take}. Every `take` returns its own clones, because
 * accepting a candidate repairs and prunes it in place. An empty result
 * (nothing to compact) is remembered too. Valid only while `fittest` is not
 * mutated.
 */
export function createCompactOnce(
  fittest: Creature,
  feedbackLoop: boolean,
  offThread?: CompactOffThread,
): CompactOnce {
  let pristine: CompactVariants | undefined;
  let pending: Promise<void> | undefined;
  let answered: (() => CompactVariants) | undefined;
  return {
    start() {
      if (pristine || answered) return undefined;
      pending ??= offThread?.(fittest, feedbackLoop)?.then((load) => {
        answered = load;
      });
      return pending;
    },
    take() {
      pristine ??= answered
        ? answered()
        : fittest.compactVariants(feedbackLoop);
      const safe = pristine.safe?.shallowClone();
      const aggressive = pristine.aggressive === pristine.safe
        ? safe
        : pristine.aggressive?.shallowClone();
      return { safe, aggressive };
    },
  };
}

/**
 * The fine-tune steps for one pairing, as a generator (Issue #4231, Issue
 * #4316). Each accepted candidate is pushed into `fineTuned`, the caller's
 * array. The generator yields the label of each sub-step immediately before it
 * runs that sub-step: compaction, each tune, `fix()`, exact-zero finalisation,
 * memetic prune and the UUID hash. A caller can report the label and re-check
 * admission before the sub-step starts. Each sub-step on its own is
 * synchronous; a caller may run the compaction's core call elsewhere first
 * (`compactOnce.start()`). Early exits (no previous fittest, non-finite or
 * equal scores) return without yielding.
 */
export function* fineTuneSteps(
  fineTuned: Creature[],
  fittest: Creature,
  previousFittest: Creature | null,
  feedbackLoop: boolean,
  popSize?: number,
  backtrack?: boolean,
  quantumStepConfig?: RequiredQuantumStepConfig,
  compactOnce: CompactOnce = createCompactOnce(fittest, feedbackLoop),
): Generator<FineTuneSubStep, void, void> {
  const effectivePopSize = popSize ?? 10;
  const effectiveBacktrack = backtrack ?? false;
  if (previousFittest === null) {
    return;
  }
  if (!Number.isFinite(fittest.score)) {
    return;
  }

  if (
    fittest.score === previousFittest.score ||
    !Number.isFinite(previousFittest.score)
  ) {
    return;
  }

  const fittestUUID = CreatureUtil.makeUUID(fittest);
  const UUIDs = new Set<string>();
  UUIDs.add(fittestUUID);

  const forwardOnly = feedbackLoop !== true;

  function* acceptCandidate(
    candidate: Creature | null | undefined,
    probes: CoreCompactProbeSynapse[],
  ): Generator<FineTuneSubStep, void, void> {
    if (!candidate) return;
    yield "fine-tune-fix";
    const memetic = candidate.memetic
      ? JSON.parse(JSON.stringify(candidate.memetic))
      : undefined;
    if (forwardOnly) {
      candidate.fix({ forwardOnly: true });
    } else {
      candidate.fix();
    }

    if (!candidate.memetic && memetic) {
      candidate.memetic = memetic;
    }
    // Issue #4268: `fix()` finalises without knowing which edges are temporary
    // alignment probes, so a zero-weight probe that its last-inbound guard
    // keeps would survive into the accepted candidate. Hand those probes
    // (wire triples captured by `addMissingSynapses`) to core's exact-zero
    // mode: it removes the ones still at zero and keeps the memetic record,
    // pruning only rows for edges it removes. Probe semantics are unchanged —
    // the optimiser saw the same edges at the same weights.
    if (probes.length > 0) {
      yield "fine-tune-exact-zero";
      finaliseCandidate(candidate, probes);
    }
    yield "fine-tune-prune";
    pruneOrphanMemeticReferences(candidate);

    yield "fine-tune-uuid";
    const candidateUUID = CreatureUtil.makeUUID(candidate);
    if (!UUIDs.has(candidateUUID)) {
      UUIDs.add(candidateUUID);
      fineTuned.push(candidate);
    }
  }

  // Issue #3037: offer both compaction candidates (safe + aggressive) to
  // selection. acceptCandidate dedupes by UUID, so the no-op aggressive
  // placeholder collapses into the safe candidate rather than being scored.
  yield "fine-tune-compact";
  const compactCandidates = compactOnce.take();
  // A compaction fabricates no alignment probes, so none are marked.
  yield* acceptCandidate(compactCandidates.safe, []);
  yield* acceptCandidate(compactCandidates.aggressive, []);
  yield "fine-tune-tune";
  const resultSame = tuneRandomize(
    fittest,
    previousFittest,
    forwardOnly,
    effectiveBacktrack,
    quantumStepConfig,
  );
  yield* acceptCandidate(resultSame.tuned, resultSame.probes);

  for (
    let attempt = 0;
    attempt < effectivePopSize * 2 && fineTuned.length < effectivePopSize;
    attempt++
  ) {
    yield "fine-tune-tune";
    const resultRandomize = tuneRandomize(
      fittest,
      previousFittest,
      forwardOnly,
      effectiveBacktrack,
      quantumStepConfig,
    );
    yield* acceptCandidate(resultRandomize.tuned, resultRandomize.probes);
  }
}

/**
 * Fine-tunes one pairing, yielding to the event loop and re-checking admission
 * before each sub-step, and stopping admission when `work` is abandoned. Each
 * sub-step's label is reported through `work` as the sub-step starts, so the
 * watchdog names it (Issues #4231, #4316). While the thread is yielded, or
 * fine-tune waits for a worker's compaction, the operation is reported as
 * `fine-tune-yield`. Waiting for a worker holds nothing, so a stall line naming
 * it means that something else held the thread, or the copying of a compaction
 * request or answer to or from the worker. Pass `compactOnce`
 * ({@link createCompactOnce}) to share one compaction of `fittest` between
 * pairings, and to run it in a
 * worker: it is waited for after `fine-tune-compact` is reported and before
 * that sub-step runs, until `work` is abandoned. Returns the candidates accepted
 * so far, so a stopped pairing returns a partial result.
 */
export async function fineTuneImprovementCooperatively(
  work: EvolutionWork | undefined,
  fittest: Creature,
  previousFittest: Creature | null,
  feedbackLoop: boolean,
  popSize?: number,
  backtrack?: boolean,
  quantumStepConfig?: RequiredQuantumStepConfig,
  compactOnce: CompactOnce = createCompactOnce(fittest, feedbackLoop),
): Promise<Creature[]> {
  const fineTuned: Creature[] = [];
  await runStepsCooperatively(
    fineTuneSteps(
      fineTuned,
      fittest,
      previousFittest,
      feedbackLoop,
      popSize,
      backtrack,
      quantumStepConfig,
      compactOnce,
    ),
    work,
    (label) => work?.report(label, fittest),
    () => work?.report("fine-tune-yield", fittest),
    (label) => {
      if (label !== "fine-tune-compact") return undefined;
      const answer = compactOnce.start();
      if (!answer) return undefined;
      work?.report("fine-tune-yield", fittest);
      return waitUnlessAbandoned(work, answer);
    },
  );
  return fineTuned;
}
