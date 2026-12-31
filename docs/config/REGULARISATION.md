# ⚖️ Regularisation, output ranges, and step sizing

This page covers the configuration knobs that constrain mutation magnitudes,
bound output ranges, and tune the memetic step size during fine-tuning. They are
independent subsystems but are grouped here because they all reshape the
optimisation landscape rather than the NEAT (NeuroEvolution of Augmenting
Topologies) outer loop itself.

## ⚖️ Weight regularisation

Prevents extreme weight values during mutation that cause brittleness. **Enabled
by default.**

Pass as `weightRegularisation` in options.

| Option               | Type      | Default | Description                                        |
| -------------------- | --------- | ------- | -------------------------------------------------- |
| `enabled`            | `boolean` | `true`  | Enable weight regularisation                       |
| `maxAbsoluteWeight`  | `number`  | `100`   | Maximum absolute weight value (min: 0.001)         |
| `maxWeightChange`    | `number`  | `10`    | Maximum weight change per mutation (min: 0.001)    |
| `l2Strength`         | `number`  | `0.1`   | L2 regularisation strength (0–1)                   |
| `preferSmallChanges` | `boolean` | `true`  | Bias mutation distribution towards smaller changes |
| `smallChangeScale`   | `number`  | `0.5`   | Scale factor for small change preference (0–1)     |

## ⚖️ Bias regularisation

Prevents extreme bias values during mutation that cause exploding activations.
**Enabled by default.** Mirrors the weight regularisation approach.

Pass as `biasRegularisation` in options.

| Option               | Type      | Default | Description                                        |
| -------------------- | --------- | ------- | -------------------------------------------------- |
| `enabled`            | `boolean` | `true`  | Enable bias regularisation                         |
| `maxAbsoluteBias`    | `number`  | `100`   | Maximum absolute bias value (min: 0.001)           |
| `maxBiasChange`      | `number`  | `10`    | Maximum bias change per mutation (min: 0.001)      |
| `l2Strength`         | `number`  | `0.1`   | L2 regularisation strength (0–1)                   |
| `preferSmallChanges` | `boolean` | `true`  | Bias mutation distribution towards smaller changes |
| `smallChangeScale`   | `number`  | `0.5`   | Scale factor for small change preference (0–1)     |

### Outlier repair

Issue #4306: a weight or bias already beyond its limit (for example one loaded
from an older creature) is walked back by `ModWeight` and `ModBias`. When a
candidate is out of range, about half of the calls (`OUTLIER_REPAIR_SHARE`, 0.5)
reduce one such value by a decade towards the limit, never below it. The value
repaired is chosen with probability proportional to how many decades it sits
above the limit, so a lone 9e15 value among thousands just above the limit is
picked far more often than under a uniform pick. The other half mutate normally.
Frozen synapses and neurons are skipped, and repair runs only when the matching
regularisation is enabled. Selection keeps a repair step only when the score
holds.

## ⚛️ Quantum step

Controls adaptive step sizing during memetic fine-tuning. Larger steps are used
when far from the optimum; smaller steps when fine-tuning near convergence.

Pass as `quantumStep` in options.

| Option       | Type     | Default            | Description                                      |
| ------------ | -------- | ------------------ | ------------------------------------------------ |
| `minStep`    | `number` | `0.0000001` (1e-7) | Minimum quantum step size                        |
| `maxStep`    | `number` | `0.001` (1e-3)     | Maximum quantum step size                        |
| `errorScale` | `number` | `10`               | Scale factor for error-based adaptation (min: 0) |

The effective step size is calculated as:

```
effectiveStep = baseStep × (1 + errorScale × normalisedError)
```

**Validation:** `maxStep` must be >= `minStep`.

## ✅ Validation rules

- `weightRegularisation.maxAbsoluteWeight` must be at least `0.001`.
- `biasRegularisation.maxAbsoluteBias` must be at least `0.001`.
- `quantumStep.maxStep` must be greater than or equal to `quantumStep.minStep`.

## 👀 See also

- [Training parameters](./TRAINING.md) — adjustment scales applied per iteration
  during backpropagation.
- [Mutation adaptation](./MUTATION_ADAPTATION.md) — adaptive thresholds, plateau
  detection, and MCMC acceptance.
- [BACKPROP_ELASTICITY.md](../BACKPROP_ELASTICITY.md) — why minimum-change
  weight updates are preferred and how saturated activations are protected.
- [PERFORMANCE_TUNING.md](../PERFORMANCE_TUNING.md) — throughput and memory
  tuning recipes.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
