# 📦 Who uses each export of `mod.ts` (Issue #4451)

This is the full list behind [RUST_LIBRARY.md](../RUST_LIBRARY.md): every name
that [`mod.ts`](../../mod.ts) exports, and which public repository of the family
imports it. It was counted on 28 December 2026 at commit `f525498`.

`mod.ts` has 114 export statements. They export 252 names, 117 of them types.

| Status        | Exports | Meaning                                                            |
| ------------- | ------- | ------------------------------------------------------------------ |
| Used          | 20      | Imported by code in another public family repository               |
| Own code only | 5       | Imported by this repository's own `src/` or `scripts/`, not others |
| Test only     | 76      | Imported by tests, benchmarks or parity checks only                |
| Unused        | 151     | Imported by no code or test; 66 of them appear in documentation    |

## How it was counted

- All 14 public `NEAT-AI*` repositories were read at the head of `Develop`. An
  import counts when it names `@stsoftware/neat-ai`, or `mod.ts` itself inside
  this repository. TypeScript inside a Rust test counts as a test.
- An import inside a fenced example in a Markdown file counts as documentation,
  not as use.
- An unused **type** does not mean that the option behind it is unused. A caller
  can pass `racing: { … }` without importing `RacingConfig`.
- Only public repositories were read. A private program may use a name that is
  marked unused here. Check its imports against this list before a name is
  dropped.

## Used (20)

Imported by code that ships in a public family repository other than this one.

