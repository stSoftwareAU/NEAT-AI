import type { Plain } from "../../../evolution/EvolveOptions.ts";

const undefinedValue: Plain = { $js: "undefined" };
const nan: Plain = { $js: "NaN" };

/** The answers that rest on more than one setting, or on the environment. */
export const COMBINATIONS: {
  name: string;
  options: Record<string, Plain>;
  env?: Record<string, string>;
}[] = [
  { name: "nothing", options: {} },
  { name: "an option nobody knows", options: { colour: "red" } },

  // Options that are gone are refused by name, whatever they hold.
  ...[
    "predictiveCoding",
    "evolutionControl",
    "preSelection",
    "evaluationArchive",
    "trainingGainLog",
    "randomImmigrants",
    "adaptivePopulation",
    "trainingBatchSize",
    "sparseRatio",
    "customCost",
  ].map((option) => ({
    name: `${option} is gone`,
    options: { [option]: undefinedValue },
  })),
  {
    name: "the first one that is gone is named",
    options: { customCost: "a.ts", preSelection: {}, elitism: "words" },
  },
  {
    name: "one that is gone comes before one that is wrong",
    options: { elitism: "words", sparseRatio: 1 },
  },

  // Which of two mistakes is told.
  {
    name: "the first of two wrong options is told",
    options: { elitism: "words", trainingSampleRate: 2 },
  },
  {
    name: "threads come before the population",
    options: { populationSize: 1, threads: 0 },
  },
  {
    name: "a wrong option comes before two that disagree",
    options: { elitism: 60, outputRanges: [{ min: "words", max: 1 }] },
  },

  // Defaults that follow from another option.
  { name: "MSE trains a fifth", options: { populationSize: 13 } },
  { name: "half a creature rounds up", options: { populationSize: 12.0 } },
  { name: "a small population trains one", options: { populationSize: 2 } },
  {
    name: "a population of eight rounds",
    options: { populationSize: 8, elitism: 2 },
  },
  ...[
    "MAE",
    "RMSE",
    "CROSS_ENTROPY",
    "BINARY_CROSS_ENTROPY",
    "HINGE",
    "MAPE",
    "MSLE",
    "TWELVE",
    "OTHER",
    "mse",
    "",
  ].map((costName) => ({ name: `cost ${costName}`, options: { costName } })),
  { name: "no cost", options: { costName: null } },
  {
    name: "a given trainPerGen wins",
    options: { costName: "MINE", trainPerGen: 7 },
  },
  { name: "verbose logs each generation", options: { verbose: true } },
  { name: "verbose with its own log", options: { verbose: true, log: 5 } },
  { name: "feedback draws no samples", options: { feedbackLoop: true } },
  {
    name: "feedback with random samples is refused",
    options: { feedbackLoop: true, disableRandomSamples: false },
  },
  {
    name: "no random samples without feedback",
    options: { disableRandomSamples: true },
  },
  { name: "threads set the replays", options: { threads: 12 } },
  {
    name: "threads leave the replays given",
    options: {
      threads: 12,
      discoveryReplayMaxSingles: 3,
      discoveryReplayConcurrency: 2.9,
    },
  },
  {
    name: "checked replays use every core",
    options: { discoveryReplayVerifyScores: true, threads: 4 },
  },
  {
    name: "checked replays keep the old score when told",
    options: {
      discoveryReplayVerifyScores: true,
      discoveryReplayRescoreBaseline: false,
    },
  },
  {
    name: "the old name of the record time",
    options: { discoveryTimeOutMinutes: 9 },
  },
  {
    name: "the new name of the record time wins",
    options: { discoveryRecordTimeOutMinutes: 3, discoveryTimeOutMinutes: 9 },
  },
  {
    name: "the caches sit under one folder",
    options: { discoveryCacheDir: " cache " },
  },
  {
    name: "a cache of its own",
    options: {
      discoveryCacheDir: "cache",
      discoveryFailureCacheDir: " failed ",
      discoverySuccessCacheDir: "worked",
    },
  },
  {
    name: "a cache folder of spaces",
    options: { discoveryCacheDir: "   ", discoveryFailureCacheDir: "" },
  },
  {
    name: "the WASM cache follows the population",
    options: { populationSize: 7, wasmCache: { compilationCacheSize: 3 } },
  },

  // Groups given in part, empty or not at all.
  { name: "part of a group", options: { mcmc: { coolingRate: 0.5 } } },
  {
    name: "part of a group in a group",
    options: { mcmc: { diversityAwareMCMC: { minSpecies: "9" } } },
  },
  {
    name: "groups of null",
    options: {
      mcmc: null,
      memory: null,
      racing: undefinedValue,
      discoveryCache: null,
      squashBudget: null,
    },
  },
  {
    name: "a group that is a word",
    options: { memory: "words", plateauDetection: 5 },
  },
  { name: "racing on", options: { racing: { enabled: true } } },
  {
    name: "a racing number of null",
    options: { racing: { enabled: null, confidence: null, errorRange: 3 } },
  },
  ...["absolute", "groupRelative", "rankShaped", "other", null, 3].map((
    mode,
  ) => ({
    name: `advantage mode ${mode}`,
    options: { mcmc: { mcmcAdvantageMode: mode } },
  })),

  // Options that disagree.
  { name: "all elite", options: { populationSize: 10, elitism: 10 } },
  {
    name: "critical memory below the warning",
    options: { memory: { criticalThreshold: 0.6 } },
  },
  {
    name: "steps the wrong way round",
    options: { quantumStep: { minStep: 0.1 } },
  },
  {
    name: "fine-tuning's most below its least",
    options: { fineTunePopulation: { maxPopulationFraction: 0.05 } },
  },
  {
    name: "fine-tuning's base below its least",
    options: { fineTunePopulation: { basePopulationFraction: 0.05 } },
  },
  {
    name: "fine-tuning's base above its most",
    options: { fineTunePopulation: { basePopulationFraction: 0.5 } },
  },
  {
    name: "critical disk space above the least",
    options: { discoveryDiskSpace: { criticalFreeDiskMB: 501 } },
  },
  {
    name: "crossing species more freely than within",
    options: { interSpeciesCrossoverThreshold: 0.4 },
  },
  {
    name: "the coolest above the start",
    options: { mcmc: { minTemperature: 2 } },
  },
  {
    name: "every thread for heavy work",
    options: { threads: 4, heavyTaskWorkerCount: 4 },
  },
  {
    name: "two threads for heavy work",
    options: { threads: 2, heavyTaskWorkerCount: 4 },
  },
  {
    name: "large not above medium",
    options: { adaptiveMutationThresholds: { medium: 300 } },
  },
  {
    name: "rapid not above least",
    options: { plateauDetection: { rapidImprovementRate: 0.001 } },
  },
  {
    name: "extinct as soon as halted",
    options: { speciesStagnation: { extinctionWindow: 15 } },
  },
  { name: "no structural weight", options: { structuralWeightScale: 0 } },

  // Outputs.
  { name: "weights", options: { outputWeights: [3, 1, 0.5] } },
  {
    name: "weights with RMSE",
    options: { outputWeights: [1], costName: "RMSE" },
  },
  {
    name: "weights with MAE",
    options: { outputWeights: [1], costName: "MAE" },
  },
  {
    name: "weights with a cost nobody knows",
    options: { outputWeights: [1], costName: "MINE" },
  },
  { name: "no weights in a list", options: { outputWeights: [] } },
  { name: "weights that are a word", options: { outputWeights: "3,1" } },
  { name: "weights of null", options: { outputWeights: null } },
  { name: "a weight of zero", options: { outputWeights: [1, 0] } },
  { name: "a negative weight", options: { outputWeights: [-1] } },
  { name: "a weight of no number", options: { outputWeights: [1, nan] } },
  { name: "a weight too large", options: { outputWeights: [1e39] } },
  { name: "a weight too small", options: { outputWeights: [1, 2, 1e-50] } },
  { name: "a weight in words", options: { outputWeights: [1, "2"] } },
  { name: "a weight of null", options: { outputWeights: [null] } },
  {
    name: "ranges",
    options: { outputRanges: [{ min: "-1", max: 1 }, { min: 0, max: 0 }] },
  },
  {
    name: "a range with its penalty",
    options: { outputRanges: [{ min: 0, max: 1, penaltyWeight: 2.5 }] },
  },
  { name: "a range with no ends", options: { outputRanges: [{}] } },
  {
    name: "a range the wrong way round",
    options: { outputRanges: [{ min: 0, max: 1 }, { min: 2, max: 1 }] },
  },
  {
    name: "a range with a negative penalty",
    options: { outputRanges: [{ min: 0, max: 1, penaltyWeight: -1 }] },
  },
  { name: "ranges of null", options: { outputRanges: null } },
  {
    name: "weights and ranges",
    options: { outputWeights: [1], outputRanges: [{ min: 0, max: 1 }] },
  },

  // Lists.
  { name: "a focus list", options: { focusList: [3, 1] } },
  { name: "a focus list of null", options: { focusList: null } },
  {
    name: "neurons to focus on",
    options: { discoveryFocusNeuronUUIDs: [4, "output-0", " x "] },
  },
  ...[[1.5], [""], ["  "], [null], [true], [nan], [undefinedValue], null].map((
    ids,
  ) => ({
    name: `neurons to focus on ${JSON.stringify(ids)}`,
    options: { discoveryFocusNeuronUUIDs: ids },
  })),

  // Squash budget.
  {
    name: "a squash budget",
    options: {
      squashBudget: {
        allowedSquashes: [" TANH ", "ReLU", "TANH"],
        squashWeights: { " TANH": "2", "*": 0.5 },
        fixedOutputSquash: " IDENTITY ",
      },
    },
  },
  ...([
    { allowedSquashes: "TANH" },
    { allowedSquashes: ["TANH", ""] },
    { allowedSquashes: [3] },
    { allowedSquashes: null, squashWeights: null, fixedOutputSquash: null },
    { squashWeights: [1] },
    { squashWeights: "TANH" },
    { squashWeights: { " ": 1 } },
    { squashWeights: { TANH: -1 } },
    { squashWeights: { TANH: 1, "TANH ": 1 } },
    { squashWeights: { TANH: 1, "TANH ": 2 } },
    { fixedOutputSquash: 5 },
  ] as Record<string, Plain>[]).map((squashBudget) => ({
    name: `squash budget ${JSON.stringify(squashBudget)}`,
    options: { squashBudget },
  })),

  // Workers and the memory they may use.
  {
    name: "workers that fit",
    options: { threads: 4, workerThreadCap: { maxMemoryMB: 8192 } },
  },
  {
    name: "workers that do not fit",
    options: { threads: 8, workerThreadCap: { maxMemoryMB: 5000 } },
  },
  {
    name: "a worker larger than the memory",
    options: { threads: 8, workerThreadCap: { maxMemoryMB: 1000.5 } },
  },
  {
    name: "a cap that leaves two threads",
    options: {
      threads: 8,
      heavyTaskWorkerCount: 3,
      workerThreadCap: { maxMemoryMB: 4096 },
    },
  },
  {
    name: "the environment caps the workers",
    options: {},
    env: { DISCOVERY_WORKER_ENVELOPE_MB: " 6144 " },
  },
  {
    name: "the environment says how large a worker is",
    options: {},
    env: {
      DISCOVERY_WORKER_ENVELOPE_MB: "6144",
      DISCOVERY_PER_WORKER_HEAP_CAP_MB: "1024",
      DISCOVERY_HEAP_SIZE_MB: "512",
    },
  },
  {
    name: "the older name for how large a worker is",
    options: {},
    env: {
      DISCOVERY_WORKER_ENVELOPE_MB: "6144",
      DISCOVERY_PER_WORKER_HEAP_CAP_MB: "no",
      DISCOVERY_HEAP_SIZE_MB: "3000",
    },
  },
  {
    name: "a worker's size without a cap",
    options: {},
    env: { DISCOVERY_PER_WORKER_HEAP_CAP_MB: "1024" },
  },
  {
    name: "an option before the environment",
    options: {
      workerThreadCap: {
        maxMemoryMB: 0,
        estimatedMemoryPerWorkerMB: undefinedValue,
      },
      memory: { maxAnalysisMemoryMb: 5 },
    },
    env: {
      DISCOVERY_WORKER_ENVELOPE_MB: "6144",
      DISCOVERY_PER_WORKER_HEAP_CAP_MB: "1024",
      DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB: "700",
    },
  },
  ...["0", "-5", "1.5", "words", "", "1e3", "0x10"].map((megabytes) => ({
    name: `the environment caps the workers at '${megabytes}'`,
    options: {},
    env: { DISCOVERY_WORKER_ENVELOPE_MB: megabytes },
  })),
  ...["700", " 700 ", "0", "-5", "1.5", "words", "", "9007199254740993"].map((
    megabytes,
  ) => ({
    name: `the environment gives analysis '${megabytes}'`,
    options: {},
    env: { DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB: megabytes },
  })),
  {
    name: "the environment gives analysis memory beside other settings",
    options: {
      memory: { enabled: false, maxAnalysisMemoryMb: undefinedValue },
    },
    env: { DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB: "700" },
  },

  // The scorer.
  {
    name: "a scorer of its own",
    options: {
      rustScorer: {
        enabled: true,
        binaryPath: "/bin/scorer",
        timeoutMs: "250",
        env: { A: "1", B: "2" },
        batch: false,
        strict: true,
      },
    },
  },
  {
    name: "a scorer of nulls",
    options: { rustScorer: { enabled: null, binaryPath: null, batch: null } },
  },
];
