# Initial connectivity and input fan-out as priors (Issue #4160)

> [!NOTE]
> The study harness behind this result (its script, library, tests and
> `deno task`) was removed once the negative result was recorded, so failed
> experiments are not carried forward. It was last present at commit
> `c46bfa05a9`; check that commit out to run the reproduce commands below. The
> verdict and data here are kept as the record.

Whether starting evolution from a sparse, input-reachable topology beats the
current fully connected initialisation. Produced by
`scripts/connectivity_prior_study.ts`; the machine-readable artefact is
[`connectivity-prior-4160.json`](connectivity-prior-4160.json).

## Verdict

**Negative.** The one cell chosen on calibration seeds, `d3-f1` (hidden mean
in-degree 3, input fan-out 1), is **harmful** against the control in the
confirmatory paired test: mean holdout MSE difference +0.02862 (95% CI [0.01459,
0.04385]), 5 wins and 15 losses over 20 seeds. In the exploratory grid no cell
shows a benefit: six cells are harmful and three are no-benefit. No optional
prior is added; the harness stays only so the finding can be reproduced.

## What was compared

- **Control** is the current initialisation,
  `new Creature(4, 1, { layers: [{ count: 8 }] })`: fully connected, hidden
  in-degree 4 and input fan-out 8.
- **Grid** is 3 × 3: hidden mean in-degree {1.5, 2, 3} × input fan-out {1, 2,
  3}. Each creature is built so every hidden neuron is reachable from an input
  and reaches the output. The grid and control are forward-only, with `TANH`
  hidden and `IDENTITY` output neurons. Two further recurrent arms test
  self-loops (see [Self-loops](#self-loops)).
- **Budget** is the same in every arm: 60,000 charged train records, population
  20, (μ+λ) truncation, with the real `Offspring.breed` and `Mutator`.

```mermaid
flowchart LR
    C["Calibration<br/>seeds 94160-94163"] --> S["Choose cell and<br/>threshold"]
    S --> V["Validation<br/>20 seeds"]
    V --> T["Confirmatory paired test<br/>(chosen cell)"]
    V --> E["Exploratory grid<br/>(other cells)"]
```

### Predeclared design

- Validation seeds 4160–4179 (20 seeds), 300 train and 300 holdout records, a
  budget of 60,000 charged train records, population 20, mutation rate 0.5, at
  most 1,000 generations, stalled after 50 generations without progress.
- Bootstrap: 10,000 resamples, seed 4160.
- Calibration seeds 94160–94163 choose the cell by **median train MSE** and set
  the records-to-threshold target to the control's median calibration train MSE.
  The holdout never guides either choice.
- Benefit requires the paired-bootstrap 95% CI of (arm − control) holdout MSE to
  lie below 0, the median holdout MSE to be lower, and the upper-quartile
  holdout MSE (the lower-quartile performance) to be lower. Harm is a CI above
  0. Anything else is no-benefit.
- Only the calibration-chosen cell is confirmatory; every other cell is
  exploratory.

## Results

Chosen cell `d3-f1`; threshold train MSE 0.06356.

### Confirmatory

| Cell    | Mean diff | CI95               | W/L  | Verdict |
| ------- | --------- | ------------------ | ---- | ------- |
| `d3-f1` | +0.02862  | [0.01459, 0.04385] | 5/15 | harm    |

### Exploratory (not confirmatory)

| Cell      | Mean diff | CI95                | W/L   | Verdict    |
| --------- | --------- | ------------------- | ----- | ---------- |
| `d1.5-f1` | +0.03310  | [0.01624, 0.04990]  | 3/17  | harm       |
| `d1.5-f2` | +0.01097  | [-0.00251, 0.02539] | 10/10 | no-benefit |
| `d1.5-f3` | +0.00662  | [-0.00316, 0.01767] | 9/11  | no-benefit |
| `d2-f1`   | +0.03088  | [0.01245, 0.05095]  | 8/12  | harm       |
| `d2-f2`   | +0.01503  | [0.00075, 0.03206]  | 7/13  | harm       |
| `d2-f3`   | +0.00297  | [-0.00697, 0.01417] | 10/10 | no-benefit |
| `d3-f1`   | +0.02862  | [0.01459, 0.04385]  | 5/15  | harm       |
| `d3-f2`   | +0.02752  | [0.00779, 0.04933]  | 10/10 | harm       |
| `d3-f3`   | +0.02120  | [0.00328, 0.04025]  | 7/13  | harm       |

Positive differences mean the arm's holdout MSE is higher (worse) than the
control's.

### Per arm

| Arm       | n  | Median holdout | Upper-quartile holdout | Median train | Median records to threshold | Reached | Stalled |
| --------- | -- | -------------- | ---------------------- | ------------ | --------------------------- | ------- | ------- |
| `control` | 20 | 0.03729        | 0.04695                | 0.03469      | 2.160e+4                    | 19/20   | 0       |
| `d1.5-f1` | 20 | 0.06908        | 0.09615                | 0.06177      | 3.825e+4                    | 10/20   | 0       |
| `d1.5-f2` | 20 | 0.03762        | 0.07496                | 0.03415      | 1.920e+4                    | 14/20   | 0       |
| `d1.5-f3` | 20 | 0.03691        | 0.05376                | 0.03467      | 2.325e+4                    | 16/20   | 0       |
| `d2-f1`   | 20 | 0.06089        | 0.09893                | 0.05435      | 2.550e+4                    | 11/20   | 0       |
| `d2-f2`   | 20 | 0.04600        | 0.05448                | 0.04432      | 3.300e+4                    | 17/20   | 0       |
| `d2-f3`   | 20 | 0.04169        | 0.05583                | 0.03835      | 2.910e+4                    | 19/20   | 0       |
| `d3-f1`   | 20 | 0.05734        | 0.08857                | 0.05598      | 2.475e+4                    | 12/20   | 0       |
| `d3-f2`   | 20 | 0.04411        | 0.09332                | 0.04268      | 2.385e+4                    | 14/20   | 0       |
| `d3-f3`   | 20 | 0.05416        | 0.07527                | 0.05312      | 4.290e+4                    | 15/20   | 0       |

### Calibration cost and coverage

Calibration consumed 2,400,000 charged records. The recurrent phase cost a
further 2,400,000 records (40 runs). Coverage was complete: 280 expected runs,
280 completed, 0 failures (240 forward-only and 40 recurrent).

### Search economics

The control reached the threshold in 19 of 20 runs at a median of 21,600
records. No sparse cell matched that reach: the nearest were `d2-f3` (19/20, at
29,100 records) and `d2-f2` (17/20). Only `d1.5-f2` reached it in fewer median
records (19,200), and it did so in 14 of 20 runs, with a worse upper-quartile
holdout (0.07496 against 0.04695). Starting sparse did not buy a cheaper search.

### Self-loops

Self-loops are tested on the already-supported recurrent execution path, as an
exploratory paired comparison. Two recurrent arms share the control topology
(`forwardOnly: false`):

- `recurrent-control` has no self-loops.
- `recurrent-selfloop` is the same, plus one self-loop per hidden neuron. The
  self-loop weights come from a separate seeded stream, so the forward weights
  are identical per seed.

Both arms use `feedbackLoop: true` and `disableRandomSamples: true`, and are
scored with `activate(input, true)` over the records in order from a cleared
state (train and holdout). The search is mutation-only with the default `FFW`
mutation set; neither arm has a self-loop operator. Crossover is not used:
`Offspring.breed` returns `undefined` for parents that share neuron uuids, and
in a probe of the harness's crossover path the self-loops were lost from the
whole population within a few generations in two of three seeds. The budget is
the same 60,000 records, on validation seeds 4160–4179 only; they were never
calibration candidates. The verdict rule is the same, against
`recurrent-control`.

**Result: no-benefit.** Mean difference (self-loop − recurrent-control holdout
MSE) +0.001095, 95% CI [-0.02372, +0.01908], W/L 9/11.

| Arm                  | n  | Median holdout | Upper-quartile holdout | Threshold reached | Median records to threshold |
| -------------------- | -- | -------------- | ---------------------- | ----------------- | --------------------------- |
| `recurrent-control`  | 20 | 0.09504        | 0.1354                 | 4/20              | 48,000                      |
| `recurrent-selfloop` | 20 | 0.1065         | 0.1513                 | 5/20              | 54,000                      |

Self-loops survived the search: the best creature kept a mean of 7.7 of 8 (min
6). `meanInitialInDegree` reads 5 for the self-loop arm because a self-loop
counts as an inward synapse.

Caveat: both recurrent arms are far worse than the forward-only control (median
holdout 0.09504 against 0.03729). They differ from the forward arms in both the
search (mutation only) and the execution path, and the study does not separate
the two, so the recurrent arms are compared only with each other, never with the
forward arms.

## Limitations

- A synthetic 4-input regression with one distractor input and small creatures;
  not production scale.
- arXiv 2610.33498 was not read (the fetch failed during the issue audit). The
  method is this repository's reading of the issue.
- The hidden count is fixed at 8.
- There is no wall-clock cap; records stand in for compute.
- Outcome: no optional prior is added. The harness stays only to reproduce this
  finding.

## Reproduce

```bash
deno task connectivity-prior-study --code-version=f1eac480 \
  --json=docs/evidence/connectivity-prior-4160.json
```

---

**Up to:** [`docs/README.md`](../README.md) (topic index).
