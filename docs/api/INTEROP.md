# 📤 Interop and Specialised Tooling

Transfer learning, topology export, and the Intelligent Design squash optimiser
— entry points that connect NEAT-AI to external machine-learning pipelines and
tooling.

> **Acronyms:** API (Application Programming Interface), JSON (JavaScript Object
> Notation), DOT (Graphviz description language), UUID (Universally Unique
> Identifier), ML (Machine Learning).

## 📦 Exports documented here

- Transfer learning: `exportCheckpoint`, `importCheckpoint`,
  `createSeededPopulation`, `refitFrozenCandidates`, `CheckpointInterface`,
  `CheckpointMetadata`, `CheckpointExportOptions`, `CheckpointImportOptions`,
  `PopulationSeedingOptions`, `FrozenRefitTarget`, `FrozenRefitCandidate`
- Topology export: `exportTopologyDot`, `exportTopologyJson`,
  `TopologyExportJson`, `TopologyExportNode`, `TopologyExportSynapse`
- Intelligent Design: `alternativeSquashes`, `cleanKnowledge`,
  `combineImprovements`, `combineKnowledge`, `getNeuronsToTest`,
  `getValidNeuronSquashes`, `makeModifiedCreature`,
  `makeModifiedCreatureWithPrevious`, `safeWriteJson`, `safeWriteJsonSync`,
  `scanForSquashImprovements`, `shuffle`, `IntelligentDesignWorkerHandler`,
  `BestNeuronSquash`, `TacitKnowledgeMap`

---

## 📦 Transfer Learning

Issue #1861: reuse trained creatures across related tasks. Export a creature as
a checkpoint with metadata, then import it into a new task — optionally freezing
weights and mapping UUIDs between different input/output configurations.

```typescript
import {
  createSeededPopulation,
  exportCheckpoint,
  importCheckpoint,
} from "@stsoftware/neat-ai";

import type {
  CheckpointExportOptions,
  CheckpointImportOptions,
  CheckpointInterface,
  CheckpointMetadata,
  PopulationSeedingOptions,
} from "@stsoftware/neat-ai";
```

### `exportCheckpoint(creature, options?)`

Exports a trained creature as a checkpoint with transfer learning metadata.

```typescript
const checkpoint = exportCheckpoint(creature, {
  sourceTask: "price-prediction",
  description: "Trained on 6 months of market data",
  generations: 5000,
  frozenNeuronIds: creature.neurons.filter((n) => n.type === "hidden").map(
    (n) => n.id,
  ),
});

// Save to disk
Deno.writeTextFileSync("checkpoint.json", JSON.stringify(checkpoint));
```

| Parameter                   | Type       | Description                                           |
| --------------------------- | ---------- | ----------------------------------------------------- |
| `creature`                  | `Creature` | The trained creature to export                        |
| `options.sourceTask`        | `string`   | Human-readable name for the source task               |
| `options.description`       | `string`   | Description of what the creature was trained on       |
| `options.generations`       | `number`   | Number of generations trained                         |
| `options.frozenNeuronIds`   | `number[]` | Live runtime neuron IDs to mark as frozen             |
| `options.frozenSynapseKeys` | `string[]` | Runtime pairs/triples (`fromId->toId:type`) to freeze |

**Returns:** `CheckpointInterface` — serialisable checkpoint object, version
`"2.0.0"`. The export options use live runtime IDs; the persisted
`frozenNeuronUuids` list uses stable wire UUIDs, and `frozenSynapseKeys` uses
UUID endpoints. Inputs and outputs use canonical `input-N` / `output-N` labels.
A pair key freezes every role on that pair; a triple selects its exact role,
including a trailing colon for an untyped synapse.

**Throws:** `TopologyError` (`INVALID_STATE`) for malformed or unmatched freeze
targets, including nonexistent synapses or roles. Empty lists are valid.

### `importCheckpoint(checkpoint, options?)`

