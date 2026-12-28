/** NEAT-AI's settings for the mutation operators, as core reads them (Issue #4453). */
import type { RequiredBiasRegularisationConfig } from "@config/BiasRegularisationConfig.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { RequiredWeightRegularisationConfig } from "@config/WeightRegularisationConfig.ts";
import { Activations } from "@methods/activations/Activations.ts";
import type { ResolvedDeepChainSquashOptions } from "@mutate/DeepChainSquashOptions.ts";
import type { SquashEffectivenessTracker } from "@neat/SquashEffectivenessTracker.ts";
import type {
  CoreMutationOptions,
  CoreRegularisation,
} from "@wasm/WasmMutateCreature.ts";

/** JSON has no infinity, so core takes `null` for a limit that is not one. */
const limit = (value: number) => value === Infinity ? null : value;

export function coreWeightRegularisation(
  { maxAbsoluteWeight, maxWeightChange, ...rest }:
    RequiredWeightRegularisationConfig,
): CoreRegularisation {
  return {
    ...rest,
    maxAbsolute: limit(maxAbsoluteWeight),
    maxChange: limit(maxWeightChange),
  };
}

export function coreBiasRegularisation(
  { maxAbsoluteBias, maxBiasChange, ...rest }: RequiredBiasRegularisationConfig,
): CoreRegularisation {
  return {
    ...rest,
    maxAbsolute: limit(maxAbsoluteBias),
    maxChange: limit(maxBiasChange),
  };
}

export function coreSquashOptions(
  tracker: SquashEffectivenessTracker | undefined,
  { deepChainSquashBias, deepChainMinLength }: ResolvedDeepChainSquashOptions,
): CoreMutationOptions {
  return {
    squashWeights: Activations.squashDraws() ?? undefined,
    keepOutputSquash: Activations.getFixedOutputSquash() !== null,
    deepChainSquashBias,
    deepChainMinLength,
    squashEffect: tracker?.isEnabled() ? tracker.record() : undefined,
  };
}

/** What a run's settings say of every operator. */
export function coreMutationOptions(
  config: NeatConfig,
  tracker: SquashEffectivenessTracker,
): CoreMutationOptions {
  return {
    structuralWeightScale: config.structuralWeightScale,
    structuralNewbornGraceRounds: config.structuralNewbornGraceRounds,
    skipMinRunLength: config.skipMinRunLength,
    weightRegularisation: coreWeightRegularisation(config.weightRegularisation),
    biasRegularisation: coreBiasRegularisation(config.biasRegularisation),
    ...coreSquashOptions(tracker, config),
  };
}
