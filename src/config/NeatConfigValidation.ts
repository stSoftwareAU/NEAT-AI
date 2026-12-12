/**
 * NeatConfigValidation.ts - Cross-field validation for NEAT configuration.
 *
 * Extracted from NeatConfig.ts (Issue #1599) to keep the configuration
 * factory under 500 lines and validation logic focused.
 */

import { ConfigurationError } from "@errors/ConfigurationError.ts";
import type { NeatArguments } from "@config/NeatArguments.ts";

/**
 * Validates cross-field relationships in the NEAT configuration.
 *
 * This validation runs after all individual fields have been parsed
 * and their ranges validated. It catches combinations that are
 * individually valid but mutually inconsistent.
 */
export function validateNeatConfig(config: NeatArguments): void {
  // Issue #1614: elitism must be strictly less than populationSize
  if (config.elitism >= config.populationSize) {
    throw new ConfigurationError(
      `elitism must be less than populationSize. ` +
        `elitism: ${config.elitism}, populationSize: ${config.populationSize}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // `outputRanges` is applied only by the TypeScript scorer, and the weighted
  // cost only by `rust_scorer`, so no engine can honour both.
  if (config.outputWeights !== undefined && config.outputRanges.length > 0) {
    throw new ConfigurationError(
      "outputWeights cannot be combined with outputRanges: the out-of-range " +
        "penalty has no native equivalent and the weighted cost has no " +
        "TypeScript one, so no scorer can apply both",
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Issue #3970: a zero structural weight scale would make
  // `Synapse.randomWeight()` assert (its plank floor needs a non-zero sign),
  // so reject it at config time rather than mid-run. `parseNumber` has no
  // exclusive-minimum constraint, which is why this lives here.
  if (config.structuralWeightScale <= 0) {
    throw new ConfigurationError(
      `structuralWeightScale must be greater than zero, got: ${config.structuralWeightScale}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Cross-field validation for memory monitoring config
  if (config.memory.criticalThreshold < config.memory.warningThreshold) {
    throw new ConfigurationError(
      `Memory criticalThreshold must be >= warningThreshold. ` +
        `criticalThreshold: ${config.memory.criticalThreshold}, ` +
        `warningThreshold: ${config.memory.warningThreshold}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Cross-field validation for worker thread cap config (GRQ #4069):
  // after capping/clamping, threads × per-worker must fit the envelope.
  // Warn-and-proceed hid the planning bug that collapsed Discovery to 1 thread.
  if (config.workerThreadCap.maxMemoryMB > 0) {
    const estimatedUsage = config.threads *
      config.workerThreadCap.estimatedMemoryPerWorkerMB;
    if (estimatedUsage > config.workerThreadCap.maxMemoryMB) {
      throw new ConfigurationError(
        `threads (${config.threads}) * estimatedMemoryPerWorkerMB ` +
          `(${config.workerThreadCap.estimatedMemoryPerWorkerMB}) = ${estimatedUsage} MB ` +
          `exceeds maxMemoryMB (${config.workerThreadCap.maxMemoryMB})`,
        "CROSS_FIELD_VALIDATION",
      );
    }
  }

  // Cross-field validation for quantum step config
  if (config.quantumStep.maxStep < config.quantumStep.minStep) {
    throw new ConfigurationError(
      `Quantum step maxStep must be >= minStep. ` +
        `maxStep: ${config.quantumStep.maxStep}, minStep: ${config.quantumStep.minStep}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Cross-field validation for fine-tune population config
  if (
    config.fineTunePopulation.maxPopulationFraction <
      config.fineTunePopulation.minPopulationFraction
  ) {
    throw new ConfigurationError(
      `Fine-tune population maxPopulationFraction must be >= minPopulationFraction. ` +
        `maxPopulationFraction: ${config.fineTunePopulation.maxPopulationFraction}, ` +
        `minPopulationFraction: ${config.fineTunePopulation.minPopulationFraction}`,
      "CROSS_FIELD_VALIDATION",
    );
  }
  if (
    config.fineTunePopulation.basePopulationFraction <
      config.fineTunePopulation.minPopulationFraction
  ) {
    throw new ConfigurationError(
      `Fine-tune population basePopulationFraction must be >= minPopulationFraction. ` +
        `basePopulationFraction: ${config.fineTunePopulation.basePopulationFraction}, ` +
        `minPopulationFraction: ${config.fineTunePopulation.minPopulationFraction}`,
      "CROSS_FIELD_VALIDATION",
    );
  }
  if (
    config.fineTunePopulation.basePopulationFraction >
      config.fineTunePopulation.maxPopulationFraction
  ) {
    throw new ConfigurationError(
      `Fine-tune population basePopulationFraction must be <= maxPopulationFraction. ` +
        `basePopulationFraction: ${config.fineTunePopulation.basePopulationFraction}, ` +
        `maxPopulationFraction: ${config.fineTunePopulation.maxPopulationFraction}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Cross-field validation for disk space config (Issue #1703)
  if (
    config.discoveryDiskSpace.criticalFreeDiskMB >
      config.discoveryDiskSpace.minFreeDiskMB
  ) {
    throw new ConfigurationError(
      `Disk space criticalFreeDiskMB must be <= minFreeDiskMB. ` +
        `criticalFreeDiskMB: ${config.discoveryDiskSpace.criticalFreeDiskMB}, ` +
        `minFreeDiskMB: ${config.discoveryDiskSpace.minFreeDiskMB}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Issue #2175: Inter-species crossover threshold must not exceed genetic compatibility threshold
  if (
    config.interSpeciesCrossoverThreshold >
      config.geneticCompatibilityThreshold
  ) {
    throw new ConfigurationError(
      `interSpeciesCrossoverThreshold must be <= geneticCompatibilityThreshold. ` +
        `interSpeciesCrossoverThreshold: ${config.interSpeciesCrossoverThreshold}, ` +
        `geneticCompatibilityThreshold: ${config.geneticCompatibilityThreshold}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Issue #2199: MCMC cross-field validation — minTemperature must not exceed initialTemperature
  if (config.mcmc.minTemperature > config.mcmc.initialTemperature) {
    throw new ConfigurationError(
      `MCMC minTemperature must be <= initialTemperature. ` +
        `minTemperature: ${config.mcmc.minTemperature}, ` +
        `initialTemperature: ${config.mcmc.initialTemperature}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Issue #2243: heavyTaskWorkerCount must leave at least one worker for fast tasks
  if (
    config.threads > 2 &&
    config.heavyTaskWorkerCount >= config.threads
  ) {
    throw new ConfigurationError(
      `heavyTaskWorkerCount must be less than threads when threads > 2. ` +
        `heavyTaskWorkerCount: ${config.heavyTaskWorkerCount}, threads: ${config.threads}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Feedback loop validation
  if (config.feedbackLoop === true && config.disableRandomSamples === false) {
    throw new ConfigurationError(
      "Feedback Loop, Disable Random Samples must be set together",
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Adaptive mutation threshold ordering
  const adaptiveThresholds = config.adaptiveMutationThresholds;
  if (
    adaptiveThresholds.large <= adaptiveThresholds.medium
  ) {
    throw new ConfigurationError(
      `Adaptive mutation large threshold must be greater than medium threshold. ` +
        `Large: ${adaptiveThresholds.large}, Medium: ${adaptiveThresholds.medium}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Plateau detection rate ordering
  const plateauDetection = config.plateauDetection;
  if (
    plateauDetection.rapidImprovementRate <=
      plateauDetection.minImprovementRate
  ) {
    throw new ConfigurationError(
      `Plateau detection rapidImprovementRate must be greater than minImprovementRate. ` +
        `rapidImprovementRate: ${plateauDetection.rapidImprovementRate}, minImprovementRate: ${plateauDetection.minImprovementRate}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Issue #1620: Output range constraint validation
  for (let i = 0; i < config.outputRanges.length; i++) {
    const range = config.outputRanges[i];
    if (range.max < range.min) {
      throw new ConfigurationError(
        `Output range [${i}]: max must be >= min. ` +
          `min: ${range.min}, max: ${range.max}`,
        "CROSS_FIELD_VALIDATION",
      );
    }
    if (range.penaltyWeight < 0) {
      throw new ConfigurationError(
        `Output range [${i}]: penaltyWeight must be >= 0. ` +
          `penaltyWeight: ${range.penaltyWeight}`,
        "CROSS_FIELD_VALIDATION",
      );
    }
  }

  // Issue #2199: MCMC cross-field validation
  if (config.mcmc.minTemperature > config.mcmc.initialTemperature) {
    throw new ConfigurationError(
      `MCMC minTemperature must be <= initialTemperature. ` +
        `minTemperature: ${config.mcmc.minTemperature}, ` +
        `initialTemperature: ${config.mcmc.initialTemperature}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Issue #2454: Species stagnation extinctionWindow must exceed haltWindow
  if (
    config.speciesStagnation.extinctionWindow <=
      config.speciesStagnation.haltWindow
  ) {
    throw new ConfigurationError(
      `speciesStagnation.extinctionWindow must be greater than haltWindow. ` +
        `extinctionWindow: ${config.speciesStagnation.extinctionWindow}, ` +
        `haltWindow: ${config.speciesStagnation.haltWindow}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Issue #2933: When random-immigrant injection is enabled, the injection
  // fraction must be strictly positive — a zero fraction would never inject.
  if (
    config.randomImmigrants.enabled &&
    config.randomImmigrants.injectionFraction <= 0
  ) {
    throw new ConfigurationError(
      `randomImmigrants.injectionFraction must be greater than 0 when ` +
        `enabled. injectionFraction: ` +
        `${config.randomImmigrants.injectionFraction}`,
      "CROSS_FIELD_VALIDATION",
    );
  }

  // Discovery focus neuron UUID validation
  if (!Array.isArray(config.discoveryFocusNeuronUUIDs)) {
    throw new ConfigurationError(
      "Discovery focus neuron UUIDs must be an array when provided.",
      "INVALID_TYPE",
    );
  }
  for (const uuid of config.discoveryFocusNeuronUUIDs) {
    const isInteger = typeof uuid === "number" && Number.isInteger(uuid);
    const isNonEmptyString = typeof uuid === "string" &&
      uuid.trim().length > 0;
    if (!isInteger && !isNonEmptyString) {
      throw new ConfigurationError(
        `Discovery focus neuron IDs must be integers or non-empty UUID ` +
          `strings, found: ${String(uuid)}`,
        "INVALID_TYPE",
      );
    }
  }
}
