# PR summary — Issue #4306

## Summary

PR #4307 (merged) gave out-of-range weights and biases a way out: `ModWeight`
and `ModBias` walk one such value down a decade per repair step. But the repair
picked **which** value uniformly. The published ARGENTINA champion has 2,513
weights above `maxAbsoluteWeight` (100), and 1,726 of them are less than one
decade above it. So a repair step reached either of its two ~9e15 weights only
0.08% of the time.

This PR adds `pickOutlier` (`src/mutate/MagnitudeOutlierRepair.ts`). It picks
with probability proportional to `log10(|value| / limit)`, the number of decade
steps the value still needs. Both operators call it. On the same champion the
odds rise to 1.3%, about 17 times higher. The number of random draws is
unchanged, so seeded runs with a single outlier behave exactly as before.

A clean ARGENTINA run from the fleet is still outstanding, because it needs this
change deployed. Part of #4306

## Spec

### Intent and Rationale

- Each one-decade step saves the same magnitude penalty, so spending repair
  steps in proportion to the steps each value still needs is the fair
  allocation. Under a uniform pick, thousands of values just above the limit
  drown out the one value that matters.
- A deterministic "largest first" pick was rejected. If selection keeps
  rejecting the step on the largest value (both ~9e15 weights feed SINE neurons,
  which are periodic), every repair call would be spent on it. The weighted pick
  still reaches the other values.

### Essential Design Decisions

- One shared owner, `pickOutlier`, serves both `ModWeight.repairOutlier` and
  `ModBias.repairOutlier`. Neither operator restates the rule.
- The draw count stays at one share draw plus one pick draw, so tests and seeded
  runs whose candidate set holds one outlier are unchanged.
- No score term is added, so no fleet score changes. NEAT-AI-core and the scorer
  need no change.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@b0a370657d84 — since
  2026-12-17T03:06:11Z (issue opened). Classification: **partially superseded**.
  Since the issue opened, only PR #4307 (`b0a37065`, this issue's own first PR)
  has landed. It delivered the inspection, the repair, the regression test and
  the warning rewrite. This PR implements the remainder: the repair reaching the
  real outlier. The worker's check was unverified, because the issue names files
  without directories.
- The figures come from `v1/ARGENTINA.json` in the downstream production
  location repo (branch `Develop`). I read it with a throwaway Python script
  outside the checkout, and the script is not committed.
  - It has 21,150 non-frozen synapses, 2,513 of them above 100.
  - By whole decades above 100, they split as 0: 1,726, 1: 591, 2: 163, 3: 17,
    4: 9, 5: 5 and 13: 2.
  - Under the uniform pick, a step reaches one of the two big weights with
    probability 2/2,513 = 0.080%. Under the decade-weighted pick it is
    27.9/2,101.9 = 1.33%.
- The inspection from PR #4307, carried forward as the evidence for the first
  criterion: 16 values exceed 10⁶. All are **weights** and none is **frozen**
  (the file has no frozen synapse or neuron), and every one comes straight from
  an input. No bias exceeds 10⁶; the largest bias is 111,724. The two ~9e15
  weights (8986517513291761 and 8649042113150232) go from `input-48` into the
  SINE neurons `neuron-497863042` and `legacy-neuron-134268119`. The other 14
  are between 1.26e6 and 3.7e7 and feed SINE, SELU, SOFTSIGN, SQRT, ELU, ArcTan
  and TANH neurons. The full table is in PR #4307's description.
- Coordination with #4304 is the note posted there on its comment thread
  (comment ID 7794551496). #4304 is still open and has no PR.

## Evidence

