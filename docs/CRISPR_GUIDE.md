# 🧬 CRISPR Guide

> **CRISPR (Clustered Regularly Interspaced Short Palindromic Repeats)** is a
> real-world gene-editing technique
> ([Wikipedia](https://en.wikipedia.org/wiki/CRISPR),
> [Nature primer](https://www.nature.com/scitable/topicpage/crispr-cas9-a-precise-tool-for-33169884/)).
> In [NEAT-AI](../AGENTS.md#-terminology) we borrow the name for **targeted,
> hand-crafted edits to a creature's genome** — splicing in new neurons or
> wrapping existing outputs with extra activation/aggregation layers — without
> disturbing the UUIDs of neurons that survive the edit. The implementation
> lives in [`src/reconstruct/CRISPR.ts`](../src/reconstruct/CRISPR.ts); the API
> surface is summarised in [`docs/api/CREATURE.md`](api/CREATURE.md#-crispr).

This guide complements that API summary with the conventions and gotchas that
catch out new authors. For the project-wide vocabulary that places
[CRISPR](GLOSSARY.md#-themed--house-terms) alongside
[Grafting](GLOSSARY.md#-themed--house-terms),
[Discovery](GLOSSARY.md#-themed--house-terms), and
[Intelligent Design](GLOSSARY.md#-themed--house-terms), see the
[glossary](GLOSSARY.md); the documentation index is in
[`docs/README.md`](README.md).

> [!NOTE]
> **NEAT-AI vs standard NEAT.** Standard NEAT has no notion of hand-crafted gene
> edits — topology only ever changes through random add-node / add-connection
> mutation and crossover. CRISPR is a NEAT-AI-specific tool for **deliberate**,
> author-driven structural edits that preserve neuron UUIDs (the project's
> identity invariant). See the
> [NEAT-vs-NEAT-AI rule](../AGENTS.md#-neat-vs-neat-ai--which-term-to-use).

## 🧪 What a CRISPR injection looks like

```mermaid
flowchart LR
    DNA[📜 Hand-crafted DNA<br/>neurons + synapses] --> Read[Read and check<br/>legacy field names too]
    Read --> Inject[CRISPR.cleaveDNA<br/>insert or append + demote]
    Inject --> Pop[🧬 Target creature<br/>UUIDs preserved]
    Pop --> Score[📐 Score against probe dataset]
    Score -->|fitness lift| Keep[✅ Keep edit]
    Score -->|no lift| Drop[🗑️ Reject edit]
```

Rust does all of this, in `libneat_ai`
([`neat-ai/src/crispr/`](../neat-ai/src/crispr/mod.rs)). The TypeScript class
hands over the creature and the DNA, and puts the answer back.

A new hidden neuron takes the `uuid` that the DNA gives it, so later DNA can
name it, also after the creature has been saved and loaded. A neuron without
one, or with one that the creature already has, gets a new UUID. DNA that cannot
be used changes nothing, and one warning says why.

## Modes

| Mode     | Purpose                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------- |
| `insert` | Splice new hidden neurons in front of the existing outputs without changing the output count or output squash.   |
| `append` | Add new neurons (including new outputs) on top of the existing topology. The previous outputs become **hidden**. |

This guide focuses on `append` because that is where the bulk of the
hand-crafted DNA in production lives — and where the implicit conventions around
relative indexing live.

## The append + demote pattern

When append-mode DNA defines new output neurons, every previously-existing
output is **demoted to hidden** and a new output is added in its place. The
demoted neurons keep their place, bias and squash, and every synapse they had.
They get new UUIDs, because `output-0` and so on are the names of the new
outputs.

The intended use case is **wrapping** the previous output: the new output reads
from the demoted previous output via a synapse and applies an extra
transformation (e.g. a `TANH` clamp or a `MINIMUM` aggregator). This is how the
GRQ DNA files build per-creature output ensembles on top of an already-trained
creature.

### Index arithmetic

In append mode, places move by:

```ts
shift = firstNetworkOutputIndex - firstDnaOutputIndex + dna.neurons.length;
```

Every `fromRelative` / `toRelative` value `R` resolves to network index
`R + shift`. So picking a large, conventional anchor for `firstDnaOutputIndex`
keeps `R` values readable.

NEAT-AI exposes two constants for the recommended anchor:

```ts
import {
  CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX, // 100_000
  FROM_RELATIVE_DEMOTED_OUTPUT, //  99_999  (= ANCHOR - 1)
} from "@stsoftware/neat-ai";
```

With `firstDnaOutputIndex = CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX`:

| `fromRelative` value                    | Resolves to                                                      |
| --------------------------------------- | ---------------------------------------------------------------- |
| `CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX` | The first new output (the new `output-0`).                       |
| `FROM_RELATIVE_DEMOTED_OUTPUT` (99_999) | The **last** previously-existing output, just demoted to hidden. |
| `99_998`                                | The second-last demoted previous output.                         |
| `99_997`                                | The third-last demoted previous output.                          |
| ...                                     | ...                                                              |

The DNA fixtures `test/data/CRISPR/DNA-SANE.json` and `DNA-VOLUME.json` use a
smaller anchor (`1000`) for compactness. They are equivalent — the only thing
that matters is `firstDnaOutputIndex - K`, not the absolute value of either
side.

### Sequence

```mermaid
sequenceDiagram
    participant Caller
    participant cleaveDNA as CRISPR.cleaveDNA
    participant rust as libneat_ai

    Caller->>cleaveDNA: dna (mode=append)
    cleaveDNA->>rust: creature + dna
    note over rust: Read and check the DNA\ndemote existing outputs to hidden\nadd new neurons at\nshift + dnaNeuron.index\nresolve every end of a synapse\ntidy and validate the creature
    rust-->>cleaveDNA: modified creature, or why not
    cleaveDNA-->>Caller: modified creature
```

### Worked example: wrap the previous `output-0` with a `TANH`

```ts
import {
  CRISPR,
  CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX,
  type CrisprInterface,
  FROM_RELATIVE_DEMOTED_OUTPUT,
} from "@stsoftware/neat-ai";

const dna: CrisprInterface = {
  id: "wrap-output-0-with-tanh",
  mode: "append",
  neurons: [
    {
      type: "output",
      squash: "TANH",
      bias: 0,
      index: CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX,
    },
  ],
  synapses: [
    // Demoted previous output → new TANH output.
    {
      fromRelative: FROM_RELATIVE_DEMOTED_OUTPUT,
      toRelative: CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX,
      weight: 1,
    },
  ],
};

const modified = new CRISPR(creature).cleaveDNA(dna);
```

After `cleaveDNA`:

- The original `output-0` is now a hidden neuron with a new UUID.
- A new `TANH` neuron is the sole output (`output-0`).
- A single synapse with weight `1` carries the demoted neuron's activation into
  the new output.

### Caveats

1. **`firstDnaOutputIndex` is implicit, not declared.** It is the `index` of the
   first `type: "output"` neuron in the DNA that has one. Pick a large anchor
   (`100_000` is the recommended value via
   `CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX`) so `fromRelative` / `toRelative`
   values cannot collide with real network indices.
2. **`output-0` literal labels are shadowed.** Once the new outputs land, the
   canonical `output-N` labels point at the **new** outputs. There is no
   canonical label for "the previous `output-0`" — use
   `fromRelative: FROM_RELATIVE_DEMOTED_OUTPUT`.
3. **Multiple new neurons shift the anchor.** If `dna.neurons.length > 1`, the
   new outputs occupy `firstDnaOutputIndex .. firstDnaOutputIndex +
   N - 1`.
   The demoted previous outputs sit immediately _before_ them in the post-append
   topology. `FROM_RELATIVE_DEMOTED_OUTPUT` still resolves to the last demoted
   output regardless of how many DNA neurons you add, because the shift rolls
   them into the same relative offset.
4. **Synapses are deduplicated.** Append mode skips a synapse if one already
   exists between the resolved `from` and `to` indices. You will not get a
   duplicate, but you will not get an exception either.

## Validation: `validateDNA`

`cleaveDNA` checks DNA by the same rules as `validateDNA`, which throws a
`CrisprError` where `cleaveDNA` logs a warning. Append-mode synapses are
accepted with **any** of the following endpoint references:

- `from` / `to` — absolute network index
- `fromId` / `toId` — runtime integer neuron `id`
- `fromRelative` / `toRelative` — relative to `firstDnaOutputIndex`, moved by
  the shift above
- `fromUUID` / `toUUID` — stable UUID string (or canonical `input-N` /
  `output-N` label)

Insert-mode synapses are stricter: they must use `fromId` / `toId` or `fromUUID`
/ `toUUID`. Static `from` / `to` indices and `fromRelative` / `toRelative` are
rejected — those references are meaningless when neurons are being inserted into
an existing topology.

> [!NOTE]
> Prior to Issue #2509, `validateDNA` did not recognise `fromUUID` / `toUUID` as
> endpoint references. Callers worked around this by inserting placeholder
> `fromRelative: 0` / `toRelative: 0` entries before validation. That workaround
> is no longer required.

## Aliasing

`CRISPR.editAliases(dna, aliases)` rewrites neuron and synapse references
without mutating the original DNA. It supports both numeric and UUID alias maps:

```ts
// Numeric: remap fromId/toId/neuron.id
const remapped = CRISPR.editAliases(dna, { 100: 200 });

// UUID: remap fromUUID/toUUID/neuron.uuid (e.g. promote a placeholder
// label to the real UUID of an in-creature neuron)
const resolved = CRISPR.editAliases(dna, {
  "demoted-output-0": "5a47061e-9c90-4126-93ed-abdfd27a1dae",
});
```

## Related

- [`neat-ai/src/crispr/`](../neat-ai/src/crispr/mod.rs) — implementation:
  reading, checking and renaming DNA, and putting it into a creature
- [`src/reconstruct/CRISPR.ts`](../src/reconstruct/CRISPR.ts) — the public class
- [`test/CRISPR/AppendDemoteOutput.ts`](../test/CRISPR/AppendDemoteOutput.ts) —
  append+demote regression tests
- `test/data/CRISPR/DNA-SANE.json`, `DNA-VOLUME.json` — multi-output demote
  examples
- [`docs/INTELLIGENT_DESIGN.md`](INTELLIGENT_DESIGN.md) — sibling specialised
  topic; the systematic squash-function search that complements hand-crafted
  CRISPR edits.
- [`docs/api/CREATURE.md`](api/CREATURE.md#-crispr) — public API surface for
  CRISPR.
- [`README.md`](../README.md) and [`docs/README.md`](README.md) — entry point
  and topic index.
