# ⚙️ Configuration reference

`NeatOptions` is the primary configuration type for the NEAT (NeuroEvolution of
Augmenting Topologies) algorithm. It is passed to `Creature.evolveDir()`. This
page lists every field plus the optional sub-configuration objects.

> **Acronyms:** API (Application Programming Interface), MCMC (Markov Chain
> Monte Carlo), MSE (Mean Squared Error), L2 (squared-magnitude regularisation),
> ONNX (Open Neural Network Exchange), JSON (JavaScript Object Notation), RNG
> (Random Number Generator), CRISPR (Clustered Regularly Interspaced Short
> Palindromic Repeats).

For prose-level guidance on choosing values, see the long-form
[Configuration Guide](../CONFIGURATION_GUIDE.md). This page is the
field-by-field reference.

## 📦 Exports documented here

- `NeatOptions`, `NeatOptionsInput`
- `OutputRange`, `RequiredOutputRange`, `DEFAULT_OUTPUT_RANGE_PENALTY_WEIGHT`,
  `calculateOutputRangePenalty`
- MCMC: `MCMCConfig`, `RequiredMCMCConfig`, `DiversityAwareMCMCConfig`,
  `RequiredDiversityAwareMCMCConfig`, `DEFAULT_MCMC_CONFIG`,
  `DEFAULT_DIVERSITY_AWARE_MCMC_CONFIG`
- Adaptive population: `AdaptivePopulationConfig`,
  `RequiredAdaptivePopulationConfig`, `DEFAULT_ADAPTIVE_POPULATION_CONFIG`
- Selection pressure: `SelectionPressureConfig`,
  `RequiredSelectionPressureConfig`, `DEFAULT_SELECTION_PRESSURE_CONFIG`
- Parallel evaluation: `ParallelEvaluationConfig`,
  `RequiredParallelEvaluationConfig`, `DEFAULT_PARALLEL_EVALUATION_CONFIG`
- Disk space: `DiskSpaceConfig`, `RequiredDiskSpaceConfig`,
  `DEFAULT_DISK_SPACE_CONFIG`
- Training events: `TrainingEvent`, `TrainingEventCallback`,
  `GenerationCompleteEvent`, `PlateauDetectedEvent`, `DiscoveryCompleteEvent`,
  `MemoryPressureEvent`, `SpeciesAdjustedEvent`
- Logger and RNG: `Logger`, `LogLevel`, `createConsoleLogger`, `getLogger`,
  `setLogger`, `SILENT_LOGGER`, `RandomNumberGenerator`, `createSeededRng`,
  `createUnseededRng`, `getRandomNumberGenerator`, `setRandomNumberGenerator`

## ⚙️ NeatOptions

```typescript
import type { NeatOptions, NeatOptionsInput } from "@stsoftware/neat-ai";
```

`NeatOptionsInput` is identical but accepts `string | number` for numeric fields
(useful for command-line argument parsing).

### 🎯 Core fields

| Field            | Type                  | Default                             | Description                                                                               |
| ---------------- | --------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `costName`       | `CostName`            | `"MSE"`                             | Cost function name                                                                        |
| `outputWeights`  | `number[]`            | unset                               | Per-output weights for a weighted MSE / RMSE, computed only in Rust                       |
| `populationSize` | `number`              | `50`                                | Target population size (min: 2)                                                           |
| `iterations`     | `number`              | `MAX_SAFE_INTEGER`                  | Maximum evolution generations                                                             |
| `targetError`    | `number`              | `0.05`                              | Stop when error falls below this (0–1)                                                    |
| `mutationRate`   | `number`              | `0.3`                               | Probability of mutation (>0.001)                                                          |
| `mutationAmount` | `number`              | `1`                                 | Number of changes per gene during mutation (min: 1)                                       |
| `elitism`        | `number`              | `1`                                 | Top-performing creatures retained each generation (min: 1)                                |
| `selection`      | `SelectionInterface`  | Random                              | Selection strategy (randomly chosen each run)                                             |
| `mutation`       | `MutationInterface[]` | `Mutation.FFW`                      | Allowed mutation types                                                                    |
| `threads`        | `number`              | `navigator.hardwareConcurrency + 2` | Worker threads for parallel evaluation (see [Workers](../config/WORKERS.md))              |
| `verbose`        | `boolean`             | `false`                             | Verbose logging; when `true`, `log` defaults to `1` (see [Logging](../config/LOGGING.md)) |
| `log`            | `number`              | `0`                                 | Log status every N generations (0 = off, 1 if verbose)                                    |

