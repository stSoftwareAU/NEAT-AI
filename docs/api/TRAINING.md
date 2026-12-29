# 🎓 Training API

Backpropagation options, sparse training controls, and the synthetic synapse
densification step.

> **Acronyms:** API (Application Programming Interface), MSE (Mean Squared
> Error), DRY (Don't Repeat Yourself), WASM (WebAssembly), GC (Garbage
> Collection).

NEAT-AI uses elastic backpropagation to train creatures within each generation.
Training is invoked internally by `evolveDir()`; the configuration types below
are documented so you can see which defaults that training runs with, and how
the synthetic-synapse step fits into the pipeline.

## 📦 Types referenced here

> [!IMPORTANT]
> None of the types below are re-exported from `mod.ts`, so consumers **cannot**
> import them. They are documented here for architectural reference and for the
> defaults they resolve to. The public way to configure training is
> [`NeatOptions`](CONFIGURATION.md), which `evolveDir()` accepts.

- `BackPropagationOptions` (internal; `Partial<BackPropagationArguments>` — the
  input to `createBackPropagationConfig()`, which the training pipeline calls
  for every training run)
- `TrainOptions` (internal; `Partial<TrainArguments>`, which extends
  `BackPropagationArguments` — the options the internal `trainDir()` entry point
  accepts)
- Synthetic synapse helpers (internal — documented here for architectural
  reference)

## ⚙️ BackPropagationOptions

```typescript
interface BackPropagationOptions {
  learningRate?: number; // 0–1 (default: 0.01); every strategy starts here
  sparseRatio?: number; // TypeScript sparse helpers only (default: 1.0); trainDir refuses < 1
  plankConstant?: number; // Minimum unit of change (default: 0.000_000_1)
  maximumBiasAdjustmentScale?: number; // Max bias delta (default: 1)
  maximumWeightAdjustmentScale?: number; // Max weight delta (default: 1)
  disableRandomSamples?: boolean; // Use sequential sampling (default: false)
  learningRateStrategy?: "fixed" | "decay" | "adaptive" | "warm_restart"; // Default: random
  learningRateDecay?: number; // Decay factor (default: 0.95)
}
```

> [!NOTE]
> Issue #4240 removed the options the Rust trainer ignored without a word:
> `generations`, `trainingMutationRate`, `limitBiasScale`, `limitWeightScale`,
> `disableBiasAdjustment`, `disableWeightAdjustment`, `batchSize`,
> `initialLearningRate`, `l1WeightDecay`, `l2WeightDecay`, `l1BiasDecay`,
> `l2BiasDecay` and the `TrainOptions` field `log`. Setting one throws a
> `ConfigurationError` (`REMOVED_OPTION`) before anything trains, and a
> `sparseRatio` below 1 throws a `RustTrainDirError` (`SPARSE`).

### 🧬 TrainOptions — additional training fields

`TrainOptions` extends `BackPropagationOptions` with these optional fields:

| Field                | Type         | Default | Description                                                                               |
| -------------------- | ------------ | ------- | ----------------------------------------------------------------------------------------- |
| `syntheticSynapses`  | `boolean`    | `false` | Generate dense inter-layer synapses before backprop, then prune near-zero ones after.     |
| `feedbackLoop`       | `boolean`    | `false` | Feed previous output back as input for time-series tasks.                                 |
| `trainingSampleRate` | `number`     | `1`     | Fraction of the dataset each **backprop** iteration reads (0.0001–1). Not a fitness knob. |
| `trainer`            | `"ordinary"` | unset   | Select the ordinary native trainer; requires variational v1 support for ordinary.         |
| `outputWeights`      | `number[]`   | unset   | Per-output weights for a weighted MSE / RMSE, applied only by the Rust trainer.           |