| Export                                | Kind  | Where                                                                                                                                                                                                                                                          |
| ------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Creature`                            | value | NEAT-AI-Examples: `.oss-scanner`, `adaptive_mutation`, `cart_pole` and 24 more folders; NEAT-AI-Forests (parity test): `forests/tests/ts_parity.rs`; NEAT-AI-Predict (parity test): `parity/parity.ts`; NEAT-AI-Refinery (parity test): `parity/evolve_dir.ts` |
| `DatasetFactoryOptions`               | type  | NEAT-AI-Examples: `adaptive_mutation`, `crossover`, `discovery_at_scale` and 5 more folders                                                                                                                                                                    |
| `EpisodeAdapter`                      | value | NEAT-AI-Examples: `cart_pole`, `lunar_lander`, `maze_navigation` and 4 more folders                                                                                                                                                                            |
| `StepResult`                          | type  | NEAT-AI-Examples: `cart_pole`, `lunar_lander`, `maze_navigation` and 4 more folders                                                                                                                                                                            |
| `EvolveRLOptions`                     | type  | NEAT-AI-Examples: `cart_pole`, `lunar_lander`, `maze_navigation` and 3 more folders                                                                                                                                                                            |
| `EvolveRLMilestone`                   | type  | NEAT-AI-Examples: `cart_pole`, `lunar_lander`, `maze_navigation` and 3 more folders                                                                                                                                                                            |
| `CreatureExport`                      | type  | NEAT-AI-Examples: `adaptive_mutation`, `cart_pole`, `common` and 19 more folders                                                                                                                                                                               |
| `CreatureUtil`                        | value | NEAT-AI-Examples: `common`, `crispr_injection`, `crossover` and 2 more folders                                                                                                                                                                                 |
| `NeatOptions`                         | type  | NEAT-AI-Examples: `adaptive_mutation`, `crispr_injection`, `crossover` and 14 more folders                                                                                                                                                                     |
| `NeuronExport`                        | type  | NEAT-AI-Examples: `common`                                                                                                                                                                                                                                     |
| `SynapseExport`                       | type  | NEAT-AI-Examples: `common`                                                                                                                                                                                                                                     |
| `alternativeSquashes`                 | value | NEAT-AI-Examples: `intelligent_design`, `stock_market`                                                                                                                                                                                                         |
| `combineImprovements`                 | value | NEAT-AI-Examples: `intelligent_design`, `mnist_classification`, `stock_market`                                                                                                                                                                                 |
| `safeWriteJson`                       | value | NEAT-AI-Examples: `adaptive_mutation`, `cart_pole`, `common` and 19 more folders                                                                                                                                                                               |
| `scanForSquashImprovements`           | value | NEAT-AI-Examples: `intelligent_design`, `mnist_classification`, `stock_market`                                                                                                                                                                                 |
| `setMaxCachedWasmCreatureActivations` | value | NEAT-AI-Examples: `mnist_classification`                                                                                                                                                                                                                       |
| `createSeededRng`                     | value | NEAT-AI-Examples: `adaptive_mutation`, `crossover`, `discovery_at_scale` and 4 more folders                                                                                                                                                                    |
| `setRandomNumberGenerator`            | value | NEAT-AI-Examples: `adaptive_mutation`, `crossover`, `discovery_at_scale` and 4 more folders                                                                                                                                                                    |
| `TrainingEvent`                       | type  | NEAT-AI-Examples: `mnist_classification`                                                                                                                                                                                                                       |
| `foldTracedConstantsIndexed`          | value | NEAT-AI-Examples: `neuron_pruning`                                                                                                                                                                                                                             |

## Own code only (5)

Imported from `mod.ts` by this repository's own `src/` or `scripts/`, and by no other public repository's code. The name moves with the code around it; no outside caller needs it.

| Export            | Kind  | Where                          |
| ----------------- | ----- | ------------------------------ |
| `CreatureTrace`   | type  | `src/compact/CompactUnused.ts` |
| `Selection`       | value | `src/breed/ParentSelection.ts` |
| `Mutation`        | value | `src/NEAT/Mutator.ts`          |
| `CrisprInterface` | type  | `src/config/NeatArguments.ts`  |
| `Upgrade`         | value | `src/reconstruct/CRISPR.ts`    |

## Test only (76)

Imported only by tests, benchmarks or parity checks.

| Export                                | Kind  | Where                                                                                                                                               |
| ------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `creatureForProblem`                  | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `DEAD_FEATURE_VARIANCE_THRESHOLD`     | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `HIGH_DIMENSIONAL_INPUT_THRESHOLD`    | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `scanTrainingData`                    | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `ProblemSpec`                         | type  | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `DEFAULT_MAX_STEPS`                   | value | `test/PublicExports_RL_test.ts`                                                                                                                     |
| `DEFAULT_WALL_CLOCK_MS`               | value | `test/PublicExports_RL_test.ts`                                                                                                                     |
| `EpisodeResult`                       | type  | `test/PublicExports_RL_test.ts`                                                                                                                     |
| `createNeatConfig`                    | value | `test/docs/ConfigDocsExports.ts`, `test/docs/GpuAccelerationDoc.ts` and 2 more                                                                      |
| `NeatConfig`                          | type  | `test/docs/ConfigDocsExports.ts`                                                                                                                    |
| `calculateOutputRangePenalty`         | value | `test/docs/ApiReferenceSourceFacts.ts`                                                                                                              |
| `MCMCConfig`                          | type  | `test/config/MCMCConfigDocumentation.ts`                                                                                                            |
| `RequiredMCMCConfig`                  | type  | `test/config/MCMCConfigDocumentation.ts`                                                                                                            |
| `DEFAULT_MCMC_CONFIG`                 | value | `test/config/MCMCConfigDocumentation.ts`                                                                                                            |
| `RequiredSelectionPressureConfig`     | type  | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `DEFAULT_SELECTION_PRESSURE_CONFIG`   | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `CostInterface`                       | type  | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `Costs`                               | value | `test/architecture/PublicAPI.ts`, `test/costs/CostAggregation.ts` and 3 more; NEAT-AI-Examples: `mnist_classification/mnist_classification_test.ts` |
| `costNameToTaskDescriptor`            | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `OTHER_COST_NAME`                     | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `OTHER_TASK_DESCRIPTOR`               | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `CostRange`                           | type  | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `CostTopology`                        | type  | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `TaskDescriptor`                      | type  | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `CRISPR`                              | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `CrisprError`                         | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `DatasetError`                        | value | `test/architecture/FitnessCorpusProvenance.ts`, `test/architecture/PublicAPI.ts`                                                                    |
| `assertFitnessCorpusSampleRate`       | value | `test/architecture/FitnessCorpusProvenance.ts`                                                                                                      |
| `readFitnessCorpusProvenance`         | value | `test/architecture/FitnessCorpusProvenance.ts`                                                                                                      |
| `RustTrainDirError`                   | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `RustTrainDirErrorReason`             | type  | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `WorkerInitFailedError`               | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `randomConnectMissing`                | value | `test/architecture/PublicAPI.ts`, `test/docs/CreatureApiSerialisationClaims.ts` and 1 more                                                          |
| `normaliseCreatureExport`             | value | `test/docs/ModExportBanners.ts`                                                                                                                     |
| `clearStaleSynapseRoles`              | value | `test/architecture/IfSquashChangeClearsRoles.ts`                                                                                                    |
| `corePruneNeuron`                     | value | `test/wasm/PublicPruneNeuron.ts`                                                                                                                    |
| `PruneNeuronOutcome`                  | type  | `test/wasm/PublicPruneNeuron.ts`                                                                                                                    |
| `PruneNeuronStats`                    | type  | `test/wasm/PublicPruneNeuron.ts`                                                                                                                    |
| `WasmError`                           | value | `test/wasm/PublicPruneNeuron.ts`                                                                                                                    |
| `formatErrorDelta`                    | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `formatPercentWithSignificantDigits`  | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `getGpuBackendInfo`                   | value | `test/docs/GpuAccelerationDoc.ts`                                                                                                                   |
| `checkDiskSpace`                      | value | `test/docs/DiscoveryReferenceSymbols.ts`                                                                                                            |
| `estimateRequiredDiskSpaceMB`         | value | `test/docs/DiscoveryReferenceSymbols.ts`                                                                                                            |
| `logDiscoveryDiskUsage`               | value | `test/docs/DiscoveryReferenceSymbols.ts`                                                                                                            |
| `preFlightDiskSpaceCheck`             | value | `test/docs/DiscoveryReferenceSymbols.ts`                                                                                                            |
| `canAdoptSquash`                      | value | `test/intelligentDesign/Exports.ts`                                                                                                                 |
| `squashSubstitutionBlockedReason`     | value | `test/intelligentDesign/Exports.ts`                                                                                                                 |
| `STRUCTURALLY_CONSTRAINED_SQUASHES`   | value | `test/intelligentDesign/Exports.ts`                                                                                                                 |
| `IntelligentDesignWorkerHandler`      | value | `test/intelligentDesign/Exports.ts`                                                                                                                 |
| `DEFAULT_PLATEAU_DETECTION`           | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `detectPlateau`                       | value | `test/docs/ApiReferenceSourceFacts.ts`                                                                                                              |
| `PlateauDetector`                     | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `RequiredPlateauDetectionConfig`      | type  | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `getMaxCachedWasmCreatureActivations` | value | `test/docs/RootImportSpecifiers.ts`                                                                                                                 |
| `getCacheStats`                       | value | `test/docs/ApiReferenceSourceFacts.ts`, `test/docs/PerformanceGuide.ts`                                                                             |
| `setDistanceCacheMaxSize`             | value | `test/breed/DistanceCache.ts`, `test/docs/PerformanceTuningPublicApi.ts`                                                                            |
| `fetchWasmForWorkers`                 | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `loadWasmActivationInitPayloadAsync`  | value | `test/wasm/JsrWorkerInitDocumented.ts`                                                                                                              |
| `initialiseWasmActivationFromPayload` | value | `test/docs/ApiReferenceSourceFacts.ts`                                                                                                              |
| `createConsoleLogger`                 | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `getLogger`                           | value | `test/architecture/PublicAPI.ts`, `test/docs/AgentsLoggingExample.ts` and 1 more                                                                    |
| `setLogger`                           | value | `test/architecture/PublicAPI.ts`, `test/docs/AgentsLoggingExample.ts` and 1 more                                                                    |
| `SILENT_LOGGER`                       | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `Logger`                              | type  | `test/architecture/PublicAPI.ts`, `test/docs/AgentsLoggingExample.ts`                                                                               |
| `LogLevel`                            | type  | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `createUnseededRng`                   | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `getRandomNumberGenerator`            | value | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `RandomNumberGenerator`               | type  | `test/architecture/PublicAPI.ts`                                                                                                                    |
| `DISCOVERY_FOCUSED_PRESET`            | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `FAST_CONVERGENCE_PRESET`             | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `LARGE_NETWORK_PRESET`                | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `MEMORY_CONSTRAINED_PRESET`           | value | `test/docs/ApiReferenceExports.ts`                                                                                                                  |
| `QUICK_START_PRESET`                  | value | `test/docs/ApiReferenceExports.ts`, `test/docs/ConfigDocsExports.ts`                                                                                |
| `exportCheckpoint`                    | value | `test/docs/ApiReferenceSourceFacts.ts`                                                                                                              |
| `refitFrozenCandidates`               | value | `test/transfer/FrozenRefit.ts`                                                                                                                      |

## Unused (151)

Not imported by any code or test. Some are named in an example in the documentation, and the last column says where.

| Export                                  | Kind  | Where                                                             |
| --------------------------------------- | ----- | ----------------------------------------------------------------- |
| `CURRENT_CREATURE_SEMANTIC_VERSION`     | value | no import found                                                   |
| `exportSnapshotJSON`                    | value | documented in `docs/api/CREATURE.md`                              |
| `creatureForDataset`                    | value | documented in `docs/api/CREATURE.md`                              |
| `pickHiddenCapacity`                    | value | no import found                                                   |
| `pickOutputSquashForProblem`            | value | no import found                                                   |
| `rescaleWeightsForInit`                 | value | no import found                                                   |
| `targetInitStddev`                      | value | no import found                                                   |
| `DatasetScan`                           | type  | documented in `docs/api/CREATURE.md`                              |
| `NumericRange`                          | type  | documented in `docs/api/CREATURE.md`                              |
| `TruncationReason`                      | type  | no import found                                                   |
| `PhaseTimingTotals`                     | type  | no import found                                                   |
| `EvolveResult`                          | type  | no import found                                                   |
| `EvolveRunStatistics`                   | type  | no import found                                                   |
| `HardwareDescriptors`                   | type  | no import found                                                   |
| `OptionsEcho`                           | type  | no import found                                                   |
| `ScoreImprovementMilestone`             | type  | no import found                                                   |
| `ScoreImprovementMilestones`            | type  | no import found                                                   |
| `TrainingOutcomeTotals`                 | type  | no import found                                                   |
| `EpisodeTrialsEvent`                    | type  | no import found                                                   |
| `defaultRewardToError`                  | value | no import found                                                   |
| `NeatOptionsInput`                      | type  | documented in `docs/api/CONFIGURATION.md`                         |
| `OutputRange`                           | type  | no import found                                                   |
| `RequiredOutputRange`                   | type  | no import found                                                   |
| `DEFAULT_OUTPUT_RANGE_PENALTY_WEIGHT`   | value | no import found                                                   |
| `RequiredRustScorerConfig`              | type  | no import found                                                   |
| `RustScorerConfig`                      | type  | no import found                                                   |
| `RacingConfig`                          | type  | no import found                                                   |
| `RequiredRacingConfig`                  | type  | no import found                                                   |
| `RankedTrainingCandidate`               | type  | no import found                                                   |
| `selectRankedTrainingCandidates`        | value | no import found                                                   |
| `assertExactScore`                      | value | no import found                                                   |
| `EXACT_SCORE_FIDELITY`                  | value | no import found                                                   |
| `isExactScore`                          | value | no import found                                                   |
| `markScoreFidelity`                     | value | no import found                                                   |
| `partialCorpusFidelity`                 | value | no import found                                                   |
| `refreshExactScoreFidelity`             | value | no import found                                                   |
| `SCORE_FIDELITY_TAG`                    | value | no import found                                                   |
| `scoreFidelity`                         | value | no import found                                                   |
| `ScoreFidelityErrorReason`              | type  | no import found                                                   |
| `ScoreFidelityError`                    | value | no import found                                                   |
| `DiversityAwareMCMCConfig`              | type  | no import found                                                   |
| `RequiredDiversityAwareMCMCConfig`      | type  | no import found                                                   |
| `DEFAULT_DIVERSITY_AWARE_MCMC_CONFIG`   | value | no import found                                                   |
| `SelectionPressureConfig`               | type  | no import found                                                   |
| `ParallelEvaluationConfig`              | type  | no import found                                                   |
| `RequiredParallelEvaluationConfig`      | type  | no import found                                                   |
| `DEFAULT_PARALLEL_EVALUATION_CONFIG`    | value | no import found                                                   |
| `DescriptorCostName`                    | type  | documented in `docs/api/COSTS_AND_ACTIVATIONS.md`                 |
| `OutputSquashFamily`                    | type  | documented in `docs/api/COSTS_AND_ACTIVATIONS.md`                 |
| `CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX` | value | documented in `docs/CRISPR_GUIDE.md`, `docs/api/CREATURE.md`      |
| `FROM_RELATIVE_DEMOTED_OUTPUT`          | value | documented in `docs/CRISPR_GUIDE.md`, `docs/api/CREATURE.md`      |
| `CrisprErrorCode`                       | type  | documented in `docs/api/ERRORS.md`                                |
| `BreedExhaustionError`                  | value | documented in `docs/api/ERRORS.md`                                |
| `BreedExhaustionReason`                 | type  | documented in `docs/api/ERRORS.md`                                |
| `DatasetErrorReason`                    | type  | documented in `docs/api/ERRORS.md`                                |
| `DEFAULT_SAMPLE_RATE_SIGMAS`            | value | no import found                                                   |
| `FITNESS_CORPUS_MANIFEST_FILE`          | value | no import found                                                   |
| `FitnessCorpusProvenance`               | type  | no import found                                                   |
| `SampleRateAgreementOptions`            | type  | no import found                                                   |
| `ScorerStrictError`                     | value | no import found                                                   |
| `ScorerStrictReason`                    | type  | no import found                                                   |
| `validateDNA`                           | value | documented in `docs/api/CREATURE.md`                              |
| `TypedTopology`                         | value | documented in `docs/api/CREATURE.md`                              |
| `NormaliseCreatureExportOptions`        | type  | no import found                                                   |
| `normalised`                            | value | documented in `docs/api/CREATURE.md`                              |
| `PruneBiasFold`                         | type  | no import found                                                   |
| `PruneNeuronRefusal`                    | type  | no import found                                                   |
| `PruneNeuronSuccess`                    | type  | no import found                                                   |
| `PruneProxyStats`                       | type  | no import found                                                   |
| `PruneUncompensated`                    | type  | no import found                                                   |
| `PruneWeightShare`                      | type  | no import found                                                   |
| `PruneReport`                           | type  | no import found                                                   |
| `WasmErrorReason`                       | type  | documented in `docs/api/ERRORS.md`                                |
| `DiscoveryEvaluationSummary`            | type  | documented in `docs/api/DISCOVERY.md`                             |
| `GpuBackendInfo`                        | type  | documented in `docs/GPU_ACCELERATION.md`                          |
| `cleanOrphanedDiscoveryDirs`            | value | documented in `docs/api/DISCOVERY.md`                             |
| `forceCleanAllDiscoveryDirs`            | value | documented in `docs/api/DISCOVERY.md`                             |
| `getAvailableDiskSpaceMB`               | value | documented in `docs/api/DISCOVERY.md`                             |
| `measureDirectorySize`                  | value | documented in `docs/api/DISCOVERY.md`                             |
| `DirectorySizeResult`                   | type  | documented in `docs/api/DISCOVERY.md`                             |
| `DiskSpaceCheckResult`                  | type  | documented in `docs/api/DISCOVERY.md`                             |
| `DiskSpaceConfig`                       | type  | documented in `docs/api/DISCOVERY.md`                             |
| `RequiredDiskSpaceConfig`               | type  | documented in `docs/api/DISCOVERY.md`                             |
| `DEFAULT_DISK_SPACE_CONFIG`             | value | documented in `docs/api/DISCOVERY.md`                             |
| `cleanKnowledge`                        | value | documented in `docs/INTELLIGENT_DESIGN.md`, `docs/api/INTEROP.md` |
| `combineKnowledge`                      | value | documented in `docs/INTELLIGENT_DESIGN.md`, `docs/api/INTEROP.md` |
| `getNeuronsToTest`                      | value | documented in `docs/INTELLIGENT_DESIGN.md`, `docs/api/INTEROP.md` |
| `getValidNeuronSquashes`                | value | documented in `docs/INTELLIGENT_DESIGN.md`, `docs/api/INTEROP.md` |
| `makeModifiedCreature`                  | value | documented in `docs/INTELLIGENT_DESIGN.md`, `docs/api/INTEROP.md` |
| `makeModifiedCreatureWithPrevious`      | value | documented in `docs/api/INTEROP.md`                               |
| `safeWriteJsonSync`                     | value | documented in `docs/api/INTEROP.md`                               |
| `shuffle`                               | value | documented in `docs/api/INTEROP.md`                               |
| `BestNeuronSquash`                      | type  | documented in `docs/api/INTEROP.md`                               |
| `TacitKnowledgeMap`                     | type  | documented in `docs/api/INTEROP.md`                               |
| `PlateauDetectionConfig`                | type  | documented in `docs/api/EVOLUTION.md`                             |
| `Species`                               | value | documented in `docs/api/EVOLUTION.md`                             |
| `Genus`                                 | value | documented in `docs/api/EVOLUTION.md`                             |
| `disposeAllCachedWasmActivations`       | value | documented in `docs/api/COMPUTE.md`                               |
| `getCachedWasmActivationCount`          | value | documented in `docs/api/COMPUTE.md`                               |
| `getWasmActivationLruStats`             | value | documented in `docs/api/COMPUTE.md`                               |
| `resetWasmActivationLruStats`           | value | documented in `docs/api/COMPUTE.md`                               |
| `CacheStats`                            | type  | documented in `docs/api/COMPUTE.md`                               |
| `WasmActivationInitPayload`             | type  | documented in `docs/api/COMPUTE.md`                               |
| `WorkerTaskCancelledError`              | value | no import found                                                   |
| `WorkerTaskCancellation`                | type  | no import found                                                   |
| `DiscoveryCompleteEvent`                | type  | documented in `docs/api/CONFIGURATION.md`                         |
| `GenerationCompleteEvent`               | type  | documented in `docs/api/CONFIGURATION.md`                         |
| `MemoryPressureEvent`                   | type  | documented in `docs/api/CONFIGURATION.md`                         |
| `PlateauDetectedEvent`                  | type  | documented in `docs/api/CONFIGURATION.md`                         |
| `SpeciesAdjustedEvent`                  | type  | documented in `docs/api/CONFIGURATION.md`                         |
| `TrainingEventCallback`                 | type  | documented in `docs/api/CONFIGURATION.md`                         |
| `TrainingSkippedEvent`                  | type  | documented in `docs/api/CONFIGURATION.md`                         |
| `MutationAttributionSummary`            | type  | no import found                                                   |
| `MutationDepthBucket`                   | type  | no import found                                                   |
| `MutationMcmcTotals`                    | type  | no import found                                                   |
| `MutationOperatorReport`                | type  | no import found                                                   |
| `MutationOperatorSummary`               | type  | no import found                                                   |
| `ScoreDeltaDistribution`                | type  | no import found                                                   |
| `MULTI_OPERATOR_ATTRIBUTION_NOTE`       | value | no import found                                                   |
| `depthPerNeuron`                        | value | no import found                                                   |
| `probeGradientDepth`                    | value | no import found                                                   |
| `GradientDepthProbeOptions`             | type  | no import found                                                   |
| `GradientDepthProfile`                  | type  | no import found                                                   |
| `SerialChainProfile`                    | type  | no import found                                                   |
| `GradientDepthBucket`                   | type  | no import found                                                   |
| `ZeroGradientCause`                     | type  | no import found                                                   |
| `findSerialChains`                      | value | no import found                                                   |
| `hiddenRunLengthAt`                     | value | no import found                                                   |
| `hiddenRunMembers`                      | value | no import found                                                   |
| `longestSerialChain`                    | value | no import found                                                   |
| `SerialChain`                           | type  | no import found                                                   |
| `SerialChainMember`                     | type  | no import found                                                   |
| `createSeededPopulation`                | value | documented in `docs/api/INTEROP.md`                               |
| `importCheckpoint`                      | value | documented in `docs/api/INTEROP.md`                               |
| `CheckpointExportOptions`               | type  | documented in `docs/api/INTEROP.md`                               |
| `CheckpointImportOptions`               | type  | documented in `docs/api/INTEROP.md`                               |
| `CheckpointInterface`                   | type  | documented in `docs/api/INTEROP.md`                               |
| `CheckpointMetadata`                    | type  | documented in `docs/api/INTEROP.md`                               |
| `FrozenRefitCandidate`                  | type  | no import found                                                   |
| `FrozenRefitTarget`                     | type  | no import found                                                   |
| `PopulationSeedingOptions`              | type  | documented in `docs/api/INTEROP.md`                               |
| `exportTopologyDot`                     | value | documented in `docs/api/INTEROP.md`                               |
| `exportTopologyJson`                    | value | documented in `docs/api/INTEROP.md`                               |
| `TopologyExportJson`                    | type  | documented in `docs/api/INTEROP.md`                               |
| `TopologyExportNode`                    | type  | documented in `docs/api/INTEROP.md`                               |
| `TopologyExportSynapse`                 | type  | documented in `docs/api/INTEROP.md`                               |
| `foldTracedConstants`                   | value | no import found                                                   |
| `TracedConstant`                        | type  | no import found                                                   |
| `TracedConstantFoldRecord`              | type  | no import found                                                   |
| `IndexedTracedConstantsRequest`         | type  | no import found                                                   |
| `IndexedTracedConstantsResult`          | type  | no import found                                                   |
