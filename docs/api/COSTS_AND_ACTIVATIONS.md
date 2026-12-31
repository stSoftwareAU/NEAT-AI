# 💰 Costs and Activations

Cost (fitness) functions and the activation function (squash) menu used by NEAT
(NeuroEvolution of Augmenting Topologies) creatures.

> **Acronyms:** API (Application Programming Interface), MSE (Mean Squared
> Error), RMSE (Root Mean Squared Error), MAE (Mean Absolute Error), MAPE (Mean
> Absolute Percentage Error), MSLE (Mean Squared Logarithmic Error), SVM
> (Support Vector Machine), ReLU (Rectified Linear Unit), GELU (Gaussian Error
> Linear Unit), SELU (Scaled Exponential Linear Unit), ELU (Exponential Linear
> Unit), WASM (WebAssembly).

## 📦 Exports documented here

- `Costs`, `CostInterface`
- Cost → task descriptor: `costNameToTaskDescriptor`, `OTHER_COST_NAME`,
  `OTHER_TASK_DESCRIPTOR`, `TaskDescriptor`, `CostRange`, `CostTopology`,
  `DescriptorCostName`, `OutputSquashFamily`
- Activation function names (referenced in `NeuronExport.squash` and CRISPR DNA)

## 💰 Cost Functions

Cost functions measure the error between predicted and expected outputs.

```typescript
import { Costs } from "@stsoftware/neat-ai";
import type { CostInterface } from "@stsoftware/neat-ai";
```

### 📋 Built-in cost functions

| Name              | Class                          | Best For                     | Formula                                 |
| ----------------- | ------------------------------ | ---------------------------- | --------------------------------------- |
| `"MSE"`           | Mean Squared Error             | General regression (default) | `(1/n) * Sum((y - y')^2)`               |
| `"RMSE"`          | Root Mean Squared Error        | Regression, error in units   | `sqrt((1/n) * Sum((y - y')^2))`         |
| `"MAE"`           | Mean Absolute Error            | Regression with outliers     | `(1/n) * Sum(\|y - y'\|)`               |
| `"MAPE"`          | Mean Absolute Percentage Error | Forecasting, relative error  | `(1/n) * Sum(\|(y' - y) / y\|)`         |
| `"MSLE"`          | Mean Squared Logarithmic Error | Wide value ranges            | `(1/n) * Sum((log(y) - log(y'))^2)`     |
| `"CROSS_ENTROPY"` | Cross Entropy                  | Classification               | `-Sum(y * log(y') + (1-y) * log(1-y'))` |
| `"HINGE"`         | Hinge Loss                     | SVM / binary classification  | `max(0, 1 - y * y')`                    |

These seven names make up the `BUILT_IN_COST_NAMES` tuple in
[`src/Costs.ts`](../../src/Costs.ts), which backs the `costName` option. The
tuple is internal — it is not re-exported from `mod.ts`, so pass the name as a
string literal (e.g. `costName: "RMSE"`).

`RMSE` is the square root of `MSE`. It ranks creatures in exactly the same order
as `MSE` but reports the error in the target's own units, and it mirrors the
Rust scorer's `CostKind` list (NEAT-AI-scorer#340).

