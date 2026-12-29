# 🏗️ Discovery Pipeline Internal Architecture

> **Summary** — Deep-dive contributor reference for the discovery pipeline: the
> TypeScript (TS) host orchestrates a two-phase evaluation, calls the Rust
> Discovery extension across the Foreign Function Interface (FFI) for recording
> and parallel analysis (Graphics Processing Unit (GPU) accelerated via `wgpu`,
> with Central Processing Unit (CPU) fallback), and persists JavaScript Object
> Notation (JSON) success / failure cache entries that are keyed by Universally
> Unique Identifier (UUID). Companion docs:
> [DISCOVERY_GUIDE.md](DISCOVERY_GUIDE.md) (user intro),
> [DISCOVERY_DIR.md](DISCOVERY_DIR.md) (on-disk cache layout),
> [TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md) (where things live),
> [GPU_ACCELERATION.md](GPU_ACCELERATION.md), and the topic index in
> [`docs/README.md`](README.md).

This document describes the internal architecture of the discovery pipeline —
how modules interconnect, the two-phase evaluation strategy, cache architecture,
and candidate lifecycle. For user-facing configuration and distributed setup
guidance, see [DISCOVERY_GUIDE.md](DISCOVERY_GUIDE.md) and
[DISCOVERY_DIR.md](DISCOVERY_DIR.md).

