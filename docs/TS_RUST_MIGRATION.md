# TypeScript ↔ Rust Migration

> **Summary** — Tracks which subsystems live in TypeScript versus Rust /
> WebAssembly (WASM) today, why each move was made, and what is still on the
> roadmap. Companion docs in this cluster:
> [DISCOVERY_GUIDE.md](DISCOVERY_GUIDE.md) (user intro),
> [DISCOVERY_ARCHITECTURE.md](DISCOVERY_ARCHITECTURE.md) (deep dive — TS ↔ Rust
> Foreign Function Interface (FFI) flow), [DISCOVERY_DIR.md](DISCOVERY_DIR.md)
> (on-disk cache layout), [GPU_ACCELERATION.md](GPU_ACCELERATION.md) (wgpu
> backend selection), and the [`docs/README.md`](README.md) topic index.
>
> The external core dependency cluster
> ([CORE_DEPENDENCY_POLICY.md](CORE_DEPENDENCY_POLICY.md),
> [EXTERNAL_NEAT_AI_CORE.md](EXTERNAL_NEAT_AI_CORE.md)) governs how vendored
> Rust artefacts cross into this repository.

## 📐 The policy this ledger follows

The rules a migration must satisfy are family-wide and are defined once, in
[ENGINEERING_PRINCIPLES.md](ENGINEERING_PRINCIPLES.md). This document is the
ledger of what they have already moved, and what is next; the rules themselves
are linked, not copied:

