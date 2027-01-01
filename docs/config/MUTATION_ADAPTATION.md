# 🎛️ Mutation adaptation

Adaptive mutation, plateau detection and MCMC (Markov Chain Monte Carlo)
acceptance all adjust how mutations are applied and accepted. They share a
common goal: keep exploration alive when the population stagnates, and tighten
exploitation when fitness improves.

```ts
import { createNeatConfig } from "@stsoftware/neat-ai";

const config = createNeatConfig({
  adaptiveMutationThresholds: {
    medium: 100,
    large: 300,
    largeTopologyWeight: 0.1,
  },
  plateauDetection: { enabled: true },
  mcmc: { enabled: true, initialTemperature: 1.0, coolingRate: 0.995 },
});
```

## 🎚️ Adaptive mutation thresholds

Controls mutation strategy based on creature size. Large creatures have massive
search spaces where structural mutations (`ADD_NODE`, `ADD_CONNECTION`) rarely
improve fitness.

Pass as `adaptiveMutationThresholds` in options.

| Option                | Type      | Default | Description                                                   |
| --------------------- | --------- | ------- | ------------------------------------------------------------- |
| `medium`              | `integer` | `100`   | Neuron count threshold for medium creatures (min: 1)          |
| `large`               | `integer` | `300`   | Neuron count threshold for large creatures (min: 1)           |
| `largeTopologyWeight` | `number`  | `0.1`   | Weight factor for topology mutations in large creatures (0–1) |

**Behaviour by creature size:**

- **Small** (< medium neurons): Normal topology mutation rates.
- **Medium** (>= medium, < large): Reduced topology expansion.
- **Large** (>= large): Focus on `MOD_WEIGHT` and `MOD_BIAS`; topology mutations
  weighted by `largeTopologyWeight` (default 10% chance).

**Validation:** `large` must be greater than `medium`.

## 📉 Plateau detection

Detects fitness stagnation and applies responses to escape local optima.
Disabled by default.

Pass as `plateauDetection` in options.

| Option                          | Type      | Default | Description                                             |
| ------------------------------- | --------- | ------- | ------------------------------------------------------- |
| `enabled`                       | `boolean` | `false` | Enable plateau detection                                |
| `windowSize`                    | `integer` | `10`    | Generations considered for improvement rate (min: 1)    |
| `minImprovementRate`            | `number`  | `0.001` | Minimum improvement rate to avoid plateau status (0–1)  |
| `rapidImprovementRate`          | `number`  | `0.01`  | Threshold for "rapid improvement" status (0–1)          |
| `responseMutationMultiplier`    | `number`  | `2.0`   | Mutation rate multiplier when on a plateau (min: 1)     |
| `responseImprovementMultiplier` | `number`  | `0.8`   | Mutation rate multiplier during rapid improvement (0–1) |

**Validation:** `rapidImprovementRate` must be greater than
`minImprovementRate`.

## 🎲 MCMC acceptance criterion

