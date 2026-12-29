# ⚙️ Options of an evolution run

Every option that evolution takes, with its default and what it accepts. The
Rust crate in [`neat-ai/src/options/`](../neat-ai/src/options/config.rs) reads
and checks them, and `createNeatConfig` in TypeScript asks it
([#4494](https://github.com/stSoftwareAU/NEAT-AI/issues/4494)). For advice on
which values to choose, see the [Configuration Guide](CONFIGURATION_GUIDE.md).

A test holds the names and defaults on this page to the code
(`every_option_is_documented` in
[`neat-ai/tests/evolve_options.rs`](../neat-ai/tests/evolve_options.rs)).

## 📖 How an option is read

- **An option beats the environment, and the environment beats the default.**
- **Text that holds a number is a number**, so options can come from a command
  line. Blank text is refused.
- **An option left out takes its default.** So does each one left out of a
  group. For a number, `null` is refused.
- **The first option that is wrong is the one reported**, as a
  `ConfigurationError` whose `reason` is one of these:

| Reason                   | When                                          |
| ------------------------ | --------------------------------------------- |
| `INVALID_TYPE`           | It is another kind of value                   |
| `NOT_FINITE`             | It is not a number, or has no end             |
| `NOT_INTEGER`            | It has to be whole                            |
| `OUT_OF_RANGE`           | It is too small, too large or an unknown name |
| `CROSS_FIELD_VALIDATION` | It does not go with another option            |
| `REMOVED_OPTION`         | NEAT-AI no longer has it                      |

A bad `squashBudget` is a `ValidationError`.

## 🔗 Options that have to agree

- `elitism` is less than `populationSize`.
- `outputWeights` and `outputRanges` are not used together, and `outputWeights`
  needs a cost that takes them.
- `structuralWeightScale` is above 0.
- `interSpeciesCrossoverThreshold` is no more than
  `geneticCompatibilityThreshold`.
- `heavyTaskWorkerCount` is less than `threads` when there are more than 2.
- `feedbackLoop` needs `disableRandomSamples`.
- `memory.criticalThreshold` is no less than `memory.warningThreshold`.
- `quantumStep.maxStep` is no less than `quantumStep.minStep`.
- In `fineTunePopulation`, the base fraction lies between the smallest and the
  largest.
- `discoveryDiskSpace.criticalFreeDiskMB` is no more than `minFreeDiskMB`.
- `mcmc.minTemperature` is no more than `mcmc.initialTemperature`.
- `adaptiveMutationThresholds.large` is above `medium`.
- `plateauDetection.rapidImprovementRate` is above `minImprovementRate`.
- `speciesStagnation.extinctionWindow` is above `haltWindow`.
- Each output range has a `max` no less than its `min`.

## 🌍 Environment variables

| Variable                              | Settles                                      |
| ------------------------------------- | -------------------------------------------- |
| `DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB` | `memory.maxAnalysisMemoryMb`                 |
| `DISCOVERY_WORKER_ENVELOPE_MB`        | `workerThreadCap.maxMemoryMB`                |
| `DISCOVERY_PER_WORKER_HEAP_CAP_MB`    | `workerThreadCap.estimatedMemoryPerWorkerMB` |
| `DISCOVERY_HEAP_SIZE_MB`              | The same, when the one above is not set      |
| `NEAT_AI_RUST_SCORER_ENABLED`         | `rustScorer.enabled`                         |
| `NEAT_AI_RUST_SCORER_BINARY_PATH`     | `rustScorer.binaryPath`                      |
| `NEAT_AI_RUST_SCORER_TIMEOUT_MS`      | `rustScorer.timeoutMs`                       |
| `NEAT_AI_RUST_SCORER_ENV`             | `rustScorer.env`                             |
| `NEAT_AI_RUST_SCORER_BATCH`           | `rustScorer.batch`                           |

## 🧬 The options

`seed` is not in the tables: it is a number of 0 or more that makes the random
draws repeat, and it is read before everything else. `creatures`, `CRISPRs`,
`logger`, `logLevel`, `onTrainingEvent`, `rng` and `discoveryHardDeadlineTS` are
objects and moments of the calling program, so TypeScript keeps them.

A default without code marks depends on the machine or on other options.

| Option                                     | Default                          | Takes                  | What it does                                                                                                                 |
| ------------------------------------------ | -------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `creativeThinkingConnectionCount`          | `1`                              | whole, 0 or more       | Links added in one round of creative thinking.                                                                               |
| `creatureStore`                            | none                             | text                   | The folder to keep creatures in.                                                                                             |
| `experimentStore`                          | none                             | text                   | The folder to keep experiments in.                                                                                           |
| `costName`                                 | `"MSE"`                          | a name                 | The cost that evolution lowers.                                                                                              |
| `dataSetPartitionBreak`                    | `2000`                           | whole, 1 or more       | Records in one dataset file.                                                                                                 |
| `trainingSampleRate`                       | `1`                              | 0.0001 to 1            | The fraction of records that training sees.                                                                                  |
| `debug`                                    | `false`                          | `true` or `false`      | Runs the slow extra checks.                                                                                                  |
| `feedbackLoop`                             | `false`                          | `true` or `false`      | Feeds each result back into the next one.                                                                                    |
| `disableRandomSamples`                     | as `feedbackLoop`                | `true` or `false`      | Keeps the records in order, which a feedback loop needs.                                                                     |
| `focusList`                                | `[]`                             | numbers                | The observations to attend to more than the rest.                                                                            |
| `focusRate`                                | `0.25`                           | 0 to 1                 | How much more attention the focus list gets.                                                                                 |
| `targetError`                              | `0.05`                           | 0 to 1                 | Evolution stops at this error.                                                                                               |
| `costOfGrowth`                             | `1e-07`                          | 0 or more              | What each added synapse costs a creature's score.                                                                            |
| `iterations`                               | `9007199254740991`               | 0 or more              | Evolution stops after this many generations.                                                                                 |
| `populationSize`                           | `50`                             | whole, 2 or more       | Creatures in each generation.                                                                                                |
| `elitism`                                  | `1`                              | whole, 1 or more       | The best creatures, which pass to the next generation unchanged.                                                             |
| `mutationRate`                             | `0.3`                            | above 0.001, up to 1   | How likely a gene is to mutate.                                                                                              |
| `mutationAmount`                           | `1`                              | whole, 1 or more       | Changes made to a gene that mutates.                                                                                         |
| `selection`                                | drawn at random                  | one of the three names | How parents are chosen: `POWER`, `TOURNAMENT` or `FITNESS_PROPORTIONATE`.                                                    |
| `timeoutMinutes`                           | `0`                              | whole, 0 or more       | Evolution stops after this many minutes. 0 is no limit.                                                                      |
| `exitOnUnreclaimableWorkers`               | `false`                          | `true` or `false`      | Ends the process when a worker cannot be stopped at the end of a run.                                                        |
| `traceStore`                               | none                             | text                   | The folder to keep training traces in.                                                                                       |
| `trainPerGen`                              | a fifth of `populationSize`      | whole, 0 or more       | Training sessions in each generation.                                                                                        |
| `trainingTaskTimeoutMinutes`               | `5`                              | 0 or more              | The longest that one training session may take. 0 is no limit.                                                               |
| `log`                                      | 1 if `verbose`, else 0           | whole, 0 or more       | Logs the training status every this many generations.                                                                        |
| `verbose`                                  | `false`                          | `true` or `false`      | Logs more.                                                                                                                   |
| `skipTrainingAfterConsecutiveRegressions`  | `2`                              | whole, 0 or more       | Stops training a creature that got worse this many times running. 0 never stops.                                             |
| `skipTrainingAfterPopulationNoProgress`    | `0`                              | whole, 0 or more       | Stops all training after this many sessions running without progress. 0 never stops.                                         |
| `skipTrainingAfterPopulationRegressions`   | `0`                              | whole, 0 or more       | Stops all training after this many sessions running that made things worse. 0 never stops.                                   |
| `subnetworkIndexSize`                      | `50000`                          | whole, 0 or more       | The most subnetworks that the success cache's index holds.                                                                   |
| `threads`                                  | one for each core, and 2         | whole, 1 or more       | Workers that run at once. Unless given, one for each core and two for heavy tasks.                                           |
| `heavyTaskWorkerCount`                     | `2`                              | whole, 1 or more       | Workers kept for discovery, training and recording.                                                                          |
| `maximumBiasAdjustmentScale`               | `1`                              | 0 or more              | The most that one training step may move a bias.                                                                             |
| `maximumWeightAdjustmentScale`             | `1`                              | 0 or more              | The most that one training step may move a weight.                                                                           |
| `structuralWeightScale`                    | `1`                              | 0 or more              | Scales the random weight of a new synapse.                                                                                   |
| `structuralNewbornGraceRounds`             | `0`                              | whole, 0 or more       | Rounds of compaction that a new neuron is safe from.                                                                         |
| `skipConnectionRate`                       | `0`                              | 0 to 1                 | How often a mutation adds a connection that skips a run of neurons.                                                          |
| `skipMinRunLength`                         | `4`                              | whole, 2 or more       | The shortest run of neurons worth skipping.                                                                                  |
| `deepChainSquashBias`                      | `0`                              | 0 to 1                 | How strongly deep chains avoid activations that block gradients.                                                             |
| `deepChainMinLength`                       | `4`                              | whole, 2 or more       | The length at which a run of neurons counts as a deep chain.                                                                 |
| `globalBreedingRate`                       | drawn at random                  | 0 to 1                 | How often parents come from the whole population and not from one species. Unless given, it is drawn at random for each run. |
| `diversityBreedingRate`                    | `0`                              | 0 to 1                 | How often the father is chosen for being unlike the mother.                                                                  |
| `maxDedupRetries`                          | `16`                             | whole, 1 or more       | Tries at replacing a duplicate creature before it is kept.                                                                   |
| `maxCRISPRsPerGeneration`                  | `1`                              | whole, 1 or more       | CRISPRs tried in each generation.                                                                                            |
| `geneticCompatibilityThreshold`            | `0.3`                            | 0 to 1                 | How alike two parents must be to breed as one species.                                                                       |
| `interSpeciesCrossoverThreshold`           | `0.1`                            | 0 to 1                 | Below this likeness, a child takes the mother's shape and the father's input weights.                                        |
| `syntheticAlignmentThreshold`              | `0.2`                            | 0 to 1                 | Below this likeness, neurons are paired by where they sit.                                                                   |
| `discoverySampleRate`                      | `0.2`                            | -1, or 0 to 1          | The fraction of records that discovery samples. -1 turns discovery off.                                                      |
| `discoveryRecordTimeOutMinutes`            | `5`                              | 0 or more              | The longest that discovery may record. `discoveryTimeOutMinutes` is its old name.                                            |
| `discoveryMinRecordCoverage`               | `0.5`                            | 0 to 1                 | The fraction of records needed before discovery analyses them.                                                               |
| `discoveryAnalysisTimeoutMinutes`          | `10`                             | 0.05 to 60             | The longest that discovery may analyse.                                                                                      |
| `discoveryBatchSize`                       | `128`                            | whole, 1 or more       | Records that discovery reads at once.                                                                                        |
| `discoveryBufferSize`                      | `0`                              | 0 or more              | The read buffer in bytes. 0 leaves its size to the reader.                                                                   |
| `discoveryRustFlushRecords`                | `4096`                           | whole, 1 or more       | Records held before they go to the recorder.                                                                                 |
| `discoveryRustFlushBytes`                  | `52428800`                       | 1 or more              | Bytes held before they go to the recorder.                                                                                   |
| `discoveryMaxNeurons`                      | `6`                              | whole, 0 or more       | Neurons analysed in one round of discovery.                                                                                  |
| `discoveryAnalysisChunkSize`               | `2`                              | whole, 0 or more       | Neurons analysed in one call. 0 takes them all at once.                                                                      |
| `discoveryAnalysisPerChunkMaxMs`           | `120000`                         | 0 or more              | No further call starts after one that took this long.                                                                        |
| `discoveryDrainEveryNBatches`              | `10`                             | whole, 1 or more       | Batches recorded before waiting for them all to finish.                                                                      |
| `discoveryFocusNeuronUUIDs`                | `[]`                             | whole numbers or UUIDs | The neurons to analyse first, in order.                                                                                      |
| `discoveryDisableEvaluationSummaryLogging` | `false`                          | `true` or `false`      | Leaves the summary of an evaluation out of the log.                                                                          |
| `outputWeights`                            | none                             | numbers above 0        | How much each output counts, for the costs that take weights.                                                                |
| `checkpointEveryGeneration`                | `false`                          | `true` or `false`      | Keeps the population in the creature store after every generation.                                                           |
| `discoveryDisableCleanup`                  | `false`                          | `true` or `false`      | Leaves discovery's temporary files behind.                                                                                   |
| `discoveryBaseDirectory`                   | none                             | text                   | The folder for discovery's temporary files.                                                                                  |
| `discoverySkipRecordPhase`                 | `false`                          | `true` or `false`      | Analyses records that are already there.                                                                                     |
| `discoveryCacheDir`                        | none                             | text                   | The folder that holds both of discovery's caches.                                                                            |
| `discoveryFailureCacheDir`                 | none                             | text                   | The folder of what did not work, `failure` in the cache folder unless given.                                                 |
| `discoverySuccessCacheDir`                 | none                             | text                   | The folder of what worked, `success` in the cache folder unless given.                                                       |
| `discoveryFailureCacheBypassOnDrought`     | `true`                           | `true` or `false`      | Tries old failures again when nothing new has worked for a while.                                                            |
| `discoveryReplayMaxSingles`                | 2 for each thread, at least 10   | whole, 0 or more       | Old successes tried again, one at a time. Unless given, two for each thread and at least ten.                                |
| `discoveryReplayMaxPairwise`               | `10`                             | whole, 0 or more       | Old successes tried again in pairs.                                                                                          |
| `discoveryReplayMaxTriples`                | `8`                              | whole, 0 or more       | Old successes tried again in threes.                                                                                         |
| `discoveryReplayVerifyScores`              | `false`                          | `true` or `false`      | Scores a replay against today's data before believing it.                                                                    |
| `discoveryReplayConcurrency`               | one for each thread              | 1 or more              | Replays scored at once. Unless given, one for each thread, or for each core and at least eight when scores are verified.     |
| `discoveryReplayRescoreBaseline`           | as `discoveryReplayVerifyScores` | `true` or `false`      | Reports how far the creature's own score has drifted. Unless given, on when scores are verified.                             |
| `discoveryReplayTimeoutMinutes`            | `5`                              | 0 or more              | The longest that a replay may take when the run has no limit.                                                                |
| `discoveryReplayMinTimeMinutes`            | `1`                              | 0 or more              | No replay starts with less time left than this.                                                                              |
| `maxConcurrentDiscoveries`                 | `1`                              | whole, 1 or more       | Discoveries that run at once.                                                                                                |
| `allowPoolBorrowing`                       | `true`                           | `true` or `false`      | Lets idle workers of one kind do the other kind's work.                                                                      |
| `tolerateCorruptParents`                   | `true`                           | `true` or `false`      | Passes over a parent that cannot be read, and carries on.                                                                    |
| `outputRanges`                             | `[]`                             | a list of ranges       | What each output may be before the score suffers.                                                                            |

## `discoveryMinCandidatesPerCategory`

The fewest candidates of each kind that discovery evaluates.

| Option            | Default | Takes            | What it does                     |
| ----------------- | ------- | ---------------- | -------------------------------- |
| `addNeurons`      | `1`     | whole, 0 or more | New neurons.                     |
| `addSynapses`     | `1`     | whole, 0 or more | New synapses.                    |
| `changeSquash`    | `1`     | whole, 0 or more | Other activations.               |
| `removeLowImpact` | `3`     | whole, 0 or more | Removals of what matters little. |

## `adaptiveMutationThresholds`

When a creature counts as large, and how it then mutates.

| Option                | Default | Takes            | What it does                                           |
| --------------------- | ------- | ---------------- | ------------------------------------------------------ |
| `medium`              | `100`   | whole, 1 or more | Neurons at which a creature grows less often.          |
| `large`               | `300`   | whole, 1 or more | Neurons at which it mostly changes weights and biases. |
| `largeTopologyWeight` | `0.1`   | 0 to 1           | How often a large creature still changes shape.        |

## `plateauDetection`

How a run that has stopped improving is noticed, and what follows.

| Option                          | Default | Takes             | What it does                                             |
| ------------------------------- | ------- | ----------------- | -------------------------------------------------------- |
| `windowSize`                    | `10`    | whole, 1 or more  | Generations looked back over.                            |
| `minImprovementRate`            | `0.001` | 0 to 1            | Less improvement than this is a plateau.                 |
| `rapidImprovementRate`          | `0.01`  | 0 to 1            | More improvement than this is rapid.                     |
| `responseMutationMultiplier`    | `2`     | 1 or more         | Multiplies the mutation rate on a plateau.               |
| `responseImprovementMultiplier` | `0.8`   | 0 to 1            | Multiplies the mutation rate while improvement is rapid. |
| `enabled`                       | `false` | `true` or `false` | Whether any of this happens.                             |

## `weightRegularisation`

How weights are kept small.

| Option               | Default | Takes             | What it does                                           |
| -------------------- | ------- | ----------------- | ------------------------------------------------------ |
| `enabled`            | `true`  | `true` or `false` | Whether they are.                                      |
| `maxAbsoluteWeight`  | `100`   | 0.001 or more     | The largest weight, either side of zero.               |
| `maxWeightChange`    | `10`    | 0.001 or more     | The most that one mutation may move a weight.          |
| `l2Strength`         | `0.1`   | 0 to 1            | How strongly mutation leans to small weights.          |
| `preferSmallChanges` | `true`  | `true` or `false` | Whether small changes are more likely than large ones. |
| `smallChangeScale`   | `0.5`   | 0 to 1            | How small. Less leans harder.                          |

## `biasRegularisation`

How biases are kept small.

| Option               | Default | Takes             | What it does                                           |
| -------------------- | ------- | ----------------- | ------------------------------------------------------ |
| `enabled`            | `true`  | `true` or `false` | Whether they are.                                      |
| `maxAbsoluteBias`    | `100`   | 0.001 or more     | The largest bias, either side of zero.                 |
| `maxBiasChange`      | `10`    | 0.001 or more     | The most that one mutation may move a bias.            |
| `l2Strength`         | `0.1`   | 0 to 1            | How strongly mutation leans to small biases.           |
| `preferSmallChanges` | `true`  | `true` or `false` | Whether small changes are more likely than large ones. |
| `smallChangeScale`   | `0.5`   | 0 to 1            | How small. Less leans harder.                          |

## `discoveryCache`

How long discovery's caches keep things.

| Option              | Default | Takes            | What it does                           |
| ------------------- | ------- | ---------------- | -------------------------------------- |
| `successMaxEntries` | `10000` | whole, 1 or more | The most successes kept.               |
| `failureMaxEntries` | `50000` | whole, 1 or more | The most failures kept.                |
| `ttlDays`           | `30`    | 0.001 or more    | Days that an entry is kept.            |
| `obsoleteTTLDays`   | `7`     | 0.001 or more    | Days that an archived success is kept. |

## `discoveryDiskSpace`

How much disk discovery leaves free.

| Option               | Default | Takes             | What it does                    |
| -------------------- | ------- | ----------------- | ------------------------------- |
| `enabled`            | `true`  | `true` or `false` | Whether that is checked.        |
| `minFreeDiskMB`      | `500`   | 0 or more         | Less than this gives a warning. |
| `criticalFreeDiskMB` | `100`   | 0 or more         | Less than this stops discovery. |

## `wasmCache`

How many compiled networks are kept.

| Option                 | Default                | Takes            | What it does                                   |
| ---------------------- | ---------------------- | ---------------- | ---------------------------------------------- |
| `maxCachedActivations` | twice `populationSize` | whole, 1 or more | Creatures. Unless given, twice the population. |
| `compilationCacheSize` | `100`                  | whole, 1 or more | Shapes of creature.                            |

## `rustScorer`

The scorer that runs as a program of its own.

| Option       | Default         | Takes             | What it does                                                                                |
| ------------ | --------------- | ----------------- | ------------------------------------------------------------------------------------------- |
| `enabled`    | `false`         | `true` or `false` | Whether it is used. `NEAT_AI_RUST_SCORER_ENABLED` in the environment.                       |
| `binaryPath` | `"rust_scorer"` | text              | The program. `NEAT_AI_RUST_SCORER_BINARY_PATH`.                                             |
| `timeoutMs`  | `0`             | whole, 0 or more  | The longest that one call may take. 0 is no limit. `NEAT_AI_RUST_SCORER_TIMEOUT_MS`.        |
| `env`        | `{}`            | text by name      | The variables that the program gets besides ours. `NEAT_AI_RUST_SCORER_ENV`, a JSON object. |
| `batch`      | `true`          | `true` or `false` | Scores a folder of creatures in one call. `NEAT_AI_RUST_SCORER_BATCH`.                      |

## `racing`

Stops scoring a creature that cannot win.

| Option              | Default | Takes                             | What it does                                              |
| ------------------- | ------- | --------------------------------- | --------------------------------------------------------- |
| `enabled`           | `false` | `true` or `false`                 | Whether it does.                                          |
| `minCorpusFraction` | `0.2`   | above 0, up to 1                  | The fraction of records that every creature is scored on. |
| `confidence`        | `0.01`  | between 0 and 1, neither included | How likely stopping may be to be wrong.                   |
| `errorRange`        | `1`     | above 0                           | The most that the errors of two records differ by.        |

## `memory`

What happens as memory runs out.

| Option                      | Default | Takes             | What it does                                                                                                                       |
| --------------------------- | ------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                   | `true`  | `true` or `false` | Whether memory is watched.                                                                                                         |
| `warningThreshold`          | `0.7`   | 0 to 1            | The fraction of the heap at which caches shrink.                                                                                   |
| `criticalThreshold`         | `0.85`  | 0 to 1            | The fraction of the heap at which caches are cleared.                                                                              |
| `snapshotThreshold`         | `0.9`   | 0 to 1            | The fraction of the heap at which what holds it is logged.                                                                         |
| `snapshotIntervalMs`        | `10000` | whole, 0 or more  | The least time between two such logs.                                                                                              |
| `criticalBackoffBurst`      | `5`     | whole, 1 or more  | Times that caches may be cleared in one window.                                                                                    |
| `criticalBackoffWindowMs`   | `10000` | whole, 0 or more  | The length of that window.                                                                                                         |
| `criticalBackoffCooldownMs` | `60000` | whole, 0 or more  | How long clearing then rests.                                                                                                      |
| `nativeBudgetBytes`         | `0`     | whole, 0 or more  | Bytes that the process may use outside the heap. 0 is no limit.                                                                    |
| `maxAnalysisMemoryMb`       | `0`     | whole, 0 or more  | Megabytes that discovery's analysis may use. 0 is no limit. Unless given, the environment's `DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB`. |

## `workerThreadCap`

Fewer workers when memory is short.

| Option                       | Default | Takes     | What it does                                                                                                                                                       |
| ---------------------------- | ------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `maxMemoryMB`                | `0`     | 0 or more | Megabytes for all workers together. 0 is no limit. Unless given, the environment's `DISCOVERY_WORKER_ENVELOPE_MB`.                                                 |
| `estimatedMemoryPerWorkerMB` | `2048`  | 1 or more | Megabytes that one worker takes. Unless given, the environment's `DISCOVERY_PER_WORKER_HEAP_CAP_MB` or `DISCOVERY_HEAP_SIZE_MB`, where it also limits all of them. |

## `quantumStep`

How far fine-tuning moves weights.

| Option       | Default | Takes         | What it does                        |
| ------------ | ------- | ------------- | ----------------------------------- |
| `minStep`    | `1e-07` | 1e-12 or more | The smallest step.                  |
| `maxStep`    | `0.001` | 1e-12 or more | The largest step.                   |
| `errorScale` | `10`    | 0 or more     | How fast steps grow with the error. |

## `fineTunePopulation`

How much of the population fine-tuning fills.

| Option                   | Default | Takes            | What it does                                          |
| ------------------------ | ------- | ---------------- | ----------------------------------------------------- |
| `minPopulationFraction`  | `0.1`   | 0 to 1           | The least.                                            |
| `maxPopulationFraction`  | `0.4`   | 0 to 1           | The most.                                             |
| `basePopulationFraction` | `0.2`   | 0 to 1           | Where it starts.                                      |
| `successRateWindow`      | `10`    | whole, 1 or more | Generations looked back over to see whether it works. |

## `mcmc`

Accepts some mutations that score worse, fewer as the run cools.

| Option                 | Default      | Takes                  | What it does                                                                   |
| ---------------------- | ------------ | ---------------------- | ------------------------------------------------------------------------------ |
| `enabled`              | `false`      | `true` or `false`      | Whether it does.                                                               |
| `initialTemperature`   | `1`          | above 0                | Where the temperature starts.                                                  |
| `minTemperature`       | `0.01`       | above 0                | The lowest temperature.                                                        |
| `coolingRate`          | `0.995`      | above 0, below 1       | What each generation multiplies the temperature by.                            |
| `targetAcceptanceRate` | `0.234`      | above 0, below 1       | The fraction of mutations to accept.                                           |
| `adjustmentRate`       | `0.02`       | above 0, below 1       | How fast the temperature moves to reach that.                                  |
| `toleranceRate`        | `0.05`       | above 0, below 1       | How far off it may be before the temperature moves.                            |
| `mcmcAdvantageMode`    | `"absolute"` | one of the three names | What a score is measured against: `absolute`, `groupRelative` or `rankShaped`. |
| `minCohortSize`        | `4`          | whole, 1 or more       | The fewest scores to compare a mutation with.                                  |
| `advantageEps`         | `1e-08`      | above 0                | Keeps the comparison from dividing by nothing.                                 |
| `advantageClip`        | `10`         | above 0                | The largest advantage counted.                                                 |
| `rankShapingWindow`    | `128`        | whole, 1 or more       | Scores remembered for ranking.                                                 |

## `mcmc.diversityAwareMCMC`

Warms the run up again when creatures become too alike.

| Option              | Default | Takes             | What it does                           |
| ------------------- | ------- | ----------------- | -------------------------------------- |
| `enabled`           | `true`  | `true` or `false` | Whether it does.                       |
| `minSpecies`        | `4`     | whole, 0 or more  | Fewer species than this is too alike.  |
| `crowdingThreshold` | `0.85`  | 0 or more         | More crowding than this is too alike.  |
| `reheatFactor`      | `1.5`   | above 1           | What the temperature is multiplied by. |

## `parallelEvaluation`

How creatures are scored side by side.

| Option             | Default | Takes             | What it does                            |
| ------------------ | ------- | ----------------- | --------------------------------------- |
| `topologyGrouping` | `true`  | `true` or `false` | Scores creatures of one shape together. |

## `squashEffectiveness`

Favours the activations that have worked.

| Option               | Default | Takes             | What it does                                      |
| -------------------- | ------- | ----------------- | ------------------------------------------------- |
| `enabled`            | `true`  | `true` or `false` | Whether it does.                                  |
| `minSamples`         | `20`    | whole, 1 or more  | Tries before an activation is judged.             |
| `explorationWeight`  | `0.2`   | 0 to 1            | How often one is picked at random all the same.   |
| `emaAlpha`           | `0.2`   | above 0, up to 1  | How much the latest try counts.                   |
| `boltzmannBeta`      | `25`    | 0 or more         | How strongly the better one is favoured.          |
| `fanInLowThreshold`  | `3`     | whole, 1 or more  | Inputs up to which a neuron counts as having few. |
| `fanInHighThreshold` | `8`     | whole, 2 or more  | Inputs from which it counts as having many.       |

## `squashBudget`

Which activations may be used.

| Option              | Default | Takes                         | What it does                                            |
| ------------------- | ------- | ----------------------------- | ------------------------------------------------------- |
| `allowedSquashes`   | `[]`    | activation names              | The only ones allowed. Empty allows all.                |
| `squashWeights`     | `{}`    | a number from 0 for each name | How often each is picked, against 1 for the rest.       |
| `fixedOutputSquash` | `""`    | an activation name            | The activation of every output. Empty lets them change. |

## `fitnessSharing`

Shares the places in a generation among species.

| Option            | Default | Takes             | What it does                    |
| ----------------- | ------- | ----------------- | ------------------------------- |
| `enabled`         | `true`  | `true` or `false` | Whether it does.                |
| `minSpeciesSlots` | `1`     | whole, 0 or more  | Places that every species gets. |

## `speciesStagnation`

What happens to a species that has stopped improving.

| Option             | Default | Takes             | What it does                         |
| ------------------ | ------- | ----------------- | ------------------------------------ |
| `enabled`          | `true`  | `true` or `false` | Whether anything does.               |
| `haltWindow`       | `15`    | whole, 1 or more  | Generations until it stops breeding. |
| `extinctionWindow` | `25`    | whole, 1 or more  | Generations until it is dropped.     |

## `compatibilityGating`

Favours fathers that are like the mother.

| Option     | Default | Takes             | What it does                                    |
| ---------- | ------- | ----------------- | ----------------------------------------------- |
| `enabled`  | `true`  | `true` or `false` | Whether it does.                                |
| `power`    | `1.5`   | 0 or more         | How strongly.                                   |
| `maxDraws` | `3`     | whole, 1 or more  | Fathers turned down before one is taken anyway. |

## `selectionPressure`

How strongly good scores are favoured as parents.

| Option                           | Default | Takes             | What it does                                         |
| -------------------------------- | ------- | ----------------- | ---------------------------------------------------- |
| `power`                          | `4`     | above 0           | For `POWER` selection: more favours the best harder. |
| `tournamentSize`                 | `5`     | whole, 1 or more  | Creatures in one tournament.                         |
| `tournamentProbability`          | `0.5`   | 0 to 1            | How likely the best of them is to win.               |
| `adaptiveTournament`             | `true`  | `true` or `false` | Whether tournaments grow with the population.        |
| `adaptiveTournamentMinSize`      | `3`     | whole, 1 or more  | The smallest that they get.                          |
| `adaptiveTournamentSqrtExponent` | `0.5`   | above 0           | The power of the population's size that they follow. |
| `adaptiveTournamentCapFraction`  | `0.1`   | above 0, up to 1  | The most of the population that one takes.           |

## Each of `outputRanges`

What an output may be before the score suffers.

| Option          | Default | Takes     | What it does                                  |
| --------------- | ------- | --------- | --------------------------------------------- |
| `min`           | `0`     | a number  | The least.                                    |
| `max`           | `0`     | a number  | The most.                                     |
| `penaltyWeight` | `1`     | 0 or more | How much each unit outside adds to the error. |