Imports a checkpoint to create a creature for a new task, handling UUID mapping
when input/output dimensions differ from the source task. Hidden/constant
runtime IDs follow the
[creature import admission policy](CREATURE.md#runtime-neuron-id-admission),
including the normalisation pass before loading (`suppliedIds: true`).

The new task's input/output counts are passed through `options.targetInputCount`
/ `options.targetOutputCount` — not as positional arguments.

```typescript
type CheckpointImportOptions = {
  inputIdMapping?: Map<number, number>; // source→target input ID mapping
  outputIdMapping?: Map<number, number>; // source→target output ID mapping
  targetInputCount?: number; // inputs in the target task
  targetOutputCount?: number; // outputs in the target task
  freezeHidden?: boolean; // freeze hidden weights (default false)
};

function importCheckpoint(
  checkpoint: CheckpointInterface,
  options?: CheckpointImportOptions,
): Creature;
```

```typescript
const checkpoint = JSON.parse(Deno.readTextFileSync("checkpoint.json"));
// new task: 8 inputs, 3 outputs
const creature = importCheckpoint(checkpoint, {
  targetInputCount: 8,
  targetOutputCount: 3,
});
```

| Parameter                   | Type                  | Description                                             |
| --------------------------- | --------------------- | ------------------------------------------------------- |
| `checkpoint`                | `CheckpointInterface` | The checkpoint to import                                |
| `options.targetInputCount`  | `number`              | Inputs in the target task (defaults to the source)      |
| `options.targetOutputCount` | `number`              | Outputs in the target task (defaults to the source)     |
| `options.inputIdMapping`    | `Map<number, number>` | Source→target input ID mapping (positional if omitted)  |
| `options.outputIdMapping`   | `Map<number, number>` | Source→target output ID mapping (positional if omitted) |
| `options.freezeHidden`      | `boolean`             | Freeze hidden neuron weights (default `false`)          |

**Returns:** `Creature` — a creature adapted to the target task.

**Throws:** `ValidationError` when the checkpoint's `creature.input` /
`creature.output`, or an explicitly supplied `targetInputCount` /
`targetOutputCount`, is not an integer in `[1, 1_000_000]`. A checkpoint is
untrusted input — it is read off disk or the network — so the shape is checked
at the boundary before anything is allocated (Issue #3714).

**Behaviour change.** For UUID checkpoints, `importCheckpoint` previously
ignored explicit `inputIdMapping` and `outputIdMapping` wherever the source UUID
still resolved in the target (for example, a same-size swap). These mappings now
take effect with or without freeze lists and can change the network's results.

Freeze targets follow explicit input/output remapping (input IDs are zero-based;
output IDs are `-(index + 1)`). Import refuses targets removed by task
adaptation with `TopologyError` (`INVALID_STATE`) rather than silently losing
protection. Existing frozen flags and `freezeHidden` are additive.

Version `"1.0.0"` accepts synapse pairs and triples whose UUID endpoints each
identify one neuron. Each numeric freeze target needs an unambiguous UUID
association in the original creature payload. Canonical input/output IDs can
also be resolved. Hidden IDs absent from the payload cannot be recovered from
UUID hashes: import throws an actionable `TopologyError` (`INVALID_STATE`)
asking for re-export from the original live creature. Successful legacy
conversion upgrades the checkpoint's freeze fields to version `"2.0.0"` in place
before ID normalisation, so repeated imports retain the protections.

### `createSeededPopulation(options)`

Creates an initial population mixing pre-trained creatures with randomly
initialised ones.

```typescript
const population = createSeededPopulation({
  inputCount: 8,
  outputCount: 3,
  populationSize: 50,
  seeds: [checkpointA.creature, checkpointB.creature],
  layers: [{ count: 5, squash: "TANH" }],
});
```

| Parameter        | Type               | Description                                |
| ---------------- | ------------------ | ------------------------------------------ |
| `inputCount`     | `number`           | Number of inputs for the target task       |
| `outputCount`    | `number`           | Number of outputs for the target task      |
| `populationSize` | `number`           | Total population size (including seeds)    |
| `seeds`          | `CreatureExport[]` | Pre-trained creatures to include as seeds  |
| `layers`         | `object[]`         | Optional layer config for random creatures |

**Returns:** `CreatureExport[]` — array of creature exports ready for evolution.

### What freezing guarantees (Issue #4260)

Freezing a neuron or synapse (`setNeuronFrozen`, `setSynapseFrozen`,
`freezeHiddenLayers`) protects it from more than value mutation:

- Bias and weight mutation skip frozen parts.
- Add-synapse, remove-synapse, remove-neuron, a squash change and crossover
  leave a frozen neuron (its type, bias, squash and set of inward synapses) and
  every frozen synapse in place. An operator whose edit would break that is
  rolled back and reports no change.
- Population father selection preserves neuron and synapse `frozen` marks when
  aligning the father with the mother, so crossover can enforce the inherited
  frozen values and flags. Unfrozen elements omit the optional flag on export.
- A new synapse may still land on an output neuron that is not frozen.
- Training leaves each frozen bias and weight bit-identical and keeps the marks;
  call `unfreezeAll()` to let training move them.

### `refitFrozenCandidates(creature, target, values)`

Replaces one frozen bias or one frozen weight with caller-supplied values. Each
finite value yields its own candidate creature with only that one value replaced
and the frozen flag kept; several values are never put into one creature. A
value whose magnitude exceeds `MAX_SAFE_WEIGHT_BIAS` (`Number.MAX_SAFE_INTEGER`,
the shared weight/bias limit that loading enforces) is rejected rather than
returned as a candidate holding a different, clamped value. Nothing is scored
here — the caller scores each candidate, and rejecting one value never drops
another. The input creature is not modified.

```typescript
const candidates = refitFrozenCandidates(
  creature,
  { kind: "weight", from: "input-0", to: "hidden-uuid" },
  [0.25, 0.5, Number.NaN],
);
// candidates[0..1]: { accepted: true, creature }; candidates[2]: { accepted: false, reason }
```

| Parameter | Type                | Description                                                                             |
| --------- | ------------------- | --------------------------------------------------------------------------------------- |
| `target`  | `FrozenRefitTarget` | `{ kind: "bias", neuron }` or `{ kind: "weight", from, to, type? }`, using export UUIDs |
| `values`  | `readonly number[]` | Values to try, in order                                                                 |

**Returns:** `FrozenRefitCandidate[]` — one entry per value, in order. A value
that is not a finite number, or whose magnitude exceeds the limit, is
`{ accepted: false, reason }`; the other entries are unaffected. Every accepted
candidate holds exactly its reported `value`. Creature, neuron and synapse tags,
memetic data, and the semantic version survive the refit. Candidates are
independent of one another and of the source creature.

An empty value list returns `[]` for a valid target. Target validation still
runs when the list is empty or every value is rejected.

**Throws:** `ValidationError` (reason `OTHER`) when `values` is not an array, or
the target is missing, not frozen, or (for a weight with no `type`) ambiguous
because the pair carries several roles.

---

## 🗺️ Topology export (DOT / JSON)

Issue #2417: Thin wrappers over the NEAT-AI-core `CompiledNetwork.to_dot` and
`CompiledNetwork.to_topology_json` bindings. Returns Graphviz DOT or structured
JSON for external tooling (renderers, snapshots, viewers) without
re-implementing the formatter on the TypeScript side.

```typescript
import { exportTopologyDot, exportTopologyJson } from "@stsoftware/neat-ai";

import type {
  TopologyExportJson,
  TopologyExportNode,
  TopologyExportSynapse,
} from "@stsoftware/neat-ai";

const dot = exportTopologyDot(creature); // Graphviz string
const json: TopologyExportJson = exportTopologyJson(creature);
```

`TopologyExportNode` and `TopologyExportSynapse` describe the shape of the
entries inside `TopologyExportJson.nodes` and `.synapses`.

---

## 🧠 Intelligent Design (squash optimiser)

Systematic optimisation of activation functions per neuron via brute-force
search. Tests alternative squash functions and applies the best combination.

```typescript
import {
  alternativeSquashes,
  cleanKnowledge,
  combineImprovements,
  combineKnowledge,
  getNeuronsToTest,
  getValidNeuronSquashes,
  IntelligentDesignWorkerHandler,
  makeModifiedCreature,
  makeModifiedCreatureWithPrevious,
  safeWriteJson,
  safeWriteJsonSync,
  scanForSquashImprovements,
  shuffle,
} from "@stsoftware/neat-ai";

import type { BestNeuronSquash, TacitKnowledgeMap } from "@stsoftware/neat-ai";
```

For the complete narrative guide, see
[`docs/INTELLIGENT_DESIGN.md`](../INTELLIGENT_DESIGN.md).

---

## 🔗 Related topics

- [Creature](CREATURE.md) — `Creature.exportJSON()` produces the
  `CreatureExport` consumed by transfer learning.
- [Evolution API](EVOLUTION.md) — `createSeededPopulation()` integrates with
  `Creature.evolveDir()`.
- [`docs/INTELLIGENT_DESIGN.md`](../INTELLIGENT_DESIGN.md) — squash optimisation
  guide.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