Backend-only change (a mutation operator's selection rule), so there is no UI
evidence.

```mermaid
flowchart TD
    M[ModWeight / ModBias mutate] --> Q{non-frozen candidate<br/>beyond limit?}
    Q -- no --> N[ordinary regularised mutation]
    Q -- yes --> R{rng < OUTLIER_REPAIR_SHARE}
    R -- no --> N
    R -- yes --> P["pickOutlier: P(i) ∝ log10(|vᵢ| / limit)"]
    P --> S["shrinkOutlier: one decade towards the limit"]
    S --> SEL[offspring scored; selection keeps the step<br/>if the score holds]
```

## Reproduction

- **symptom** — the ARGENTINA lineage keeps `max=8986517513291761` across
  7.1.70, 9.1.3 and 9.1.24. The log shows:
  `🗜️ [Score] Weight/bias magnitude overflow on creature 1908490b-2f53-553f-8445-ae0d3a8f6832: max=8986517513291761, total=17635559800322334. Clamping to ±9007199254740991.`
  After PR #4307, the remaining cause is that the repair rarely picks the 9e15
  weight among the creature's thousands of mildly out-of-range weights.
- **status** — `partial` — reason: the repair's failure to reach the lone
  outlier was reproduced on a synthetic creature, not on the fleet champion,
  whose training data is not on this host.
  - The first versions of both new integration tests failed on the base
    operators. The ModWeight test reported
    `the 9e15 weight must be walked down at least 3 decades, got 8986517513291761`,
    and the ModBias test failed the same way. Both passed after the change.
  - After review I tightened both tests (see Test Plan). I then re-ran them with
    `pickOutlier` stubbed back to a uniform pick, and both failed again. Under
    the uniform stub the weight test failed on 10 of 10 other seeds, and so did
    the bias test.
- **regression test** —
  `test/mutate/MagnitudeOutlierRepair.ts::MagnitudeOutlierRepair #4306: ModWeight reaches a lone 9e15 weight among many mild outliers`
  and
  `test/mutate/MagnitudeOutlierRepair.ts::MagnitudeOutlierRepair #4306: ModBias reaches a lone -9e15 bias among many mild outliers`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Inspect the ARGENTINA champion and record which values exceed 10⁶,
  whether they are weights or biases, whether they are frozen, and what they
  feed — evidence: the inspection in Undiscoverable Facts above, first recorded
  in PR #4307 — reviewer: met
- **met** — Give outliers a way out — evidence:
  `src/mutate/MagnitudeOutlierRepair.ts` (`shrinkOutlier` from PR #4307 and
  `pickOutlier` from this diff), `src/mutate/ModWeight.ts` and
  `src/mutate/ModBias.ts` (`repairOutlier`) — reviewer: met
- **met** — Regression test that would have caught this: a creature with
  thousands of ordinary weights and **one** at 8.99×10¹⁵ must end up with that
  value reduced (repair), or score worse by at least one synapse's cost (score
  term). Keep the existing all-weights test — evidence:
  - `test/mutate/MagnitudeOutlierRepair.ts::MagnitudeOutlierRepair #4306: ModWeight walks a positive 9e15 weight into range`
    (PR #4307)
  - `test/mutate/MagnitudeOutlierRepair.ts::MagnitudeOutlierRepair #4306: ModWeight reaches a lone 9e15 weight among many mild outliers`
    (this diff)
  - `test/score/MagnitudeSelectionPressure.ts` is unchanged

  — reviewer: met
- **met** — Make the warning say what it does, and log it once per creature
  lineage or run rather than once per scored creature. Coordinate with #4304 —
  evidence: `src/architecture/Score.ts` and
  `test/score/MagnitudeOverflowWarning.ts` (PR #4307), and the coordination note
  on #4304 — reviewer: met
- **missing** — Close on a quoted ARGENTINA run from the fleet that has no
  `magnitude overflow` line — reviewer: missing — reason: external: this needs
  PR #4307 and this PR deployed to the GRQ fleet, then an ARGENTINA evolve log
  quoted from the downstream production logs repo that has no
  `magnitude overflow` line. The warning stops once both ~9e15 weights have
  taken one repair step, because the total then drops below
  `Number.MAX_SAFE_INTEGER`. Re-checked on 2026-12-17 at about 06:15Z. The
  downstream production logs repo holds no ARGENTINA run after v9.1.30 was
  released at 04:52Z, the first release with #4307. Its head (`1de4744c90`) has
  three files, `GRQ-3-scorer.log`, `GRQ-10-sloth-degraded.log` and
  `GRQ-11-nigel-degraded.log`. None of them mentions ARGENTINA or contains
  `magnitude overflow`. The last `grq@GRQ-16` push was `c1e01cc3a5` at
  2026-12-16T22:35Z, before that release. This PR is not released yet, so no
  fleet run can carry it.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

The repo has no `CODING-STANDARDS.md`, so the reviewer used `AGENTS.md` and
`docs/ENGINEERING_PRINCIPLES.md`.

- **violation** — the seeded integration tests could pass without the weighted
  pick: the ordinary mutation path snaps an out-of-range value straight to the
  limit, which also satisfied "walked down at least 3 decades". Their "control"
  assertions likewise passed whatever the pick did — evidence:
  `test/mutate/MagnitudeOutlierRepair.ts` — reason: fixed in this diff. Each
  test now asserts the value sits strictly between the limit and three decades
  down, which a snap cannot satisfy. The mild-outlier count is 1,000 and the
  misleading controls are removed. The tests went red under a uniform pick on
  every seed tried.
- **clean** — Checked and compliant:
  - `delete creature.uuid` still runs after each repair
  - neuron UUID and semantic version untouched
  - logging policy (no `console.*`)
  - no timing APIs or `Deno.env` in tests
  - seeded RNG is reset after each test
  - mutation is not a core-owned operation, so a TypeScript `pickOutlier` is not
    a forbidden fallback
  - review-enforced rules: Australian English, NEAT vs NEAT-AI terminology, and
    "what" tests rather than "how" tests

  Also fixed in this diff from the reviewer's optional notes: the test comment's
  `log10` literal (now 13.95359), and the reflow of the `repairOutlier` doc
  comments.

## Test Plan

- **Added** to `test/mutate/MagnitudeOutlierRepair.ts`:
  - `pickOutlier favours the value with more decades left`: for `[150, OUTLIER]`
    at limit 100, a draw of 0.05 gives 1 (a uniform pick gives 0), and 0.01 and
    0 give 0, so the mild value is still reachable.
  - `pickOutlier weights equal decades equally, ignoring sign`:
    `[1000, -1000, 1000]` with draws 0.2, 0.5 and 0.8 gives 0, 1 and 2.
  - `pickOutlier returns a valid index at the top of the range`.
  - `ModWeight reaches a lone 9e15 weight among many mild outliers`: 2,000
    weights at 0.5, 1,000 at 150 and one at 8986517513291761, 200 calls on seed
    1. The weight must end strictly between 100 and 8.99e12.
  - `ModBias reaches a lone -9e15 bias among many mild outliers`: 1,000 output
    biases at 150 and one at -8986517513291761, 200 calls on seed 1. The bias
    must end strictly between -8.99e12 and -100.
- **Edited existing tests:** none. The tests from PR #4307 and
  `test/score/MagnitudeSelectionPressure.ts` are unchanged.
- **Results**, all on the final head:
  - Targeted run:
    `deno test --allow-all test/mutate/MagnitudeOutlierRepair.ts test/mutate/ModWeight*.ts test/mutate/ModBias*.ts`
    passed, 58 of 58.
  - Full gate:
    `./quality.sh --skip-discovery --rust-scorer-bin=<built rust_scorer>`, with
    `NEAT_AI_BACKPROP_LIB_PATH` pointing at `libneat_ai_backpropagation.so`
    built from NEAT-AI-Backpropagation `39ff513c` (the `NEW_ENGINE_REV` in
    `.github/workflows/native-backprop.yml`). It passed:
    `ok | 9764 passed (2 steps) | 0 failed | 45 ignored (20m58s)`.
- **Not run:**
  - Discovery checks (`--skip-discovery`). The NEAT-AI-Discovery library is not
    built on this host, and this change does not touch discovery.
  - An evolve run over the production champion. Its training data is not on this
    host, so whether selection keeps each step on the SINE-fed weights is not
    measured.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