- [Principle 6](ENGINEERING_PRINCIPLES.md#6-migrate-typescript--rust-incrementally-and-finish-each-step)
  — how one capability is migrated, and finished.
- [Principle 7](ENGINEERING_PRINCIPLES.md#7-no-fallback-no-shadow-implementation-no-long-lived-dual-path)
  — what may not survive the cutover.
- [Principle 8](ENGINEERING_PRINCIPLES.md#8-rollback-is-versioning-and-pinning-not-duplicate-code)
  — how a bad migration is rolled back.
- [Principle 9](ENGINEERING_PRINCIPLES.md#9-migrations-are-small-independently-reviewable-and-revertible)
  — how large a single migration may be.
- [Principle 2](ENGINEERING_PRINCIPLES.md#2-a-post-release-defect-starts-with-the-smallest-reproducing-test)
  — what a defect found after the move starts with.

The gate that authorises the deletion step is [PARITY_GATE.md](PARITY_GATE.md);
the pin that makes the rollback possible is
[CORE_DEPENDENCY_POLICY.md](CORE_DEPENDENCY_POLICY.md).

## 📖 Overview

NEAT-AI began as a single TypeScript runtime. Over the past two years the
numerically heavy paths have moved into Rust — compiled either to WASM
(in-process) or to a native shared library reached via Deno FFI (the Rust
**Discovery** extension). This document is the migration ledger: what moved,
when, and which Pull Request (PR) carried it across.

The performance research series (#1630–#1633, #1639, #1642) measured TypeScript
callers crossing into WASM, including the cost of packing JavaScript objects.
Those measurements remain historical evidence, not a reason to retain TypeScript
permanently. With a Rust caller and Rust-owned creature state, that
TypeScript–WASM crossing disappears. The full migration is tracked by
[#4449](https://github.com/stSoftwareAU/NEAT-AI/issues/4449).

## 🦀 Where things live today (December 2026)

This inventory covers all 39 folders below `src/`, including nested folders; the
root files have an additional row. Rows describe files directly in each folder,
with nested folders listed separately. **Mixed** means the computation and its
TypeScript caller have different owners; a bridge is not a second implementation
of the computation. Evidence links point to production paths in this checkout.
Migration numbers refer to the planned steps below, not work already delivered
by this documentation change. Which repository each step lands in is decided in
[RUST_LIBRARY.md](RUST_LIBRARY.md) (#4451).

| Folder                                            | Current implementation owner and evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Remaining TypeScript responsibility → migration step                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/` (root files)                               | Mixed: [Creature](../src/Creature.ts), [Costs](../src/Costs.ts) and public option types are TypeScript facades over the paths below. [Global accessors](../src/globalAccessors.ts) read and write the per-isolate WASM auto-initialisation and debug flags.                                                                                                                                                                                                                                                                                                                                                | Creature facade → #4452; cost registry → #4456; evolution entry points → #4457; debug flag → #4457; WASM auto-initialisation flag → #4458; package facade retirement → #4458, following the public interface in [RUST_LIBRARY.md](RUST_LIBRARY.md).                                                                                                         |
| `src/NEAT`                                        | TypeScript: [generation loop](../src/NEAT/NeatEvolution.ts), [mutation scheduling](../src/NEAT/Mutator.ts), species, budgets and acceptance. Calls Rust-backed scoring, training and compaction.                                                                                                                                                                                                                                                                                                                                                                                                           | Options, species, budgets, scheduling, diagnostics and loop → #4457; breeding → #4454.                                                                                                                                                                                                                                                                      |
| `src/architecture`                                | Mixed: [validation](../src/architecture/CreatureValidate.ts), [topology queries](../src/architecture/TypedTopology.ts), [score maths](../src/architecture/Score.ts) and [frozen checks](../src/architecture/FrozenStructure.ts) call core/WASM; [training](../src/architecture/Training.ts) calls native Rust. [Offspring](../src/architecture/Offspring.ts) gets the child from core and checks that it compiles. Creature objects, dataset I/O and [fitness scheduling](../src/architecture/Fitness.ts) are TypeScript.                                                                                  | Model, JSON, host-only validation and repair → #4452; offspring → #4454; dataset/training adapters → #4456; fitness, deduplication and elitism → #4457.                                                                                                                                                                                                     |
| `src/architecture/ErrorGuidedStructuralEvolution` | Mixed: [RustDiscoveryOperations](../src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts) calls native Discovery for Parquet recording, GPU analysis and focus ranking; [recording](../src/architecture/ErrorGuidedStructuralEvolution/DiscoverStructureRecording.ts) calls core's WASM error recorder; what it finds becomes candidates in the `neat-ai` crate.                                                                                                                                                                                                                     | Sample loop, focus policy, FFI transport and lifecycle → #4455.                                                                                                                                                                                                                                                                                             |
| `src/architecture/training`                       | Mixed: the `neat-ai` crate ([training](../neat-ai/src/training/)) owns the orchestration policy (#4489). NEAT-AI-Backpropagation owns the epoch loop, called through [NativeBackpropLibrary](../src/architecture/training/NativeBackpropLibrary.ts); [TrainingLoop](../src/architecture/training/TrainingLoop.ts) defines its result type.                                                                                                                                                                                                                                                                 | Adapters only: [policy calls](../src/architecture/training/RustTrainingPolicy.ts), [engine bridge](../src/architecture/training/RustTrainDirBridge.ts), [setup](../src/architecture/training/TrainingSetup.ts) and [teardown](../src/architecture/training/TrainingTeardown.ts). Loading the engine moves with #4456; the loop that calls training → #4457. |
| `src/blackbox`                                    | TypeScript: [fine tuning](../src/blackbox/FineTune.ts), population tuning, retries and memetic updates; compaction delegates to core.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Fine tuning and memetic search → #4456; persisted memetic representation → #4452.                                                                                                                                                                                                                                                                           |
| `src/breed`                                       | Mixed: TypeScript [Breed](../src/breed/Breed.ts), candidate pools, caches and parallel dispatch. [Compatibility](../src/breed/GeneticCompatibility.ts), [alignment](../src/breed/Father.ts), crossover and [parent selection](../src/wasm/WasmParentChoice.ts) run in core.                                                                                                                                                                                                                                                                                                                                | Loop and dispatch → #4454. The [ranking cache](../src/breed/FatherSelectionCache.ts) stays: it still makes father selection three times faster (#4480).                                                                                                                                                                                                     |
| `src/cache`                                       | TypeScript: [cache statistics](../src/cache/getCacheStats.ts) aggregates distance, compilation and activation cache counters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Breeding-cache diagnostics → #4454; remaining runtime diagnostics → #4457; obsolete WASM-only surfaces → #4458.                                                                                                                                                                                                                                             |
| `src/compact`                                     | Mixed: [CompactCreature](../src/compact/CompactCreature.ts), [CompactUnused](../src/compact/CompactUnused.ts) and [CoreGraphAdapter](../src/compact/CoreGraphAdapter.ts) call core/WASM for graph rewrites. See [cutover](COMPACTION_RUST_CUTOVER.md).                                                                                                                                                                                                                                                                                                                                                     | Request packing, UUID conversion, hydration, tags/memetic cleanup → #4452; [variant selection](../src/compact/CompactVariants.ts) and [worker dispatch](../src/compact/OffThreadCompaction.ts) move with training/evolution callers → #4456/#4457.                                                                                                          |
| `src/config`                                      | TypeScript: [NeatConfig](../src/config/NeatConfig.ts), options, validation and environment resolution.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Training options → #4456; evolution options, names, defaults and checks → #4457.                                                                                                                                                                                                                                                                            |
| `src/config/parsers`                              | TypeScript: [runtime](../src/config/parsers/RuntimeParsers.ts), population, mutation, discovery, selection, regularisation and training parsers.                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Training parser → #4456; shared evolution option parsing → #4457.                                                                                                                                                                                                                                                                                           |
| `src/costs`                                       | Rust through core/WASM (#4487): [each record's error](../src/costs/BuiltInCost.ts), the dataset figure, [descriptors](../src/costs/CostTaskDescriptor.ts), default output squash, early stop, the champion rule and [output-weight rules](../src/costs/OutputWeights.ts). TypeScript keeps the names, types and error wording.                                                                                                                                                                                                                                                                             | [Custom costs](../src/Costs.ts) and the cost API → #4458.                                                                                                                                                                                                                                                                                                   |
| `src/creature`                                    | Mixed: [activation](../src/creature/CreatureActivation.ts) delegates to WASM; [serialization](../src/creature/CreatureSerialization.ts), [mutation orchestration](../src/creature/CreatureMutation.ts), [training/evolution](../src/creature/CreatureTraining.ts) and [episodes](../src/creature/EpisodeRunner.ts) are TypeScript.                                                                                                                                                                                                                                                                         | Model/JSON → #4452; mutation wrapper → #4453; training wrapper → #4456; evolution/checkpoints/statistics → #4457. Reinforcement learning is separately planned under #4457.                                                                                                                                                                                 |
| `src/discovery`                                   | Mixed: the [failure](../src/discovery/FailureCache.ts) and [success](../src/discovery/SuccessCache.ts) caches, their keys, index and eviction, and the [choice of candidates](../src/discovery/CandidateFiltering.ts), are Rust, in the [`neat-ai` crate](RUST_LIBRARY.md). Building/application, [runner](../src/discovery/DiscoveryRunner.ts), replay and scoring orchestration are TypeScript. Uses native analysis and Rust-backed evaluation.                                                                                                                                                         | Candidate building, then runner/replay → #4455; maintain shared cache formats during coexistence.                                                                                                                                                                                                                                                           |
| `src/errors`                                      | TypeScript: [typed validation](../src/errors/ValidationError.ts), configuration, worker and native-boundary errors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Model error contract → #4452; capability errors → #4453–#4457 with their callers; obsolete bridge errors → #4458.                                                                                                                                                                                                                                           |
| `src/intelligentDesign`                           | TypeScript: [squash search](../src/intelligentDesign/ImproveSquash.ts), candidate evaluation, safe writes and orchestration. Numerical evaluation uses the activation/scoring paths above.                                                                                                                                                                                                                                                                                                                                                                                                                 | Intelligent Design (activation-function search) → #4456.                                                                                                                                                                                                                                                                                                    |
| `src/intelligentDesign/workers`                   | TypeScript: [WorkerProcessor](../src/intelligentDesign/workers/WorkerProcessor.ts), handler, response protocol and mock adapter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Search worker orchestration → #4456; obsolete worker adapters → #4458.                                                                                                                                                                                                                                                                                      |
| `src/intelligentDesign/workers/deno`              | TypeScript: [worker entry point](../src/intelligentDesign/workers/deno/worker.ts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Replace search worker entry with Rust execution → #4456; retire Deno entry → #4458.                                                                                                                                                                                                                                                                         |
| `src/methods`                                     | TypeScript: [selection descriptors](../src/methods/Selection.ts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Breeding selection → #4454; evolution use/configuration → #4457.                                                                                                                                                                                                                                                                                            |
| `src/methods/activations`                         | Mixed: [registry](../src/methods/activations/Activations.ts), interfaces and type guards are TypeScript; [gradient blocking](../src/methods/activations/GradientBlocking.ts) calls WASM derivatives.                                                                                                                                                                                                                                                                                                                                                                                                       | Registry/model metadata → #4452; training gradient policy → #4456.                                                                                                                                                                                                                                                                                          |
| `src/methods/activations/aggregate`               | Mixed: [IF](../src/methods/activations/aggregate/IF.ts), MINIMUM and MAXIMUM retain TypeScript topology repair; forward/trace evaluation is core/WASM. [RunnerUpProximity](../src/methods/activations/aggregate/RunnerUpProximity.ts) is a TypeScript helper.                                                                                                                                                                                                                                                                                                                                              | Repair → #4452; remaining training helpers → #4456.                                                                                                                                                                                                                                                                                                         |
| `src/methods/activations/types`                   | Mixed: [scalar classes](../src/methods/activations/types/LOGISTIC.ts) hold TypeScript names/ranges; scalar maths calls [ActivationMethods](../src/wasm/ActivationMethods.ts). Its `StdInverse` forward squash still uses TypeScript f64 for precision.                                                                                                                                                                                                                                                                                                                                                     | Metadata → #4452; remaining scalar bridge/precision contract → #4456; retire adapters → #4458.                                                                                                                                                                                                                                                              |
| `src/multithreading`                              | TypeScript: [WorkerPool](../src/multithreading/WorkerPool.ts), evaluation scheduling and work stealing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Thread-based evolution scheduling → #4457; remove obsolete worker machinery → #4458.                                                                                                                                                                                                                                                                        |
| `src/multithreading/episode`                      | TypeScript: [episode worker](../src/multithreading/episode/episodeWorker.ts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Reinforcement-learning migration to be separately planned by #4457; retire only after that work and consumer cutovers, under #4458.                                                                                                                                                                                                                         |
| `src/multithreading/workers`                      | Mixed: TypeScript [WorkerProcessor](../src/multithreading/workers/WorkerProcessor.ts) dispatches evaluation, training, breeding, discovery and core compaction; native/WASM libraries own their computations.                                                                                                                                                                                                                                                                                                                                                                                              | Capability dispatch → #4454/#4455/#4456; shared scheduling/protocol → #4457; obsolete adapters → #4458.                                                                                                                                                                                                                                                     |
| `src/multithreading/workers/deno`                 | TypeScript: [worker entry point](../src/multithreading/workers/deno/worker.ts), message loop and training-log relay.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Replace worker execution → #4457; retire Deno entry → #4458.                                                                                                                                                                                                                                                                                                |
| `src/mutate`                                      | Rust: [MutationTurn](../src/mutate/MutationTurn.ts) hands a creature's whole turn to core's `mutate_creature_turn`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Port complete; retire the adapter → #4458.                                                                                                                                                                                                                                                                                                                  |
| `src/neuron`                                      | TypeScript: [serialization](../src/neuron/NeuronSerialization.ts) and [topology repair](../src/neuron/NeuronTopology.ts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Neuron model, stable UUIDs and repair → #4452.                                                                                                                                                                                                                                                                                                              |
| `src/optimize`                                    | Mixed: [Simplify](../src/optimize/Simplify.ts) delegates graph simplification to core/WASM.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Selection draw, metadata and hydration → #4452/#4456 with model/training callers; obsolete facade → #4458.                                                                                                                                                                                                                                                  |
| `src/presets`                                     | TypeScript: [configuration presets](../src/presets/Presets.ts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Preserve supported preset values/options → #4457.                                                                                                                                                                                                                                                                                                           |
| `src/propagate`                                   | Mixed: [elastic distribution](../src/propagate/ElasticDistribution.ts) calls WASM; [synthetic-synapse removal](../src/propagate/RemoveSyntheticSynapses.ts) calls core compaction after training, except when the run is past its deadline; the training options, neurons' depths, [serial chains](../src/propagate/SerialChains.ts), synthetic synapses and the [gradient depth probe](../src/propagate/GradientDepthProbe.ts) call core through [WasmTrainingSupport](../src/wasm/WasmTrainingSupport.ts); range/error helpers and synapse state remain TypeScript. Backpropagation computation is Rust. | Remaining training configuration, state and graph helpers → #4456.                                                                                                                                                                                                                                                                                          |
| `src/propagate/sparse`                            | TypeScript: [sparse configuration](../src/propagate/sparse/SparseConfig.ts), neuron selection and [path traversal](../src/propagate/sparse/CalculatePathsToOutput.ts).                                                                                                                                                                                                                                                                                                                                                                                                                                     | Sparse training support → #4456; distinguish this API from native trainDir option eligibility.                                                                                                                                                                                                                                                              |
| `src/reconstruct`                                 | TypeScript: [CRISPR](../src/reconstruct/CRISPR.ts) graph edits, connection repair, DNA validation and upgrade; finalisation calls core.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Model/repair/upgrade helpers → #4452; CRISPR application and scheduling → #4457.                                                                                                                                                                                                                                                                            |
| `src/repair`                                      | Mixed: TypeScript [targeted repair](../src/repair/TargetedRepair.ts), [verification](../src/repair/VerifiedRepair.ts) and audit; uses core validation and narrow graph removal.                                                                                                                                                                                                                                                                                                                                                                                                                            | Remaining repair rules and audit contract → #4452.                                                                                                                                                                                                                                                                                                          |
| `src/score`                                       | Mixed: [RustScorerBridge](../src/score/RustScorerBridge.ts) and [batch bridge](../src/score/BatchRustScorerBridge.ts) invoke native NEAT-AI-scorer; TypeScript owns process transport, eligibility, racing and reconciliation.                                                                                                                                                                                                                                                                                                                                                                             | Evaluation/scorer orchestration → #4457; the `neat-ai` crate then calls the scorer directly, and unused process adapters retire → #4458.                                                                                                                                                                                                                    |
| `src/transfer`                                    | Mixed: TypeScript [checkpoints](../src/transfer/Checkpoint.ts), freeze targets and population seeding; [FrozenRefit](../src/transfer/FrozenRefit.ts) delegates numerical refitting to core/WASM.                                                                                                                                                                                                                                                                                                                                                                                                           | Checkpoint/model/frozen representation → #4452; refit caller → #4456; population seeding → #4457.                                                                                                                                                                                                                                                           |
| `src/upgrade`                                     | TypeScript: [load-time upgrade](../src/upgrade/Upgrade.ts) and semantic-version validation, calling core-backed validation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Load/upgrade contract → #4452.                                                                                                                                                                                                                                                                                                                              |
| `src/utils`                                       | TypeScript: [random generator](../src/utils/RandomNumberGenerator.ts), [logging](../src/utils/Logger.ts), buffers, hashing, tags, diagnostics and filesystem guards.                                                                                                                                                                                                                                                                                                                                                                                                                                       | Tags/model helpers → #4452; capability helpers → #4453–#4456 with callers; shared runtime services → #4457; unused adapters → #4458.                                                                                                                                                                                                                        |
| `src/wasm`                                        | Mixed: core owns WASM computations; TypeScript [loader](../src/wasm/WasmModuleLoader.ts), compilation/activation caches and [wrappers](../src/wasm/WasmStandaloneFunctions.ts) marshal data. [ActivationMethods](../src/wasm/ActivationMethods.ts) retains `StdInverse` forward f64 maths.                                                                                                                                                                                                                                                                                                                 | Replace model packing → #4452, scalar/training bridge → #4456, runtime caches → #4457; retire obsolete WASM transport/bundle → #4458.                                                                                                                                                                                                                       |
| `src/workers`                                     | TypeScript: [message loop](../src/workers/workerEntryPoint.ts), handlers, slots, heap budgets, heartbeat, cancellation and WASM initialisation/payloads.                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Thread replacement and justified removal of worker-memory guards → #4457; obsolete Deno infrastructure → #4458.                                                                                                                                                                                                                                             |

### Completed computation cutovers and remaining callers

These capability-level entries refine the folder inventory; they do not claim
that a folder containing a Rust bridge has itself migrated completely.

| Capability                                                                           | Computation today                               | TypeScript still owns / evidence                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------ | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Activation and forward/trace pass                                                    | Core/WASM                                       | [CreatureActivation](../src/creature/CreatureActivation.ts) compiles and invokes networks; scalar `StdInverse` forward f64 exception is in [ActivationMethods](../src/wasm/ActivationMethods.ts).                                                                                                  |
| Topological backpropagation and training state                                       | Native NEAT-AI-Backpropagation                  | [Training bridge](../src/architecture/training/RustTrainDirBridge.ts) loads and calls the engine; setup and teardown apply results to the live creature.                                                                                                                                           |
| Training orchestration policy                                                        | `neat-ai` crate                                 | The adapters listed under [Training orchestration](#training-orchestration-4489).                                                                                                                                                                                                                  |
| Elastic error distribution                                                           | Core/WASM                                       | [ElasticDistribution](../src/propagate/ElasticDistribution.ts) packs arrays and copies returned shares.                                                                                                                                                                                            |
| Score formula, magnitude penalties and scans                                         | Core/WASM; native scorer for dataset evaluation | [Score](../src/architecture/Score.ts) maintains cached/incremental statistics; [Fitness](../src/architecture/Fitness.ts) schedules evaluation.                                                                                                                                                     |
| Output-weight numeric validation                                                     | Core/WASM                                       | [OutputWeights](../src/costs/OutputWeights.ts) keeps shape checks and cost policy.                                                                                                                                                                                                                 |
| Built-in costs, aggregation, descriptors, early stop and champion rule               | Core/WASM                                       | [BuiltInCost](../src/costs/BuiltInCost.ts), [CostTaskDescriptor](../src/costs/CostTaskDescriptor.ts) and [the wire words](../src/costs/TaskDescriptorRustWire.ts) only call core.                                                                                                                  |
| Topology validation and cycle detection                                              | Core/WASM                                       | [TypedTopology](../src/architecture/TypedTopology.ts) packs topology; [CreatureValidate](../src/architecture/CreatureValidate.ts) also checks host-only object/index invariants and rehydrates errors.                                                                                             |
| Discovery error attribution                                                          | Core/WASM `ErrorRecorder`                       | [DiscoverStructureRecording](../src/architecture/ErrorGuidedStructuralEvolution/DiscoverStructureRecording.ts) keeps the sample loop and identity mapping.                                                                                                                                         |
| Discovery Parquet recording, GPU analysis, focus ranking                             | Native NEAT-AI-Discovery                        | [RustDiscoveryOperations](../src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts) transports requests; TypeScript keeps focus policy and candidate processing.                                                                                                              |
| Frozen structure checks / numerical refits                                           | Core/WASM                                       | [FrozenStructure](../src/architecture/FrozenStructure.ts) and [FrozenRefit](../src/transfer/FrozenRefit.ts) keep transport, limits, tags and memetic handling.                                                                                                                                     |
| Hidden-neuron / forward-synapse pruning                                              | Core/WASM                                       | [WasmPruneNeuron](../src/wasm/WasmPruneNeuron.ts) is the public bridge. The `neat-ai` crate calls core itself for discovery's removals.                                                                                                                                                            |
| Training options, depths, serial chains, synthetic synapses, gradient depth probe    | Core/WASM                                       | [WasmTrainingSupport](../src/wasm/WasmTrainingSupport.ts) sends the options and the wiring. The callers in `src/propagate/` put new synapses on the creature and draw the random numbers.                                                                                                          |
| Mutation operators, and the repair after them                                        | Core/WASM `mutate_creature_turn`                | [MutationTurn](../src/mutate/MutationTurn.ts) hands over the live creature, the settings and the random numbers, and puts the answer back on it.                                                                                                                                                   |
| Compaction, merging, simplification and shared graph cleanup                         | Core/WASM                                       | [CompactCreature](../src/compact/CompactCreature.ts), [CoreGraphAdapter](../src/compact/CoreGraphAdapter.ts) and [Simplify](../src/optimize/Simplify.ts) retain transport, hydration and metadata. [COMPACTION_RUST_CUTOVER.md](COMPACTION_RUST_CUTOVER.md) records the completed rewrite cutover. |
| Evolution loop, breeding, mutation scheduling, caches, discovery candidate filtering | TypeScript                                      | Folder rows above assign their migration; none is permanently excluded because of historical WASM overhead.                                                                                                                                                                                        |

### Training orchestration (#4489)

- **Capability owner:** the `neat-ai` crate,
  [`neat-ai/src/training/`](../neat-ai/src/training/). It checks and counts the
  dataset, refuses options the engine does not take (dropout, Muon, recurrent,
  `feedbackLoop`, sparse), resolves `iterations`, `targetError` and
  `trainingSampleRate`, and sets the run's one absolute deadline (also used by
  the scheduler). It builds the engine request, reads the engine's response and
  the legacy engine's journal, chooses how a run is finalised and matches the
  trace's rows to the cleaned creature. It orders finalisation stages, checks
  admission before each unbounded stage (including compact validation), selects
  the compacted lineage and negotiates loaded-engine capabilities. Newborn grace
  uses core's tag arithmetic through the crate.
- **Rust API:** the libneat_ai calls `training.dataset`, `training.refusal`,
  `training.timeout`, `training.expired`, `training.settings`,
  `training.request`, `training.outcome`, `training.alignTrace`,
  `training.finalisationStep`, `training.libraryRefusal`,
  `training.compactChoice` and `training.grace`.
- **Engine revision reused:** NEAT-AI-Backpropagation v0.1.74
  (`038b3a25625dfc0ef08e449fd8978603469f6820`). The crate uses NEAT-AI-core
  v0.50.13.
- **Missing capabilities upstream:** the engine leaves synapse tags out of its
  best creature and trace (NEAT-AI puts them back). It also pins another
  NEAT-AI-core than the crate, so it is not linked into `libneat_ai` yet.
- **Remaining TypeScript adapters:**
  - [RustTrainingPolicy](../src/architecture/training/RustTrainingPolicy.ts):
    the wire shape of the calls.
  - [RustTrainDirBridge](../src/architecture/training/RustTrainDirBridge.ts) and
    [NativeBackpropLibrary](../src/architecture/training/NativeBackpropLibrary.ts):
    loading the engine and reading its capabilities, the sync and async FFI
    call, the work directory and logging. The list of costs the engine takes
    (`NATIVE_TRAIN_COSTS`: MSE, MAE, RMSE) and its refusal of other costs also
    stay in NativeBackpropLibrary, because a run is refused for its cost before
    any library is looked for (Issue #4309).
  - [TrainingSetup](../src/architecture/training/TrainingSetup.ts): core's
    config and synthetic synapses applied to the live creature.
  - [TrainingTeardown](../src/architecture/training/TrainingTeardown.ts): runs
    the stages selected by Rust on the live creature. Structural operations
    continue to use the production WASM core; they were not moved to the older
    native core. The adapter supplies the current clock and applies returned
    edits.
- **Tests:** the rules are tested in Rust, in unit tests beside each module in
  [`neat-ai/src/training/`](../neat-ai/src/training/) and in
  [`training_lifecycle.rs`](../neat-ai/tests/training_lifecycle.rs). Until the
  runtime retires (#4458), TypeScript keeps tests of the wire calls, the engine
  library's loading, capabilities and response parsing, the live-creature
  adapter, the deadline through `trainDir`, and the recorded-case
  [parity test](../test/architecture/training/TrainingLifecycleParity.ts).

Magnitude outlier repair is part of core's `MOD_WEIGHT` and `MOD_BIAS`. Its
numerical tests live in core's `neat-core/tests/magnitude_outlier_repair.rs`
([core PR #1062](https://github.com/stSoftwareAU/NEAT-AI-core/pull/1062)).

> [!IMPORTANT]
> **No TS fallbacks for core-owned operations** —
> [principle 7](ENGINEERING_PRINCIPLES.md#7-no-fallback-no-shadow-implementation-no-long-lived-dual-path).
> The operations that have already moved, and the wrappers that call them, are
> listed in [`AGENTS.md`](../AGENTS.md) §"NEAT-AI-core Dependency Policy": the
> TypeScript side calls through `src/wasm/` or `src/propagate/` and fails loud
> when the bundle is unavailable.

## 🌐 Wire-format invariant: UUID-only across boundaries

Any payload that crosses a process, machine, disk, cache, or FFI boundary must
identify neurons by **Universally Unique Identifier (UUID)** strings only.
Numeric runtime `id` values are ephemeral and must never appear in:

- `creature.exportJSON()` output
- Discovery cache entries (success or failure)
- Parquet recording files
- Anything sent to the Rust Discovery extension over FFI

Numeric IDs are reconstructed at the last internal application step. This is
enforced by `loadFrom` (UUID-first resolution, integer fallback only for
internal round-trips) and by the wire-key utilities in `src/architecture/`. See
[`AGENTS.md`](../AGENTS.md) §"Neuron UUID stability".

## 🛤️ Migration timeline

```mermaid
gitGraph
    commit id: "TS-only baseline"
    branch wasm-numerics
    checkout wasm-numerics
    commit id: "Score cache (#1011)" tag: "v0.x"
    commit id: "Forward pass + activations (WASM)"
    commit id: "Fused elastic distribution (#1377)"
    checkout main
    merge wasm-numerics
    branch ffi-discovery
    checkout ffi-discovery
    commit id: "NEAT-AI-Discovery FFI (Parquet)"
    commit id: "GPU analysis via wgpu"
    commit id: "Coordinated structural candidates"
    checkout main
    merge ffi-discovery
    branch core-extraction
    checkout core-extraction
    commit id: "Vendor wasm_activation/pkg"
    commit id: "wasm_activation parity audit (#2369)"
    commit id: "Remove TS fallbacks (#2442)"
    checkout main
    merge core-extraction tag: "v3.0.0"
    branch perf-research
    checkout perf-research
    commit id: "WASM perf series (#1630–#1642)"
    commit id: "Typed-array topology (proposal #1957)"
    commit id: "Integer runtime IDs (#1958)"
    checkout main
    merge perf-research
```

### Evidence — selected migration PRs

| Move                                                      | PR / Issue    |
| --------------------------------------------------------- | ------------- |
| Cache score components incrementally                      | #1011 (#1078) |
| Fused backward-pass error distribution in WASM            | #1377 (#1382) |
| WASM overhead research for backpropagation                | #1375 (#1380) |
| Migrate elastic error distribution to Rust                | #1519 (#1526) |
| WASM performance research series (parent)                 | #1639         |
| WASM-resident topology investigation                      | #1642         |
| `wasm_activation/` parity audit vs external core          | #2369 (#2374) |
| Publish core migration verification sign-off              | #2371 (#2376) |
| **Remove TS fallbacks** for topological backprop          | #2442         |
| **Remove TS fallbacks** for elastic distribution          | #2442         |
| Tighten Rust FFI per-chunk deadline                       | #2501 (#2506) |
| Engram-inspired subnetwork hash index for disc. cache     | #2531 (#2551) |
| **Migrate discovery caches and index** to `neat-ai`       | #4467, #4468  |
| **Migrate discovery's choice of candidates** to `neat-ai` | #4469         |
| **Migrate the making of candidates** to `neat-ai`         | #4470         |
| **Migrate training orchestration** to `neat-ai`           | #4489         |
| **Migrate hidden-neuron removal** to core `prune_neuron`  | #3975         |
| **Migrate synapse removal** to core `prune_synapse`       | #3976         |

## 🚧 Migration roadmap

The sequence comes from
[#4449](https://github.com/stSoftwareAU/NEAT-AI/issues/4449). The first two
steps are done. #4451: [RUST_LIBRARY.md](RUST_LIBRARY.md) records where the Rust
library lives and which repository each step lands in. #4452: the creature
model. The steps after them are planned, not delivered. Discovery and training
depend on the creature model rather than on breeding. The board lists the steps
in this order while the explicit dependencies permit separate work after the
model is ready.

| Step                                                         | Planned work                                                                                                                                                                                                                                 | Required predecessors                                                                      |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [#4451](https://github.com/stSoftwareAU/NEAT-AI/issues/4451) | Done: library home, public API and coexistence boundary, in [RUST_LIBRARY.md](RUST_LIBRARY.md).                                                                                                                                              | #4450                                                                                      |
| [#4452](https://github.com/stSoftwareAU/NEAT-AI/issues/4452) | Done: one Rust creature model, validation and lossless JSON; see [what it delivered](#what-the-creature-model-4452-delivered).                                                                                                               | #4451                                                                                      |
| [#4453](https://github.com/stSoftwareAU/NEAT-AI/issues/4453) | Mutation operators one at a time, starting with recurrent removals; caller-supplied draws.                                                                                                                                                   | #4452                                                                                      |
| [#4454](https://github.com/stSoftwareAU/NEAT-AI/issues/4454) | Distance/similarity, crossover, then parent selection; measure cache value in Rust.                                                                                                                                                          | #4453                                                                                      |
| [#4455](https://github.com/stSoftwareAU/NEAT-AI/issues/4455) | Discovery caches, candidate filtering/building, then runner/replay; call native analysis directly.                                                                                                                                           | #4452                                                                                      |
| [#4456](https://github.com/stSoftwareAU/NEAT-AI/issues/4456) | Remaining training/time-limit orchestration, fine tuning, memetic search and Intelligent Design; reuse existing Rust training libraries. Training orchestration is done (#4489); see [Training orchestration](#training-orchestration-4489). | #4452                                                                                      |
| [#4457](https://github.com/stSoftwareAU/NEAT-AI/issues/4457) | Options, species, budgets, selection, evolution loop and threads; plan reinforcement learning as its own issue.                                                                                                                              | #4453, #4454, #4455, #4456                                                                 |
| [#4458](https://github.com/stSoftwareAU/NEAT-AI/issues/4458) | Retire the TypeScript package, obsolete adapters, tests/benchmarks/scripts, WASM bundle and Deno workflows after consumer cutovers.                                                                                                          | #4457; NEAT-AI-Examples#934, NEAT-AI-Refinery#110, NEAT-AI-Predict#89, NEAT-AI-Forests#210 |

```mermaid
flowchart LR
    Ledger["4450: ledger"] --> API["4451: API decision"]
    API --> Model["4452: creature model"]
    Model --> Mutation["4453: mutation"] --> Breed["4454: breeding"]
    Model --> Discovery["4455: discovery"]
    Model --> Training["4456: training"]
    Mutation --> Evolution["4457: options and evolution"]
    Breed --> Evolution
    Discovery --> Evolution
    Training --> Evolution
    Evolution -. "plan separately" .-> RL["reinforcement learning"]
    Evolution --> Retirement["4458: package retirement"]
    Consumers["consumer cutovers"] --> Retirement
```

Folder assignments above allocate supporting code to these capabilities. They
are an audit breakdown, not an expansion of the child issues' acceptance
criteria. Shared helpers move with their callers; obsolete bridge machinery is
removed rather than ported. Reinforcement learning (`evolveRL` and episode
workers) needs the separate plan required by #4457 before package retirement can
claim to replace its supported behaviour.

### What the creature model (#4452) delivered

NEAT-AI-core's `Creature` loads, checks, changes and saves a creature with
nothing lost: tags, memetic data, frozen flags and trace data included. The
[parity gate](PARITY_GATE.md#step-3--deno-parity-tests) holds it to the same
bytes, and the same refusals, as [Creature](../src/Creature.ts) for every
creature under `test/`. #4453 to #4457 build on it.

No TypeScript is deleted by #4452. The steps still in TypeScript change the
TypeScript `Creature` in place, so its loading and saving go with it in #4458.
The folder rows above also place helpers under #4452 that are not part of the
model. Each moves with the first step that calls it:

| Helper                                                                                                                                                                   | Moves with                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| Topology repair in `src/neuron` and `src/methods/activations/aggregate`                                                                                                  | #4453, whose operators call it            |
| Targeted repair, verification and audit in `src/repair`; validation, connection repair and upgrade in `src/reconstruct`                                                  | #4457, with CRISPR and the evolution loop |
| Request packing and hydration in `src/compact`, `src/optimize` and `src/wasm`; squash metadata in `src/methods/activations`; checkpoint representation in `src/transfer` | Each caller, #4453 to #4457               |

### Historical boundary-cost evidence

The earlier selective-WASM investigations measured roughly **100–500 ns per
boundary call**, **66 ns per cached compatibility hit**, and operations taking
**under 2 µs** in TypeScript. Packing UUID-keyed JavaScript topology into arrays
could outweigh the isolated Rust speedup. These remain useful measurements of
those implementations and workloads; see
[PERFORMANCE_RESEARCH.md](PERFORMANCE_RESEARCH.md) for the original tables. They
do not measure a native Rust evolution loop with Rust-owned state and do not
establish a permanent TypeScript ownership rule for orchestration, breeding,
mutation scheduling, caches or graph surgery. Compaction has already crossed
over, as its [cutover evidence](COMPACTION_RUST_CUTOVER.md) shows.

## 📚 See also

- [ENGINEERING_PRINCIPLES.md](ENGINEERING_PRINCIPLES.md) — the canonical
  family-wide policy this ledger follows.
- [RUST_LIBRARY.md](RUST_LIBRARY.md) — where the Rust library lives and which
  repository each remaining step lands in (Issue #4451).
- [`docs/README.md`](README.md) — topic index for all NEAT-AI docs.
- [DISCOVERY_ARCHITECTURE.md](DISCOVERY_ARCHITECTURE.md) — TS ↔ Rust FFI flow
  diagram, two-phase pipeline, cache layer.
- [DISCOVERY_DIR.md](DISCOVERY_DIR.md) — on-disk cache directory layout.
- [GPU_ACCELERATION.md](GPU_ACCELERATION.md) — `wgpu` backend selection and
  GPU-only analysis.
- [CORE_DEPENDENCY_POLICY.md](CORE_DEPENDENCY_POLICY.md) — pinning policy for
  the external [NEAT-AI-core](https://github.com/stSoftwareAU/NEAT-AI-core).
- [EXTERNAL_NEAT_AI_CORE.md](EXTERNAL_NEAT_AI_CORE.md) — day-to-day workflow for
  bumping the pinned revision and refreshing `wasm_activation/pkg`.
- [PERFORMANCE_RESEARCH.md](PERFORMANCE_RESEARCH.md) — WASM migration learnings.
- [PERFORMANCE_TUNING.md](PERFORMANCE_TUNING.md) — operational tuning guide.
- #1639 — Parent tracking issue for the WASM performance series.
- #1642 — WASM-resident topology investigation.

---

**Up to:** [`README.md`](../README.md) (entry point) ·
[`docs/README.md`](README.md) (topic index).