> [!IMPORTANT]
> **`trainingSampleRate` samples records for backpropagation only.** It resolves
> in the `neat-ai` crate (`neat-ai/src/training/`, call `training.settings`) and
> lands as `maxRecords` on the training path — it never reaches
> `src/architecture/Fitness.ts`, so lowering it leaves the cost of **scoring**
> untouched. Scoring is made cheaper by pointing the run at a smaller corpus;
> see
> [Fitness corpus fidelity](../config/TRAINING.md#-fitness-corpus-fidelity--not-trainingsamplerate)
> (Issue #3926).

### 💡 Direct training example

```typescript
import { Creature } from "@stsoftware/neat-ai";

const creature = new Creature(2, 1);

// Activate, then propagate errors
const input = new Float32Array([1.0, 0.0]);
const expected = new Float32Array([1.0]);

creature.activate(input);
// Propagation is handled internally by evolveDir() during evolution.
```

For backprop strategy details (minimum-change updates, saturation avoidance,
plank constant), see [`docs/BACKPROP_ELASTICITY.md`](../BACKPROP_ELASTICITY.md).

---

## 🧪 Synthetic Synapses

Issue #1919: synthetic synapses address a key weakness of NEAT's incremental
topology growth — newly evolved networks often have sparse inter-layer
connectivity compared to conventional dense neural networks. Synthetic synapses
temporarily densify the network during backpropagation, giving gradient descent
a richer search space to discover useful connections.

### Lifecycle

The synthetic synapse lifecycle has three phases, all handled automatically when
`syntheticSynapses: true` is set in the training options:

1. **Generation** — Before backpropagation begins, `generateSyntheticSynapses()`
   computes a topological layer assignment for every neuron and adds zero-weight
   synapses between each pair of adjacent layers. Existing connections, constant
   neurons, and frozen neurons are skipped.
2. **Training** — Standard backpropagation runs with the additional synthetic
   synapses present. Useful connections are trained to non-trivial weights;
   unhelpful ones remain near zero.
3. **Pruning** — After training completes, `removeSyntheticSynapses()` removes
   any synthetic synapse whose absolute weight remains below a threshold
   (default: `plankConstant`, 1e-7). Synthetic synapses trained to meaningful
   weights are retained as permanent connections. Orphaned neurons are cleaned
   up automatically. When the native trainer stops the run at its deadline, or
   the deadline has passed before finalisation starts, near-zero synthetic
   synapses are disconnected directly, without the compaction pass (when the
   trainer stops with no completed epoch and unchanged weights all of them are
   removed, so the input creature comes back).

### Enabling synthetic synapses

Synthetic synapses are opt-in, and the switch lives on `TrainOptions` — the
options the internal `trainDir()` entry point accepts
(`src/config/TrainOptions.ts`).

> [!WARNING]
> `syntheticSynapses` is **not** a `NeatOptions` field, so it cannot be enabled
> through `evolveDir()`, `evolveDataSet()`, or `createNeatConfig()`. Passing it
> in those options is a type error, and the train options the evolution loop
> builds internally (`src/NEAT/NeatScheduling.ts`) do not forward it. There is
> currently no public API that turns synthetic synapses on.

Internally — and in the repository's own tests — the flag is set on the options
handed to `trainDir()`:

```typescript
// Internal: `trainDir` is not exported from `mod.ts`. Shown for reference.
import { trainDir } from "@architecture/Training.ts";
import { Costs } from "@costs";

const result = trainDir(creature, dataDir, {
  iterations: 100,
  syntheticSynapses: true, // Enable synthetic synapse generation
}, Costs.find("MSE"));
```

### Internal functions

These functions are used internally by the training pipeline and are **not**
exported from `mod.ts`. They are documented here for architectural reference.

#### `trainDir` and `trainDirAsync`

`trainDir(creature, dataDir, options, cost)` remains synchronous.
`WorkerProcessor` awaits `trainDirAsync` with the same arguments and result
contract. Its native FFI call is asynchronous, allowing a quarantined worker to
terminate without waiting for training (Issue #4126). Neither entry point is
exported from `mod.ts`.

Set `TrainOptions.trainer: "ordinary"` to request the ordinary native trainer,
including bias updates. The bridge sends `variational: { "mode": "ordinary" }`
only for that explicit setting, after checking variational capability v1 lists
`ordinary`. An unsupported request throws `RustTrainDirError` with reason
`VARIATIONAL` before training. Leave `trainer` unset to omit the wire field and
retain the library's mode selection (current libraries draw a mode from the run
seed). Tests comparing ordinary gradients or requiring a bias update should
select the ordinary trainer explicitly.

Native-enabled `evolveDir` uses a real worker even with `threads: 1` and refuses
an in-process initialisation fallback, so quarantine can drop the isolate's
pending native operation.

#### `generateSyntheticSynapses(creature, options?)`

Adds zero-weight synapses between neurons in adjacent topological layers.

| Parameter  | Type                       | Description                               |
| ---------- | -------------------------- | ----------------------------------------- |
| `creature` | `Creature`                 | The creature to modify (mutated in place) |
| `options`  | `SyntheticSynapsesOptions` | Optional generation limits                |

**`SyntheticSynapsesOptions`**:

| Field          | Type     | Default | Description                                                                                                      |
| -------------- | -------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| `maxPerTarget` | `number` | `50`    | Maximum synthetic connections per target neuron per layer pair. Prevents combinatorial explosion on wide layers. |

**Returns:** `SyntheticSynapsesResult`

| Field           | Type          | Description                                         |
| --------------- | ------------- | --------------------------------------------------- |
| `addedCount`    | `number`      | Number of synthetic synapses added                  |
| `syntheticKeys` | `Set<string>` | Set of `"fromIndex-toIndex"` keys for later cleanup |
| `skippedCount`  | `number`      | Connections skipped due to the per-target cap       |

#### `removeSyntheticSynapses(creature, syntheticKeys, threshold?)`

Prunes near-zero synthetic synapses after training. Synthetic synapses that have
been trained to non-trivial weights are retained as permanent connections.

| Parameter       | Type          | Default | Description                                     |
| --------------- | ------------- | ------- | ----------------------------------------------- |
| `creature`      | `Creature`    |         | The creature to prune (mutated in place)        |
| `syntheticKeys` | `Set<string>` |         | Keys returned by `generateSyntheticSynapses()`  |
| `threshold`     | `number`      | `1e-7`  | Maximum absolute weight to consider "near zero" |

**Safety rules:**

- Typed synapses (IF condition/positive/negative) are never removed.
- Output neurons always retain at least one inward connection.
- Orphaned neurons are handled by the standard compact function (DRY).

**Returns:** `RemoveSyntheticSynapsesResult`

| Field     | Type     | Description                                              |
| --------- | -------- | -------------------------------------------------------- |
| `removed` | `number` | Number of synthetic synapses zeroed (removed by compact) |

#### `dropSyntheticProbes(creature, syntheticKeys, threshold?)`

Disconnects the same near-zero untyped synthetic synapses as
`removeSyntheticSynapses()`, without compacting or cleaning up orphans. Used
when the native trainer stopped the run at its deadline, or the deadline has
passed before finalisation starts (Issues #4394, #4489).

**Returns:** nothing.

#### `depthPerNeuron(creature)`

The depth of every neuron: its longest path from an input. It lives in
`src/propagate/GradientDepthProbe.ts`, and NEAT-AI-core works it out.

| Parameter  | Type       | Description                            |
| ---------- | ---------- | -------------------------------------- |
| `creature` | `Creature` | The creature whose topology to analyse |

**Returns:** `Int32Array` — the depth of each neuron, by neuron index.

**Rules:**

- Input and constant neurons → depth 0.
- Hidden neurons → the longest path from an input.
- Output neurons → always the greatest depth.
- Recurrent connections and self-loops are ignored.

---

## 🗜️ Compaction

After training, a creature is **compacted** to shed redundant structure before
it is scored. Compaction produces **two candidates** and lets the existing
score-based population selection pick the winner:

- **Safe** — only exact, behaviour-preserving folds. Its output is
  mathematically identical to the original, so its score is guaranteed to be `≥`
  the original. Built by `buildSafeCompact()`
  (`src/compact/CompactCreature.ts`).
- **Aggressive** — the safe folds **plus** a speculative low-impact prune. Built
  by `buildAggressiveCompact()` on top of the safe variant.

`Creature.compactVariants()` returns `{ safe?, aggressive? }`;
`selectCompactVariant()` (`src/compact/CompactVariants.ts`) chooses one.
`Creature.compact()` / `compactCreature()` are thin wrappers that return the
safe variant for back-compat.

### The invariant: safe is the floor

> **The safe variant is a guaranteed score floor, so the aggressive gamble can
> never cost anything.** `selectCompactVariant()` is score-gated: the safe
> variant wins ties and is the fallback; the aggressive candidate only displaces
> it when it is a **distinct** creature (different UUID) with a strictly higher
> finite score. Identical variants dedupe by UUID and the duplicate is never
> scored.

This invariant is load-bearing. Because the aggressive prune is **purely
structural and dataset-free** (it inspects synapse-weight magnitude only — no
training data is threaded into `compactCreature`) and can only ever be
**discarded** in favour of the safe floor, an over-eager prune is free. Two
changes would break it and must not be made without replacing this rationale:

1. **Do not add a training-data threshold to the aggressive prune.** Its safety
   comes precisely from being dataset-free and score-gated after the fact —
   threading data into compaction couples pruning to a particular dataset and
   voids the "costs nothing" guarantee.
2. **Do not drop the safe floor.** Removing the safe candidate (or letting the
   aggressive variant win a tie) removes the floor that makes the gamble free.

### The safe folds

The safe variant is exactly these exact, lossless transforms:

1. **Constant fold into additive consumers.** A `type:"constant"` neuron emits
   the fixed scalar `bias`. For every **non-aggregate** consumer `B`, the
   contribution `weight · constant.bias` is folded into `B.bias` and the synapse
   dropped; once a constant has no outbound synapses it is deleted. A constant
   feeding an **aggregate** consumer (`MAXIMUM`/`MINIMUM`/`IF`) is retained.
   (`src/compact/ConstantFold.ts`)
2. **Transitive constant fold to a fixpoint + zero-varying-input collapse.**
   Each fold can turn another neuron's inputs entirely constant, so the pass
   repeats until nothing changes. A hidden neuron with **zero** genuinely
   varying inputs collapses to the fixed scalar `squash(pre)` (via the standard
   `Activations.find()` lookup) and is folded downstream like a constant. A
   neuron with even one varying input is never treated as constant.
   (`src/compact/ConstantFold.ts`)
3. **Exact `IF`-collapse when all condition inputs are constant.** An `IF`
   selects its branch by `condition = Σ(condition-type inputs)`. When every
   condition input is constant the selector is fixed at compaction time, so the
   `IF` collapses losslessly to its always-taken branch: the taken branch's
   synapses become ordinary additive edges and the squash is rewritten to
   `IDENTITY`. (`src/compact/IfCollapse.ts`)
4. **Redundant-constant merge into canonical bias-1 constants.** The constants
   step 1 must retain — those feeding an aggregate consumer — are re-pointed at
   at most **three** canonical constants with the fleet-wide well-known UUIDs
   `constant-0` … `constant-2`, so breeding aligns them across machines exactly
   like `input-N`. Each original bias moves onto the outgoing weight
   (`bias b × weight w` → `bias 1 × weight w·b`), which is exact because a
   constant contributes only the product `b · w`. Three slots, because a (from,
   to) pair may hold only one synapse and one `IF` can take a different constant
   on each of its `condition`/`positive`/`negative` roles; values sharing an
   `IF` role (or feeding an additive consumer) are summed into one edge instead.
   A consumer needing more distinct sources than there are free slots — a
   `MAXIMUM` fed by four constants, say — keeps the surplus constants unchanged.
   Frozen constants, consumers and synapses are never touched.
   (`src/compact/ConstantMerge.ts`)
5. **Parallel bridge merge.** Hidden neurons with exactly one inbound and one
   outbound synapse and an additive squash (`IDENTITY`, or `COMPLEMENT`
   rewritten to it) that feed the **same** target collapse into one `IDENTITY`
   neuron carrying `w_out·w_in` per source and `Σ(w_out·bias)` as its bias.
   Three guards keep it lossless (Issue #3809): the merged neuron is the group
   member **latest in the export's neuron order**, so every redirected synapse
   stays forward rather than becoming a stripped recurrent edge; the target must
   **sum** the contributions, so every aggregate target
   (`MAXIMUM`/`MINIMUM`/`IF`) is declined — `IF` included, because
   re-associating one of its per-role float32 sums is exact only in real
   arithmetic, and a rounding-sized shift either flips its branch selector or
   moves the selected branch's value. (`src/compact/ParallelBridgeMerge.ts`)

The aggressive prune adds one non-exact step: it drops **untyped** synapses
whose `|weight|` is below `AGGRESSIVE_PRUNE_WEIGHT_THRESHOLD = 1e-3`
(`src/compact/AggressivePrune.ts`) — including synapses into aggregate consumers
and non-constant neurons that the safe variant must leave untouched. Frozen
synapses, typed synapses (`IF` roles), synapses into `IF` neurons, and an
output's last inbound edge are never pruned.

```mermaid
flowchart LR
    O[Trained creature] --> S["buildSafeCompact<br/>exact folds only"]
    S -->|safe = guaranteed floor| SEL{"selectCompactVariant<br/>(score-gated)"}
    S --> A["buildAggressiveCompact<br/>safe folds + low-weight prune<br/>(dataset-free)"]
    A -->|distinct candidate| SEL
    SEL -->|aggressive strictly higher score| KEEP[aggressive]
    SEL -->|tie / lower / identical| FLOOR[safe floor]
```

---

## 🔗 Related topics

- [Configuration reference](CONFIGURATION.md) — training fields on `NeatOptions`
  (`trainPerGen`, `trainingSampleRate`, etc.).
- [Costs and activations](COSTS_AND_ACTIVATIONS.md) — cost functions used inside
  the training loop.
- [Evolution API](EVOLUTION.md) — `Creature.evolveDir()` invokes training each
  generation.
- [`docs/BACKPROP_ELASTICITY.md`](../BACKPROP_ELASTICITY.md) — narrative on
  minimum-change weight updates.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
