# Differential-weight offspring and delayed contraction (Issue #4156)

> [!NOTE]
> The study harness behind this result (its script, library, tests and
> `deno task`) was removed once the negative result was recorded, so failed
> experiments are not carried forward. It was last present at commit
> `c46bfa05a9`; check that commit out to run the reproduce commands below. The
> verdict and data here are kept as the record.

**Finding: negative on fresh validation seeds, mixed at equal wall-clock in one
run but not replicated, with the paper's method now pinned from its full text.**
At equal records no arm meets the benefit criterion and none is harm. On a
synthetic objective, differential-weight (DE) offspring were not better on
held-out error. Delayed population contraction, by the existing adaptive rule,
was about neutral. The paper's own mechanism, a delayed linear population-size
reduction (LPSR, section 3.3 of
[arXiv 2610.26202](https://arxiv.org/abs/2610.26202)), was tested as well and
was not better here either: it also cut behavioural diversity below the 0.8
floor. Do not read this as evidence for any of these ideas; do not read it as
evidence against them at GRQ scale either (see [Limits](#limits)). The paper's
full text was read on 2026-11-22 (see [Paper (pinned)](#paper-pinned)): its
delayed reduction needs the evaluation budget before the run, so it does not fit
production's wall-clock-stopped runs, and this study's 50% delay starts earlier
than the paper's δ = 0.76. When wall-clock, not records, is the budget held
equal, the reported run has one contrast that is harm by the predeclared
criteria (`contraction@reenter`, a difference of +0.0003255), and `lpsr@reenter`
leans better but fails the diversity floor (see
[Equal wall-clock](#equal-wall-clock)). Neither replicated when the study was
re-run at a clean commit on the same seeds: there, no contrast is harm or
benefit (see [Versions](#versions)).

Harness: `scripts/differential_weight_study.ts`. Arms and loop:
`scripts/lib/differentialWeightStudy.ts`. Tests:
`test/scripts/DifferentialWeightStudy.ts`. Artefact:
[`differential-weight-4156.json`](./differential-weight-4156.json). The harness
changes no production behaviour, and nothing under `src/` imports it.

## What was asked

Two opt-in ideas, with the second taken in three policies:

- **DE weight-only offspring** — about 20% of offspring slots are built by
  differential evolution, within a species, over homologous genes. Two settings:
  off or on.
- **Delayed contraction** — shrink the population once the run is well advanced,
  rather than from the start. Three policies: none, the repository's existing
  adaptive rule, and the paper's delayed L-SHADE linear population-size
  reduction.

That is 2 DE settings × 3 contraction policies. Each cell is crossed with
whether **local-refinement descendants re-enter the population** (`@reenter`) or
are kept aside (`@isolated`), which gives twelve arms: per re-entry setting,
`control`, `de`, `contraction`, `de+contraction`, `lpsr` and `de+lpsr`. The
budget is equal: every arm is charged the same number of training records.

The LPSR arms were added to test the paper's mechanism alongside the existing
rule. The issue asks for existing mechanisms to be reused, which the adaptive
rule does; the paper's delayed LPSR is a different schedule and is tested
separately so that neither stands in for the other.

## Method

- **DE offspring.** DE/rand/1/bin, weight-only, within the target's Genus
  species, over homologous genes keyed by neuron uuid and by the synapse
  `(fromUUID, toUUID, type)`. F = 0.5, CR = 0.9. Topology, squashes and uuids
  are unchanged, so genome alignment and activation semantics are preserved.
  Parents are cloned through export and never modified.
- **Delayed contraction (adaptive).** Reuses the runner's existing shrink rule,
  `computeAdaptivePopulationSize` in `src/NEAT/AdaptivePopulationSizer.ts`
  (since removed), with `detectPlateau`. It is gated until 50% of the record
  budget, can never grow, and stops at a floor of 0.5× the starting population.
  Two deviations from production, stated plainly:
  - `highDiversityThreshold` is **0**, against a production default of 0.8.
  - The grow branch is neutralised with `lowDiversityThreshold` **0**.

  The reason for both: a 3-seed pilot showed 1.3–2.3 species per 24 creatures,
  so the shrink branch never fired and the grow branch always did. With the
  production values the contraction arms would have been identical to the
  control.

- **Delayed LPSR.** The paper's delayed L-SHADE linear population-size reduction
  (`delayedLinearSize`). The population is held at the base size of 24 until 50%
  of the record budget (`contractionDelayFraction`), then N = round((24 − 4) ·
  (1 − progress)) + 4, where progress runs from 0 at the delay to 1 at budget
  exhaustion. It falls linearly to N_min = 4 (`lpsrMinPopulationSize`, L-SHADE's
  N_min per Tanabe & Fukunaga 2014) and never grows. Every LPSR run therefore
  ends at size 4. The 50% delay is this study's choice, fixed before the paper's
  full text was read; the paper's δ is 0.76 at 1,200 evaluations and larger at
  smaller budgets (see [Paper (pinned)](#paper-pinned)).
- **Local refinement** is a stand-in for production backprop: 4 Gaussian weight
  perturbations of the best creature each generation (σ = 0.1), charged in every
  arm. `@reenter` arms let the improved descendant join the population, as
  trained creatures do in production. `@isolated` arms keep it aside, so it can
  ship but never breeds.
- **Ordinary offspring** are topped up with retries. Slots that still cannot be
  filled are reported per arm in [Coverage](#coverage).

```mermaid
flowchart TD
    A["Evaluate population<br/>(charged)"] --> B["Rank and speciate"]
    B --> C{"Past 50% of<br/>record budget?"}
    C -- "yes (contraction arms)" --> D{"Contraction policy"}
    C -- "no" --> E
    D -- "adaptive" --> D1["Shrink only, floor 0.5x"]
    D -- "linear LPSR" --> D2["Shrink linearly to 4<br/>at budget end"]
    D1 --> E["Refine best creature<br/>(4 perturbations, charged)"]
    D2 --> E
    E --> F{"Re-enter?"}
    F -- "@reenter" --> G["Descendant joins population"]
    F -- "@isolated" --> H["Descendant kept aside<br/>(can ship, never breeds)"]
    G --> I["Elites + DE children<br/>+ ordinary children"]
    H --> I
    I --> A
    I -. "end of budget only" .-> J["Read holdout once,<br/>on the shipped creature"]
```

## Predeclared

- **Seeds.** Validation seeds are 24156–24185 (30), a fresh range. The CLI
  refuses any validation range that overlaps 4156–4185, 14156–14185 or
  34156–34185, because all three were seen: 4156–4185 shaped the harness,
  14156–14185 produced PR #4165's reported 8-arm validation and a 12-arm re-run,
  and 34156–34185 was the first equal-wall-clock phase (see
  [Preparation and search cost](#preparation-and-search-cost)). Calibration
  seeds are 94156–94160 (5), a disjoint range, used only to set the
  time-to-target threshold: the median final train MSE of `control@reenter`,
  which came out at **0.01406** and is unchanged. Calibration cost 1,200,000
  records and is reported separately from the arms.
- **LPSR settings.** The delay (50% of the record budget) and N_min (4) were
  fixed from the paper and from L-SHADE before the 24156 run, and nothing was
  changed after seeing it. The 8-arm results on 14156–14185 were known before
  the LPSR arms were designed; that is disclosed here and is why validation
  moved to a fresh range.
- **Budget.** 240,000 charged train records per run, population 24, elitism 2,
  400 train and 400 holdout records. The diversity probe uses 64 train records
  and is uncharged.
- **Holdout** is read once, at the end, on the shipped creature, and never
  guides anything.
- **Criteria.** _Benefit_ iff the paired held-out MSE CI95 upper bound is < 0,
  the win fraction is ≥ 0.6, and the behavioural diversity ratio is ≥ 0.8.
  _Harm_ iff the CI95 lower bound is > 0. Otherwise _no-benefit_. The bootstrap
  uses 10,000 resamples with seed 4156.

## Versions

| Item              | Value                                          |
| ----------------- | ---------------------------------------------- |
| NEAT-AI           | 7.1.23                                         |
| NEAT-AI-core      | rev `1d44889e405e4e0cfb553321b44cc39e7d771f5f` |
| Deno              | 2.9.8                                          |
| Corpus            | `synthetic-tanh-quadratic-v1`, seed 4156       |
| Run `codeVersion` | `d85139e6` + review fix (see below)            |

The run was made from commit `d85139e6` plus the working-tree change that
answers review of PR #4177 (the manifest's `codeVersion` is
`d85139e6919353cd3ccdfd107e2296cd8a5397f6+uncommitted-review-fix`). That change
was uncommitted when the study ran, because the review-fix worker cannot commit;
it is committed straight after, and `git diff d85139e6 HEAD -- scripts test` on
the pushed head is the code the run used. The change touches only the
equal-wall-clock path and the result collection. Evidence that the record-budget
phase is unchanged: its 360 results equal those of the run at `b224f0df` field
for field, apart from `wallMs`, and its 11 contrasts equal that run's apart from
`wallClockMedianRatio` and the new `attempted` field. The equal-wall-clock phase
uses a real clock, so it is not bit-reproducible.

**Clean-commit checks (2026-11-20).** The command in [Reproduce](#reproduce) was
run twice more at clean commit `6639854d` (NEAT-AI 7.1.32), each time writing to
a separate file rather than the committed manifest. The first run hit a 1,500 s
timeout on a loaded host (25 minutes of real time for 6 minutes of user central
processing unit (CPU) time) during the equal-wall-clock phase and wrote no JSON.
Its record-budget lines, all it printed, matched the manifest. The second run,
between about 08:10 and 08:17 Coordinated Universal Time (UTC) on a lightly
loaded host, finished and wrote
[`differential-weight-4156-clean-6639854d.json`](./differential-weight-4156-clean-6639854d.json).
Compared with the committed manifest, field by field:

- **Record-budget phase: identical.** All 360 results match on every field apart
  from `wallMs`, and so do the 12 coverage rows and the empty failures and
  censored lists. The 11 contrasts match on every field the reported run wrote
  apart from `wallClockMedianRatio`. The clean code also writes `diversitySeeds`
  and `speciesSeeds`, which are 30 in every contrast. In `manifest`, only
  `codeVersion` and `neatAiVersion` differ, so the settings, criteria, seeds and
  preparation list are the same. The record-budget results therefore do not
  depend on the uncommitted review fix.
- **Equal-wall-clock phase: same design, different outcome.** It ran with the
  same 600 ms cap, record budget, seeds 44156–44185 and arm order. On this less
  loaded host every arm turned the 600 ms into more records (medians 268,000 to
  293,200, against 222,000 to 252,600). One run was censored: `de+lpsr@reenter`
  at seed 44166 scored no creature in 1,311 ms. Seed 44183 of `de@isolated` and
  of `contraction@isolated` stopped after one generation (842 ms and 723 ms)
  with no diversity measurement. The clean code's rule that a contrast missing a
  required measurement is `insufficient-data` therefore applies to those two
  contrasts. The other nine are `no-benefit`. **No contrast is harm and none is
  a benefit.** The reported run's harm contrast did not replicate:
  `contraction@reenter` is +0.00006616, CI95 [−0.0002722, +0.0004307], with 12
  wins of 30. `lpsr@reenter` is −0.0004365, CI95 [−0.001025, +0.0001308], with
  14 wins of 30, so its CI no longer excludes zero. Its diversity is 0.692 of
  the control's, again below the 0.8 floor.

So the equal-wall-clock phase has now been run once at `d85139e6` plus the
review fix (the committed manifest) and once at a clean commit, on the same
seeds. Its single harm result and the `lpsr@reenter` lean appear in only the
first. As expected for a phase that runs on a real clock, they depend on how
fast the host is. The committed manifest stays the reported run, and replacing
half of it would mix two runs.

The two checks came after the reported run and changed no setting, arm, seed or
criterion, so they are not in the preparation table. Their cost is counted under
[Preparation and search cost](#preparation-and-search-cost).

## Results

Held-out MSE, arm minus control; negative is better. Values are from the
`comparisons` array of the JSON, at 4 significant figures.

| Contrast                                        |  Mean diff |                      CI95 |  Wins | SD ratio [CI95]        | Time to target (arm / control; median paired diff) | Diversity | Species | Wall median | Verdict    |
| ----------------------------------------------- | ---------: | ------------------------: | ----: | ---------------------- | -------------------------------------------------- | --------: | ------: | ----------: | ---------- |
| `de@reenter` vs `control@reenter`               |  +0.001649 |    [−0.004733, +0.007948] | 17/30 | 0.878 [0.4918, 4.010]  | 18 / 18; +9,200 records (15 pairs)                 |      1.07 |   0.866 |       1.042 | no-benefit |
| `contraction@reenter` vs `control@reenter`      | −0.0002824 | [−0.0007422, +0.00002502] |  9/30 | 1.008 [0.9957, 1.074]  | 18 / 18; 0 records (18 pairs)                      |     0.972 |   0.973 |       1.053 | no-benefit |
| `de+contraction@reenter` vs `control@reenter`   |  +0.002744 |    [−0.003932, +0.009217] | 16/30 | 0.9034 [0.5141, 4.240] | 17 / 18; +7,000 records (14 pairs)                 |      1.03 |   0.831 |       1.091 | no-benefit |
| `lpsr@reenter` vs `control@reenter`             |  +0.001361 |    [−0.001069, +0.005618] | 16/30 | 1.150 [0.9956, 3.489]  | 19 / 18; 0 records (18 pairs)                      |     0.723 |   0.686 |       1.114 | no-benefit |
| `de+lpsr@reenter` vs `control@reenter`          |  +0.002630 |    [−0.004513, +0.009868] | 16/30 | 0.9899 [0.4911, 4.921] | 18 / 18; +7,000 records (16 pairs)                 |     0.846 |   0.630 |      0.9695 | no-benefit |
| `de@isolated` vs `control@isolated`             |  +0.001957 |    [−0.001639, +0.005254] |  7/30 | 1.106 [0.8699, 1.282]  | 12 / 13; +24,400 records (11 pairs)                |      1.07 |   0.857 |      0.9437 | no-benefit |
| `contraction@isolated` vs `control@isolated`    | +0.0001788 |    [−0.001087, +0.001201] |  3/30 | 0.9682 [0.8291, 1.110] | 12 / 13; 0 records (12 pairs)                      |     0.957 |   0.969 |       1.013 | no-benefit |
| `de+contraction@isolated` vs `control@isolated` |  +0.001967 |    [−0.001602, +0.005188] |  6/30 | 1.100 [0.8623, 1.274]  | 11 / 13; +14,600 records (10 pairs)                |      1.07 |   0.835 |       1.083 | no-benefit |
| `lpsr@isolated` vs `control@isolated`           |  +0.002685 |   [−0.0002460, +0.006183] | 11/30 | 1.167 [1.012, 1.445]   | 13 / 13; 0 records (11 pairs)                      |     0.650 |   0.652 |       1.068 | no-benefit |
| `de+lpsr@isolated` vs `control@isolated`        |  +0.002231 |    [−0.001424, +0.006005] | 11/30 | 1.066 [0.7866, 1.387]  | 14 / 13; +15,000 records (12 pairs)                |     0.875 |   0.628 |       1.016 | no-benefit |
| `control@isolated` vs `control@reenter`         |  +0.002116 |    [−0.004805, +0.008168] | 16/30 | 0.7495 [0.4521, 3.746] | 13 / 18; +14,000 records (11 pairs)                |      1.01 |    1.09 |       1.097 | no-benefit |

"Wins" counts the seeds on which the arm beat its control. Time to target counts
the seeds (of 30) that reached the 0.01406 train-MSE threshold; the median
difference is over seeds where both reached it, and a negative value means the
arm took fewer records.

**How time to target is read.** The threshold is met the moment _any_ scored
creature reaches it: a member of the population, or a refined descendant whether
it re-enters or is kept aside. It is read when the creature is scored, at the
records charged by then. Every creature that can ship is therefore covered, and
a run whose shipped creature has `finalTrainMse` at or below the threshold
always reports a time. In the JSON, the number of seeds with a time equals the
number of seeds with `finalTrainMse` at or below 0.01406 in every arm (18, 18,
18, 17, 19, 18, 13, 12, 12, 11, 13 and 14 across the arms in coverage order). An
earlier reading, which looked only at the breeding population's best, missed
creatures that shipped from an isolated refinement; that run is counted under
[preparation cost](#preparation-and-search-cost) and not reported.

## Equal wall-clock

The issue asks to hold evaluation **and** wall-clock budgets equal. The
record-budget phase above holds records equal and only measures wall-clock. A
second phase therefore holds wall-clock equal:

- Every arm gets the same **600 ms** per run (`WALL_CLOCK_BUDGET_MS`). The value
  was fixed before this phase ran, at the order of one record-budget run here.
- The cap is checked before every generation, every creature scored and every
  refinement **candidate**, and no breeding starts once it is spent. At most one
  evaluation that began before the deadline finishes after it. An earlier
  version of this phase checked only before the whole refinement batch, so up to
  three further candidates (four by default) could be scored after the deadline.
  Review found that, and the phase was re-run on fresh seeds.
- The record budget is raised to 2,400,000 (ten times the primary) so the clock,
  not the records, stops each run.
- The contraction schedules read budget progress from the elapsed share of the
  600 ms, so the 50% delay and the LPSR line run on time.
- Fresh seeds 44156–44185, disjoint from every other range. 34156–34185 was the
  first version's range and is now refused. Runs are seed-major, and at each
  seed the arm order is rotated, so drift in machine load falls on every arm
  alike.
- A run that ends with no scored creature (for example, a clock spent during
  set-up) is **censored**: it is listed under `censored` with its reason and
  costs, is left out of every paired statistic, and is counted in coverage. A
  contrast with no paired seed has the verdict `insufficient-data`, not
  `no-benefit`. No run was censored here.

**Budgets held.** All 360 runs (12 arms × 30 seeds) were stopped by the clock,
with no failures and none censored. The median wall-clock per arm was 601–603
ms. The arms converted that equal time into different numbers of records:
medians run from 222,000 (`control@reenter`) to 252,600 (`de@reenter`). Two runs
overshot by more than 50 ms: `de+contraction@reenter` at seed 44168 took 1,620
ms and `lpsr@isolated` at seed 44174 took 771 ms, charging only 118,400 records.
Both look like machine stalls. They are kept in the results.

| Contrast (arm vs control)                       |  Mean diff |                      CI95 |  Wins | Diversity | Verdict    |
| ----------------------------------------------- | ---------: | ------------------------: | ----: | --------: | ---------- |
| `de@reenter` vs `control@reenter`               |  +0.001537 |    [−0.001390, +0.005233] | 17/30 |      1.04 | no-benefit |
| `contraction@reenter` vs `control@reenter`      | +0.0003255 | [+0.00004435, +0.0006819] |  7/30 |     0.959 | **harm**   |
| `de+contraction@reenter` vs `control@reenter`   |  +0.001476 |    [−0.001396, +0.005050] | 16/30 |      1.02 | no-benefit |
| `lpsr@reenter` vs `control@reenter`             |  −0.002561 |  [−0.006084, −0.00008183] | 18/30 |     0.729 | no-benefit |
| `de+lpsr@reenter` vs `control@reenter`          |  +0.001958 |    [−0.001037, +0.005569] | 16/30 |     0.870 | no-benefit |
| `de@isolated` vs `control@isolated`             |  +0.002643 |    [−0.002483, +0.007725] | 13/30 |     0.976 | no-benefit |
| `contraction@isolated` vs `control@isolated`    |  +0.001633 |  [−0.00008441, +0.004103] |  9/30 |     0.990 | no-benefit |
| `de+contraction@isolated` vs `control@isolated` |  +0.003510 |    [−0.001975, +0.008828] | 14/30 |     0.969 | no-benefit |
| `lpsr@isolated` vs `control@isolated`           |  +0.001044 |    [−0.002485, +0.004406] | 15/30 |     0.757 | no-benefit |
| `de+lpsr@isolated` vs `control@isolated`        |  +0.004678 |     [−0.001138, +0.01050] | 13/30 |     0.753 | no-benefit |
| `control@isolated` vs `control@reenter`         |  +0.001987 |    [−0.003150, +0.007368] |  8/30 |      1.02 | no-benefit |

This phase is **not** a repeat of the record-budget result, and it is not simply
negative:

- **`contraction@reenter` is harm** by the predeclared criterion, since its CI95
  lower bound is above zero (+0.00004435). The difference is +0.0003255 on a
  control that scores around 0.01–0.04, so it is very small, and it is one of 11
  contrasts, so a single such result is about what chance gives. Under
  isolation, the same arm is +0.001633 with a CI that spans zero.
- **`lpsr@reenter` leans better.** Its CI95 upper bound is below zero
  (−0.00008183) and it wins 18 of 30, which meets the win fraction of 0.6. It is
  **not** a benefit, because its behavioural diversity is 0.729 of the
  control's, below the 0.8 floor. That floor was predeclared and is why the
  verdict is `no-benefit`. At equal records the same arm was +0.001361 with a CI
  that spanned zero, and `lpsr@isolated` here is +0.001044, so the direction
  does not hold across the pair.
- No DE arm is better, and the DE lean under isolation seen on the first
  wall-clock seeds (21, 18 and 23 wins) did **not** replicate: 13, 14 and 13
  wins. Isolation versus re-entry is again not distinguishable (8 wins of 30).

None of this is established at this sample size, and 600 ms on a shared
container is far from the paper's 15 minutes. A re-run at clean commit
`6639854d` on the same seeds, on a less loaded host, replicated neither the harm
result nor the `lpsr@reenter` lean (see [Versions](#versions)). Per-run results,
coverage and contrasts are under `wallClockPhase` in the artefact. The earlier
run's table on 34156–34185 (the version that scored refinement candidates after
the deadline) is superseded, and its cost is counted in
[Preparation and search cost](#preparation-and-search-cost).

## Coverage

Every arm completed 30/30 seeds with no failures and no censored runs.

| Arm                       | Completed | Generations | Evals per generation | Unfilled slots |
| ------------------------- | --------: | ----------: | -------------------: | -------------: |
| `control@reenter`         |     30/30 |         726 |                 24.8 |            169 |
| `de@reenter`              |     30/30 |         721 |                 25.0 |             22 |
| `contraction@reenter`     |     30/30 |         755 |                 23.8 |            312 |
| `de+contraction@reenter`  |     30/30 |         766 |                 23.5 |            159 |
| `lpsr@reenter`            |     30/30 |       1,161 |                 15.5 |          1,606 |
| `de+lpsr@reenter`         |     30/30 |       1,075 |                 16.7 |            674 |
| `control@isolated`        |     30/30 |         700 |                 25.7 |            135 |
| `de@isolated`             |     30/30 |         695 |                 25.9 |             14 |
| `contraction@isolated`    |     30/30 |         751 |                 24.0 |            544 |
| `de+contraction@isolated` |     30/30 |         717 |                 25.1 |             21 |
| `lpsr@isolated`           |     30/30 |       1,207 |                 14.9 |          2,261 |
| `de+lpsr@isolated`        |     30/30 |       1,045 |                 17.2 |            591 |

Unfilled slots are concentrated in seeds whose population has converged or has
shrunk, where `Offspring.breed` returns clones and declines them; the largest
single-seed count is 367 (`contraction@isolated`, seed 24161). The LPSR arms run
more generations, with fewer evaluations per generation, because the population
shrinks to 4: every LPSR run ends at size 4, and the first contraction came
between 123,200 and 133,200 records charged. Adaptive-contraction runs end
between 12 and 24. Generations and evaluations per generation differ between
arms for these reasons, so the equal-records budget does not mean equal
generations.

DE slots: across `de@reenter`, 2,764 slots were requested, 2,459 became DE
children and 305 fell back to ordinary breeding because no species held four
scored members.

## Finding

- **DE is not better on held-out MSE in any arm.** The differences are +0.001649
  (`de@reenter`) and +0.001957 (`de@isolated`), every CI spans 0, and it wins on
  17/30 seeds under re-entry and 7/30 isolated. The earlier range's "about twice
  the spread under isolation" did **not** replicate: `de@isolated` has an SD
  ratio of 1.106 [0.8699, 1.282]. When both arms reach the target, DE takes more
  records, not fewer (+9,200 under re-entry and +24,400 isolated, median
  paired).
- **Adaptive delayed contraction is about neutral.** Under re-entry the
  difference is −0.0002824 with CI [−0.0007422, +0.00002502], so the upper end
  is just above zero, and it wins on 9/30 seeds; isolated it is +0.0001788,
  3/30. Neither meets the benefit criterion.
- **The paper's delayed LPSR is not better.** The differences are +0.001361
  (`lpsr@reenter`) and +0.002685 (`lpsr@isolated`), both CIs span 0. It cuts
  behavioural diversity to 0.723 and 0.650 of control, below the 0.8 floor, and
  the species count to about 0.65–0.69. `lpsr@isolated` also has more spread
  across seeds: SD ratio 1.167, CI [1.012, 1.445], which excludes 1. This does
  not reproduce the paper's improvement of three adaptive DE variants in 40 of
  51 comparisons. The caveats are real: a different problem class, a delay that
  starts earlier than the paper's (0.5 against δ = 0.76), and a harness that is
  not an L-SHADE.
- **Re-entry versus isolation is not distinguishable on held-out MSE.** The
  difference is +0.002116 for isolated, CI [−0.004805, +0.008168]. Isolation
  does reach the time-to-target threshold on fewer seeds (13 against 18), the
  same direction as the paper's ablation, but that is not established at this
  sample size.
- No contrast meets the benefit criterion, and no contrast meets the harm
  criterion, since every CI spans 0.
- **What code stays.** The negative result adds nothing to ordinary evolution,
  so no product code ships: nothing under `src/` or `mod.ts` imports the
  harness, and no default changes. The harness
  (`scripts/differential_weight_study.ts`,
  `scripts/lib/differentialWeightStudy.ts`,
  `scripts/lib/differentialWeightContrasts.ts`), its `deno.json` task and its
  tests (`test/scripts/DifferentialWeightStudy.ts`) were kept at first as the
  command in "Reproduce" below, then removed with adaptive population sizing;
  the note at the top says where to find them.

## Preparation and search cost

The validation arms are not the only records the study spent. The manifest
(`preparation` in the JSON) records the rest; each listed run is exact (see the
limit below). Every run made through the CLI paid its calibration phase as well,
so that is counted with it.

The runs before the second full run were not written down when they were made.
On 2026-11-20 they were recovered from the 2026-11-13 session transcript, which
holds every study command that session ran and the output it printed. It lives
in the worker's private agent state and is not committed. Each was then replayed
at its own code version. The harness is deterministic per seed, and every replay
matched every value the transcript printed apart from wall-clock times: 28 of 28
printed per-run lines for the first full run, and every printed line of the
pilot, the smoke runs and the probe. The pilot ran before the
contraction-threshold change was committed, so it was replayed at `34045199`
with those two lines removed. The thresholds were then the production defaults,
0.8 and 0.3. Correctness tests are not counted: they run at small fixed settings
in every quality gate.

| Run                                                                                                                                                                                         | Seeds                              | Records charged                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Calibration (reported)                                                                                                                                                                      | 94156–94160                        | 1,200,000                                                                                                             |
| Smoke run before the pilot (`--seeds=2 --calibration-seeds=1 --budget=40000`), pre-threshold code                                                                                           | 4156–4157; calibration 94156       | replayed: 640,000 + 40,000 calibration = 680,000                                                                      |
| Pilot that set `contractionHighDiversityThreshold` to 0 (`--seeds=3 --calibration-seeds=1`), run twice with the same arguments, pre-threshold code                                          | 4156–4158; calibration 94156       | replayed: 2 × (5,756,800 + 240,000) = 11,993,600                                                                      |
| Smoke run after the threshold change, at `34045199`                                                                                                                                         | 4156–4158; calibration 94156       | replayed: 5,754,000 + 240,000 = 5,994,000                                                                             |
| First full run at `34045199`, discarded: ordinary breeding left slots empty, so the top-up retry was added                                                                                  | 4156–4185; calibration 94156–94160 | replayed: 57,540,400 + 1,198,800 calibration = 58,739,200                                                             |
| Probe of the top-up retry at `52a59186`: 2 arms on seed 5 at reduced settings                                                                                                               | 5                                  | replayed: 14,340 + 14,400 = 28,740                                                                                    |
| Smoke run of the top-up retry at `52a59186`                                                                                                                                                 | 4156–4158; calibration 94156       | replayed: 5,760,000 + 240,000 = 6,000,000                                                                             |
| Second full run on 4156–4185, discarded: time to target ignored shippable creatures that were not the population's best (review)                                                            | 4156–4185                          | **recorded** (artefact at commit `eccc6792`): 57,594,400 validation + 1,200,000 calibration = 58,794,400              |
| PR #4165's reported validation on 14156–14185 (8 arms), superseded                                                                                                                          | 14156–14185                        | 57,596,400 validation + 1,200,000 calibration (the sum of `recordsCharged` over 240 runs)                             |
| 12-arm re-run at `ccf3d612` on 14156–14185, superseded                                                                                                                                      | 14156–14185                        | 86,337,200 + 1,200,000 = 87,537,200                                                                                   |
| 12-arm run at `23bd8e8f` on 24156–24185, superseded by the run that added the wall-clock phase                                                                                              | 24156–24185                        | recorded (artefact at commit `32f346c5`): 86,345,600 + 1,200,000 = 87,545,600                                         |
| 12-arm run at `b224f0df` with the first wall-clock phase, superseded after review found a refinement batch ran past the deadline and a run with no scored creature was counted as completed | 24156–24185 and 34156–34185        | recorded (artefact at commit `1439479d`): 86,345,600 + 1,200,000 + 81,493,600 (wall-clock phase) = 169,039,200        |
| Reported run at `d85139e6` + review fix: validation 24156–24185 (12 arms) and equal wall-clock 44156–44185                                                                                  | 24156–24185 and 44156–44185        | validation 86,345,600 (budget 30 × 12 × 240,000 = 86,400,000) + 1,200,000 calibration + 84,250,800 (wall-clock phase) |

So every run in the table is counted exactly, within the limit below.

The two clean-commit checks under [Versions](#versions) came after the reported
run and are counted here rather than in the table. The finished check charged
86,345,600 validation records on 24156–24185, 1,200,000 calibration records on
94156–94160 and 100,096,800 in the wall-clock phase on 44156–44185: 187,642,400
in all. The validation and wall-clock figures are the sums of `recordsCharged`
in its JSON, and calibration is 5 × 240,000. The timed-out check charged the
same 86,345,600 + 1,200,000 = 87,545,600 before the wall-clock phase, plus an
unrecorded part of that phase, because it wrote no JSON. The runs before the
reported run charged 680,000 + 11,993,600 + 5,994,000 + 58,739,200 + 28,740 +
6,000,000 = 83,435,540 records in the recovered rows, and 58,794,400 +
58,796,400 + 87,537,200 + 87,545,600 + 169,039,200 = 461,712,800 in the rows
recorded at the time: 545,148,340 in all.

One limit remains. This host holds no transcript of study commands from the
later sessions, from 2026-11-16 on. Their full runs are counted from the
artefacts committed at the time, but a smaller smoke run in those sessions would
not show up in this audit. On 2026-11-20 every agent transcript on this host
that names the study (29 files) was searched for study commands. They appear
only in the 2026-11-13 session and in the 2026-11-20 replays, so no transcript
here holds the commands of the later runs.

The pilot, the smoke runs and the first full run all used validation seeds
inside 4156–4185, the CLI default; the probe used seed 5, outside every
validation range. They shaped three decisions: the contraction thresholds, the
top-up retry and the time-to-target reading. So the original validation seeds
had been seen before the harness was finalised, and the reported validation was
re-run on 14156–14185. That range was then seen too: it produced PR #4165's
8-arm validation, and the 12-arm re-run at `ccf3d612` reproduced that PR's 8
original arms exactly. Validation therefore moved to the fresh range
24156–24185, and the CLI now refuses both seen ranges. Nothing was changed after
seeing the 24156–24185 results.

The calibration threshold (0.01406) was set on 94156–94160 and is unchanged by
the time-to-target fix: that fix changes what is measured, not any trajectory.

## Paper (pinned)

The paper is arXiv 2610.26202, "Hybrid metaheuristics for architectural design
optimization under small evaluation and wall-clock budgets", Luciano Ambrosini,
v1 submitted 2026-10-19, 39 pages.

**What was read.** The full PDF text (<https://arxiv.org/pdf/2610.26202v1>), on
2026-11-22. Six earlier attempts, from 2026-11-16 to 2026-11-20, were refused by
the container proxy, so PR #4165 and its follow-ups worked from search-engine
excerpts and two secondary sources on github.com (an abstract copy and a third
party's reading note). Everything those excerpts reported is confirmed by the
full text, including δ = 0.76 at 1,200 evaluations. The committed manifest now
records `paper.methodRead: "full"`. Its `pinned` and `notPinned` lists were
refreshed from the full text, and nothing else in the artefact changed: no run
was repeated, so every result above is unchanged.

**Pinned.**

- **MERLIN** is CMA-ES whose sampling is enriched with DE trial vectors added as
  extra offspring. λ = N = 20 (4 + ⌊3 ln D⌋ < N at these dimensions), CMA-ES
  defaults otherwise, initial mean at the box centre, σ₀ = 0.1 in normalised
  coordinates (0.3 for the plain CMA-ES baseline). Each generation it adds K =
  ρλ DE trial vectors with **ρ = 0.2** (K = 4), built by standard DE mutation
  and crossover with **self-adapted** control parameters (Brest et al. 2006)
  from an archive of good solutions. From a fixed generation a Solis–Wets step
  around the incumbent costs one or two evaluations per generation; an accepted
  point replaces the incumbent but not the archive or the CMA-ES update.
- **RAPTOR** is a global-best particle swarm, N = 20. Inertia and acceleration
  adapt per particle from a SHADE-style success history; particles whose
  personal best stagnates are relocated by Lévy steps (Mantegna 1994); after
  each move the worst particles are replaced by DE trial vectors from an
  archive; a Solis–Wets step around the global best is written back into the
  swarm. Velocity clamp 0.5 of the variable range (0.2 and 1.0 also tested).
- **L-SHADE-SW** is L-SHADE (Tanabe & Fukunaga 2014) with N_init = 20 and all
  other components unchanged, plus one Solis–Wets step around the elite per
  generation from a fixed generation, whose accepted point replaces the worst
  member. It uses the section 3.3 delay.
- **Section 3.3, the delayed reduction.** The onset of L-SHADE's linear
  population-size reduction is delayed by a fraction δ of the evaluation budget.
  δ is zero above a reference budget and grows as the budget shrinks. It is
  capped so that some reduction still happens at the end of a short run, and the
  reduction is then compressed linearly into the rest of the budget. At FE_max =
  1,200 with N_init = 20, **δ = 0.76** (the text also says the population keeps
  its 20 members for "three quarters of the run"). It adds no evaluations or
  adaptive parameters, reduces to standard LPSR for large budgets, and is
  applied identically to L-SHADE, L-SHADE-SW and L-SHADE-RSP. It **needs FE_max
  before the run starts, so the paper says it cannot be used in
  wall-clock-stopped runs.**
- **40 of 51** (section 6.3) is 3 L-SHADE variants × 17 problems (7
  shifted-rotated functions at D = 10, 7 at D = 30, 3 building objectives),
  delay on versus off, two-sided Mann–Whitney at α = 0.05: 40 wins, 11 ties, 0
  losses. Section 4.7 says the ablations carry no multiple-comparison
  correction, and the 51 comparisons are not independent.
- **Budget.** A hard cap of 1,200 evaluations, injected and Solis–Wets
  evaluations included; a generation that would exceed it stops mid-generation.
  The nominal horizon is ⌊1,200 / N⌋ = 60 generations at N = 20, over 30 seeds
  (5000 + 137r). The finite-element shell runs at equal wall-clock instead (15
  minutes per run).
- **Ablations** attribute the gain to the DE injection and find that local
  search pays off only when its result re-enters the population.

**Not stated in the paper.** The delay formula, the reference budget and the
delay cap (section 3.3 gives the schedule in words only); N_min for the delayed
reduction; L-SHADE's H, archive rate, p-best fraction and initial memories;
MERLIN's DE strategy and F/CR beyond self-adaptation, its archive size and the
generation Solis–Wets starts at; and RAPTOR's initial coefficients, memory size,
stagnation threshold, Lévy exponent, replacement count and DE settings. The
author offers further implementation details on request; none were obtained.

**How the harness maps, now that the paper is read.**

| Element       | Paper                                                 | This study                                                    | Fidelity |
| ------------- | ----------------------------------------------------- | ------------------------------------------------------------- | -------- |
| Optimiser     | CMA-ES (MERLIN), PSO (RAPTOR), L-SHADE                | NEAT-AI GA-style breeding with speciation                     | departs  |
| DE share      | ρ = 0.2 of λ per generation                           | 20% of offspring slots                                        | same     |
| DE parameters | self-adapted (Brest et al. 2006)                      | DE/rand/1/bin, fixed F = 0.5, CR = 0.9                        | departs  |
| Delay δ       | 0.76 at 1,200 evaluations, larger for smaller budgets | 0.5 of the record budget (about 600 evaluations)              | departs  |
| N_min         | not stated                                            | 4 (L-SHADE's)                                                 | analogue |
| Local search  | Solis–Wets around the incumbent or elite              | 4 Gaussian perturbations of the best creature (σ = 0.1)       | analogue |
| Re-entry      | accepted point replaces the worst member (L-SHADE-SW) | `@reenter` puts the descendant in place of one ordinary child | analogue |
| Budget        | 1,200 evaluations, all counted                        | 240,000 records ≈ 600 evaluations, all counted                | analogue |

Two of those gaps bear on the LPSR result. The study's 50% delay starts reducing
well before the paper's: at about half the paper's budget the paper's δ would be
at least 0.76, since δ grows as the budget shrinks. So the LPSR arms test an
**earlier and longer** reduction than the paper's, which is consistent with the
diversity loss seen here. And the DE arms use fixed F and CR where the paper
self-adapts them.

**What this means for NEAT-AI.** The paper's own conclusion is that solvers
should be chosen by problem structure and stopping time. Two facts from the full
text limit transfer to production:

1. **Production runs are wall-clock-stopped.** GRQ stops evolution on
   `--timeout` minutes, not an evaluation count, and the paper says its delayed
   schedule cannot be used without FE_max before the run. A production version
   would need a wall-clock analogue that the paper does not provide or test.
2. **The DE gain is measured inside CMA-ES and PSO,** where the injected vectors
   add diversity to a sampling distribution. NEAT-AI's breeding already mixes
   homologous genes through crossover, which is the role DE plays there; that is
   consistent with DE adding nothing here.

A faithful retest would use δ = 0.76 (or larger) and self-adapted F/CR. It is
not pursued: the study found no benefit at the earlier delay, and the schedule
cannot run in production's wall-clock-stopped runs as the paper defines it. This
closes the issue's paper-method criterion; the finding stays negative.

## Limits

- The objective is synthetic and the creatures are small. The result says
  nothing about GRQ-scale corpora.
- Local refinement is a perturbation stand-in, not backprop.
- The contraction arms use deviated diversity thresholds (above), so they test
  the policy's shape, not production's tuning.
- The paper (<https://arxiv.org/abs/2610.26202>) was read in full only after the
  runs (see [Paper (pinned)](#paper-pinned)). The LPSR delay (50%) is earlier
  than the paper's δ = 0.76, and DE uses fixed F and CR where the paper
  self-adapts them. The paper states no delay formula, cap or N_min.
- The harness is not CMA-ES, PSO or L-SHADE, so DE injection is tested in
  NEAT-AI's GA-style breeding, not in the paper's optimisers.
- Seeds and records of the pilot and the first full run were recovered from a
  session transcript and replayed, not written down at the time. Smoke runs in
  the later sessions cannot be audited the same way (see
  [Preparation and search cost](#preparation-and-search-cost)).
- Wall-clock is held equal only in the second phase, at 600 ms per run on a
  shared container. That phase is not bit-reproducible, and 600 ms is far from
  the paper's 15 minutes. The clock is read between evaluations, so one
  evaluation in flight at the deadline finishes after it, and the uncharged
  speciation and holdout work also run past it. Two of 360 runs were machine
  stalls of more than 50 ms over the cap.

## Reproduce

```bash
deno task differential-weight-study --code-version=$(git rev-parse HEAD) --json=docs/evidence/differential-weight-4156.json
```
