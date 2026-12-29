# 📂 DiscoveryDir Integration Guide

> **Summary** — Reference for `Creature.discoveryDir()`: prerequisites, the data
> and cache directories it manages, the operation vocabulary returned by the
> Rust extension, and how to fold improvements back into your controller.
> Companion docs: [DISCOVERY_GUIDE.md](DISCOVERY_GUIDE.md) (user intro),
> [DISCOVERY_ARCHITECTURE.md](DISCOVERY_ARCHITECTURE.md) (deep dive — TypeScript
> (TS) ↔ Rust Foreign Function Interface (FFI) flow),
> [TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md) (where subsystems live),
> [GPU_ACCELERATION.md](GPU_ACCELERATION.md) (Graphics Processing Unit (GPU)
> backend selection), and the topic index in [`docs/README.md`](README.md).

The `Creature.discoveryDir()` helper schedules targeted
[**Discovery**](GLOSSARY.md#-themed--house-terms) work — NEAT-AI's error-guided
structural evolution — over a sampled dataset and returns the best performing
candidate creature together with a human-friendly summary. This guide explains
how to prepare data, invoke discovery, and fold improvements back into your
controller workflow without referencing private infrastructure. For the concept
and the standard-NEAT contrast see
[DISCOVERY_GUIDE.md](DISCOVERY_GUIDE.md#-discovery-vs-standard-neat); for
pipeline internals see [DISCOVERY_ARCHITECTURE.md](DISCOVERY_ARCHITECTURE.md).

## 🔧 Prerequisites

- Deno 2.x with `--allow-read`, `--allow-write`, `--allow-env`, and
  `--allow-ffi` permissions enabled for the discovery process.
- NEAT-AI's Rust library, `libneat_ai`, which has
  [NEAT-AI-Discovery](https://github.com/stSoftwareAU/NEAT-AI-Discovery) built
  into it. Run `./scripts/runlib.sh` in a checkout of this repository. It
  installs the library to `~/.cargo/lib` and the program that does the GPU work
  to `~/.cargo/bin`. To keep the library elsewhere, set `NEAT_AI_LIB_PATH`.
- A GPU adapter. Discovery's synapse/neuron analysis is **GPU-only** — see
  [GPU_ACCELERATION.md](GPU_ACCELERATION.md).
- Discovery-aware builds of `NEAT-AI`. `discoveryDir()` internally calls
  `isRustDiscoveryEnabled()` and skips the discovery phase when the Rust module
  cannot be loaded, so a missing library degrades gracefully rather than
  throwing. The guard returns `true` only when the native library loads; GPU
  availability is probed separately and is **not** part of that gate, and the
  result is cached after the first call for low overhead. The implementation
  lives in
  [`RustDiscoveryLibrary.ts`](../src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts).

> [!NOTE]
> If `isRustDiscoveryEnabled()` returns `false`, the Rust library is not
> available and the discovery phase is skipped. When the library is available
> but no GPU adapter is, discovery is still _enabled_ — but every analysis pass
> returns "GPU adapter not available" and yields no proposals. Both cases leave
> evolution itself running normally.

When the analyser is available, neuron discovery currently explores industry
standard squashes including ReLU, GELU, ELU, SELU, Softplus, LOGISTIC (sigmoid),
and TANH.

## 🔬 Coordinated-structural candidates (7-Jan-2026)

Some structural improvements are **epistatic**: no single edit helps in
isolation, but a _group_ of edits helps when applied together. These are
returned as **coordinated-structural** candidates, which must be applied as a
single ordered ablation then re-scored once on the full training set.

NEAT-AI intentionally treats this as a **stable contract**: as NEAT-AI-Discovery
(Rust) adds more sophisticated discoveries over time, TypeScript should not need
new "discovery types". It should only need to support the evolving **operation
vocabulary** and apply the ordered list atomically.

### Supported operation vocabulary

- `removeSynapse(fromNeuronUuid,toNeuronUuid)`
- `addSynapse(fromNeuronUuid,toNeuronUuid,weight)` (idempotent: updates weight
  if the synapse already exists)
- `addNeuron(neuronUuid,neuronType,squash,bias,insertBeforeNeuronUuid?)`
- `removeNeuron(neuronUuid)` (also removes attached synapses)
- `changeSquash(neuronUuid,squash)`
- `setBias(neuronUuid,bias)`

### Forward-only note

For forward-only creatures, `addNeuron.insertBeforeNeuronUuid` allows Rust to
specify neuron placement so subsequent `addSynapse(newNeuron -> target)`
respects forward-only ordering. If placement is omitted, NEAT-AI appends the
neuron, which is safe for recurrent creatures but may be rejected for
forward-only.

## 🗄️ On-disk discovery cache layout

Discovery persists state under a `.discovery/` directory rooted at the current
working directory (or at the path passed via `discoveryBaseDirectory`, which
defaults to `.discovery`). The host writes per-run candidate snapshots,
focus-selection diagnostics, and the success / failure caches consumed by
replay. A typical tree looks like:

```text
.discovery/
├── candidates/                          # per-run snapshots, organised by run name
│   └── <runName>/<ISO8601-timestamp>/
│       ├── original.json                # baseline creature (UUID-only export)
│       ├── candidate-<changeType>.json  # one file per evaluated candidate
│       ├── summary.json                 # per-run summary
│       └── diagnostics.json             # per-changeType success / failure rates
├── <successCacheDir>/                   # success cache, sub-keyed by changeType
│   ├── add-neurons/<hash>.json
│   ├── add-synapses/<hash>.json
│   ├── change-squash/<hash>.json
│   ├── coordinated-structural/<hash>.json
│   ├── remove-neuron/<hash>.json
│   ├── remove-synapse/<hash>.json
│   ├── remove-low-impact/<hash>.json
│   └── cache-informed-removal/<hash>.json
├── <failureCacheDir>/                   # failure cache (mirrors changeType layout)
└── <creatureUuid>/                      # per-creature work area
    ├── .discovery.lock                  # advisory lock for single-writer safety
    ├── selected_indices.json            # sample indices chosen for analysis
    └── focus-selection[-retry-N].json   # focus-neuron selection trace
```

```mermaid
graph TD
    classDef root fill:#9b59b6,stroke:#8e44ad,color:#fff
    classDef dir fill:#3498db,stroke:#2980b9,color:#fff
    classDef file fill:#2ecc71,stroke:#27ae60,color:#fff

    R[".discovery/"]:::root
    C["candidates/<runName>/<timestamp>/"]:::dir
    S["successCacheDir/<changeType>/"]:::dir
    X["failureCacheDir/<changeType>/"]:::dir
    L["<creatureUuid>/"]:::dir

    R --> C & S & X & L
    C --> CO["original.json"]:::file
    C --> CC["candidate-*.json"]:::file
    C --> CS["summary.json"]:::file
    C --> CD["diagnostics.json"]:::file
    S --> SH["{hash}.json"]:::file
    X --> XH["{hash}.json"]:::file
    L --> LL[".discovery.lock"]:::file
    L --> LF["focus-selection[-retry-N].json"]:::file
```

> [!NOTE]
> Each cache entry is a JavaScript Object Notation (JSON) document. The `{hash}`
> filename is a deterministic cache key derived from the structural signature
> plus weight-exponent buckets — see
> [DISCOVERY_ARCHITECTURE.md §Cache Key Generation](DISCOVERY_ARCHITECTURE.md#-cache-key-generation).
> Some fields evolve across releases (notably the success-cache metadata
> extended in #1733); when a cache entry is missing newer fields the runner
> falls back to legacy behaviour rather than rejecting the entry.

### 🆔 UUID resolution — the `loadFrom` rule

Every JSON payload in the cache identifies neurons and synapses by their
**Universally Unique Identifier (UUID)**, never by the runtime integer `id`. On
reload, `loadFrom` resolves synapses by UUID first; integer IDs are accepted
only as a fallback for internal round-trips where UUIDs may not be present
(Issue #2090). This matches the wire-format invariant for `exportJSON()` and the
FFI bridge — see [`AGENTS.md`](../AGENTS.md) §"Neuron UUID stability" and the
FFI flow diagram in
[DISCOVERY_ARCHITECTURE.md](DISCOVERY_ARCHITECTURE.md#-ts-host--rust-extension-data-flow).

> [!TIP]
> When manually inspecting `.discovery/.../candidate-*.json` files, expect to
> see only `uuid`, `fromUUID`, and `toUUID` fields on neurons and synapses. A
> `id`, `fromId`, or `toId` field appearing in a cache entry is a bug — please
> open an issue.

## 📁 Data Layout Expectations

Discovery operates on two directories that can be shared across nodes:

1. **Creature samples** – a directory of JSON exports produced by
   `Creature.exportJSON()` (or the equivalent `exportSnapshotJSON()`) with a
   `score` tag that reflects each candidate's baseline performance.
2. **Discovery dataset** – a directory containing the sampled training data used
   exclusively for the discovery phase. The runner never mutates these inputs.

The stock discovery scanner demonstrates how to select the top scored candidate
safely:

```ts
const result = await best.creature.discoveryDir(cliArgs.dataDir, options);
console.info(result);

if (result.improvement) {
  const exported = result.improvement.creature;
  addTag(exported, "score", `${result.improvement.score}`);
  addTag(exported, "error", `${result.improvement.error}`);
  addTag(exported, "Discovery", `${result.improvement.message}`);
  await saveCreature(cliArgs.targetFile, exported);
  console.info(`Discovery saved to ${cliArgs.targetFile}`);
} else {
  console.info("Discovery completed with no improvement this round.");
}
```

Key practices drawn from production usage:

- **Assert CLI inputs** – convert and validate numeric flags up-front to fail
  fast on misconfigured jobs.
- **Ignore unscored samples** – skip JSON files that lack a numeric `score` tag
  so incomplete uploads never displace a validated creature.
- **Safe writes** – persist improved creatures via a temporary file
  (`*.working`) followed by an atomic rename to avoid zero-length files if the
  host crashes mid-write.

> [!TIP]
> Safe writes using a `*.working` temporary file followed by an atomic rename
> are strongly recommended in production. Interrupted writes that open the final
> path directly can leave a zero-length artefact and break downstream fetchers.

## 🔄 Operating the Discovery Loop

A long-running controller typically repeats the following pattern while a
discovery window is open:

1. Fetch the latest samples from your exchange point (for example, `rsync` or
   S3). At example.com we run `model_fetch.sh example-sampler` to mirror the
   newest JSON files.
2. Ensure liveness markers are updated (e.g. touching `.run.pid` each iteration)
   so orchestration can detect stalled workers.
3. Launch the discovery scan with the desired overrides (your own entry script):

   ```bash
   deno run \
     --v8-flags=--max-old-space-size=8192 \
     --allow-read --allow-write --allow-net --allow-ffi --allow-env \
     your-discovery-worker.ts \
     --directory="/srv/example.com/samples" \
     --dataDir="/srv/example.com/discovery-data" \
     --targetFile="/srv/example.com/outbox/${HOSTNAME}-${USER}.json" \
     --discoveryRecordTimeOutMinutes=15 \
     --discoveryBatchSize=25 \
     --discoverySampleRate=0.01
   ```

4. On success, extract the `Discovery` tag from the returned JSON and include it
   in audit logs or commit messages before promoting the improved creature
   through staging.
5. Exit the loop early if the orchestration layer signals (for example via a
   `.spot_termination` sentinel) that the worker must drain.

The reference `run.sh` worker script includes lightweight guards that you can
adapt:

- Guard dependencies with `command -v` to provide actionable error messages when
  `deno` or `jq` is missing.
- Validate CLI flags (`--timeout`, `--discoverySampleRate`, and friends) before
  running any side-effects.
- Touch `.run.pid` to acknowledge the worker is still alive between iterations.

## 💾 Memory Management

- Tune `discoveryRustFlushRecords` to control how many discovery samples are
  buffered in memory before the Rust recorder is flushed. Lowering the value
  (for example `--discoveryRustFlushRecords=2048`) reduces V8 heap growth at the
  cost of more frequent, smaller Parquet chunks and extra merge work at the end
  of the run.
- The default chunk size (4,096 samples) balances throughput and peak memory for
  most workloads, but busy datasets or constrained workers may benefit from
  smaller chunks coupled with increased batch timeout settings.

> [!NOTE]
> The default chunk size of 4,096 samples is chosen to balance throughput and
> peak memory for typical workloads. Adjust `discoveryRustFlushRecords` based on
> your available heap and dataset characteristics — smaller values reduce memory
> pressure but increase merge overhead at the end of each run.

## 📊 Handling Discovery Results

`discoveryDir()` returns an object containing baseline metrics, raw discovery
hints, and any validated improvements. When `result.improvement` is defined:

- The improved creature inherits new weights and structural changes. Preserve
  the returned JSON verbatim so the receiving trainer sees the exact candidate
  that discovery validated.
- Tags contain the new `score`, `error`, and a human-readable `message`
  describing the change.
- The orchestrator should still re-score the candidate on the full production
  dataset before promoting it to avoid overfitting to the sampled discovery
  data.

When `result.improvement` is `undefined`, discovery exhausted the search space
for the allotted window. Record the run duration and retry later with a
refreshed sample or extended timeout.

### Error impact estimation

Discovery candidates report an `expectedErrorReduction` field which is now
normalised to the creature's total error before being logged or ranked. The
estimator walks backwards from each output neuron, distributing error share
across inbound synapses proportional to their absolute weights (falling back to
equal splits when weights sum to ~0). A neuron that feeds an output via 100
equally weighted synapses therefore receives at most `1 / 100` of that output's
error share, and upstream neurons inherit the product of shares along the path.
Shares from every path are summed, computed in one reverse pass over neuron
indices whose cost is linear in synapses (Issue #4280). A recurrent synapse
credits its source once without propagating further.

This normalisation prevents large hidden layers from exaggerating their impact
and keeps the "expected vs actual" comparison realistic even for huge
creatures—particularly those similar to the `GRQ-3-1` sample with hundreds of
synapses terminating at each output. Consumers of `expectedErrorReduction`
should rely on the normalised value; no additional scaling is required in
controllers or dashboards.

## 🛠️ Troubleshooting Checklist

- **Rust module not found** – run `./scripts/runlib.sh` and confirm
  `isRustDiscoveryEnabled()` returns `true`. Use `NEAT_AI_LIB_PATH` to point
  directly at the compiled library if your installation directory differs from
  the defaults.
- **JSON outputs are empty** – check that the controlling script writes to a
  temporary file before renaming. Interrupted writes that open the final path
  directly can leave a zero-length artefact and break downstream fetchers.
- **No improvements recorded** – inspect the discovery dataset size and sample
  rate. Increasing `discoverySampleRate` or refreshing the sampled data often
  uncovers new mutations for consideration.

## 🔍 Focus Selection Analysis

Discovery automatically generates JSON analysis files documenting which neurons
were considered for focus during each selection phase. These files are written
into the creature's own work area — `.discovery/{creatureUuid}/` — and provide
detailed insight into the weighted random selection process. The `discoveryID`
recorded inside each file is that same creature UUID.

### 📄 File Format

Each focus selection produces a JSON file with the following structure:

```json
{
  "discoveryID": "a1b2c3d4",
  "timestamp": "2025-11-22T10:30:45.123Z",
  "costOfGrowth": 0.05,
  "selectionMethod": "weighted",
  "totalCandidates": 6,
  "selectedCount": 2,
  "totalWeightedSum": 1.234,
  "weightConcentrationRatio": 0.18,
  "candidates": [
    {
      "neuronUuid": "neuron-high-high",
      "totalError": 1.0,
      "impact": 0.95,
      "potentialErrorReduction": 0.95,
      "activationAffectPct": 95.0,
      "weightedScore": 0.950095,
      "selected": true
    },
    ...
  ],
  "lowImpactNeurons": [
    {
      "neuronUuid": "neuron-low-low",
      "impact": 0.001,
      "activationAffectPct": 0.1,
      "totalError": 0.1,
      "reason": "Impact 0.001000 < cost of growth 0.05"
    }
  ],
  "retryNumber": 2
}
```

### 📋 Field Descriptions

#### Analysis Metadata

- **discoveryID** – Short identifier for this discovery run (typically last 8
  chars of creature UUID)
- **timestamp** – ISO 8601 timestamp when neurons were selected
- **costOfGrowth** – Structural penalty threshold used for growth decisions
- **selectionMethod** – Selection strategy: `"weighted"`, `"all"`,
  `"random-fallback-nan"`, `"random-fallback-zero"`, or `"round-robin-drought"`.
  `"round-robin-drought"` is the plateau fallback (#3074) — see
  `weightConcentrationRatio` below.
- **totalCandidates** – Total number of neurons evaluated (hidden + output
  neurons)
- **selectedCount** – Number of neurons chosen for analysis this round
- **totalWeightedSum** – Sum of weighted scores (may be scaled to respect output
  error caps)
- **weightConcentrationRatio** – The heaviest candidate's share of the total
  roulette weight after the diversity floor, in `[0, 1]` (#3074). The
  **water-fill cap** clips each weight to at most a `1/N` share, so on a healthy
  distribution this stays near `1/N`. A value **≥ 0.5** means one neuron still
  dominates the wheel despite the floor — it is logged with a **⚠️** marker and
  signals a plateaued network where focus selection may repeat the same target.
  Persistent high values are what trigger the `"round-robin-drought"` fallback.
  See the diversity-floor section of
  [`DISCOVERY_ARCHITECTURE.md`](DISCOVERY_ARCHITECTURE.md) for the mechanism.
- **retryNumber** – Present only on retry attempts (1, 2, 3, etc.)

#### Candidate Neuron Metrics

- **neuronUuid** – Unique identifier for the neuron
- **totalError** – Average absolute error for this neuron (capped by max output
  error)
- **impact** – Measure of how much the neuron affects outputs through outgoing
  synapse weights (0.0 to 1.0)
- **potentialErrorReduction** – `totalError × impact` – the creature-level error
  reduction if this neuron's error dropped to zero
- **activationAffectPct** – `impact × 100` – percentage of outputs affected by
  this neuron
- **weightedScore** – `totalError × (impact + ε)` – actual weight used in
  roulette-wheel selection
- **selected** – `true` if this neuron was chosen for analysis, `false`
  otherwise

**Candidates are sorted by `potentialErrorReduction` (descending)**, placing
neurons with the highest potential for creature-level improvement at the top of
the list.

#### Low-Impact Neurons

Neurons where `impact < costOfGrowth` are flagged as low-impact candidates. In
production these neurons contribute little to outputs and may be candidates for
removal if spare re-score workers are available. Each entry includes:

- **neuronUuid** – The neuron identifier
- **impact** / **activationAffectPct** – The neuron's influence metrics
- **totalError** – Average error magnitude
- **reason** – Human-readable explanation of why it's flagged

### 🧠 Interpreting the Analysis

1. **Verify weighted selection is working** – Compare the `weightedScore` values
   to the `selected` flags. Neurons with higher weighted scores should be
   selected more frequently across multiple runs.

2. **Identify high-potential neurons** – Look at the top candidates sorted by
   `potentialErrorReduction`. These represent the best opportunities for error
   reduction from the creature's perspective.

3. **Check for selection bias** – If the same neurons are always selected,
   verify that error values are being updated correctly and that different
   neurons have varying error levels. Inspect `weightConcentrationRatio`: a
   value **≥ 0.5** (flagged with ⚠️ in the logs) means one neuron dominates the
   wheel even after the diversity floor, so nominally-distinct focus neurons
   collapse onto one target — expect `selectionMethod` to switch to
   `"round-robin-drought"` once the plateau persists past the drought threshold.

4. **Monitor low-impact neurons** – If many neurons have
   `impact < costOfGrowth`, the network might benefit from pruning. These
   neurons consume growth budget but contribute minimally to outputs.

5. **Analyse retry patterns** – When `retryNumber` is present, compare across
   retries to see if the selection is exploring different neurons or repeatedly
   choosing the same ones (indicating exhausted options).

### 🗂️ File Naming Convention

Both names are relative to the creature's work area,
`.discovery/{creatureUuid}/`, and carry no timestamp prefix — the wall-clock
instant lives in the `timestamp` field inside the file:

- **First selection**: `focus-selection.json`
- **Retry selections**: `focus-selection-retry-{N}.json`

Multiple retry files in the same discovery run indicate that initial analysis
attempts did not yield viable candidates, triggering re-selection of different
focus neurons. Because the first selection always writes the same name, a rerun
for the same creature overwrites the previous trace.

### 🔎 Using the Analysis

**Debugging no-discovery situations**: When discovery runs for hours without
finding improvements, examine the focus selection JSON to verify:

- Are neurons with high `potentialErrorReduction` being selected?
- Is the `selectionMethod` falling back to random (indicating data quality
  issues)?
- Are most neurons showing very low error values (suggesting the creature is
  already well-optimised)?
- Do all candidates have similar weighted scores (reducing selection diversity)?

**Validating selection logic**: The JSON proves whether weighted random
selection is functioning correctly. Higher `weightedScore` values should
correlate with higher selection frequency when sampling the same creature
multiple times.

## 📚 See Also

- [`docs/README.md`](README.md) — topic index for all NEAT-AI documentation.
- [DISCOVERY_GUIDE.md](DISCOVERY_GUIDE.md) — user-facing introduction to
  Discovery and the distributed loop.
- [DISCOVERY_ARCHITECTURE.md](DISCOVERY_ARCHITECTURE.md) — pipeline internals
  and the TS ↔ Rust FFI data flow.
- [TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md) — which subsystems live in
  TypeScript versus Rust / WebAssembly (WASM).
- [GPU_ACCELERATION.md](GPU_ACCELERATION.md) — `wgpu` GPU backend selection
  (Metal / Vulkan / DirectX 12) and the GPU-only analysis requirement.
- [EXTERNAL_NEAT_AI_CORE.md](EXTERNAL_NEAT_AI_CORE.md) — vendored WASM artefact
  workflow.
- [`AGENTS.md`](../AGENTS.md) §"Neuron UUID stability" — wire-format invariant
  and the `loadFrom` UUID-first resolution rule.

---

**Up to:** [`README.md`](../README.md) (entry point) ·
[`docs/README.md`](README.md) (topic index).