> [!NOTE]
> **Discovery** is a [NEAT-AI](../AGENTS.md#-terminology) themed term for
> error-guided structural evolution
> ([glossary](GLOSSARY.md#-themed--house-terms)). Unlike standard NEAT's blind
> `add-node` / `add-connection` mutations, the pipeline below records per-neuron
> errors and proposes _targeted_ edits — see
> [DISCOVERY_GUIDE.md §Discovery vs standard NEAT](DISCOVERY_GUIDE.md#-discovery-vs-standard-neat)
> for that contrast and the
> [canonical NEAT-vs-NEAT-AI rule](../AGENTS.md#-neat-vs-neat-ai--which-term-to-use).

This document is **contributor-focused**: for user-facing configuration and
distributed setup refer to [DISCOVERY_GUIDE.md](DISCOVERY_GUIDE.md); for the
integration API and on-disk layout refer to
[DISCOVERY_DIR.md](DISCOVERY_DIR.md).

## 🔗 TS host ↔ Rust extension data flow

Every discovery run crosses the FFI boundary at least twice — once to record
training data into Parquet files, and once to run parallel analysis. The diagram
below traces a single call from the TypeScript host through the FFI bridge into
the Rust extension, on into the `wgpu` GPU compute layer, and back to the host
with a `DiscoverResult`.

```mermaid
flowchart LR
    classDef ts fill:#3178c6,stroke:#1e4f8c,color:#fff
    classDef ffi fill:#f1c40f,stroke:#b7950b,color:#000
    classDef rust fill:#e07b53,stroke:#c0392b,color:#fff
    classDef gpu fill:#9b59b6,stroke:#8e44ad,color:#fff
    classDef result fill:#2ecc71,stroke:#27ae60,color:#fff

    subgraph host["TS host (Deno)"]
        H1["Creature.discoveryDir()"]:::ts
        H2["RustDiscoveryInput<br/>creatureToRustFormat()<br/><b>UUID-only payload</b>"]:::ts
        H3["RustDiscoveryOperations<br/>recordDiscovery() / analyzeParallel()"]:::ts
    end

    subgraph bridge["Deno FFI bridge"]
        B1["Dynamic library load<br/>(.dylib / .so / .dll)"]:::ffi
        B2["JSON in / JSON out<br/>(neuron UUIDs, no numeric IDs)"]:::ffi
    end

    subgraph rustExt["Rust extension (NEAT-AI-Discovery)"]
        R1["Parquet recorder"]:::rust
        R2["Analysis engine"]:::rust
        R3["Focus ranker"]:::rust
    end

    subgraph compute["wgpu compute backend (GPU-only)"]
        G1["Metal (macOS)<br/>Vulkan (Linux)<br/>DirectX 12 (Windows)"]:::gpu
        G2["No adapter →<br/>analysis refused"]:::gpu
    end

    subgraph back["Result path"]
        D1["DiscoverResult<br/>(suggested ops,<br/>UUIDs only)"]:::result
        D2["Candidate building<br/>+ filtering + caching"]:::result
    end

    H1 --> H2 --> H3 --> B1 --> B2
    B2 --> R1 & R2 & R3
    R2 --> G1
    R2 --> G2
    G1 --> D1
    R1 --> D1
    R3 --> D1
    D1 --> D2 --> H1
```

> [!IMPORTANT]
> **UUID-only wire payloads.** Both directions of the FFI hop carry **neuron
> UUIDs only** — never numeric runtime IDs. This is the same wire contract that
> governs `creature.exportJSON()` and `loadFrom`: see
> [`AGENTS.md`](../AGENTS.md) §"Neuron UUID stability". Numeric IDs are an
> internal acceleration only and are reconstructed at the last application step
> inside the host.

## 🔄 Pipeline Overview

The discovery pipeline is a **two-phase, cache-aware structural evolution
system** that proposes, filters, evaluates, and caches candidate improvements to
neural network topology. Each iteration targets small incremental gains
(typically 0.5–3%) that compound over repeated runs.

```mermaid
flowchart TD
    classDef rust fill:#e07b53,stroke:#c0392b,color:#fff
    classDef candidate fill:#3498db,stroke:#2980b9,color:#fff
    classDef phase fill:#2ecc71,stroke:#27ae60,color:#fff
    classDef cache fill:#f39c12,stroke:#e67e22,color:#fff
    classDef result fill:#9b59b6,stroke:#8e44ad,color:#fff

    subgraph pipeline["Discovery Pipeline"]
        A["Rust FFI\nRecording & Analysis"]:::rust
        B["Candidate\nCreation & Filtering"]:::candidate
        C["Phase 1\nSingle Evaluation\n(parallel via workers)"]:::phase
        D["Caching\nSuccess Cache &harr; Failure Cache"]:::cache
        E["Phase 2\nCombined Evaluation\n(from Phase 1 wins)"]:::phase
        F["Best Improvement\nSelection"]:::result

        A --> B --> C --> D --> E --> F
    end
```

## 📊 Two-Phase Evaluation Strategy

### 🔍 Phase 1: Single Candidate Evaluation

Phase 1 evaluates individual structural changes proposed by the Rust analysis
engine. Each candidate represents a single atomic modification to the creature.

**Data flow:**

1. **Rust FFI recording** — Training data is recorded to Parquet via the Rust
   library (`recordDiscovery()`), capturing neuron activations and errors.
2. **Rust FFI analysis** — GPU-accelerated parallel analysis
   (`analyzeParallel()`) produces a `DiscoverResult` containing:
   - Synapse addition suggestions with expected score gains
   - Neuron addition suggestions with expected score gains
   - Squash (activation function) change suggestions
   - Coordinated structural candidates (epistatic multi-operation groups)
   - Low-impact neuron removal candidates
   - Harmful neuron/synapse removal candidates
3. **Candidate building** — `buildDiscoveryCandidates()` constructs concrete
   candidate creatures from each suggestion. Each candidate applies one change
   to the base creature.
4. **Failure cache filtering** — Candidates matching previously failed keys are
   removed before consuming evaluation slots.
5. **Category diversity** — Minimum slots are reserved per change type
   (add-neurons, add-synapses, change-squash, remove-low-impact) to ensure
   breadth of exploration.
6. **Weighted sampling** — Remaining slots are filled via roulette-wheel
   selection weighted by expected improvement.
7. **Parallel evaluation** — Filtered candidates are scored in parallel across
   worker threads. The original creature is also re-scored for baseline
   comparison.
8. **Result caching** — Successful candidates (score > original) go to the
   success cache; failures go to the failure cache.

### 🔗 Phase 2: Combined Candidate Evaluation

Phase 2 builds multi-step combinations from Phase 1 successes, targeting
**epistatic improvements** — cases where individual changes are marginal but
combinations are powerful.

> [!NOTE]
> **Entry threshold:** Phase 2 requires at least **1 successful single** from
> Phase 1. This threshold was lowered from 2 in enhancement #1734 to capture
> more combination opportunities.

**Supplementation:** When Phase 1 produces only 1 success, the pipeline
supplements with up to 5 historical successes from the success cache
(`supplementFromCache()`). Supplemented entries are filtered for relevance to
the current creature and checked against already-applied changes.

**Combination strategies:**

| Strategy        | Description                              |
| --------------- | ---------------------------------------- |
| All successful  | Every Phase 1 success applied together   |
| All removal     | Only removal candidates combined         |
| All non-removal | Only additive/squash candidates combined |
| Pairwise        | Every pair of successful candidates      |
| Triple          | Every triple (when pool is large enough) |

> [!WARNING]
> **Exclusion rule:** Coordinated-structural candidates are never combined with
> other candidates — they are already epistatic groups designed to be applied
> atomically. Combining them with other candidates may produce invalid
> structural configurations.

After building, Phase 2 candidates pass through the same filtering and
evaluation pipeline as Phase 1. Results are cached identically.

### 🏆 Final Selection

All Phase 1 and Phase 2 improvements are pooled, sorted by score (descending),
and the best is returned as the primary improvement. Remaining improvements are
available as `additionalImprovements`.

## 🗺️ Module Dependency Map

### `src/discovery/` — Pipeline Orchestration

```mermaid
graph TD
    classDef orchestrator fill:#e07b53,stroke:#c0392b,color:#fff
    classDef candidates fill:#3498db,stroke:#2980b9,color:#fff
    classDef filtering fill:#2ecc71,stroke:#27ae60,color:#fff
    classDef cache fill:#f39c12,stroke:#e67e22,color:#fff
    classDef diagnostics fill:#9b59b6,stroke:#8e44ad,color:#fff
    classDef replay fill:#1abc9c,stroke:#16a085,color:#fff
    classDef utilities fill:#34495e,stroke:#2c3e50,color:#fff

    DR["DiscoveryRunner.ts\nMain orchestrator"]:::orchestrator
    DRT["DiscoveryRunnerTypes.ts\nPipeline I/O types"]:::orchestrator
    DRE["DiscoveryRunnerEvaluation.ts\nBatch evaluation + cache recording"]:::orchestrator

    DR --> DRT & DRE

    subgraph candidates["Candidate Building"]
        DC["DiscoveryCandidates.ts\nCandidate building coordinator"]:::candidates
        CC["CandidateCreation.ts\nSingle-step builders"]:::candidates
        CAO["CandidateApplicationOps.ts\nLow-level structural ops"]:::candidates
        CMB["CombinedCandidates.ts\nMulti-step combination builders"]:::candidates
        CMBB["CombinedCandidateBuilders.ts\nPer-category combination logic"]:::candidates
        CFS["CombinedFromSuccessful.ts\nPhase 2 combination orchestrator"]:::candidates
        CIR["CacheInformedRemovalCandidates.ts\nMulti-removal from cache"]:::candidates
        SFC["SupplementFromCache.ts\nHistorical success supplementation"]:::candidates
        CA["CandidateApplication.ts\nValidate-then-fix strategy"]:::candidates

        DC --> CC --> CAO
        DC --> CMB --> CMBB
        DC --> CFS & CIR & SFC & CA
    end

    subgraph filtering["Candidate Filtering & Scoring"]
        CF["CandidateFiltering.ts\nFailure-cache lookups, then the choice in Rust"]:::filtering
        CS["CandidateScoring.ts\nExpected improvement calculations"]:::filtering
        CD["CandidateDescriptions.ts\nHuman-readable descriptions"]:::filtering
    end

    subgraph caching["Cache Layer"]
        SC["SuccessCache.ts\nSuccessful candidate storage"]:::cache
        FC["FailureCache.ts\nFailed candidate lookup & storage"]:::cache
        DCE["DiscoveryCacheEviction.ts\nCache pruning & retention"]:::cache
        NA["neat-ai crate (Rust)\nCache keys, entries & eviction,\nchoice of candidates"]:::cache

        SC & FC & DCE --> NA
    end

    CF --> NA

    subgraph diag["Diagnostics & Validation"]
        DD["DiscoveryDiagnostics.ts\nPer-changeType success/failure rates"]:::diagnostics
        DES["DiscoveryEvaluationSummary.ts\nPer-candidate evaluation records"]:::diagnostics
        DF["DiscoveryFormatting.ts\nFormatting utilities"]:::diagnostics
        DPV["DiscoveryPostValidate.ts\nPost-evaluation validation"]:::diagnostics
    end

    subgraph replayGroup["Replay System"]
        REA["ReplayEntryApplication.ts\nReconstruct candidates from cache"]:::replay
        RH["ReplayHelpers.ts\nCache replay utilities"]:::replay
        DRR["DiscoveryReplayRunner.ts\nReplay orchestration"]:::replay
        DRRT["DiscoveryReplayRunnerTypes.ts\nReplay type definitions"]:::replay

        DRR --> REA & RH & DRRT
    end

    subgraph utils["Utilities"]
        PDQ["PriorityDiscoveryQueue.ts\nTask queue management"]:::utilities
        BS["BrittlenessScorer.ts\nRobustness scoring"]:::utilities
        NEI["NeuronErrorImpactEstimator.ts\nError impact estimation"]:::utilities
        DSM["DiskSpaceMonitor.ts\nPre-flight disk space checks"]:::utilities
        DT["DiscoveryTimeout.ts\nTimeout management"]:::utilities
        DCL["DiscoveryCleanup.ts\nPost-run cleanup"]:::utilities
        DCBAR["DiscoveryCleanupBarrier.ts\nOrders writers after the removal"]:::utilities
    end

    DR --> DC
    DR --> CF & CS & CD
    DR --> SC & FC & DCE
    DR --> DD & DES & DF & DPV
    DR --> DRR
    DR --> PDQ & BS & NEI & DSM & DT & DCL & DCBAR
```

#### 🧹 Run-directory lifecycle

`.discovery/<uuid>/` belongs to one discovery run. `DataRecorder.runCleanup` may
return the analysis **before** the recursive removal of that directory has
finished, and the worker's next act is to write `worker-result-checkpoint.json`
into it. Those two raced, and the write lost —
`NotFound … writefile
'.discovery/<uuid>/worker-result-checkpoint.json'` one
line after `cleanup complete`, discarding a finished analysis (GRQ #4609).

The cleanup now publishes itself to `DiscoveryCleanupBarrier.ts`, and the
checkpoint write waits on it — up to the bound described below:

```mermaid
sequenceDiagram
    participant DR as DataRecorder
    participant B as DiscoveryCleanupBarrier
    participant FS as .discovery/&lt;uuid&gt;/
    participant WP as WorkerProcessor
    DR->>B: trackDiscoveryCleanup(uuid, cleanup)
    DR-)FS: remove (recursive, may still be running)
    DR-->>WP: DiscoverResult
    WP->>B: awaitDiscoveryCleanup(uuid)
    B-->>WP: removal finished
    WP->>FS: mkdir + write worker-result-checkpoint.json
```

A write that still fails is logged at error level and reported as **no**
checkpoint — `resultCheckpointPath` is omitted rather than naming a file that is
not there — and the completed analysis is still returned on the wire.

**Bounded cleanup (Issue #4280).** Writers wait for the cleanup's removal, but
not for a cleanup abandoned while it is still draining in-flight data reads past
its bound. `runCleanup` bounds its wait at the later of the analysis deadline
and the cleanup start, plus `CLEANUP_DEADLINE_GRACE_MS` (2,000 ms), on both the
success path and the error path. The barrier registration races the cleanup
against that bound: at the bound, if `isDrainingForCleanup()` is still true
(nothing removed yet), the barrier settles and the writer proceeds; once removal
has started, the barrier keeps waiting for it (the writer's own wait is bounded
at 60 s, `DISCOVERY_CLEANUP_WAIT_MS`). In the diagram, `B-->>WP` is therefore
"removal finished, or cleanup abandoned while draining reads".

Accepted consequence: if the abandoned reads settle later, the background
cleanup goes on to remove `.discovery/<uuid>/` recursively, which can delete the
`worker-result-checkpoint.json` written after the barrier was released, even
though `resultCheckpointPath` was already reported. The result was already
returned on the wire, and the checkpoint is only a safety net for a lost wire
message, so this costs that net only in the double-fault case. A writer that
waits past the 60 s barrier bound had the same exposure before.

### 🦀 `src/architecture/ErrorGuidedStructuralEvolution/` — Rust FFI & Structure Operations

```mermaid
graph TD
    classDef ffi fill:#e07b53,stroke:#c0392b,color:#fff
    classDef structure fill:#3498db,stroke:#2980b9,color:#fff
    classDef application fill:#2ecc71,stroke:#27ae60,color:#fff
    classDef recording fill:#f39c12,stroke:#e67e22,color:#fff
    classDef focus fill:#9b59b6,stroke:#8e44ad,color:#fff
    classDef perf fill:#1abc9c,stroke:#16a085,color:#fff
    classDef logging fill:#34495e,stroke:#2c3e50,color:#fff

    subgraph rustFFI["Rust FFI Layer"]
        RD["RustDiscovery.ts\nBarrel re-export"]:::ffi
        RDT["RustDiscoveryTypes.ts\nComplete FFI type definitions"]:::ffi
        RDI["RustDiscoveryInput.ts\nCreature to Rust format conversion"]:::ffi
        RDL["RustDiscoveryLibrary.ts\nLibrary loading & availability"]:::ffi
        RDO["RustDiscoveryOperations.ts\nFFI call wrappers"]:::ffi

        RD --> RDT & RDI & RDL & RDO
    end

    subgraph structureDisc["Structure Discovery"]
        DS["DiscoverStructure.ts\nFacade / coordinator"]:::structure
        DSA["DiscoverStructureAnalysis.ts\nAnalysis phase layer"]:::structure
        DSR["DiscoverStructureRecording.ts\nRecording phase layer"]:::structure
        DSB["DiscoverStructureBase.ts\nBase class"]:::structure
        DST["DiscoverStructureTypes.ts\nDiscovery type definitions"]:::structure

        DS --> DSA & DSR & DSB & DST
    end

    subgraph appOps["Application Operations"]
        DAP["DiscoveryApplication.ts\nBarrel re-export"]:::application
        DSO["DiscoverySynapseOps.ts\nSynapse add/remove"]:::application
        DNA["DiscoveryNeuronAddition.ts\nNeuron insertion & squash changes"]:::application
        DNR["DiscoveryNeuronRemoval.ts\nCandidate policy over core prune_neuron"]:::application
        DV["DiscoveryValidation.ts\nValidation & issue recording"]:::application

        DAP --> DSO & DNA & DNR & DV
    end

    ACSC["ApplyCoordinatedStructuralCandidate.ts\nEpistatic group application"]:::structure
    CSC["CoordinatedStructuralCandidate.ts\nCoordinated operation types"]:::structure
    DRS["DiscoverResult.ts\nFFI result wrapper"]:::structure

    subgraph dataRec["Data Recording"]
        DRC["DataRecorder.ts\nRecording orchestration"]:::recording
        DRR["DataRecorderRecording.ts\nRecording phase"]:::recording
        DRA["DataRecorderAnalysis.ts\nPost-recording analysis"]:::recording
        DDR["DiscoverDirectory.ts\nDirectory management"]:::recording
        DDL["DiscoverDataLoading.ts\nData loading"]:::recording

        DRC --> DRR & DRA & DDR & DDL
    end

    subgraph focusSel["Focus Selection"]
        FS["FocusSelection.ts\nFocus neuron ranking & selection"]:::focus
        FSR["FocusSelectionRanking.ts\nRanking algorithm"]:::focus
        FSW["FocusSelectionWeighting.ts\nWeight computation"]:::focus
        NI["NeuronImpact.ts\nNeuron impact analysis"]:::focus

        FS --> FSR & FSW & NI
    end

    subgraph perfCache["Performance & Caching"]
        RAC["RustAnalysisCache.ts\nAnalysis result caching"]:::perf
        RFD["RustFlushDiagnostics.ts\nFlush operation diagnostics"]:::perf
        SDB["SubmitDiscoveryRecordBatch.ts\nBatch recording submission"]:::perf
        DP["DiscoveryPerformance.ts\nPerformance metrics"]:::perf
    end

    subgraph loggingGroup["Logging & Diagnostics"]
        DDF["DiscoverDiagnosticFormatting.ts\nDiagnostic output formatting"]:::logging
        DLG["DiscoverLogging.ts\nLogging utilities"]:::logging
        DLC["DiscoverLoggingCore.ts\nCore logging"]:::logging
        PD["PhaseDiagnostics.ts\nPhase-specific diagnostics"]:::logging
        CON["constants.ts\nPipeline constants"]:::logging

        DLG --> DLC
    end

    DS --> DAP & ACSC & CSC & DRS
    DS --> DRC & FS
    DS --> RAC & RFD & SDB & DP
    DS --> DDF & DLG & PD & CON
```

### 🔀 Cross-Directory Data Flow

```mermaid
flowchart TD
    classDef arch fill:#e07b53,stroke:#c0392b,color:#fff
    classDef disc fill:#3498db,stroke:#2980b9,color:#fff
    classDef cache fill:#2ecc71,stroke:#27ae60,color:#fff
    classDef data fill:#f39c12,stroke:#e67e22,color:#fff

    subgraph archDir["src/architecture/ErrorGuidedStructuralEvolution/"]
        RDO["RustDiscoveryOperations.ts"]:::arch
        PQ["recordDiscovery() &rarr; Parquet files on disk"]:::data
        AP["analyzeParallel() &rarr; DiscoverResult (suggestions)"]:::data
        DST["DiscoverStructure.ts\naddHelpfulSynapses(), addHelpfulNeurons()\nchangeSquash(), removeLowImpactNeuron()\nremoveHarmfulNeuron()"]:::arch

        RDO --> PQ & AP
        AP --> DST
    end

    subgraph discDir["src/discovery/"]
        DCB["DiscoveryCandidates.ts\nbuildDiscoveryCandidates(creature, discoveryResult)"]:::disc
        CFL["CandidateFiltering.ts\nfilterCandidatesForEvaluation(candidates, threadCount, config, deps)"]:::disc
        DRE["DiscoveryRunnerEvaluation.ts\nevaluateDiscoveryTasks(candidates, workers)"]:::disc
        CER["SuccessCache.ts / FailureCache.ts\ncacheEvaluationResults(results)"]:::cache
    end

    DST --> DCB --> CFL --> DRE --> CER
```

## 🔁 Candidate Lifecycle

Each discovery candidate follows a defined lifecycle from creation through to
caching:

```mermaid
stateDiagram-v2
    classDef creation fill:#3498db,stroke:#2980b9,color:#fff
    classDef application fill:#2ecc71,stroke:#27ae60,color:#fff
    classDef filtering fill:#f39c12,stroke:#e67e22,color:#fff
    classDef evaluation fill:#9b59b6,stroke:#8e44ad,color:#fff
    classDef caching fill:#e74c3c,stroke:#c0392b,color:#fff
    classDef outcome fill:#1abc9c,stroke:#16a085,color:#fff
    classDef skip fill:#95a5a6,stroke:#7f8c8d,color:#333

    state "1. CREATION\nRust analysis suggests\na structural change" as S1
    state "2. APPLICATION\nChange applied to a clone\nof base creature\n(validate-then-fix)" as S2
    state "3. FILTERING\nFailure cache lookup\nCategory diversity\nWeighted sampling" as S3
    state "4. EVALUATION\nScore on training data\nvia worker thread" as S4
    state "5. CACHING\nSuccess &rarr; success cache\nFailure &rarr; failure cache" as S5
    state "Cached failure? Skip." as Skip
    state "Not selected? Discard." as Discard
    state "6a. COMBINATION (Phase 2)\nCombined with other\nsuccessful singles" as S6a
    state "6b. SELECTION\nBest improvement\nreturned to caller" as S6b

    [*] --> S1
    S1 --> S2
    S2 --> S3
    S3 --> S4 : passes
    S3 --> Skip
    S3 --> Discard
    S4 --> S5
    S5 --> S6a
    S5 --> S6b
    S6a --> [*]
    S6b --> [*]

    class S1 creation
    class S2 application
    class S3 filtering
    class S4 evaluation
    class S5 caching
    class S6a,S6b outcome
    class Skip,Discard skip
```

### 🗂️ Change Types

| Change Type              | Source          | Description                                       |
| ------------------------ | --------------- | ------------------------------------------------- |
| `add-synapses`           | Rust analysis   | Add one synapse between existing neurons          |
| `add-neurons`            | Rust analysis   | Insert one hidden neuron with connections         |
| `change-squash`          | Rust analysis   | Change a neuron's activation function             |
| `coordinated-structural` | Rust analysis   | Multi-operation epistatic group                   |
| `remove-neuron`          | Error analysis  | Remove the most harmful neuron                    |
| `remove-synapse`         | Error analysis  | Remove a harmful synapse                          |
| `remove-low-impact`      | Impact analysis | Remove a neuron with impact < costOfGrowth        |
| `cache-informed-removal` | Success cache   | Multi-neuron removal from historical wins (#1731) |
| `combo-successful`       | Phase 2         | Combination of Phase 1 successes                  |
| `combo-add-remove`       | Phase 1         | Combined addition + removal                       |
| `combo-add-change`       | Phase 1         | Combined addition + squash change                 |
| `combo-best-of-category` | Phase 2         | Best candidate from each category                 |

### ✂️ Hidden-neuron removal is NEAT-AI-core's (Issue #3975)

`remove-neuron` and `remove-low-impact` no longer carry a TypeScript rewrite.
`removeHarmfulNeuron` / `removeLowImpactNeuron` hand the creature to
NEAT-AI-core's `prune_neuron` through `src/wasm/WasmPruneNeuron.ts`, and core
owns the whole rewrite: the mean bias fold, cutting the neuron and every edge
naming it, pruning the memetic entries that stop naming live structure, the
cleanup cascade, canonicalisation, and validating the stable result. There is no
fallback rewrite behind it — a refusal (`PROTECTED_NEURON`, `UNKNOWN_NEURON`, …)
is read as "no change", exactly as a candidate that failed validation always
was.

Discovery keeps what core deliberately does not own — candidate selection, the
Discovery-emitted compensation payload (applied before the rewrite, because it
is the caller's own measurement), the `IF`-routing behaviour guard, the overflow
clamp over what core hands back, and the accept/reject decision.

**Where the boundary stops.** Core owns the _single-neuron_ rewrite only. Two
neighbouring paths currently run in TypeScript, pending the
[discovery-cycle migration](TS_RUST_MIGRATION.md#-migration-roadmap):

- `applyCoordinatedStructuralCandidate` applies an ordered, all-or-nothing plan
  of dependent edits, of which `removeNeuron` is one op. Its intermediate states
  are legitimately incomplete, so handing each op to a rewrite that
  canonicalises and validates would reject plans that are valid as a whole.
- `applyRemoveNeuron` replays an already-accepted removal onto a second creature
  when a combined candidate stacks two singles. It diffs base against candidate
  rather than removing anything itself — but since core also edits the neurons
  that _survive_ a removal, that diff must carry the survivor rewrite (type,
  bias, squash and existing-synapse weight), not membership alone.

The mutation operators already prune in core, through
`src/mutate/MutationTurn.ts`. Discovery
`src/architecture/ErrorGuidedStructuralEvolution/DiscoverySynapseOps.ts` still
filters the nominated edge in TypeScript and calls core-backed orphan cleanup;
its candidate application moves with the discovery cycle.

```mermaid
flowchart LR
  C["Candidate<br/>(uuid + measurements)"] --> P["applyRemoveNeuronCompensation<br/>caller's own remedy"]
  P --> A["corePruneNeuron<br/>WasmPruneNeuron.ts"]
  A --> R["core prune_neuron —<br/>fold, cut, prune memetic,<br/>cascade, validate"]
  R -->|refusal| N["undefined — no change"]
  R -->|creature| G["behaviour guard +<br/>accept / reject"]
```

> [!NOTE]
> Two consequences are deliberate rather than incidental. A hidden neuron left
> with no inward edge canonicalises to a **unity** constant with its fixed
> activation folded into the outgoing weight, where the superseded pass left a
> constant carrying the folded bias. And a **constant** is support structure
> core protects from direct removal: a constant candidate is refused and
> disappears only as dead structure once nothing references it.

### 🛡️ Validate-Then-Fix Strategy

When a structural change is applied to a creature clone, the pipeline uses a
two-step validation approach:

1. **Validate only** — Call `validate()` without `fix()`. If validation passes,
   the modification logic is correct.
2. **Fix as fallback** — If validation fails, call `fix()` to repair structural
   issues. This indicates a bug in the modification logic worth investigating.

> [!TIP]
> Creatures at version 2.x/3.x are upgraded to 4.x when forward-only topology is
> confirmed. Version 4.x+ creatures enforce strict forward-only connection
> ordering, which improves both performance and determinism.

## 💾 Cache Architecture

### ✅ Success Cache

The success cache stores candidates that improved the creature's score. Each
entry preserves enough information to **replay** the candidate on a future
creature. Entries are sub-keyed by change type, one `{hash}.json` document per
candidate.

> [!NOTE]
> The **on-disk directory tree** (success and failure caches, candidate
> snapshots, focus-selection traces, lock files) is documented once in
> [DISCOVERY_DIR.md §On-disk discovery cache layout](DISCOVERY_DIR.md#-on-disk-discovery-cache-layout)
> — this section covers the cache's _role and contents_ rather than repeating
> the layout.

**Entry metadata** (enhanced in #1733):

| Field                  | Purpose                                              |
| ---------------------- | ---------------------------------------------------- |
| `key`                  | Deterministic cache key                              |
| `changeType`           | Category of structural change                        |
| `description`          | Human-readable summary                               |
| `originalScore`        | Creature score before change                         |
| `candidateScore`       | Score after change                                   |
| `scoreDelta`           | Improvement magnitude                                |
| `originalError`        | Error before change                                  |
| `error`                | Error after change                                   |
| `timestamp`            | ISO 8601 recording time                              |
| `discoveryVersion`     | Rust library version                                 |
| `rustRequest`          | Original Rust suggestion (for replay)                |
| `actualCreatureChange` | What structurally changed (for deterministic replay) |

**De-duplication:** When a key collision occurs, the entry with the higher
`candidateScore` is retained.

**Query methods:**

- `getSuccessfulRemovalNeuronIds()` — Returns UUIDs of neurons that were
  successfully removed in past runs (used by cache-informed removal building).
- `getSuccessfulRemovalDetails()` — Returns structured details including score
  delta and timing for better prioritisation (#1733).

**Archive:** an entry that no longer helps is moved to `obsolete/`, beside the
success cache's own folder, and removed from there once it is old enough.

**Index:** recording a success or failure also files its key under the wiring
around the neuron that it changed: that neuron, its synapses and its neighbours,
without their names. Supplementation tries the entries filed under the wiring of
the current creature first (#2531). `subnetworkIndexSize` limits the index. Past
that, the wiring that was used the longest time ago is forgotten.

### ❌ Failure Cache

The failure cache prevents re-evaluation of candidates known to produce no
improvement. Lookups happen **before** evaluation slot allocation, so cached
failures never waste worker time.

**Caching rules:**

- Most `combo-*` types are **not** cached — their effectiveness depends heavily
  on the current base creature state, so historical failures are unreliable
  predictors.
- Exception: `combo-successful` **is** cached because it is keyed by the
  resulting creature structure, not the combination recipe.

Both caches, their keys, index and eviction are Rust, in this repository's
`neat-ai` crate ([RUST_LIBRARY.md](RUST_LIBRARY.md)). `SuccessCache.ts`,
`FailureCache.ts`, `SubnetworkHashIndex.ts` and `DiscoveryCacheEviction.ts` only
call it. An entry is written to a temporary file and renamed into place, so a
reader never sees half of one. A cache file that cannot be read stops the run
with a `CACHE_UNUSABLE` error that names it.

> [!NOTE]
> **Entry metadata** includes prediction diagnostics — comparing expected vs
> actual improvement to calibrate the Rust analysis engine's predictions. This
> data helps surface systematic over- or under-estimation patterns in the
> analysis layer.

### 🔑 Cache Key Generation

Cache keys are designed to be **structurally stable** across evolutionary weight
drift while remaining discriminative enough to avoid false collisions.

| Change Type     | Key Components                          |
| --------------- | --------------------------------------- |
| Neuron removal  | Neuron UUID only                        |
| Synapse removal | From-neuron UUID → to-neuron UUID       |
| All other types | Structural signature + weight exponents |

**Weight exponent bucketing:** Weights are bucketed by their order of magnitude
(log₁₀). Two candidates with weights `0.0042` and `0.0067` share the same
exponent bucket (`-3`), producing the same cache key. This prevents cache
explosion from incremental weight drift across training iterations while still
distinguishing structurally different candidates.

**Long keys:** a key is a file name of at most 200 characters. A longer one is
cut and ends with a hash of the whole key, because two changes to the same large
creature often start alike.

### 🧠 Cache-Informed Candidate Building

Introduced in #1731, this feature proactively builds **multi-neuron removal
candidates** during Phase 1 by consulting historical success cache data.

**Process:**

1. Query the success cache for neuron UUIDs that were individually removed
   successfully in past runs.
2. Filter to neurons still present in the current base creature.
3. Build 2-neuron and 3-neuron removal combinations using seeded RNG
   (`seed = 1731`) for reproducible sampling.
4. Cap at 10 pair candidates and 6 triple candidates.
5. Submit as `cache-informed-removal` change type for evaluation.

This bridges Phase 1 and the success cache — enabling multi-removal exploration
without waiting for Phase 2 combination building.

### 🗑️ Cache Eviction

`DiscoveryCacheEviction.ts` manages cache size and retention:

- **Pruning** removes the entries past their time to live, then the oldest ones
  until the cache is within its maximum number of entries.
- **Obsolete directory cleanup** removes archived entries past their time to
  live.
- **Statistics logging** reports cache state for operational monitoring.

## 🎛️ Candidate Filtering Detail

The choice is Rust, in the `neat-ai` crate's `candidate_selection.rs`. It
allocates slots in stages that balance **evaluation budget** against
**exploration breadth**. `CandidateFiltering.ts` looks the candidates up in the
failure cache, draws the random numbers and calls it.

**Stage 1 — Failure cache pre-filter:** Remove candidates matching cached
failure keys before any slot allocation. This ensures failed candidates never
consume evaluation capacity.

**Stage 2 — Category diversity:** Reserve minimum slots per change type
(configurable via `discoveryMinCandidatesPerCategory`). Categories include
`add-neurons`, `add-synapses`, `change-squash`, and `remove-low-impact`. This
guarantees each type gets evaluation time regardless of expected improvement
scores.

**Stage 3 — Weighted sampling:** Fill remaining slots via roulette-wheel
selection without replacement, weighted by expected creature-level improvement.
Candidates with higher predicted gains are more likely to be selected.

**Stage 4 — Removal candidate selection:** Removal candidates use a separate
slot pool. The filter prefers **novel** removal candidates over those already
present in the success cache, encouraging exploration of untested removals.

**Slot budget:** Total evaluation slots scale with available workers:
`maxCandidates = max(2 × threadCount, categoryCount)`.

## 📈 Discovery Diagnostics

Introduced in #1735, per-change-type diagnostics track evaluation outcomes
across the pipeline.

**Tracked metrics per change type:**

- Number of candidates evaluated
- Number that improved score
- Average score delta
- Success rate percentage

**Output:** Summary table logged at the end of each discovery run. Optionally
persisted to `{archiveDir}/diagnostics.json` for trend analysis across runs.

## 🦀 Rust FFI Bridge

The Rust FFI layer connects TypeScript to the
[NEAT-AI-Discovery](https://github.com/stSoftwareAU/NEAT-AI-Discovery) crate for
GPU-accelerated structural analysis. The crate is part of NEAT-AI's own library,
`libneat_ai`, which carries its C functions.

### 🖥️ FFI Operations

| Function                  | Purpose                                        |
| ------------------------- | ---------------------------------------------- |
| `recordDiscovery()`       | Record training data to Parquet via Rust       |
| `analyzeParallel()`       | Run GPU/CPU parallel analysis on recorded data |
| `readDiscoveryRecords()`  | Read Parquet data for a specific neuron        |
| `rankFocusNeurons()`      | Rank neurons by structural impact (no Parquet) |
| `mergeDiscoveryParquet()` | Merge multiple Parquet files                   |

All five operations return promises and must be awaited. Their native calls run
off the isolate's event loop, so a parked discovery call cannot prevent delivery
of training that has already finalised. The input buffer and library handle
remain owned through native completion, result decoding and freeing.

Two further exports cover analysis memory (see
[Analysis memory controls](#-analysis-memory-controls)):
`getDiscoveryMemoryUsageBytes()` and `cancelAnalysisMemoryPressure()`.

### 🔄 Data Conversion

`creatureToRustFormat()` converts a Creature instance to the FFI-compatible
`RustRecordInput` format. This includes validation of data sizes and error
counts — corrupt data (error counts exceeding `sampleCount × outputCount × 2`)
is flagged with warnings.

#### 📐 Wire shape of an analysis request (Issue #3886)

Every request is serialised **flat** — `parquetFile`, `creature`, `focusNeurons`
and the tuning knobs sit at the top level in camelCase. There is no
`{ input: … }` envelope; Discovery deserialises the object as-is.

The `creature` object is Discovery's `CreatureJson`, and its `input` / `output`
widths are **required and must be `>= 1`**. Omit them and Discovery rejects the
whole payload with `missing field 'input'` and `errorKind: "data_validation"` —
before any analysis or GPU probing — which reads like an envelope mismatch but
is a missing observation width nested inside `creature`.
`creatureToRustFormat()` always emits both; hand-built payloads must too. Pinned
by
[`test/ErrorGuidedStructuralEvolution/AnalyzeParallelWireShape.ts`](../test/ErrorGuidedStructuralEvolution/AnalyzeParallelWireShape.ts).

#### 🏷️ Wire spelling of `errorKind` (Issue #3892)

Every structured failure carries an `errorKind` classifying it for retry
decisions (Issue #2116). Discovery serialises the Rust enum `DiscoveryErrorKind`
with `#[serde(rename_all = "snake_case")]`, so the value on the wire is
`"gpu_permanent"` / `"data_validation"` — the Rust variant names
(`GpuPermanent`, `DataValidation`) never leave the library. Compare against
`RUST_DISCOVERY_ERROR_KINDS`
([`src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts`](../src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts)),
which mirrors that enum, and narrow an incoming value with
`isRustDiscoveryErrorKind` — a newer Discovery build may emit a kind the mirror
does not yet list. Pinned by
[`test/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts`](../test/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts).

### 📦 Library Management

- `isRustDiscoveryEnabled()` checks library availability only; it does not check
  for a GPU. Analysis is GPU-only, so this returning `true` does not mean
  proposals will be produced.
- `isRustLibraryAvailable()` checks library loading only.
- `await isRustGpuAvailable()` checks whether a GPU backend (Metal/Vulkan/DX12)
  is available for acceleration. When `NEAT_AI_DISCOVERY_GPU` disables the GPU
  it does not probe at all and returns `false` (Issue #4200).
- `await getGpuBackendInfo()` returns details about the selected GPU backend.
  The lifecycle GPU probe runs on a native thread; library enablement alone does
  not start a probe. `getRustGpuBackend()` also returns a promise.
- `getDiscoveryVersion()` returns the cached Rust library version string.
- Library loading is dynamic via Deno FFI (`.dylib` / `.so` / `.dll`).

> [!NOTE]
> `isRustDiscoveryEnabled()` requires the native library to be loadable. Backend
> selection is automatic via wgpu (Metal on macOS, Vulkan on Linux, DX12 on
> Windows), but an adapter **is** required: without one, `analyzeParallel()`
> refuses every pass and discovery yields no proposals.

### Worker execution diagnostics

Discovery FFI calls made within a worker request emit parent-visible
`[discovery-native]` entry and exit records. They name the worker, request ID,
discovery UUID, call ID, symbol and whether the call is synchronous. This
includes GPU lifecycle calls, memory controls and result freeing. Calls keep
separate IDs across asynchronous overlap; an exited call cannot replace an
active synchronous call in the watchdog diagnostic.

Training placement reserves a worker as soon as discovery is queued, before its
first execution report. While any other healthy worker exists, training avoids
that worker; an idle fast worker can be borrowed when pool borrowing is enabled.
Otherwise training is deferred and remains eligible after discovery returns. A
sole healthy worker can still share discovery and training. Cancelling discovery
does not release the reservation until its response confirms it returned.

Training reports queued, running, native-returned and finalised states. The
training watchdog describes a missing execution report as unconfirmed. A
finalised result still awaiting delivery is reported as undelivered. If a
synchronous discovery call is still executing on that worker, the watchdog names
its discovery and native symbol. Cancellation, quarantine and bounded teardown
still apply when the response cannot be recovered.

### 🧠 Analysis memory controls

`analyze_parallel` is a **non-blocking** FFI call (`nonblocking: true`, Issue
#4126): while Rust is analysing, the calling isolate keeps its event loop, so it
can run a timer, sample the heap, or evict a cache. The host still cannot stop
the native analysis from TypeScript except through
`cancel_analysis_memory_pressure()`, so it still has to hand Rust a budget up
front. Three controls cover that (Issue #3432):

| Control                                              | Direction   | Role                                                                            |
| ---------------------------------------------------- | ----------- | ------------------------------------------------------------------------------- |
| `maxAnalysisMemoryMb` on `RustParallelAnalysisInput` | host → Rust | Budget in MB; Rust returns partial results near 90% of it. **Omit ⇒ no budget** |
| `discovery_memory_usage_bytes()`                     | Rust → host | Rust allocator footprint, for logs and diagnostics                              |
| `cancel_analysis_memory_pressure()`                  | host → Rust | Aborts an in-flight analysis under CRITICAL host pressure                       |

Configuration lives on `memory` in `NeatOptions`:

- `memory.maxAnalysisMemoryMb` — the budget sent on every analysis request.
  Defaults to `0`, which keeps the field **off the wire** entirely (Discovery
  reads an absent field as "unbounded"; a literal `0` would starve the analysis
  immediately, so the two are not interchangeable).
- `memory.nativeBudgetBytes` — the host's off-heap RSS budget, reused as the
  cancellation trigger alongside V8 CRITICAL pressure.

#### Seeding the budget from the runner (Issue #3565)

Leaving `maxAnalysisMemoryMb` at its `0` default means production runs with no
Rust-side brake at all, which is exactly the failure #3432 shipped it for. The
external Discovery runner already computes a host-derived budget, so
`createNeatConfig` reads it from the environment automatically — the
`workerThreadCap` pattern of `DISCOVERY_WORKER_ENVELOPE_MB`
(`src/config/AnalysisMemoryBudgetEnv.ts`):

| Variable                              | Maps to                      | Behaviour                                                            |
| ------------------------------------- | ---------------------------- | -------------------------------------------------------------------- |
| `DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB` | `memory.maxAnalysisMemoryMb` | Positive integer MB. Unset ⇒ budget stays off (behaviour unchanged). |

An explicitly supplied `memory.maxAnalysisMemoryMb` always wins — including an
explicit `0`, which is a deliberate "send no budget". A value that is present
but not a positive integer is ignored **loudly**: it warns and falls back to the
default rather than applying a nonsensical budget or crashing startup.

```mermaid
flowchart LR
    RUN["Discovery runner<br/>exports DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB"] --> RES["resolveAnalysisMemoryBudgetEnvMb()"]
    RES -->|positive int| MERGE["mergeAnalysisMemoryBudgetDefault()"]
    RES -->|invalid| WARN["warn + fall back to default"]
    OPT["memory.maxAnalysisMemoryMb option"] -->|wins| MERGE
    MERGE --> CFG["config.memory.maxAnalysisMemoryMb"]
    CFG --> FFI["analyze_parallel({ maxAnalysisMemoryMb })"]
```

The cancellation flag inside NEAT-AI-Discovery is process-wide, which is what
makes the interrupt possible: the evolve loop signals it from the host isolate
while the analysis runs on a different thread of the same process. The call is
`nonblocking: true`, so the host isolate is not held up while it waits.

```mermaid
sequenceDiagram
    participant Evolve as Evolve loop (host isolate)
    participant Guard as DiscoveryAnalysisMemory
    participant Rust as NEAT-AI-Discovery (analysis thread)

    Evolve->>Rust: analyze_parallel({ maxAnalysisMemoryMb })
    Note over Rust: Rust self-limits at ~90% of the budget<br/>and returns partial results
    loop every second while the pass is awaited
        Evolve->>Guard: signalDiscoveryMemoryPressure(memory config)
        Guard->>Guard: sample heap + RSS
        alt CRITICAL, or RSS > nativeBudgetBytes
            Guard->>Rust: discovery_memory_usage_bytes()
            Rust-->>Guard: allocator bytes
            Guard->>Rust: cancel_analysis_memory_pressure()
            Guard-->>Evolve: warn [DiscoveryMemory] … discovery=NNNMB
            Rust-->>Evolve: partial result (memoryPressureCancelled)
        else healthy
            Guard-->>Evolve: no action, no FFI call
        end
    end
```

The memory symbols are loaded on a **separate** `dlopen` handle so the core
discovery symbols keep working; the missing surface is reported with a one-time
warning and `cancelled: false` rather than being reported as a successful
cancellation.

### 🎯 Focus Neuron Selection

Before analysis, the pipeline selects which neurons to focus on. Selection uses
weighted random sampling based on:

- **Total error** — Accumulated absolute error for the neuron (capped by maximum
  output error).
- **Impact** — How much the neuron affects outputs through outgoing synapse
  weights (0.0–1.0).
- **Weighted score** — `totalError × (impact + ε)` — drives roulette-wheel
  selection.

`rankFocusNeurons()` is **structure-only**: it never opens the discovery
Parquet, so it supplies the structural `impact` but always reports
`totalError: 0`. NEAT-AI therefore hydrates each ranked neuron's total error
from the per-neuron absolute error accumulated locally during recording (Issue
#3531). Without that hydration `totalError × impact` is zero for every
candidate, so all of them fall below `costOfGrowth` and discovery adds nothing.
When the ranking reports zero error and no recorded error exists either, the
focus path warns rather than passing an unusable all-zero ranking on silently.

Low-impact neurons (impact < costOfGrowth) are flagged separately as removal
candidates rather than analysis targets.

Selection is raced against the analysis deadline plus the per-chunk grace (Issue
#4280), because native ranking may never settle. On timeout the analysis loop
logs a `focus selection still running` WARN, abandons the selection, and returns
the candidates found so far; on the first pass the result's `analysisOutcome` is
`analysis-timeout`. The abandoned selection stays tracked, so the bounded
cleanup drains it in the background.

The native-path squash analysis of each chunk is raced the same way (Issue
#4280), because it loads records per neuron and a read that never settles would
hold the whole request. It is given the analysis deadline, not the per-chunk
one, since the native combined analysis has already used the chunk's budget. On
timeout the analysis loop logs a `squash analysis still running` WARN, abandons
the squash, keeps the native candidates already mapped for that chunk, stops
submitting further chunks, and reports `analysisOutcome` `stalled`. Because the
squash now receives the analysis deadline, it can also stop itself at that
deadline before the race fires, skipping any neuron it has not finished. It
reports that cut, and on the first pass the result is `analysis-timeout`, never
`completed`: the chunk's squash candidates are incomplete.

The native combined analysis of each chunk is raced the same way (Issue #4280).
The native call already receives the per-chunk deadline, so the JS race uses the
analysis deadline plus grace only; racing at the per-chunk instant would clip a
well-behaved return. When the promise never settles, the loop logs a
`native combined analysis still running` WARN, abandons the call (the native
work already running is not cancelled, and stays tracked for the bounded
cleanup), stops before mapping any result for that chunk, and reports
`analysisOutcome` `stalled`.

#### 🪣 Diversity floor: water-fill cap and drought round-robin (#3074)

The squared `error × impact` weighting above is deliberately aggressive, but on
a **plateaued** network it lets a single neuron capture almost all of the wheel
— on the GRQ-3 fixture (1673 neurons) one neuron held **~98%** of the weight.
The nominally-distinct focus neurons then collapse onto the same target and the
search stops exploring. Two mechanisms bound this concentration:

- **Water-fill cap (always on).** Each neuron's roulette weight is _iteratively_
  clipped down to at most a `1/N` share of the total (`N` = candidate count):
  clip every weight above the running mean (`total / N`) to that mean, recompute
  the total, and repeat until nothing exceeds the mean. At the fixed point the
  heaviest neuron holds no more than `1/N` of the wheel, so it can no longer
  dominate, while sub-mean weights keep their relative ordering so the tail
  survives.

  > [!NOTE]
  > **Negative result — why a naive single-pass clip is insufficient.** An
  > earlier attempt clipped each weight to `1/N` in a single pass. That does
  > **not** bound concentration when the tail mass is smaller than the mean:
  > clipping the dominant weight lowers the total, which lowers the effective
  > mean, so the (unchanged) dominant weight can still exceed a `1/N` share of
  > the _new_ total. The iterative water-fill converges to the true fixed point;
  > the single-pass clip does not. Do not replace the water-fill with a
  > single-pass clip — it reintroduces the roulette-concentration bug.

- **`weightConcentrationRatio` metric.** The heaviest floored weight's share of
  the total (in `[0, 1]`) is recorded on the focus-selection summary and written
  to `focus-selection.json`, and surfaced in the discovery analysis logs with a
  **⚠️** marker when it stays **≥ 0.5** (persistent concentration despite the
  floor). See [`DISCOVERY_DIR.md`](./DISCOVERY_DIR.md) for the JSON field.

- **Drought round-robin (drought-gated).** When `epochsSinceLastAccepted`
  exceeds the drought threshold (`DEFAULT_FOCUS_DROUGHT_THRESHOLD`, default
  **20**) the network is plateaued and even the floored roulette keeps
  re-sampling the heavy neurons. Selection then abandons roulette and rotates
  **deterministically** through the top `3 × count` ranked neurons, advancing
  the start offset by the drought length so successive plateaued epochs explore
  distinct targets. This path writes `selectionMethod: "round-robin-drought"`.

```mermaid
flowchart TD
    A["error × impact weights<br/>(squared, output-cap scaled)"] --> B{"drought?<br/>epochsSinceLastAccepted &gt; threshold"}
    B -- "yes" --> C["round-robin across top 3×count<br/>rotate start offset by drought length"]
    B -- "no" --> D["water-fill cap: clip each weight<br/>to ≤ 1/N share (iterate to fixed point)"]
    D --> E["weightConcentrationRatio ≤ 1/N<br/>⚠️ logged if ≥ 0.5"]
    E --> F["weighted roulette selection"]
    C --> G["focus-selection.json<br/>+ weightConcentrationRatio"]
    F --> G
```

The cap is always on and solves the production concentration problem; the
round-robin is an optional, drought-gated fallback exposed via a `diversity`
argument on `selectNeuronsWeightedByError`.

### 🧮 Remove-neuron gain estimation (propagation-aware, Rust-owned)

The expected score gain for a `remove-neuron` candidate is **estimated by the
propagation-aware Rust estimator `estimate_remove_neuron_gain`**
(NEAT-AI-Discovery), never by a JavaScript-local heuristic. The Deno side in
`src/architecture/ErrorGuidedStructuralEvolution/DiscoverSquashAnalysis.ts`
consumes an injected `RemoveNeuronGainEstimator` verbatim; when no estimate is
injected the emitted gain is a **non-fabricated neutral `0`** (the benchmark
sequencing signal that the Discovery estimate is not yet wired) — never a
synthesised value.

Note that gain and removal-eligibility are **separate**: over-threshold
("harmful") neurons are still promoted for removal on error magnitude alone, so
consuming a neutral `0` gain does not suppress the removal itself. Only the
_gain value_ comes from the estimator.

> [!CAUTION]
> **Negative result — do NOT resurrect a local squash-error gain heuristic.** A
> previous Deno-side sink synthesised the gain from squash error alone:
> `min(0.5, max(0.1, 0.1 + (excessMagnitude / 10) × 0.4))` where
> `excessMagnitude = log₁₀(err) − log₁₀(1e10)`. That formula **ignored network
> topology** — it turned a large squash error into a large _positive_ gain
> regardless of how many layers separated the neuron from the output(s). For the
> recorded `neuron-1802938338` failure it claimed `+0.17882921` while the
> measured effect was `−0.000194` — roughly **920× too large and opposite in
> sign**. A local, topology-blind gain estimate cannot be trusted; remove-neuron
> gain must come from the propagation-aware Rust estimator, which accounts for
> how a neuron's error actually propagates to the outputs.

```mermaid
flowchart LR
    A["Over-threshold neuron<br/>err &gt; 1e10"] --> B{DiscoverSquashAnalysis}
    B -->|"removal-eligible on<br/>error magnitude alone"| C[CandidateHarmfulNeuron]
    B -->|"gain value"| D{RemoveNeuronGainEstimator<br/>injected?}
    D -->|yes| E["Rust estimate_remove_neuron_gain<br/>propagation-aware"]
    D -->|no| F["neutral 0<br/>(not-yet-wired signal)"]
    E --> C
    F --> C
```

## 🔗 Related Issues

- **#1731** — Cache-informed multi-neuron removal building during Phase 1
- **#1733** — Extended success cache metadata for better combination
  prioritisation
- **#1734** — Phase 2 threshold lowered from 2→1 successful singles, with
  historical success supplementation
- **#1735** — Per-change-type discovery diagnostics (success rates, score
  deltas)
- **#3074** — Focus-selection diversity floor: water-fill cap,
  `weightConcentrationRatio` metric, and drought round-robin fallback
- **#3432** — Analysis memory FFI wired into the `evolveDir` path:
  `maxAnalysisMemoryMb` sent on every analysis request,
  `discovery_memory_usage_bytes` surfaced in diagnostics, and
  `cancel_analysis_memory_pressure` invoked on host CRITICAL / native-budget
  breach
- **#3284** — Remove-neuron gain moved to the propagation-aware Rust
  `estimate_remove_neuron_gain`; captures why a local, topology-blind
  squash-error gain heuristic (~920× too large and opposite in sign) must never
  be reintroduced

## 📚 See Also

- [`docs/README.md`](README.md) — topic index for all NEAT-AI documentation.
- [DISCOVERY_GUIDE.md](DISCOVERY_GUIDE.md) — User guide: distributed setup,
  configuration, best practices.
- [DISCOVERY_DIR.md](DISCOVERY_DIR.md) — Integration guide: API reference for
  `Creature.discoveryDir()` and the on-disk cache directory layout.
- [TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md) — which subsystems live in
  TypeScript versus Rust / WASM today.
- [GPU_ACCELERATION.md](GPU_ACCELERATION.md) — `wgpu` GPU backend selection and
  the GPU-only analysis requirement.
- [EXTERNAL_NEAT_AI_CORE.md](EXTERNAL_NEAT_AI_CORE.md) — vendored WASM artefact
  workflow.
- [CONFIGURATION_GUIDE.md](CONFIGURATION_GUIDE.md) — All configuration options
  including discovery parameters.
- [`AGENTS.md`](../AGENTS.md) §"Neuron UUID stability" — wire-format invariant
  enforced across the FFI boundary.

---

**Up to:** [`README.md`](../README.md) (entry point) ·
[`docs/README.md`](README.md) (topic index).