Issue #2199: Markov Chain Monte Carlo (MCMC) acceptance applies the
[Metropolis–Hastings](https://en.wikipedia.org/wiki/Metropolis%E2%80%93Hastings_algorithm)
criterion to how large weights and biases grow. A mutation that only moves them,
and makes them larger on average, is accepted with a probability that decreases
as temperature cools. Every other mutation is accepted.

> [!IMPORTANT]
> **The creature's error plays no part**
> ([#4683](https://github.com/stSoftwareAU/NEAT-AI/issues/4683)). A mutation
> that halves the error can be undone because it raised a weight, and one that
> ruins the creature is kept when it lowered one. Scoring happens later, for the
> whole generation.

The acceptance probability follows:

```
P(accept) = min(1, exp(-deltaPenalty / temperature))
```

`deltaPenalty` is the change in the mean penalty of all weights and biases. One
between -1 and 1 costs nothing. Above that it costs `log10(size) / 12`, so a
weight that grows from 1 to 10 in a creature with 50 weights and biases adds
0.0017 to the mean.

Temperature follows an exponential cooling schedule with adaptive tuning (Issue
#2201) that adjusts temperature toward the theoretically optimal acceptance rate
of ~23.4% (Roberts et al. 1997).

Pass as `mcmc` in options.

| Option                 | Type                                            | Default      | Description                                                                                       |
| ---------------------- | ----------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------- |
| `enabled`              | `boolean`                                       | `false`      | Whether MCMC acceptance is active                                                                 |
| `initialTemperature`   | `number`                                        | `1.0`        | Starting temperature for Metropolis–Hastings acceptance                                           |
| `minTemperature`       | `number`                                        | `0.01`       | Floor temperature to prevent acceptance probability reaching zero                                 |
| `coolingRate`          | `number`                                        | `0.995`      | Multiplicative cooling factor applied per generation                                              |
| `targetAcceptanceRate` | `number`                                        | `0.234`      | Optimal acceptance rate for high-dimensional MCMC                                                 |
| `adjustmentRate`       | `number`                                        | `0.02`       | Rate at which temperature adapts toward the target acceptance rate                                |
| `toleranceRate`        | `number`                                        | `0.05`       | Tolerance band around target rate within which no adjustment occurs                               |
| `mcmcAdvantageMode`    | `"absolute" \| "groupRelative" \| "rankShaped"` | `"absolute"` | Acceptance signal — see [what the temperature means](#-what-the-temperature-actually-means) below |
| `minCohortSize`        | `number`                                        | `4`          | Issue #2527 — minimum species size for `groupRelative` mode                                       |
| `advantageEps`         | `number`                                        | `1e-8`       | Issue #2527 — numerical stabiliser added to cohort std before the divide                          |
| `advantageClip`        | `number`                                        | `10`         | Issue #2527 — symmetric clip on the group-relative advantage delta                                |
| `rankShapingWindow`    | `number`                                        | `128`        | Issue #3909 — recent proposal deltas retained as the ranking cohort in `rankShaped` mode          |

**How it works:**

- **Mutations that don't raise the penalty** are always accepted.
- **Mutations that raise it** are accepted with probability
  `exp(-deltaPenalty / temperature)`.
- **Topology mutations** (add/remove nodes or connections) are always accepted
  unconditionally.
- **Adaptive tuning** (Issue #2201): after each generation, the smoothed
  acceptance rate is compared to the target. If acceptance is too high the
  temperature decreases; if too low it increases.

> [!TIP]
> MCMC works well alongside plateau detection. Plateau detection adjusts _how
> much_ mutation happens, while MCMC temperature adjusts _how large_ the weights
> may grow.

### 🌡️ What the temperature actually means

`mcmcAdvantageMode` decides what is divided by the temperature, and therefore
what unit the temperature is measured in. The cooling schedule
(`initialTemperature`, `minTemperature`, `coolingRate`) is otherwise identical
in all three modes, so **a temperature tuned under one mode does not carry over
to another**.

| Mode              | Value fed to `exp(-δ / T)`                                                         | Temperature is measured in                 | Fixed `T` still means the same thing when…                                          |
| ----------------- | ---------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------- |
| `"absolute"`      | the raw `post − pre` weight/bias penalty delta                                     | penalty units                              | the creature has as many weights and biases: with more of them, one counts for less |
| `"groupRelative"` | `delta / (cohortStd + eps)`, clipped to `±advantageClip`                           | standard deviations of the cohort's scores | never — the delta is a penalty and the spread is one of scores                      |
| `"rankShaped"`    | the proposal's quantile in `(0, 1)` among recent proposals that raised the penalty | quantile units                             | always — only the ordering of proposals is used                                     |

`"rankShaped"` (Issue #3909) is the
[Salimans et al. 2017](https://arxiv.org/abs/1703.03864) rank transform: raw
magnitudes are replaced by ranks within the cohort before they are used. Because
only the ordering survives, one freak proposal cannot dominate and the schedule
means the same thing at every stage of a run. The same argument underpins
CMA-ES's rank-μ update (Hansen & Ostermeier 2001).

Practical notes for `"rankShaped"`:

- **Proposals that don't raise the penalty are still accepted unconditionally.**
  Only the others are ranked, and only against each other.
- **`T` is now readable.** A proposal of middling growth (`q ≈ 0.5`) is accepted
  with probability `exp(-0.5 / T)`: about 61% at `T = 1.0`, 8% at `T = 0.2`,
  effectively never at `T = 0.01`. `reheatFactor` moves the schedule by the same
  interpretable amount whatever the corpus is doing.
- **The ranking cohort spans generations.** One generation only proposes
  `populationSize × mutationRate` weight/bias mutations, so the window
  (`rankShapingWindow`, default 128) is carried on the run's MCMC state. Until
  it fills, a proposal that raises the penalty shapes to the no-information
  value `0.5`.
- **Parent selection follows the mode.** As with `"groupRelative"`, the
  cohort-relative ranking replaces raw fitness for mother selection —
  `"rankShaped"` uses centred ranks in `[-0.5, +0.5]` instead of the z-score.
  The **authoritative scorer verdict is never rank-shaped**; that is the one
  place the absolute number is the point.

```mermaid
flowchart LR
    P["Proposal<br/>post − pre penalty"] --> S{"mcmcAdvantageMode"}
    S -- "absolute" --> A["δ = raw delta<br/>(penalty units)"]
    S -- "groupRelative" --> G["δ = delta / cohortStd<br/>(std units)"]
    S -- "rankShaped" --> R["δ = rank among recent<br/>raised penalties<br/>(quantile units)"]
    A --> MH["exp(−δ / T)"]
    G --> MH
    R --> MH
    MH --> D{"accept?"}
    D -- "yes" --> Keep["keep mutation"]
    D -- "no" --> Revert["revert to snapshot"]
    R -.->|"record raw delta"| W[("rankShapingWindow<br/>run-wide, 128 deltas")]
    W -.->|"reference cohort"| R
```

**Measured** with six seeds each: 200 records with twelve inputs, 60 creatures,
300 generations, no training. The temperature goes from the first number down to
a hundredth of it.

| Mode              | Temperature | Mutations put to the rule | Undone | Median error |
| ----------------- | ----------- | ------------------------- | ------ | ------------ |
| off               |             |                           |        | 0.0449       |
| `"absolute"`      | 1           | 19,693                    | 1      | 0.0433       |
| `"absolute"`      | 0.001       | 19,549                    | 942    | 0.0457       |
| `"groupRelative"` | 1           | 19,291                    | 149    | 0.0476       |
| `"groupRelative"` | 0.001       | 19,475                    | 1,364  | 0.0452       |
| `"rankShaped"`    | 1           | 19,289                    | 1,469  | 0.0543       |
| `"rankShaped"`    | 0.001       | 19,574                    | 1,429  | 0.0576       |

- **With the default mode and temperatures the option does next to nothing.**
  For an effect, choose `"rankShaped"`, or start `"absolute"` at 0.001 or less.
- **No setting lowered the error here.** The differences are smaller than those
  between seeds. The largest weight of the best creature didn't get smaller
  either: most mutations cost nothing, and those are always kept.
- **The target acceptance rate of 23.4% is out of reach** for the same reason.
  So the tuning only pushes the temperature down to `minTemperature`.

## 🧬 Identity-initialised structural mutation

`AddNeuron` and `AddConnection` wire new structure with a random weight drawn
uniformly from `[-0.5, +0.5]`. On a creature whose behaviour is already tuned to
fifth-decimal margins, injecting that into a live neuron's summed input is a
large perturbation, so the offspring is overwhelmingly likely to score below its
parent — and a mutation that drops the score is never picked for a gradient
step, so the structure it proposed is discarded in the generation that made it.

Scaling the **outward** synapse down approaches the residual construction
`x + εF(x)` of
[He et al. (2016), _Deep Residual Learning for Image Recognition_](https://arxiv.org/abs/1512.03385):
the new structure is nearly a no-op at birth, scores level with its parent, and
therefore survives long enough for backprop to learn a job for it. The inward
synapse keeps its full-scale draw — it only determines what the new neuron
_sees_, and shrinking it would flatten the gradient the new structure needs.

| Option                         | Type      | Default | Description                                                                                                                                                    |
| ------------------------------ | --------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `structuralWeightScale`        | `number`  | `1`     | Scale passed to `Synapse.randomWeight()` for the outward synapse of `AddNeuron`, and for `AddConnection` on the main mutation path. Must be greater than zero. |
| `structuralNewbornGraceRounds` | `integer` | `0`     | Trainings that a newly inserted neuron is safe from being left out of the smaller copy (min: 0).                                                               |

Both defaults reproduce the historical behaviour exactly, bit-for-bit on a fixed
seed.

```ts
const config = createNeatConfig({
  // Near-identity initialisation, matching the creative-thinking path's
  // 1 / synapseCount scale, with one training of newborn protection.
  structuralWeightScale: 0.0001,
  structuralNewbornGraceRounds: 1,
});
```

**Why the grace period is needed.** After a training, Rust makes a smaller copy
of the creature without the hidden neuron that did least. It ranks them by
`|activation range| × min(maxOutgoingWeight, 1) − plankConstant × fanIn`. A
neuron with a near-zero outward weight scores ~0, so it is the _first_ candidate
— it would go before the gradient step that was meant to give it a job.
`structuralNewbornGraceRounds` tags the newborn so that this choice skips it.
The trained creature, its trace and the smaller copy each spend one round of it,
so no neuron stays exempt for the rest of the run. A run that the trainer
stopped with no completed epoch and unchanged weights trained nothing, so it
returns the input creature with its grace unspent (Issue #4394).

> [!NOTE]
> The grace counts only in that choice. When no neuron did little enough to go,
> the smaller copy comes from the exact folds of `compactVariants` instead. They
> go by structure rather than by activation, and have no newborn awareness.

```mermaid
flowchart LR
    A[AddNeuron] -->|outward weight × scale| B[Near-identity offspring]
    A -->|newborn-grace tag| B
    B --> C[Scores level with parent]
    C --> D[Selected for training]
    D --> E[Backprop learns the residual F]
    B -.->|grace skips it| F[Choice of the least used neuron]
    F -.->|grace spent| G[Ordinary removal candidate]
```

> [!NOTE]
> A near-identity neuron is easy to accept and may still contribute nothing.
> Watch the outward weight magnitude of newly added neurons _after_ training: if
> it stays at its initial scale, the operator is inflating the creature with
> dead structure that still costs growth cost and evaluation time.

### 📊 What the sweep measured

`bench/structural_weight_scale_sweep.ts` compares scales on one seed, with the
mutation sites held identical across rows, and reports all four numbers Issue
#3970 asked for. Reproduce it with:

```bash
deno task bench:structural-scale -- \
  --scales=1,0.1,0.01,0.001 --trials=40 --generations=100 --population=20
```

Replicated across two seeds (3970 and 17), on a tuned 24-hidden-neuron parent:

| Observation                                                                           | Holds?                                   |
| ------------------------------------------------------------------------------------- | ---------------------------------------- |
| Median relative error delta falls from ~2e-4 at scale `1` to ~1e-8 or below           | ✅ yes                                   |
| Behaviour-neutral births rise monotonically, 42.5% → 67.5–75%                         | ✅ yes                                   |
| Acceptance _at birth_ **falls** at the smallest scale, 32.5% → 22.5–25%               | ✅ yes                                   |
| Hidden-neuron count stays flat — no runaway growth at any scale                       | ✅ yes                                   |
| Post-training outward weights **stay at their birth scale** (~1.5×, ≤5% grow tenfold) | ✅ yes                                   |
| Score-per-wall-clock-hour improves                                                    | ❌ no — the ordering flips between seeds |

The first two confirm the mechanism does exactly what the residual construction
claims. The third is the growth cost working as designed, not a bug: a
behaviour-neutral newborn still pays `~1.2 × growthCost`, so it lands near-tied
rather than ahead.

The last two are why **both knobs ship defaulted off**. On this benchmark the
newborn's outward weight does not grow during training, which is the "accepted
but useless" failure mode — near-identity structure that is easy to accept and
contributes nothing — and no score-per-hour advantage survives a change of seed.
Enable a reduced scale only alongside a measurement that shows the outward
weights actually growing on _your_ workload.

## 🌉 Targeted skip connections

Any forward synapse from a low-index neuron to a high-index one **is** a skip
connection, so the topology has always permitted the residual construction
`x + F(x)`. What was missing is an operator that proposes one _deliberately_.

`AddConnection` draws its endpoints uniformly. On a creature with thousands of
neurons the chance that a single draw straddles one specific deep chain is
negligible, while the output neuron is a target many draws hit — so evolution
finds short-circuits **to the output** and none around a deep interior run.
Issue #3972 measured exactly that asymmetry on
`test/data/grq-23-forests-constants.json`: the output neuron has fan-in 325 and
a one-hop path from the inputs, while the 28-neuron single-file tail from depth
34 to 61 carries no bypass anywhere along it.

`AddSkipConnection` (`ADD_SKIP_CONN`) closes that gap. Selection is the whole
operator — a randomly placed skip is just `AddConnection`:

1. Serial runs come from `findSerialChains` (#3972): maximal runs of consecutive
   depth levels holding exactly one neuron each, connected end to end. That is
   the structure with no depth-parallel route around it, so one zero derivative
   anywhere along it zeroes the gradient for every member upstream. Note this is
   **depth occupancy, not fan-out**: #3972 owns that definition and documents
   why (a member may short-circuit elsewhere and still be the only neuron at its
   depth, which is what removes the parallel alternative). Reusing it keeps one
   owner for "what a serial run is".
2. Runs shorter than `skipMinRunLength` are ignored.
3. Longer runs are preferred, ties broken by the deeper run.
4. The bypass runs from the run's **entry** neuron to a neuron the run
   **feeds**, so that consumer sees both the processed signal and a short-path
   copy of the entry activation.
5. The new synapse is initialised at `structuralWeightScale` (#3970), not at a
   full `[-0.5, +0.5]` draw — a ±0.5 bypass around a tuned run is the same
   mistake that issue describes.

Exactly one bypass is added per mutation, so #3971's per-operator telemetry can
still attribute the result.

| Option               | Type      | Default | Description                                                                                     |
| -------------------- | --------- | ------- | ----------------------------------------------------------------------------------------------- |
| `skipConnectionRate` | `number`  | `0`     | Probability that a mutation draw proposes a bypass instead of drawing from `mutation`. `0` off. |
| `skipMinRunLength`   | `integer` | `4`     | Shortest serial run worth bypassing, counted in hidden neurons (min: 2).                        |

`skipConnectionRate: 0` consumes no randomness of its own and is bit-identical
to a build without the operator — pinned by `test/NEAT/SkipConnectionRate.ts`
against a golden captured from commit `e02d33af`. `ADD_SKIP_CONN` is
deliberately absent from `Mutation.ALL` and `Mutation.FFW`, so an existing
`mutation` list never picks it up.

```ts
const config = createNeatConfig({
  // Propose a targeted bypass on 5% of mutation draws, around any single-file
  // run of six or more hidden neurons, at a near-identity weight.
  skipConnectionRate: 0.05,
  skipMinRunLength: 6,
  structuralWeightScale: 0.01,
});
```

```mermaid
flowchart LR
    I[Inputs] --> E[Run entry, depth 34]
    E --> M1[Run member] --> M2[Run member] --> M3[... 28 in single file]
    M3 --> C[Consumer the run feeds]
    E -.->|bypass at structuralWeightScale| C
```

> [!NOTE]
> The operator does **not** consult #3972's zero-gradient fraction when ranking
> runs, even though that measurement now exists. Reading it needs input samples
> a mutation operator is never given, and costs a forward and reverse sweep per
> sample — it cannot ride on every mutation. Length is the proxy; the harness
> below measures the gradient directly.

### 📊 What the null comparison measured

`bench/skip_connection_null_comparison.ts` runs three arms on one creature and
one seed: **baseline**, **skip** (`AddSkipConnection`), and **random**
(`AddConnection` at the same weight scale, matched to the number of synapses the
skip arm actually added). Reproduce with:

```bash
# #3972's own creature, profile only. Produces docs/evidence/skip-connection-null-grq.md.
deno task bench:skip-null --creature test/data/grq-23-forests-constants.json \
  --profile-only true --samples 64 --skips 4

# Synthetic tuned parent with a 12-neuron single-file tail, trained. Produces
# docs/evidence/skip-connection-null-synthetic-seed{3973,17}.md.
deno task bench:skip-null --skips 3 --seed 3973 --iterations 300 --obs-scale 3 --samples 64
deno task bench:skip-null --skips 3 --seed 17 --iterations 300 --obs-scale 3 --samples 64
```

On the GRQ creature, 64 seeded samples, one bypass (`4395 -> 5048`):

| Arm      | Added | Entry neuron zero-gradient | Chain aggregate | Pooled depths 1–34 |
| -------- | ----: | -------------------------: | --------------: | -----------------: |
| baseline |     0 |                     100.0% |           85.0% |              89.4% |
| skip     |     1 |                  **40.6%** |           82.8% |              89.4% |
| random   |     1 |                     100.0% |           85.0% |              89.4% |

The bypass is doing the ResNet job where it is aimed: the run's entry neuron had
an **exactly-zero gradient on every one of 64 samples**, and after one targeted
bypass the gradient reaches it on 59.4% of them. A uniformly drawn connection at
the same weight scale changes nothing — the targeting, not the synapse, is what
moved the number.

**Three honest limits.**

1. The pooled figure over depths 1–34 does not move at all: those depths hold
   thousands of neurons that already have many parallel routes, so a 28-neuron
   tail is lost in the average. The entry-neuron column is the sharp reading,
   and it was added because the pooled one cannot resolve an effect this size.
2. The chain aggregate improves only 2.2 points, because the bypass restores the
   route _into_ the chain rather than repairing the zero derivatives inside it —
   Issue #3974's `ModSquash` work is what targets those.
3. Nothing here is a **score** claim. The GRQ arm is profile-only: that creature
   is not trained by this harness, so there is no post-training weight or error
   for it.

On the synthetic trained parent, one bypass per arm, both seeds:

| Seed | Skip \|w\| birth → trained | Random \|w\| birth → trained | Error after: baseline / skip / random |
| ---- | -------------------------- | ---------------------------- | ------------------------------------- |
| 3973 | 0.002037 → 0.007213 (3.5×) | 0.004465 → 0.004147 (0.9×)   | 0.004741 / **0.003478** / 0.004780    |
| 17   | 0.003564 → 0.020314 (5.7×) | 0.001024 → 0.004858 (4.7×)   | 0.021469 / 0.019734 / **0.018296**    |

The skip synapse **grows during training on both seeds** — 3.5× and 5.7× its
birth scale — so the bypass is not the "accepted but useless" structure #3970
warned about: backprop finds a job for it. But read the rest honestly: the null
arm's synapse also grows on seed 17 (4.7×), so growth alone does not separate
the two arms, and the error ordering **flips between seeds** — the skip arm wins
on 3973, the null arm wins on 17. That is why the operator ships **off by
default**: switch it on alongside a measurement on your own workload.

> [!NOTE]
> `skipConnectionRate` is not damped for large creatures. The choice of a
> mutation applies the rate before the `adaptiveMutationThresholds` weight/bias
> preference and before the `large` creature topology-expansion suppression, and
> `isTopologyMutation` reports `ADD_SKIP_CONN` as structural, so MCMC accepts it
> unconditionally like every other topology mutation. A rate of `0.1` on a
> 2,500-neuron creature is therefore 10% unconditional structural growth — watch
> #3971's `ADD_SKIP_CONN` proposed/applied counters when you enable it.

## 🧯 Depth-aware squash bias

**Issue #3974.** `ModSquash` draws a replacement activation from a pool that
knows nothing about where the neuron sits. Inside a serial run — the structure
#3972 identified, where a depth level holds exactly one neuron — an activation
with an exactly-zero derivative region zeroes the gradient for every member
upstream of it, because there is no depth-parallel route around it.

`deepChainSquashBias` down-weights those proposals for neurons inside a run of
at least `deepChainMinLength` members. It is deliberately **a bias, not a ban**:
a blocking proposal is re-drawn once with probability `deepChainSquashBias`, and
a second blocking proposal stands, so nothing leaves the search space and
existing neurons are never rewritten.

```mermaid
flowchart TD
    D[ModSquash draws a squash] --> B{deepChainSquashBias > 0?}
    B -- no --> K[keep the draw:<br/>unchanged behaviour]
    B -- yes --> G{proposal blocks the gradient?}
    G -- no --> K
    G -- yes --> C{neuron inside a hidden run of<br/>deepChainMinLength or more?}
    C -- no --> K
    C -- yes --> R{rng < bias?}
    R -- no --> K
    R -- yes --> S[one re-draw; a second<br/>blocking proposal stands]
```

| Option                | Type      | Default | Description                                                                                             |
| --------------------- | --------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `deepChainSquashBias` | `number`  | `0`     | Strength of the down-weighting inside a long serial run; `0` disables it, `1` re-draws every one (0..1) |
| `deepChainMinLength`  | `integer` | `4`     | Run length at which the bias starts applying (min: 2)                                                   |

A run is counted the way #3973 counts it — `hiddenRunMembers` in
`src/propagate/SerialChains.ts`, the **hidden** members only, because the output
neuron a run ends at is the neuron the run feeds rather than part of it. Both
operators call the same helper, so `deepChainMinLength: 4` and
`skipMinRunLength: 4` mean the same run.

`deepChainSquashBias: 0` draws no randomness of its own and runs no extra
topology scan, so the operator is bit-identical to the pre-#3974 build on a
fixed seed — pinned by the squashes recorded in NEAT-AI-core's
`neat-core/tests/mutate.rs`, which replays the same random numbers.

**What counts as blocking is measured, not listed.** NEAT-AI-core's
`neat-core/src/mutate/squash.rs` walks each activation's own derivative over a
fixed grid spanning `[-8, 8]` and calls it blocking when more than half of that
grid is exactly zero — `STEP` and `BIPOLAR` (all of it), `HARD_TANH` (0.875) and
`ReLU6` (0.625) qualify, `ReLU` (exactly half) does not. `ReLU6` is not on the
issue's list and is down-weighted anyway: the rule follows the derivatives
rather than a list. `IF`, `MINIMUM` and `MAXIMUM` expose no scalar derivative at
all and gate the gradient onto one inbound branch, so they are blocking by
construction.

> [!NOTE]
> The grid is the ordinary operating range, not the whole real line. A smooth
> saturating activation also reaches an exactly-zero derivative in float64 when
> it is driven far enough — `TANH` past |x| ≈ 20, which a fan-in of 1,265
> reaches easily — and the classifier deliberately does **not** call `TANH`
> blocking, because at ordinary magnitudes it is not. Squash choice cannot fix
> saturation driven by fan-in; that is a weight-scale problem, not a pool
> problem.

```ts
const config = createNeatConfig({
  // Re-draw 70% of blocking proposals for neurons inside a run of six or more.
  deepChainSquashBias: 0.7,
  deepChainMinLength: 6,
});
```

### 📊 What the matched baseline measured

`bench/deep_chain_squash_bias.ts` ran three arms on one creature and one seed —
**baseline** (`deepChainSquashBias: 0`), **biased**, and **ceiling** (every run
member set to `IDENTITY`, which bounds what any squash-level intervention could
achieve). `IDENTITY` and not `TANH`: the ceiling arm must not carry the fault it
exists to exclude, and `TANH` saturates to an exactly-zero derivative at the
magnitudes this run reaches. The harness was removed with the TypeScript mutator
it called (#4507); check out commit `7b9d1cd7` to reproduce with:

```bash
# Draws aimed at the run — the mechanism.
deno task bench:squash-bias --focus chain --mutations 100 --population 4 \
  --samples 16 --output docs/evidence/deep-chain-squash-bias-3974-chain.md

# Uniform draws — production odds, and the diversity cost.
deno task bench:squash-bias --focus any --mutations 2000 --population 4 \
  --samples 16 --seed 17 \
  --output docs/evidence/deep-chain-squash-bias-3974-uniform.md
```

**Step 1 — the squash record cannot see the run.** #2457's record of which
squashes work buckets a neuron by `layer × fan-in` and by nothing else, so chain
membership is not expressible in a role at all. On the GRQ creature 26 of the
run's 28 members land in three `mid` roles holding 1,229 mutable neurons between
them, 0.8–3.4% of each. Tuning `minSamples` or `boltzmannBeta` cannot recover a
distinction the key does not carry, which is why Step 2 was built.

**The bias does change what is proposed.** Aimed at the run, blocking proposals
fall from **5.8% (23 of 400)** to **1.3% (5 of 400)**.

**The mechanism is real — and the bias is too weak to exploit it.** The ceiling
arm settles the first half: with every run member on `IDENTITY` the run's
zero-gradient fraction is **0.0%**, against 64.4% for the baseline, and every
`downstream-zero`, `untaken-if-branch` and `zero-derivative` blame count falls
to zero. So the run's zeros really do come from the activations inside it,
exactly as #3972 described.

What the bias does not do is remove them. Baseline 64.4% against biased 66.0%,
with 2 and 1 surviving blocking members respectively: **one blocking member is
enough**, because everything upstream of it is zeroed for that sample, so a
probability shift that leaves one behind buys nothing. That is why the option
ships disabled: a bias cannot deliver the effect the ceiling shows is available,
and a score change under it would be coincidence rather than gradient repair.

**The diversity cost is nil, for the same reason the effect is small.** At
production odds a blocking proposal landing on a run member is ~0.05% of draws:
over 8,000 uniform squash mutations the bias changed 4 of them, squash-histogram
entropy moved 4.701 → 4.703 bits, and species diversity was identical at 1.000.

> [!NOTE]
> Species diversity is a blunt instrument here and is reported for completeness.
> It is `speciesCount / populationSize` over a population the harness builds by
> cloning one genome, so it sits at the ceiling (1.000) or the floor and cannot
> resolve a squash-pool narrowing. The squash histogram and its entropy are the
> readings that can.

The scan is also not free: when the bias is on, a blocking proposal costs one
`findSerialChains` pass — the same order as the layer pass #2457's tracker
already runs per squash mutation — and it is skipped entirely when the bias is
`0` or the proposal is not blocking.

## 👀 See also

- [Core evolution parameters](./CORE_EVOLUTION.md) — base mutation rates that
  these adaptations modulate.
- [Regularisation](./REGULARISATION.md) — weight/bias regularisation and output
  range constraints.
- [Population sizing](./POPULATION.md) — the population cap and fine-tune
  population fractions.
- [`docs/evidence/skip-connection-null-grq.md`](../evidence/skip-connection-null-grq.md)
  — the committed output of the null comparison on #3972's creature.
- [`docs/evidence/deep-chain-squash-bias-3974-chain.md`](../evidence/deep-chain-squash-bias-3974-chain.md)
  — the committed output of the depth-aware squash bias comparison, with its
  Step 1 and uniform-draw companions beside it.
- [PERFORMANCE_TUNING.md](../PERFORMANCE_TUNING.md) — when MCMC and plateau
  detection are worth the per-generation overhead.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