> [!IMPORTANT]
> **`RMSE` is aggregated once, over the whole dataset** — `sqrt(mean(e))`, not
> `mean(sqrt(e))` (Issue #3853). Unlike every other built-in cost it cannot be
> accumulated per record: scoring accumulates MSE's squared-error sum and takes
> the root at finalisation, on both the TypeScript and the `rust_scorer` path.
> NEAT-AI-core owns that decision (`cost_finalise_mean`). A custom cost that is
> a non-linear function of a mean has the same problem — implement it so that
> `calculate` is the per-record value that averages correctly.

### 🦀 What scores a dataset

`libneat_ai`, NEAT-AI's Rust library, scores creatures against a dataset, with
the code of NEAT-AI-scorer built in (Issue #4506). It takes every built-in cost.

NEAT-AI-scorer is also a program of its own, `rust_scorer`, which can use the
GPU. When it is enabled (`NEAT_AI_RUST_SCORER_ENABLED` or `rustScorer.enabled`),
it gets the creatures of a generation in one call, with `--cost <NAME>`. The
library scores the creatures that the program cannot take:

- all of them, when the program is missing, or too old to know the cost or the
  output weights. The log says so once;
- creatures with loops, when `feedbackLoop` is on or when the program is too old
  to take them. The program forgets each record before the next.

Two requests of `evaluateDir` stay in TypeScript, and activate the creature
through WASM (WebAssembly) for one record after another:

- a cost of your own, because it is a JavaScript function;
- output ranges, whose penalty (Issue #1620) only TypeScript knows.

```mermaid
flowchart TD
    A[evolveDir / evaluateDir] --> B{A cost of your own<br/>or output ranges?}
    B -- "yes" --> T[TypeScript and WASM]
    B -- "no" --> P{rust_scorer enabled<br/>and fit for the job?}
    P -- "no" --> L[libneat_ai]
    P -- "yes" --> R[rust_scorer --cost NAME]
    R -- "failed" --> X[ScorerStrictError<br/>run aborts]
```

> [!IMPORTANT]
> **A failure is never covered up** (Issue #3871). When `rust_scorer` starts a
> job and fails, the run stops with a `ScorerStrictError`. Nothing else scores
> the creatures in its place, because that would hide the fault, as Issue #3810
> showed.

`test/score/RustScorerParity.ts` has the real program and the library score the
same dataset for every built-in cost, with and without loops, and compares the
errors. Without a program it is skipped. `quality.sh` finds one for the default
run.

### 🦀 Training costs (`trainDir`, Issue #4241)

`trainDir` and `trainDirAsync` run only on the Rust trainer in `libneat_ai`,
which measures its error with `MSE`, `MAE` or `RMSE`. The cost only decides what
counts as better (the baseline, which epochs are kept, the best epoch); the
gradient is the same for all of them. `RMSE` is the square root of the mean
squared error, as on the scorer.

- Any other cost, custom costs included, is refused with a `RustTrainDirError`
  (reason `COST`), before training.
- `outputWeights` with `MSE` or `RMSE` weights each output's squared error.

### ⚖️ Per-output weights (`outputWeights`)

`outputWeights` (on `NeatOptions` and on `TrainOptions`) turns `MSE` and `RMSE`
into a weighted cost: each output's squared error is multiplied by its weight
and the weighted errors are averaged over the outputs. A weighted run is scored
by `rust_scorer` with `--output-weights 3,1,0.5` (per-creature, batch and worker
paths alike) and trained by `libneat_ai` with the same weights.

The weighted cost has **no TypeScript or WASM implementation**, so the routes in
the flowchart above that end at the TypeScript/WASM path throw a
`ScorerStrictError` (reason `OUTPUT_WEIGHTS`) for a weighted request instead: a
disabled, absent or too-old scorer, or a request the eligibility predicate
refuses. The weights themselves never make a request ineligible. Validation and
the other refusals are listed under
[`outputWeights`](../config/CORE_EVOLUTION.md#outputweights).

### 📐 CostInterface

Custom cost functions implement this interface:

```typescript
interface CostInterface {
  getName(): string;
  calculate(target: Float32Array, output: Float32Array): number;
}
```

### 🗂️ Costs registry

```typescript
// Find a cost function by name
const mse = Costs.find("MSE");
const error = mse.calculate(target, output);

// List all available costs
const names: string[] = Costs.getAvailableCosts();

// Register a custom cost function
Costs.registerCustomCost(myCustomCost);

// Register a factory (creates new instances on demand)
Costs.registerCostFactory("MY_COST", () => new MyCost());
```

### 🧭 Cost → task descriptor

`costNameToTaskDescriptor(costName)` maps a configured cost name to the
structural `TaskDescriptor` sent to Discovery. Built-in costs map to their
canonical descriptor; custom (user-registered) costs collapse to the `OTHER`
sentinel without leaking their real name.

```typescript
import {
  costNameToTaskDescriptor,
  OTHER_COST_NAME,
  OTHER_TASK_DESCRIPTOR,
} from "@stsoftware/neat-ai";
import type {
  CostRange,
  CostTopology,
  DescriptorCostName,
  OutputSquashFamily,
  TaskDescriptor,
} from "@stsoftware/neat-ai";

const descriptor = costNameToTaskDescriptor("MSE");
const custom = costNameToTaskDescriptor("MY_COST"); // === OTHER_TASK_DESCRIPTOR
```

```typescript
interface TaskDescriptor {
  readonly costName: DescriptorCostName;
  readonly topology: CostTopology;
  readonly range: CostRange;
  readonly outputSquashFamily: OutputSquashFamily;
}
```

| Type                 | Values                                                                          |
| -------------------- | ------------------------------------------------------------------------------- |
| `CostRange`          | `"unbounded" \| "positive" \| "unit" \| "signed_unit"`                          |
| `CostTopology`       | `"independent" \| "simplex" \| "margin" \| "one_hot" \| "unknown"`              |
| `OutputSquashFamily` | `"unbounded" \| "positive" \| "bounded_unipolar" \| "bounded_bipolar" \| "any"` |
| `DescriptorCostName` | a built-in cost name, `"BINARY_CROSS_ENTROPY"`, or `"OTHER"`                    |

`OTHER_COST_NAME` is `"OTHER"`; `OTHER_TASK_DESCRIPTOR` is the fully-`unknown`
descriptor returned for any unrecognised cost.

#### How discovery uses it (Issue #3012)

Discovery's analysis is given the cost's name alone. The `neat-ai` crate looks
up core's descriptor and hands NEAT-AI-Discovery its own `TaskDescriptor`, with
the number of outputs. A cost that core does not know, a custom one included,
counts as `OTHER`, and its name goes no further.

```mermaid
flowchart LR
  A["cost's name"] --> B["core's descriptor<br/>(neat-ai crate)"]
  B --> C["NEAT-AI-Discovery<br/>TaskDescriptor"]
```

---

## ⚡ Activation Functions

NEAT-AI provides 39 activation functions (called "squash" functions). The
library uses WASM (WebAssembly) for all activation computation.

```typescript
// Activations are referenced by name in neuron definitions.
// The library handles activation internally via WASM.
```

### 📊 Summary table

The **weight** column is each activation's `mutationProbability`, the value it
declares in `src/methods/activations/types/` (or `aggregate/`). `Activations`
pushes one pool entry per unit of weight, so an activation is picked by random
mutation in proportion to its weight, and weight `0` means it is never picked.
The weights below are the shipped values — treat the source files as
authoritative if they ever diverge.

> [!TIP]
> When in doubt, **LeakyReLU** (weight 36, the heaviest) is the default choice
> and works well for most general-purpose networks. For deeper architectures,
> consider **Swish** (35) or **GELU** (34).

| Activation          | Weight | Range          | Best For                                  |
| ------------------- | :----: | -------------- | ----------------------------------------- |
| **LeakyReLU**       |   36   | (-Inf, +Inf)   | General purpose, default choice           |
| **Swish**           |   35   | ~(-0.28, +Inf) | Deep networks, smooth non-linearity       |
| **GELU**            |   34   | ~(-0.17, +Inf) | Deep networks, transformer-style          |
| **ELU**             |   33   | (-1, +Inf)     | Regression, avoids dead neurons           |
| **SELU**            |   32   | ~(-1.76, +Inf) | Self-normalising networks                 |
| **Mish**            |   31   | ~(-0.31, +Inf) | Deep networks, stable gradients           |
| **TANH**            |   30   | (-1, 1)        | Bounded output, recurrent networks        |
| **LOGISTIC**        |   25   | (0, 1)         | Binary classification, probability output |
| **Softplus**        |   24   | (0, +Inf)      | Smooth approximation to ReLU              |
| **ArcTan**          |   23   | (-pi/2, pi/2)  | Smooth, always nonzero slope              |
| **SOFTSIGN**        |   22   | (-1, 1)        | Soft alternative to TANH                  |
| **HARD_TANH**       |   21   | [-1, 1]        | Fast bounded output                       |
| **BENT_IDENTITY**   |   20   | (-Inf, +Inf)   | Always smooth, no dead zones              |
| **SINE**            |   16   | [-1, 1]        | Periodic patterns                         |
| **Cosine**          |   15   | [-1, 1]        | Periodic patterns                         |
| **ABSOLUTE**        |   14   | [0, +Inf)      | Magnitude detection                       |
| **Cube**            |   13   | (-Inf, +Inf)   | Non-linear, fast                          |
| **ISRU**            |   12   | (-1, 1)        | Smooth, fades in tails                    |
| **LogSigmoid**      |   11   | (-Inf, 0)      | Negative log-probability                  |
| **GAUSSIAN**        |   10   | (0, 1]         | Radial basis patterns                     |
| **ReLU**            |   5    | [0, +Inf)      | Simple, fast activation                   |
| **ReLU6**           |   3    | [0, 6]         | Mobile/embedded applications              |
| **Exponential**     |   2    | (0, +Inf)      | Exponential growth patterns               |
| **STEP**            |   2    | {0, 1}         | Binary threshold                          |
| **TAN**             |   2    | (-Inf, +Inf)   | Unbounded periodic                        |
| **BIPOLAR**         |   1    | {-1, 1}        | Binary symmetric threshold                |
| **BIPOLAR_SIGMOID** |   1    | (-1, 1)        | Symmetric sigmoid                         |
| **COMPLEMENT**      |   1    | (-Inf, +Inf)   | Inversion (1 - x)                         |
| **IDENTITY**        |   1    | (-Inf, +Inf)   | Pass-through (linear)                     |
| **IF**              |   1    | Conditional    | Multi-input conditional                   |
| **MAXIMUM**         |   1    | Special        | Max of inputs                             |
| **MINIMUM**         |   1    | Special        | Min of inputs                             |
| **SQRT**            |   1    | [0, +Inf)      | Square root transform                     |
| **SQUARE**          |   1    | [0, +Inf)      | Quadratic transform                       |
| **StdInverse**      |   1    | (-Inf, +Inf)   | Inverse function                          |
| **SOFTMAX**         |   0    | (0, 1)         | Multi-class output (vector-normalised)    |

> [!NOTE]
> **SOFTMAX**, the weight-`0` entry, is the only activation in this table that
> random mutation never picks. It is intended as an output-layer activation:
> per-neuron it behaves like **LOGISTIC**, and true vector normalisation across
> the output layer happens at the caller layer. **HYPOT**, **HYPOTv2** and
> **MEAN** have been removed; genomes that still use them no longer load.

For detailed backpropagation strategy notes, see
[`src/methods/activations/README.md`](../../src/methods/activations/README.md)
and the user-facing [`docs/ACTIVATION_FUNCTIONS.md`](../ACTIVATION_FUNCTIONS.md)
selection guide.

---

## 🔗 Related topics

- [Configuration reference](CONFIGURATION.md) — `costName` field on
  `NeatOptions`.
- [Training](TRAINING.md) — backpropagation uses cost functions to score each
  batch.
- [`docs/ACTIVATION_FUNCTIONS.md`](../ACTIVATION_FUNCTIONS.md) — narrative
  selection guide for the 30+ built-in squash functions.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
