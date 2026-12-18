/**
 * Squash function analysis for DiscoverStructure.
 *
 * Issue #1472: Extract DiscoverStructure.ts into focused modules.
 *
 * Analyses activation functions to find better alternatives for each neuron,
 * and identifies neurons with extremely high errors that should be removed.
 */
import { assert } from "@std/assert";
import type { Creature } from "@creature";
import { TopologyError } from "@errors/TopologyError.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
import { Activations } from "@methods/activations/Activations.ts";
import { hasScalarSquash } from "@methods/activations/TypeGuards.ts";
import {
  derivative as wasmDerivativeByName,
  squash as wasmSquashByName,
} from "@wasm/ActivationMethods.ts";
import { IF } from "@methods/activations/aggregate/IF.ts";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import type {
  CandidateHarmfulNeuron,
  CandidateSquash,
  DiscoverRecord,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { buildRuntimeIdToWireMap } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";
import { runTracedNeuronAnalysis } from "@architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts";

/**
 * Injected propagation-aware remove-neuron gain estimator (Issue #1520).
 *
 * Estimation authority for the remove-neuron gain has moved to the
 * NEAT-AI-Discovery (Rust) `estimate_remove_neuron_gain` estimator
 * (NEAT-AI-Discovery #1518, cross-repo per NEAT-AI-Discovery #2942). The Deno
 * squash analyser no longer synthesises the gain locally — it consumes this
 * injected estimate instead. Implementations return the honest,
 * propagation-aware gain for removing `neuronUuid` (typically `<= 0`), or
 * `undefined` when no estimate is available.
 */
export type RemoveNeuronGainEstimator = (
  neuronUuid: string,
) => number | undefined;

/**
 * Resolve the remove-neuron gain for an over-threshold ("harmful") neuron.
 *
 * Issue #1520: the previous `0.1 + (log10(err) − 10)/10 × 0.4` placeholder
 * (clamped to `[0.1, 0.5]`) is gone. When a Discovery estimate is injected we
 * surface it verbatim; otherwise we emit a non-fabricated neutral `0`. A zero
 * gain keeps the neuron removal-eligible (removal is gated on error magnitude,
 * not gain) while the `DiscoverSquashAnalysis` benchmark surfaces the zero as
 * the cross-repo sequencing signal that the Discovery estimate is not yet wired
 * (NEAT-AI-Discovery #1516).
 */
function resolveRemoveNeuronGain(
  neuronUuid: string,
  estimateRemoveNeuronGain?: RemoveNeuronGainEstimator,
): number {
  const estimate = estimateRemoveNeuronGain?.(neuronUuid);
  return typeof estimate === "number" && Number.isFinite(estimate)
    ? estimate
    : 0;
}

/**
 * Calculates MSE between ideal and actual activations.
 *
 * Issue #3092: The previous implementation routed every sample through a
 * single-element `Float32Array` and a per-sample `mse.calculate` call (each
 * dividing by `len = 1`). That churn is fused away here into one
 * allocation-free loop. `Math.fround` is retained on both operands so the
 * result is bit-for-bit identical to the old `Float32Array`-rounded path,
 * keeping best-squash decisions unchanged.
 */
export function calculateSquashError(
  idealActivations: number[],
  actualActivations: number[],
): number {
  let totalError = 0;
  for (let i = 0; i < idealActivations.length; i++) {
    const actualActivation = actualActivations[i];
    if (actualActivation === undefined) {
      throw new TopologyError("Activation is undefined", "INVALID_STATE");
    }
    const d = Math.fround(idealActivations[i]) - Math.fround(actualActivation);
    totalError += d * d;
  }

  return totalError / idealActivations.length;
}

/** Records processed between deadline checks inside a synchronous compute (Issue #4280). */
const DEADLINE_CHECK_INTERVAL_RECORDS = 1_024;

/**
 * Fused squash-error evaluation for a single candidate activation function.
 *
 * Issue #3092: The discovery candidate loop previously allocated a fresh
 * `tempActivations` array per candidate (≈39 per focus neuron) and then called
 * {@link calculateSquashError} over it. This fused form squashes each raw value
 * inline and accumulates the squared error in a single allocation-free pass,
 * removing both the throwaway array and the second iteration. `Math.fround`
 * matches the `Float32Array` rounding of {@link calculateSquashError} so the
 * two agree to the bit and selected candidates are unchanged.
 *
 * @param squashFunction - The candidate activation function to evaluate.
 * @param rawValues - Pre-squash neuron input values.
 * @param idealActivations - Target activations to compare against.
 * @param isPastDeadline - Issue #4280: checked every 1,024 records; once past,
 *   returns `undefined` and the partial sum is discarded.
 * @returns Mean squared error between the squashed raw values and the ideals,
 *   or `undefined` if the deadline passed during the pass.
 */
export function calculateSquashErrorFromRaw(
  squashFunction: ActivationInterface,
  rawValues: number[],
  idealActivations: number[],
): number;
export function calculateSquashErrorFromRaw(
  squashFunction: ActivationInterface,
  rawValues: number[],
  idealActivations: number[],
  isPastDeadline: () => boolean,
): number | undefined;
export function calculateSquashErrorFromRaw(
  squashFunction: ActivationInterface,
  rawValues: number[],
  idealActivations: number[],
  isPastDeadline: () => boolean = () => false,
): number | undefined {
  let totalError = 0;
  for (let i = 0; i < rawValues.length; i++) {
    if (i % DEADLINE_CHECK_INTERVAL_RECORDS === 0 && isPastDeadline()) {
      return undefined;
    }
    const d =
      Math.fround(wasmSquashByName(squashFunction.getName(), rawValues[i])) -
      Math.fround(idealActivations[i]);
    totalError += d * d;
  }

  return totalError / rawValues.length;
}

/**
 * Sentinel distinguishing "aggregate neuron excluded from swap scoring" from
 * "genuine scalar squash resolved" — {@link resolveScoringSquash} returns it
 * for `IF`, which callers treat as "skip this neuron without throwing".
 */
const EXCLUDED_FROM_SWAP = Symbol("excluded-from-swap");

/**
 * Resolve the scalar squash method to score a focus neuron against.
 *
 * Issue #3419: aggregate-squash neurons (`MAXIMUM`, `MINIMUM`, `IF`) implement
 * `activate(neuron)` but expose no scalar `squash(x)`. #3389 began recording
 * their value/error, so they now reach the squash analysis for the first time;
 * the old unchecked `Activations.find(...) as ActivationInterface` cast then
 * threw `squash is not a function`, aborting the whole discovery run. Resolve a
 * scalar stand-in instead of throwing:
 *
 * - a genuine scalar squash resolves to itself;
 * - `MAXIMUM`/`MINIMUM` pass their aggregated value straight through, so they
 *   resolve to the `IDENTITY` pass-through — simple-squash replacements are then
 *   scored against the recorded ideal values like any other candidate;
 * - `IF` routes typed condition/positive/negative connections whose meaning a
 *   scalar squash would change, so it resolves to {@link EXCLUDED_FROM_SWAP} and
 *   is skipped (never thrown on).
 */
function resolveScoringSquash(
  squashName: string,
): ActivationInterface | typeof EXCLUDED_FROM_SWAP {
  const activation = Activations.find(squashName);
  if (hasScalarSquash(activation)) return activation;
  if (squashName === IF.NAME) return EXCLUDED_FROM_SWAP;
  return Activations.find(IDENTITY.NAME) as ActivationInterface;
}

/**
 * Core squash analysis: tries all activation functions, picks best.
 *
 * @param creature - The creature containing the neuron
 * @param neuronId - id of the neuron to analyse
 * @param records - Discovery records for the neuron
 * @param calculateNeuronImpactFn - Function to calculate neuron impact
 * @param loggingEnabled - Whether verbose logging is enabled
 * @param logFn - Logging function
 * @param isPastDeadline - Issue #4280: checked every 1,024 records while
 *   records are prepared and within each candidate squash function's scoring
 *   pass. Once past, the analysis returns `undefined` and discards its partial
 *   result.
 * @returns Best candidate squash, or undefined if current squash is already
 *   optimal or the deadline passed
 */
export function findCandidateSquash(
  creature: Creature,
  neuronId: number,
  records: DiscoverRecord[],
  calculateNeuronImpactFn: (
    neuronId: number,
    derivativeMap?: Map<number, number>,
  ) => number,
  loggingEnabled: boolean,
  logFn: (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    details?: unknown,
  ) => void,
  /**
   * Issue #2483: Optional sink for neurons whose error magnitude exceeds
   * `MAX_REASONABLE_SQUASH_ERROR`. When supplied, the squash analyser will
   * push a `CandidateHarmfulNeuron` for the offending neuron so the
   * surrounding pipeline actually removes it instead of merely logging
   * "this neuron should be removed".
   */
  harmfulSink?: CandidateHarmfulNeuron[],
  /**
   * Issue #1520: injected Discovery estimator supplying the honest,
   * propagation-aware remove-neuron gain for an over-threshold neuron. When
   * omitted, the emitted gain is a non-fabricated neutral `0` rather than the
   * old synthetic placeholder formula.
   */
  estimateRemoveNeuronGain?: RemoveNeuronGainEstimator,
  isPastDeadline: () => boolean = () => false,
): CandidateSquash | undefined {
  const idToWire = buildRuntimeIdToWireMap(creature);
  const rawValues: number[] = [];
  const currentActivations: number[] = [];
  const idealActivations: number[] = [];
  const neuronErrors: number[] = [];

  const neuron = creature.neurons.find((neuron) => neuron.id === neuronId)!;
  const neuronUuid = idToWire.get(neuronId);
  assert(neuronUuid, `Missing wire uuid for neuron ${neuronId}`);
  const currentSquash = neuron.squash;
  assert(currentSquash, "Squash function not found");
  // Issue #3419: aggregate-squash neurons expose no scalar squash(x). Resolve a
  // stand-in (IDENTITY for MAXIMUM/MINIMUM) or skip IF entirely, rather than
  // calling `.squash` on an aggregate and aborting discovery.
  const currentSquashMethod = resolveScoringSquash(currentSquash);
  if (currentSquashMethod === EXCLUDED_FROM_SWAP) {
    return undefined;
  }

  const clearArrays = () => {
    rawValues.length = 0;
    currentActivations.length = 0;
    idealActivations.length = 0;
    neuronErrors.length = 0;
  };

  for (let r = 0; r < records.length; r++) {
    if (r % DEADLINE_CHECK_INTERVAL_RECORDS === 0 && isPastDeadline()) {
      clearArrays();
      return undefined;
    }
    const record = records[r];
    const value = record.value;
    if (value === undefined) {
      throw new TopologyError("Value is undefined", "INVALID_STATE");
    }
    rawValues.push(value);
    const activation = record.activation;
    if (activation === undefined) {
      throw new TopologyError("Activation is undefined", "INVALID_STATE");
    }
    currentActivations.push(activation);
    const errors = record.errors;
    const finiteErrors = errors.filter(Number.isFinite);
    const avgError = finiteErrors.length
      ? finiteErrors.reduce((a, b) => a + b, 0) / finiteErrors.length
      : 0;
    neuronErrors.push(avgError);

    const idealValue = value + avgError;
    const idealActivation = wasmSquashByName(
      currentSquashMethod.getName(),
      idealValue,
    );
    idealActivations.push(idealActivation);
  }

  // Calculate baseline activation error (for comparison)
  const baselineActivationError = calculateSquashError(
    idealActivations,
    currentActivations,
  );

  const baselineError = baselineActivationError;

  // SANITY CHECK: Filter out neurons with astronomically high errors
  const MAX_REASONABLE_SQUASH_ERROR = 1e10;
  if (baselineError > MAX_REASONABLE_SQUASH_ERROR) {
    if (loggingEnabled) {
      logFn(
        "warn",
        `Skipping squash analysis for neuron ${neuronId}: error magnitude (${
          baselineError.toExponential(2)
        }) exceeds reasonable threshold (${
          MAX_REASONABLE_SQUASH_ERROR.toExponential(2)
        }). ` +
          `This neuron should be removed rather than having its activation function changed.`,
      );
    }

    // Issue #2483: Promote the over-threshold neuron to a harmful-neuron
    // candidate so the discovery pipeline actually removes it. Without this
    // sink, the squash analysis path only logged the warning, leaving the
    // bad neuron in place to break WASM compilation downstream.
    if (harmfulSink) {
      let activationSum = 0;
      let activationCount = 0;
      for (const activation of currentActivations) {
        if (Number.isFinite(activation)) {
          activationSum += activation;
          activationCount++;
        }
      }
      const averageActivation = activationCount > 0
        ? activationSum / activationCount
        : 0;
      // Issue #1520: delegate the remove-neuron gain to the injected Discovery
      // estimator instead of synthesising it from the error magnitude. The
      // over-threshold neuron is still promoted for removal (#2483 WASM
      // hygiene) — only the fabricated gain value is gone.
      const expectedCreatureScoreGain = resolveRemoveNeuronGain(
        neuronUuid,
        estimateRemoveNeuronGain,
      );
      harmfulSink.push({
        neuronUuid,
        errorMagnitude: baselineError,
        expectedCreatureScoreGain,
        sampleCount: records.length,
        averageActivation,
      });
    }

    // Clear arrays to help GC
    rawValues.length = 0;
    currentActivations.length = 0;
    idealActivations.length = 0;
    neuronErrors.length = 0;
    return undefined;
  }

  let lowestError = baselineError;
  let bestSquash = currentSquash;
  let bestSquashFunction: ActivationInterface | undefined = undefined;

  const squashFunctions: ActivationInterface[] = Activations.list().filter(
    (activation) => hasScalarSquash(activation),
  ) as ActivationInterface[];

  // Randomise the order of the squash functions using Fisher-Yates shuffle
  const rng = getRandomNumberGenerator();
  for (let i = squashFunctions.length - 1; i > 0; i--) {
    const j = Math.floor(rng.random() * (i + 1));
    [squashFunctions[i], squashFunctions[j]] = [
      squashFunctions[j],
      squashFunctions[i],
    ];
  }

  for (const squashFunction of squashFunctions) {
    // Issue #3092: fused, allocation-free evaluation — no per-candidate
    // `tempActivations` array and no per-sample `mse.calculate` churn.
    const newError = calculateSquashErrorFromRaw(
      squashFunction,
      rawValues,
      idealActivations,
      isPastDeadline,
    );
    if (newError === undefined) {
      clearArrays();
      return undefined;
    }

    if (newError < lowestError - 0.0001) {
      lowestError = newError;
      bestSquash = squashFunction.getName();
      bestSquashFunction = squashFunction;
    }
  }

  if (bestSquash !== currentSquash) {
    // Calculate activation-based improvement
    const rawActivationImprovement = baselineError > 0
      ? (baselineError - lowestError) / baselineError
      : 0;

    // Apply a conservative scaling factor that increases with sample count
    const sampleCount = records.length;
    const conservativeScale = Math.min(
      0.5,
      Math.max(0.1, 0.1 + (sampleCount / 40000) * 0.4),
    );

    let rawImprovement: number;
    let scaledImprovement: number;

    try {
      const bestSquashMethod = bestSquashFunction ||
        (Activations.find(bestSquash) as ActivationInterface | undefined);

      if (!bestSquashMethod) {
        rawImprovement = rawActivationImprovement;
        scaledImprovement = rawActivationImprovement * conservativeScale;
      } else {
        let errorImprovementSum = 0;
        let errorImprovementCount = 0;
        let absoluteErrorSum = 0;

        for (let i = 0; i < records.length; i++) {
          if (i % DEADLINE_CHECK_INTERVAL_RECORDS === 0 && isPastDeadline()) {
            clearArrays();
            return undefined;
          }
          const value = rawValues[i];
          const currentActivation = currentActivations[i];
          const newActivation = wasmSquashByName(
            bestSquashMethod.getName(),
            value,
          );
          const idealActivation = idealActivations[i];
          const error = neuronErrors[i];

          const currentDist = Math.abs(currentActivation - idealActivation);
          const newDist = Math.abs(newActivation - idealActivation);

          if (currentDist > 1e-10 && Number.isFinite(error) && error !== 0) {
            const improvementRatio = (currentDist - newDist) / currentDist;
            const errorMagnitude = Math.abs(error);
            const estimatedImprovement = improvementRatio * errorMagnitude;
            errorImprovementSum += estimatedImprovement;
            absoluteErrorSum += errorMagnitude;
            errorImprovementCount++;
          }
        }

        const avgErrorImprovement = errorImprovementCount > 0
          ? errorImprovementSum / errorImprovementCount
          : 0;
        const meanAbsoluteError = errorImprovementCount > 0
          ? absoluteErrorSum / errorImprovementCount
          : 0;
        const errorBasedImprovement = meanAbsoluteError > 0
          ? avgErrorImprovement / meanAbsoluteError
          : 0;

        rawImprovement = Math.min(
          rawActivationImprovement,
          errorBasedImprovement,
        );
        scaledImprovement = rawImprovement * conservativeScale;
      }
    } catch (_error) {
      rawImprovement = rawActivationImprovement;
      scaledImprovement = rawActivationImprovement * conservativeScale;
    }

    // Compute average derivative from records to account for saturation.
    // Core's analytic derivative, not a finite difference: squash results are
    // f32, so a fixed step such as 1e-4 vanishes at a large magnitude (3000
    // and 3000 + 1e-4 are the same f32) and would report a linear neuron as
    // saturated.
    let derivativeSum = 0;
    let derivativeCount = 0;
    const sampleSize = Math.min(records.length, 50);
    const step = Math.max(1, Math.floor(records.length / sampleSize));

    for (let i = 0; i < records.length; i += step) {
      const val = records[i].value;
      if (Number.isFinite(val)) {
        const derivative = wasmDerivativeByName(
          currentSquashMethod.getName(),
          val as number,
        );
        if (Number.isFinite(derivative)) {
          derivativeSum += Math.abs(derivative);
          derivativeCount++;
        }
      }
      if (derivativeCount >= sampleSize) break;
    }

    const avgDerivative = derivativeCount > 0
      ? derivativeSum / derivativeCount
      : 1.0;

    // Create derivativeMap with this neuron's average derivative
    const derivativeMap = new Map<number, number>();
    derivativeMap.set(neuronId, avgDerivative);

    // Issue #4280: the impact estimate is the last synchronous step before a
    // candidate is returned. Check the deadline on both sides of it, so a
    // discovery past its deadline returns an explicit skip rather than a
    // candidate scored after the deadline, and never starts the estimate late.
    if (isPastDeadline()) {
      clearArrays();
      return undefined;
    }
    // Scale by neuron's impact on output to avoid inflated expectations
    const neuronImpact = calculateNeuronImpactFn(
      neuronId,
      derivativeMap,
    );
    if (isPastDeadline()) {
      clearArrays();
      return undefined;
    }
    const impactScale = Number.isFinite(neuronImpact)
      ? Math.min(Math.max(neuronImpact, 0), 1)
      : 1.0;

    const expectedCreatureScoreGain = scaledImprovement * impactScale;

    // Accept any positive improvement (no threshold filtering)
    if (rawImprovement > 0) {
      // Clear large arrays to help GC
      rawValues.length = 0;
      currentActivations.length = 0;
      idealActivations.length = 0;
      neuronErrors.length = 0;

      return {
        neuronUuid,
        previousSquash: currentSquash,
        squash: bestSquash,
        expectedCreatureScoreGain: expectedCreatureScoreGain,
        improvedError: lowestError,
        currentError: baselineError,
      };
    }
  }

  // Clear large arrays to help GC
  rawValues.length = 0;
  currentActivations.length = 0;
  idealActivations.length = 0;
  neuronErrors.length = 0;

  return undefined;
}

/**
 * Analyses selected neurons to identify those with extremely high errors
 * that should be removed rather than having their activation function changed.
 */
export async function analyzeSelectedNeuronsForHarmfulRemoval(
  creature: Creature,
  focusList: number[],
  loadNeuronRecordsFn: (neuronIdentifier: string) => Promise<DiscoverRecord[]>,
  tempDir: string,
  loggingEnabled: boolean,
  logFn: (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    details?: unknown,
  ) => void,
  /**
   * Issue #1520: injected Discovery estimator supplying the honest,
   * propagation-aware remove-neuron gain. When omitted, the emitted gain is a
   * non-fabricated neutral `0` rather than the old synthetic placeholder.
   */
  estimateRemoveNeuronGain?: RemoveNeuronGainEstimator,
  /**
   * Issue #4280: deadline check consulted before each neuron's record load and
   * again before its compute, and polled during the compute every 1,024
   * records. Defaults to never past deadline.
   */
  isPastDeadline: () => boolean = () => false,
): Promise<CandidateHarmfulNeuron[] | undefined> {
  if (focusList.length === 0) return undefined;
  const idToWire = buildRuntimeIdToWireMap(creature);

  const MAX_REASONABLE_SQUASH_ERROR = 1e10;

  const candidatePromises = focusList.map(async (neuronId) => {
    try {
      const neuronUuid = idToWire.get(neuronId);
      assert(neuronUuid, `Missing wire uuid for neuron ${neuronId}`);
      return await runTracedNeuronAnalysis<
        DiscoverRecord[],
        CandidateHarmfulNeuron
      >({
        kind: "harmful-neuron",
        neuronUuid,
        isPastDeadline,
        log: (level, message) => {
          if (loggingEnabled) logFn(level, message);
        },
        load: () => loadNeuronRecordsFn(`${tempDir}/${neuronUuid}`),
        compute: (records, computeIsPastDeadline) => {
          if (!records || records.length === 0) return undefined;

          const rawValues: number[] = [];
          const currentActivations: number[] = [];
          const idealActivations: number[] = [];

          const neuron = creature.neurons.find((neuron) =>
            neuron.id === neuronId
          );
          if (!neuron) return undefined;

          const currentSquash = neuron.squash;
          if (!currentSquash) return undefined;

          // Issue #3419: aggregate-squash neurons expose no scalar squash(x).
          // The same unchecked cast crashed this path per-neuron; resolve a
          // stand-in (IDENTITY for MAXIMUM/MINIMUM) or skip IF instead of
          // calling `.squash` on an aggregate.
          const currentSquashMethod = resolveScoringSquash(currentSquash);
          if (currentSquashMethod === EXCLUDED_FROM_SWAP) return undefined;

          let activationSum = 0;
          let activationCount = 0;

          for (let r = 0; r < records.length; r++) {
            if (
              r % DEADLINE_CHECK_INTERVAL_RECORDS === 0 &&
              computeIsPastDeadline()
            ) {
              return undefined;
            }
            const record = records[r];
            const value = record.value;
            if (value === undefined) continue;
            rawValues.push(value);
            const activation = record.activation;
            if (activation === undefined) continue;
            currentActivations.push(activation);

            if (Number.isFinite(activation)) {
              activationSum += activation;
              activationCount++;
            }

            const errors = record.errors;
            const finiteErrors = errors.filter(Number.isFinite);
            const avgError = finiteErrors.length
              ? finiteErrors.reduce((a, b) => a + b, 0) / finiteErrors.length
              : 0;

            const idealValue = value + avgError;
            const idealActivation = wasmSquashByName(
              currentSquashMethod.getName(),
              idealValue,
            );
            idealActivations.push(idealActivation);
          }

          if (idealActivations.length === 0) return undefined;

          const averageActivation = activationCount > 0
            ? activationSum / activationCount
            : 0;

          const baselineActivationError = calculateSquashError(
            idealActivations,
            currentActivations,
          );

          if (baselineActivationError > MAX_REASONABLE_SQUASH_ERROR) {
            const neuronUuidForCandidate = idToWire.get(neuronId);
            assert(
              neuronUuidForCandidate,
              `Missing wire uuid for neuron ${neuronId}`,
            );
            // Issue #1520: consume the injected Discovery estimate rather than
            // fabricating the gain from the error magnitude. The over-threshold
            // neuron is still returned for removal (#2483 WASM hygiene).
            const expectedCreatureScoreGain = resolveRemoveNeuronGain(
              neuronUuidForCandidate,
              estimateRemoveNeuronGain,
            );

            return {
              neuronUuid: neuronUuidForCandidate,
              errorMagnitude: baselineActivationError,
              expectedCreatureScoreGain: expectedCreatureScoreGain,
              sampleCount: records.length,
              averageActivation,
            };
          }

          return undefined;
        },
      });
    } catch (error) {
      if (loggingEnabled) {
        logFn(
          "error",
          `Error analyzing neuron ${neuronId} for harmful removal: ${error}`,
        );
      }
      return undefined;
    }
  });

  const results = await Promise.all(candidatePromises);
  const candidates = results.filter(
    (candidate) => candidate !== undefined,
  ) as CandidateHarmfulNeuron[];

  if (candidates.length === 0) return undefined;

  // Sort by error magnitude (highest first) and expected improvement
  candidates.sort((a, b) => {
    if (Math.abs(b.errorMagnitude - a.errorMagnitude) > 1e-6) {
      return b.errorMagnitude - a.errorMagnitude;
    }
    return b.expectedCreatureScoreGain - a.expectedCreatureScoreGain;
  });

  if (loggingEnabled && candidates.length > 0) {
    logFn(
      "info",
      `Found ${candidates.length} harmful neuron candidate(s) with extremely high errors`,
    );
    candidates.slice(0, 5).forEach((candidate) => {
      logFn(
        "info",
        `  - ${candidate.neuronUuid}: error=${
          candidate.errorMagnitude.toExponential(2)
        }, expected creature score gain=${
          (candidate.expectedCreatureScoreGain * 100).toFixed(1)
        }%`,
      );
    });
  }

  return candidates;
}
