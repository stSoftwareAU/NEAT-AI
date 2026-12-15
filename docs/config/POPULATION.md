# 👥 Population sizing

Population-level controls beyond the static `populationSize` knob: the hard cap
on the assembled population, and the fraction of creatures dedicated to
fine-tuning, adjusted from recent fitness improvements.

```ts
import { createNeatConfig } from "@stsoftware/neat-ai";

const config = createNeatConfig({
  populationSize: 100,
  fineTunePopulation: {
    minPopulationFraction: 0.1,
    maxPopulationFraction: 0.4,
  },
});
```

## 🚧 Population cap (hard bound)

Issue #3508: the population is a **hard bound**, not a target. Each generation
is assembled from several slices — elites, completed training / discovery
results, fine-tuned creatures, freshly bred offspring, and CRISPR (Clustered
Regularly Interspaced Short Palindromic Repeats) variants — and only the bred
slice was budgeted. When several heavy-pool tasks completed in the same
generation (far more likely on a slow or contended machine), the population, and
therefore the next generation's fitness queue, grew well past the configured
size — a queue depth of 48 was observed for `populationSize: 15`.

The assembled population is now trimmed back to `populationSize`, so memory and
CPU (Central Processing Unit) per generation stay within what was configured:

- **Elites are never dropped.** If elitism alone meets the cap, the population
  stays at the elite count.
- **The weakest non-elites go first.** Unevaluated creatures have no score to
  rank by and are treated as the weakest; ties fall back to assembly order, so
  the over-represented heavy-pool results — the slice that overflows the budget
  — are dropped ahead of the freshly bred offspring that drive exploration.
- **Survivors keep their order**, elites first.

```mermaid
flowchart LR
    E[Elites] --> A[Assembled population]
    T[Trained / discovered] --> A
    F[Fine-tuned] --> A
    B[Bred offspring] --> A
    D[CRISPR variants] --> A
    A --> C{"length > populationSize?"}
    C -- "no" --> P[Next generation]
    C -- "yes" --> X[Drop weakest non-elites]
    X --> P
```

Telemetry consumers can rely on the bound: `populationSize` on
`generation_complete`, and the fitness-queue depth it drives, never exceed the
configured `populationSize`.

## 👥 Fine-tune population

Dynamically adjusts the fine-tuning population size based on recent success
rates. When fine-tuning produces improvements, more resources are allocated.

Pass as `fineTunePopulation` in options.

| Option                   | Type      | Default | Description                                             |
| ------------------------ | --------- | ------- | ------------------------------------------------------- |
| `minPopulationFraction`  | `number`  | `0.1`   | Minimum fraction of population for fine-tuning (0–1)    |
| `maxPopulationFraction`  | `number`  | `0.4`   | Maximum fraction of population for fine-tuning (0–1)    |
| `basePopulationFraction` | `number`  | `0.2`   | Starting fraction before success data exists (0–1)      |
| `successRateWindow`      | `integer` | `10`    | Recent generations considered for success rate (min: 1) |

## ✅ Validation rules

- `fineTunePopulation.maxPopulationFraction` must be greater than or equal to
  `fineTunePopulation.minPopulationFraction`.
- `fineTunePopulation.basePopulationFraction` must lie within
  `[minPopulationFraction, maxPopulationFraction]`.

## 👀 See also

- [Core evolution parameters](./CORE_EVOLUTION.md) — the static `populationSize`
  baseline.
- [Workers](./WORKERS.md) — how the worker pool is partitioned.
- [Mutation adaptation](./MUTATION_ADAPTATION.md) — plateau detection for
  stagnating runs.
- [PERFORMANCE_TUNING.md](../PERFORMANCE_TUNING.md) — picking population sizes
  for large CPU clusters.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