### 🧬 Structural mutation fields

Identity-initialised structural mutation (Issue #3970) and the targeted
skip-connection operator (Issue #3973). Every default reproduces the historical
behaviour exactly — see
[Mutation adaptation → identity-initialised structural mutation](../config/MUTATION_ADAPTATION.md#-identity-initialised-structural-mutation)
and
[Mutation adaptation → targeted skip connections](../config/MUTATION_ADAPTATION.md#-targeted-skip-connections).

| Field                          | Type      | Default | Description                                                                                             |
| ------------------------------ | --------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `structuralWeightScale`        | `number`  | `1`     | Scale for the **outward** synapse of `AddNeuron` and for `AddConnection` on the main mutation path (>0) |
| `structuralNewbornGraceRounds` | `integer` | `0`     | Compaction passes a newly inserted neuron is exempt from `compactUnused` removal                        |
| `skipConnectionRate`           | `number`  | `0`     | Selection rate for the targeted `ADD_SKIP_CONN` operator; `0` keeps it out of the operator mix (0..1)   |
| `skipMinRunLength`             | `integer` | `4`     | Shortest serial run `AddSkipConnection` considers worth bypassing, in hidden neurons (≥2)               |
| `deepChainSquashBias`          | `number`  | `0`     | Down-weighting `ModSquash` applies to gradient-blocking activations inside a long serial run (0..1)     |
| `deepChainMinLength`           | `integer` | `4`     | Serial-run length at which `deepChainSquashBias` starts applying (≥2)                                   |

### 🎓 Training fields

| Field                          | Type     | Default                                | Description                                |
| ------------------------------ | -------- | -------------------------------------- | ------------------------------------------ |
| `trainPerGen`                  | `number` | _auto_ (20% of population, supervised) | Creatures trained per generation           |
| `trainingBatchSize`            | `number` | `100`                                  | Samples per training batch                 |
| `trainingSampleRate`           | `number` | `1.0`                                  | Fraction of data used per training pass    |
| `maximumBiasAdjustmentScale`   | `number` | `1`                                    | Max bias change per backpropagation step   |
| `maximumWeightAdjustmentScale` | `number` | `1`                                    | Max weight change per backpropagation step |
| `sparseRatio`                  | `number` | `random * random`                      | Neuron selection ratio for sparse updates  |

> [!IMPORTANT]
> `trainingSampleRate` is a **backpropagation** knob: it thins the records each
> training pass reads and never reaches the scoring path, so it does not make
> **fitness** cheaper. Scoring is made cheaper by pointing the run at a smaller
> corpus — see
> [Fitness corpus fidelity](../config/TRAINING.md#-fitness-corpus-fidelity--not-trainingsamplerate)
> (Issue #3926).

#### 🛑 No-progress training guards

Training is heavy; these guards stop the run spending worker slots on cycles
that buy nothing. A training result inside the evaluate noise floor counts as
**no progress**, not as an improvement (Issue #3779).

| Field                                     | Type     | Default | Description                                                                                                                                                                        |
| ----------------------------------------- | -------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skipTrainingAfterConsecutiveRegressions` | `number` | `2`     | Skip a **creature** after N consecutive regressions of its own (0 = off, Issue #2382)                                                                                              |
| `skipTrainingAfterPopulationNoProgress`   | `number` | `0`     | Skip **all** training after N consecutive no-progress outcomes across the whole population (0 = off, #3779)                                                                        |
| `skipTrainingAfterPopulationRegressions`  | `number` | `0`     | Skip **all** training after N consecutive **regressions** across the whole population — stricter than the no-progress gate, and cleared by a no-change result (0 = off, GRQ #4717) |

Creatures are trained at most once per run (Issue #3553), so the per-creature
guard rarely trips; `skipTrainingAfterPopulationNoProgress` is the one that
stops a population-wide dead end. Any material improvement anywhere clears the
streak, and while the gate is closed one dispatch is still let through every 20
skips so a recovered population can reopen it. Every skip is reported as a
`training_skipped` event and counted in the result's `trainingOutcomes`.

### 🔒 Network constraints

| Field          | Type      | Default       | Description                           |
| -------------- | --------- | ------------- | ------------------------------------- |
| `feedbackLoop` | `boolean` | `false`       | Enable recurrent connections          |
| `costOfGrowth` | `number`  | `0.000_000_1` | Complexity penalty per synapse/neuron |

### 🔬 Discovery fields

| Field                             | Type     | Default | Description                                        |
| --------------------------------- | -------- | ------- | -------------------------------------------------- |
| `discoverySampleRate`             | `number` | `0.2`   | Fraction of data for discovery (20%)               |
| `discoveryRecordTimeOutMinutes`   | `number` | `5`     | Minutes for discovery recording phase              |
| `discoveryMinRecordCoverage`      | `number` | `0.5`   | Min recorded coverage before analysis on a timeout |
| `discoveryAnalysisTimeoutMinutes` | `number` | `10`    | Minutes for discovery analysis                     |
| `discoveryBatchSize`              | `number` | `128`   | Samples per discovery analysis batch               |
| `discoveryMaxNeurons`             | `number` | `6`     | Max neurons analysed per discovery iteration       |

### 🧬 Evolution fields

| Field                             | Type     | Default  | Description                                    |
| --------------------------------- | -------- | -------- | ---------------------------------------------- |
| `timeoutMinutes`                  | `number` | `0`      | Evolution timeout (0 = unlimited)              |
| `focusRate`                       | `number` | `0.25`   | Attention weight for focus list observations   |
| `globalBreedingRate`              | `number` | `random` | Cross-species vs within-species breeding ratio |
| `geneticCompatibilityThreshold`   | `number` | `0.3`    | Genetic distance threshold for speciation      |
| `creativeThinkingConnectionCount` | `number` | `1`      | New connections during creative thinking       |
| `dataSetPartitionBreak`           | `number` | `2000`   | Records per dataset file partition             |

### 🎲 Reproducibility fields

| Field  | Type                    | Default     | Description                            |
| ------ | ----------------------- | ----------- | -------------------------------------- |
| `seed` | `number`                | `undefined` | PRNG seed for deterministic evolution  |
| `rng`  | `RandomNumberGenerator` | `undefined` | Custom RNG instance (overrides `seed`) |

---

## 🗂️ Sub-configuration objects

Each optional sub-config has a `Required*` companion type used internally after
defaults are applied.

### `plateauDetection` — PlateauDetectionConfig

| Field                           | Type      | Default | Description                                       |
| ------------------------------- | --------- | ------- | ------------------------------------------------- |
| `enabled`                       | `boolean` | `false` | Enable plateau detection                          |
| `windowSize`                    | `number`  | `10`    | Generations in the improvement window             |
| `minImprovementRate`            | `number`  | `0.001` | Minimum improvement rate (0.1%)                   |
| `rapidImprovementRate`          | `number`  | `0.01`  | Threshold for "rapid" improvement (1%)            |
| `responseMutationMultiplier`    | `number`  | `2.0`   | Mutation rate multiplier on plateau               |
| `responseImprovementMultiplier` | `number`  | `0.8`   | Mutation rate multiplier during rapid improvement |

### `weightRegularisation` — WeightRegularisationConfig

| Field                | Type      | Default | Description                        |
| -------------------- | --------- | ------- | ---------------------------------- |
| `enabled`            | `boolean` | `true`  | Enable weight regularisation       |
| `maxAbsoluteWeight`  | `number`  | `100`   | Maximum absolute weight value      |
| `maxWeightChange`    | `number`  | `10`    | Maximum weight change per mutation |
| `l2Strength`         | `number`  | `0.1`   | L2 regularisation strength         |
| `preferSmallChanges` | `boolean` | `true`  | Prefer small weight changes        |
| `smallChangeScale`   | `number`  | `0.5`   | Scale for small changes            |

### `biasRegularisation` — BiasRegularisationConfig

| Field                | Type      | Default | Description                      |
| -------------------- | --------- | ------- | -------------------------------- |
| `enabled`            | `boolean` | `true`  | Enable bias regularisation       |
| `maxAbsoluteBias`    | `number`  | `100`   | Maximum absolute bias value      |
| `maxBiasChange`      | `number`  | `10`    | Maximum bias change per mutation |
| `l2Strength`         | `number`  | `0.1`   | L2 regularisation strength       |
| `preferSmallChanges` | `boolean` | `true`  | Prefer small bias changes        |
| `smallChangeScale`   | `number`  | `0.5`   | Scale for small changes          |

### `quantumStep` — QuantumStepConfig

| Field        | Type     | Default       | Description                   |
| ------------ | -------- | ------------- | ----------------------------- |
| `minStep`    | `number` | `0.000_000_1` | Minimum fine-tuning step size |
| `maxStep`    | `number` | `0.001`       | Maximum fine-tuning step size |
| `errorScale` | `number` | `10`          | Error scaling factor          |

### `fineTunePopulation` — FineTunePopulationConfig

| Field                    | Type     | Default | Description                                 |
| ------------------------ | -------- | ------- | ------------------------------------------- |
| `minPopulationFraction`  | `number` | `0.1`   | Minimum population fraction for fine-tuning |
| `maxPopulationFraction`  | `number` | `0.4`   | Maximum population fraction for fine-tuning |
| `basePopulationFraction` | `number` | `0.2`   | Base population fraction                    |
| `successRateWindow`      | `number` | `10`    | Window for success rate tracking            |

### `adaptiveMutationThresholds` — AdaptiveMutationThresholds

| Field                 | Type     | Default | Description                                            |
| --------------------- | -------- | ------- | ------------------------------------------------------ |
| `medium`              | `number` | `100`   | Neuron count threshold for "medium" creatures          |
| `large`               | `number` | `300`   | Neuron count threshold for "large" creatures           |
| `largeTopologyWeight` | `number` | `0.1`   | Topology mutation weight reduction for large creatures |

### `mcmc` — MCMCConfig

Issue #2199: Markov Chain Monte Carlo (MCMC) temperature-based acceptance for
the Metropolis-Hastings criterion. Worse-fitness moves are accepted with a
probability that decreases as temperature cools, helping the population escape
local optima early and converge later.

```typescript
import { DEFAULT_MCMC_CONFIG } from "@stsoftware/neat-ai";

import type { MCMCConfig, RequiredMCMCConfig } from "@stsoftware/neat-ai";

const options: NeatOptions = {
  mcmc: {
    enabled: true,
    initialTemperature: 1.0,
    coolingRate: 0.995,
  },
};
```

| Field                  | Type                                            | Default      | Description                                                                              |
| ---------------------- | ----------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------- |
| `enabled`              | `boolean`                                       | `false`      | Whether MCMC acceptance is active                                                        |
| `initialTemperature`   | `number`                                        | `1.0`        | Starting temperature for Metropolis-Hastings acceptance                                  |
| `minTemperature`       | `number`                                        | `0.01`       | Floor temperature to prevent acceptance probability reaching zero                        |
| `coolingRate`          | `number`                                        | `0.995`      | Multiplicative cooling factor applied per generation                                     |
| `targetAcceptanceRate` | `number`                                        | `0.234`      | Optimal acceptance rate for high-dimensional MCMC                                        |
| `adjustmentRate`       | `number`                                        | `0.02`       | Rate at which temperature adapts toward the target acceptance rate                       |
| `toleranceRate`        | `number`                                        | `0.05`       | Tolerance band around target rate within which no adjustment occurs                      |
| `mcmcAdvantageMode`    | `"absolute" \| "groupRelative" \| "rankShaped"` | `"absolute"` | What is compared against the temperature — and therefore what unit the temperature is in |
| `rankShapingWindow`    | `number`                                        | `128`        | Recent proposal deltas retained as the ranking cohort in `"rankShaped"` mode             |

`mcmcAdvantageMode` changes the meaning of every temperature setting above, so a
schedule tuned under one mode does not carry over to another. The full
comparison — including the `groupRelative` cohort knobs (`minCohortSize`,
`advantageEps`, `advantageClip`) and measured convergence numbers — is in
[Mutation adaptation → what the temperature actually means](../config/MUTATION_ADAPTATION.md#-what-the-temperature-actually-means).

`DEFAULT_MCMC_CONFIG` is a fully-populated `RequiredMCMCConfig`. Spread it and
override individual fields:

```typescript
const myConfig: MCMCConfig = {
  ...DEFAULT_MCMC_CONFIG,
  enabled: true,
  coolingRate: 0.99, // faster cooling
};
```

**Acceptance behaviour:**

- **Improving mutations** (lower cost) are always accepted.
- **Worsening mutations** are accepted with probability
  `exp(-deltaCost / temperature)`.
- **Topology mutations** (add/remove node or connection, swap nodes, change
  squash) are always accepted unconditionally.
- **Adaptive tuning** (Issue #2201): temperature automatically adjusts toward
  the target acceptance rate each generation.

`DiversityAwareMCMCConfig` and `DEFAULT_DIVERSITY_AWARE_MCMC_CONFIG` extend MCMC
acceptance with population-diversity-aware temperature scaling.

### `outputRanges` — OutputRange / RequiredOutputRange

Issue #1620: per-output range constraints. Creatures producing outputs outside
these ranges receive a fitness penalty proportional to the excess. Use
`calculateOutputRangePenalty(outputs, ranges)` to compute the penalty manually —
`outputs` is one record's output values (`Float32Array | number[]`), not a
creature. `DEFAULT_OUTPUT_RANGE_PENALTY_WEIGHT` is the internal weighting
applied during evolution.

### `adaptivePopulation` — AdaptivePopulationConfig

Issue #1863: automatically adjust population size based on diversity metrics and
convergence progress. Defaults via `DEFAULT_ADAPTIVE_POPULATION_CONFIG`.

### `parallelEvaluation` — ParallelEvaluationConfig

Issue #1862: controls topology-aware grouping for population fitness evaluation.
Topology grouping clusters same-structure creatures to maximise WASM
(WebAssembly) cache hits. Defaults via `DEFAULT_PARALLEL_EVALUATION_CONFIG`.

### `discoveryDiskSpace` — DiskSpaceConfig

Issue #1703: pre-flight disk-space check during discovery. Defaults via
`DEFAULT_DISK_SPACE_CONFIG`.

### `selectionPressure` — SelectionPressureConfig

Issue #2929: exposes the previously-hardcoded selection-pressure knobs through
the standard config surface. Every default reproduces the prior behaviour
exactly. Defaults via `DEFAULT_SELECTION_PRESSURE_CONFIG`.

| Field                            | Type      | Default | Description                                      |
| -------------------------------- | --------- | ------- | ------------------------------------------------ |
| `power`                          | `number`  | `4`     | Exponent for `Selection.POWER`                   |
| `tournamentSize`                 | `number`  | `5`     | `Selection.TOURNAMENT` subset size               |
| `tournamentProbability`          | `number`  | `0.5`   | Probability the tournament winner is picked      |
| `adaptiveTournament`             | `boolean` | `true`  | Scale tournament size with population size       |
| `adaptiveTournamentMinSize`      | `number`  | `3`     | Lower bound for the adaptive tournament size     |
| `adaptiveTournamentSqrtExponent` | `number`  | `0.5`   | Exponent applied to population size when scaling |
| `adaptiveTournamentCapFraction`  | `number`  | `0.1`   | Upper bound as a fraction of population size     |

---

## 📡 Training events

```typescript
import type {
  DiscoveryCompleteEvent,
  GenerationCompleteEvent,
  MemoryPressureEvent,
  PlateauDetectedEvent,
  SpeciesAdjustedEvent,
  TrainingEvent,
  TrainingEventCallback,
  TrainingSkippedEvent,
} from "@stsoftware/neat-ai";
```

Issue #1615: register an `onTrainingEvent: TrainingEventCallback` callback in
`NeatOptions` to receive typed events for generation completion, plateau
detection, discovery outcomes, memory pressure, and species adjustments.

Issue #3779: `training_skipped` fires whenever a training dispatch is declined
by a no-progress guard — the per-skip log line is `verbose`-only, so this event
(and the `trainingOutcomes` totals on the `evolve*` result) is how a run-end
summary sees suppressed dispatches at any log level.

---

## 📝 Logger

Structured logging abstraction. Consumers can inject a custom logger via
`NeatOptions.logger` or call `setLogger()` globally.

```typescript
import {
  createConsoleLogger,
  getLogger,
  setLogger,
  SILENT_LOGGER,
} from "@stsoftware/neat-ai";

import type { Logger, LogLevel } from "@stsoftware/neat-ai";
```

```typescript
interface Logger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

type LogLevel = "debug" | "info" | "warn" | "error" | "none";
```

```typescript
const logger = getLogger();
logger.info("Training started");

setLogger(createConsoleLogger("warn")); // Only warn and error
setLogger(SILENT_LOGGER); // Silence all logging

const options: NeatOptions = {
  logger: createConsoleLogger("debug"),
  logLevel: "warn", // or just set the level
};
```

---

## 🎲 Random Number Generator

Reproducible random number generation with optional seeding.

```typescript
import {
  createSeededRng,
  createUnseededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@stsoftware/neat-ai";

import type { RandomNumberGenerator } from "@stsoftware/neat-ai";
```

```typescript
interface RandomNumberGenerator {
  random(): number; // [0, 1)
  randomInt(min: number, max: number): number; // [min, max] inclusive
  choice<T>(array: readonly T[]): T; // Random element from array
  readonly seeded: boolean; // true if deterministic
}
```

```typescript
const rng = createSeededRng(42);
setRandomNumberGenerator(rng);
// All subsequent random calls are reproducible

const options: NeatOptions = {
  seed: 42, // Internally creates a seeded RNG
};

setRandomNumberGenerator(createUnseededRng()); // Reset to non-deterministic
```

Seeded RNG uses the xoshiro256** algorithm internally.

---

## 🔗 Related topics

- [Evolution API](EVOLUTION.md) — `Creature.evolveDir()` consumes these options.
- [Costs and activations](COSTS_AND_ACTIVATIONS.md) — values referenced by
  `costName` and the activation menu.
- [Training](TRAINING.md) — backpropagation options interact with the training
  fields above.
- [Discovery](DISCOVERY.md) — discovery sub-config fields detailed.
- [Compute / multithreading](COMPUTE.md) — `threads`, WASM cache, and
  worker-related fields.
- [`CONFIGURATION_GUIDE.md`](../CONFIGURATION_GUIDE.md) — narrative
  configuration guide.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
