# 🧠 Intelligent Design

> **[Intelligent Design](GLOSSARY.md#-themed--house-terms)** in NEAT-AI is the
> systematic per-neuron search over [squash](GLOSSARY.md#-themed--house-terms)
> (activation) functions. For each hidden neuron, it tries the candidate squash,
> scores the modified creature, and keeps the substitution if it improves
> fitness. Successful substitutions are persisted as **tacit knowledge** so
> future runs can replay them without re-discovering them. The search is Rust,
> in [`neat-ai/src/design/`](../neat-ai/src/design/mod.rs), and
> [`src/intelligentDesign/`](../src/intelligentDesign/mod.ts) calls it; the
> themed vocabulary is defined in the [glossary](GLOSSARY.md) and the doc index
> is [`docs/README.md`](README.md).

<!-- -->

> [!NOTE]
> **NEAT-AI vs standard NEAT.** Standard NEAT mutates activation functions
> _randomly_ as part of topology mutation. Intelligent Design is a NEAT-AI
> extension: an exhaustive, per-neuron hyper-parameter search whose results are
> cached and shared. The name is a wink at the
> [intelligent-design debate](https://en.wikipedia.org/wiki/Intelligent_design),
> not a claim about the technique. See the
> [NEAT-vs-NEAT-AI rule](../AGENTS.md#-neat-vs-neat-ai--which-term-to-use) for
> the project-wide convention.

<!-- -->

> [!NOTE]
> Intelligent Design is distinct from random mutation — it performs a
> systematic, exhaustive scan of the activation function space and persists its
> discoveries as tacit knowledge for reuse across future runs.

## 🆚 Random search vs Intelligent Design

```mermaid
flowchart LR
    subgraph Random["🎲 Random mutation"]
        R1[Pick random neuron] --> R2[Pick random squash]
        R2 --> R3[Score]
        R3 -->|"discard most edits"| R1
    end
    subgraph ID["🧠 Intelligent Design"]
        I1[For each hidden neuron] --> I2[Try target squash]
        I2 --> I3{"Improves<br/>score?"}
        I3 -->|yes| I4[Try alternatives<br/>tier 1 → 3]
        I3 -->|no| I5[Skip neuron]
        I4 --> I6[Persist as<br/>tacit knowledge]
        I5 --> I1
        I6 --> I1
    end
```

The random path explores the search space uniformly and rejects most edits.
Intelligent Design walks every hidden neuron once per pass, escalates promising
neurons through the alternative-squash tiers, and writes successful
substitutions to disk so the next run skips re-discovery.

## 📋 Overview

The Intelligent Design workflow consists of two main phases:

1. **Squash Improvement Scan**: For a given target activation function, test
   replacing each hidden neuron's current squash with the target. Record
   improvements and optionally try alternative squashes for neurons that show
   promise.

2. **Tacit Knowledge Application**: Apply previously discovered neuron-to-squash
   mappings ("tacit knowledge") to accelerate future improvement cycles.

## 🔑 Key Concepts

### 💡 Tacit Knowledge

Tacit knowledge is a mapping from neuron UUID to squash function name. When a
squash substitution improves a creature's score, this mapping is stored and can
be reapplied in future runs:

- **Local Knowledge**: Machine-specific knowledge stored locally. Takes
  precedence over hive knowledge.
- **Hive Knowledge**: Shared knowledge across multiple machines, typically
  stored in a version-controlled repository.

> [!TIP]
> Use hive knowledge to share discoveries across a team or a cluster of
> machines. Local knowledge always takes precedence over hive knowledge, so
> per-machine overrides are safe and straightforward.

### 🔀 Alternative Squashes

When a neuron shows improvement with the target squash, Intelligent Design
automatically tries alternative squash functions from a curated list. This
explores the activation function space more thoroughly without requiring
separate scans for each function.

The alternative squashes are organised into tiers:

- **Tier 1 (Core Workhorses)**: GELU, Swish, LeakyReLU, Mish, SELU, ELU, TANH
- **Tier 2 (Complementary)**: LOGISTIC, Softplus, ArcTan, SOFTSIGN, HARD_TANH,
  BENT_IDENTITY
- **Tier 3 (Specialised)**: SINE, Cosine, ABSOLUTE, Cube, ISRU, LogSigmoid,
  GAUSSIAN

### 🛡️ Safe File Writing

To prevent data corruption, all file writes use atomic operations:

1. Write content to a temporary file in the same directory
2. Atomically rename the temporary file to the target path

This ensures that the target file is never in a partial or corrupted state,
which is critical when storing trained models.

### 🧱 Output path containment

Improvement files are named `<squash>_<last 8 chars of neuron uuid>.json` inside
`outputDir`. Both components come from untrusted input — the uuid from the
creature JSON, `targetSquash` from the caller — so each is reduced to
`[A-Za-z0-9_-]` (any other character becomes `_`) and capped at 32 characters
before the name is assembled. No such name can lead out of `outputDir`.
Well-formed identifiers are unaffected: `targetSquash: "GELU"` with uuid
`…456789abcdef` still writes `GELU_89abcdef.json` (Issue #3715).

## 🚀 Usage

### 🔬 Basic Squash Improvement Scan

```typescript
import {
  combineImprovements,
  safeWriteJson,
  scanForSquashImprovements,
} from "@stsoftware/neat-ai";

const result = await scanForSquashImprovements({
  creature: creatureExport,
  targetSquash: "GELU",
  outputDir: "./creatures",
  dataDir: "./training-data",
  bestScore: currentScore,
  options: {
    costName: "MAE",
  },
});

console.log(
  `Found ${result.improved} improvements out of ${result.tested} tested`,
);

if (result.improvements.size > 0) {
  const { creature, message } = await combineImprovements(
    creatureExport,
    result.improvements,
    "./training-data",
    currentScore,
  );
  console.log(message);
  await safeWriteJson("./best.json", creature);
}
```

### 📚 Applying Tacit Knowledge

```typescript
import {
  cleanKnowledge,
  combineKnowledge,
  getNeuronsToTest,
  getValidNeuronSquashes,
  makeModifiedCreature,
} from "@stsoftware/neat-ai";

// Load knowledge from files
const localKnowledge = JSON.parse(Deno.readTextFileSync(".cheatSheet.json"));
const hiveKnowledge = JSON.parse(Deno.readTextFileSync("./hive.json"));

// Clean knowledge against current creature
const validNeurons = getValidNeuronSquashes(creatureExport);
const cleaned = cleanKnowledge(validNeurons, localKnowledge, hiveKnowledge);

// Combine with local taking precedence
const combined = combineKnowledge(
  cleaned.localKnowledge,
  cleaned.hiveKnowledge,
);

// Get neurons that could benefit from knowledge application
const neuronsToTest = getNeuronsToTest(creatureExport, combined);
console.log(
  `Found ${neuronsToTest.length} neurons to test from tacit knowledge`,
);
```

### ⚡ Scoring in parallel

A scan tries one neuron per CPU core at a time, on threads of its own, so the
event loop stays free. `cpuCount` sets another number.

### 📦 Scoring many in a call

Each of those neurons reads all the training data again. With a lot of data,
`scorer: "program"` hands the work to the `rust_scorer` program instead, which
reads the data once for all the creatures of a call:

```typescript
const result = await scanForSquashImprovements({
  creature: creatureExport,
  targetSquash: "GELU",
  outputDir: "./creatures",
  dataDir: "./training-data",
  bestScore: currentScore,
  scorer: "program",
  batchSize: 64,
  includeOutputs: true,
  timeoutMs: 30 * 60 * 1000,
  enoughAfterMs: 10 * 60 * 1000,
  options: { rustScorer: { timeoutMs: 5 * 60 * 1000 } },
});
```

- `rustScorer`, and the `NEAT_AI_RUST_SCORER_*` environment variables behind it,
  say where the program is and how long a call may take. Asking for the program
  is enough: `rustScorer.enabled` counts for nothing here. Nothing else scores
  in its place, so a program that is missing or fails ends the scan with an
  error.
- Every neuron gets its turn, and the best `maxImprovements` of them all stay.
  The alternatives are tried on those after that.
- The creature as it is goes into the first call, so that a change has to beat
  it by the same measure, as well as `bestScore`.
- The program gets `--cohort` when it knows that option. `scorerCalls` in the
  result says in how many calls it worked out only once what the creatures have
  in common, and why it did not in the others.
- The time of the slowest call so far sets how many creatures go into the next
  one, so that it takes at most half of what it may. No call starts that would
  not end before `timeoutMs`. One that takes longer than it may all the same
  ends the scan: its creatures count as `unscored`, and what was found stays.

`combineImprovements` takes the same `"program"` as its last argument.

## ⚙️ Configuration Options

### 📊 Squash Improvement Options

| Option            | Type        | Default       | Description                                                                   |
| ----------------- | ----------- | ------------- | ----------------------------------------------------------------------------- |
| `creature`        | Object      | Required      | The creature export to improve                                                |
| `targetSquash`    | string      | Required      | The squash function to try substituting                                       |
| `outputDir`       | string      | Required      | Directory to write improved creatures                                         |
| `dataDir`         | string      | Required      | Directory containing scoring data                                             |
| `bestScore`       | number      | Required      | Current best score of the creature                                            |
| `options`         | NeatOptions | `{}`          | NEAT-AI options (e.g. `costName`)                                             |
| `maxImprovements` | number      | 12            | Stop after finding this many improvements; the program keeps the best so many |
| `includeOutputs`  | boolean     | `false`       | Try the output neurons too                                                    |
| `enoughAfterMs`   | number      | undefined     | After this time, stop once there is an improvement                            |
| `scorer`          | string      | `"library"`   | `"program"` scores many creatures in a call of `rust_scorer`                  |
| `batchSize`       | number      | 64            | How many creatures the program gets at most                                   |
| `cpuCount`        | number      | CPU cores     | How many neurons to try at a time                                             |
| `maxPending`      | number      | `cpuCount`    | The same, when that is less                                                   |
| `timeoutMs`       | number      | 3600000 (1hr) | Timeout in milliseconds                                                       |
| `epsilon`         | number      | 1e-8          | Epsilon for score comparison                                                  |
| `onProgress`      | function    | undefined     | Told how many neurons are done, and of how many                               |

> [!WARNING]
> The default `timeoutMs` of 3,600,000 ms (1 hour) may not be sufficient for
> large creatures with many hidden neurons. Increase this value when running
> exhaustive scans on complex models to avoid premature termination.

## 🔗 Integration with External Workflows

Intelligent Design is designed to work with external orchestration scripts:

1. **Runner script** prepares training data and invokes the TypeScript CLI
2. **CLI** loads the creature, runs the scan, and writes results
3. **Check-in script** commits improved models to version control

This separation allows the core logic to remain generic while domain-specific
concerns (training data preparation, repository layout) are handled externally.

### 🔄 Data Flow

```mermaid
flowchart TD
  runner["🏃 Runner Script"]:::external --> cli["🖥️ Intelligent Design CLI"]:::cli
  cli --> readModel["📂 Read model JSON"]:::io
  cli --> readHive["🐝 Read hive knowledge"]:::io
  cli --> scoreCall["📐 scoreDir with NeatOptions"]:::io
  readModel --> neatId["🧠 NEAT-AI intelligentDesign core"]:::core
  readHive --> neatId
  scoreCall --> neatId
  neatId --> writeModel["💾 Write improved model"]:::io
  neatId --> writeHive["📝 Write updated knowledge"]:::io
  runner --> checkin["✅ Check-in Script"]:::external
  writeModel --> checkin
  writeHive --> checkin

  classDef external fill:#4a90d9,stroke:#2c5f8a,color:#fff
  classDef cli fill:#7b68ee,stroke:#4b3fa0,color:#fff
  classDef core fill:#e67e22,stroke:#a04000,color:#fff
  classDef io fill:#27ae60,stroke:#1a7a40,color:#fff
```

## ✅ Best Practices

1. **Start with high-tier squashes**: GELU, Swish, and LeakyReLU typically
   produce the best results.

2. **Use hive knowledge for team collaboration**: Store shared knowledge in a
   repository that all machines can access.

3. **Run multiple passes**: Each pass may find improvements that unlock further
   improvements in subsequent passes.

4. **Monitor progress**: Use the `onProgress` callback to track long-running
   scans and detect stalls.

5. **Handle timeouts gracefully**: The scan returns partial results if timed
   out, which can still be valuable.

## 🔗 Related

- [`src/intelligentDesign/`](../src/intelligentDesign/mod.ts) — implementation
  (`ImproveSquash.ts` and `TacitKnowledge.ts`, which call the Rust in
  [`neat-ai/src/design/`](../neat-ai/src/design/mod.rs), and
  `AlternativeSquashes.ts` and `SafeWrite.ts`).
- [`docs/ACTIVATION_FUNCTIONS.md`](ACTIVATION_FUNCTIONS.md) — selection guide
  for the 30+ built-in squash functions Intelligent Design searches over.
- [`docs/CRISPR_GUIDE.md`](CRISPR_GUIDE.md) — sibling specialised topic;
  hand-crafted DNA injection that complements the systematic squash search.
- [`README.md`](../README.md) and [`docs/README.md`](README.md) — entry point
  and topic index.
