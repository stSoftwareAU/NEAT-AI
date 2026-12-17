# PR summary — Issue #4306

## Summary

A single out-of-range weight or bias in a large creature is almost free under
the mean magnitude penalty, and nothing repaired it. `ModWeight` picked it with
probability 1/n, and when it did, it snapped the value to ±`maxAbsoluteWeight`
in one jump. This PR adds a graduated outlier repair to `ModWeight` and
`ModBias`. While a candidate is beyond `maxAbsoluteWeight`/`maxAbsoluteBias`,
half of the calls drop one such value by a decade towards the limit. The
`Score.ts` overflow warning now says what it does and is logged once per run.

The fleet-side criteria (inspect the 9e15 creature, quote a clean ARGENTINA run)
are still open. Part of #4306

## Spec

### Intent and Rationale

- The issue offered two ways out. This PR takes the first, a repair candidate.
  It adds no score term, so no score changes, the fleet is not re-ranked, and
  NEAT-AI-core and the scorer need no change.
- The repair moves one decade per step, not a snap to the limit. A neuron fed by
  a ~1e15 weight is saturated, so a one-decade drop is expected to leave its
  output unchanged. Selection then keeps the step, because the magnitude penalty
  strictly falls. A snap to ±100 is far more likely to change the output and be
  rejected. This is an inference and was not measured on the real creature.

### Essential Design Decisions

- `OUTLIER_REPAIR_SHARE = 0.5` (`src/mutate/MagnitudeOutlierRepair.ts`). The
  other half of the calls still mutate normally, so an outlier that selection
  keeps rejecting cannot starve ordinary mutation.
- The repair runs only when the matching regularisation is enabled and its limit
  is finite. It skips frozen synapses and neurons, and constant neurons for
  bias. It respects the focus list. It draws no random number when nothing is
  out of range, so seeded runs of in-range creatures are unchanged.
- Each step is kept only if it scores well enough, through ordinary score-based
  selection. There is no separate check that the error holds. The saving per
  step is tiny, so a step that worsens error enough to show in the score loses.
- The overflow warning is gated by a module-level flag: once per run, with no
  reset hook. The cap on the cached max/total statistics still applies on every
  call. The text keeps `Weight/bias magnitude overflow` and 🗜️, because the
  fleet and `test/creature/ClampEmojiNotAlarm.ts` match on them.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@cf86dbd104d6 — since
  2026-12-17T03:06:11Z (issue opened). Classification: **actionable**. The
  worker's check was unverified, because the issue names files without
  directories. Develop is still at `cf86dbd1`, the commit the issue cites, so
  nothing has landed since the issue was opened. #4304 (the `Score.ts` rewrite)
  is still open, and this PR changes only the warning block there.
- I fetched `best/location/v1/ARGENTINA.json` from the default branch of
  stSoftwareAU/GRQ-portfolio (last commit `1f3bf5d96f`, 2026-04-25). It is
  **not** the 9e15 creature: it has 325 neurons and 7,388 synapses, and the log
  describes 3,237 and 21,128. Its only value above 10⁶ is weight
  `input-848 → legacy-neuron-113199457` (SQRT) = 7,657,255.77, which is not
  frozen. It has 656 weights and 6 biases above 100, so this repair applies to
  it too. The fleet hosts must be evolving a champion that is not on that
  branch.

## Evidence

Backend-only change (mutation operators and a log line), so there is no UI
evidence.

```mermaid
flowchart TD
    M[ModWeight / ModBias mutate] --> Q{non-frozen candidate<br/>beyond limit?}
    Q -- no --> N[ordinary regularised mutation<br/>no extra RNG draw]
    Q -- yes --> R{rng < 0.5}
    R -- no --> N
    R -- yes --> S["value = sign · max(limit, |value| / 10)"]
    S --> SEL[offspring scored; selection keeps it<br/>if score holds — penalty strictly falls]
```

## Reproduction

- **symptom** — a weight of 8986517513291761 stays in the ARGENTINA lineage
  across 7.1.70, 9.1.3 and 9.1.24.
  `🗜️ [Score] Weight/bias magnitude overflow on
  creature 1908490b-…: max=8986517513291761, total=17635559800322334. Clamping to
  ±9007199254740991.`
  appears 483 times in 2,000 log lines.
- **status** — `partial` — reason: both new tests failed on the base code. With
  the base `ModWeight.ts`, `test/mutate/MagnitudeOutlierRepair.ts` gave 3
  failures, including
  `after 20 calls the outlier must be walked down, got
  8986517513291761`. With
  the base `Score.ts`, `test/score/MagnitudeOverflowWarning.ts` failed with
  `got 3` warnings, still saying `Clamping to`. Both pass after the fix. This
  used a synthetic creature of 2,001 synapses carrying the logged value; the
  production creature itself was not available (see Undiscoverable Facts).
- **regression test** —
  `test/mutate/MagnitudeOutlierRepair.ts::MagnitudeOutlierRepair #4306: ModWeight walks a positive 9e15 weight into range`
  and
  `test/score/MagnitudeOverflowWarning.ts::Issue #4306: overflow warning is logged once per run and leaves weights unchanged`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — Inspect the ARGENTINA champion and record which values exceed
  10⁶, whether they are weights or biases, whether they are frozen, and what
  they feed — evidence: Undiscoverable Facts above — reviewer: missing — reason:
  I inspected the champion on GRQ-portfolio's default branch and recorded it
  above (the reviewer saw only the diff). The 9e15 creature (uuid
  `1908490b-2f53-553f-8445-ae0d3a8f6832`) is not on that branch. external: an
  operator on grq@GRQ-16 runs `deno run --allow-read` on the host's
  `../GRQ-portfolio/best/location/v1/ARGENTINA.json` and lists values with
  `|v| > 1e6`, giving each one's type, frozen flag and target squash.
- **met** — Give outliers a way out — evidence:
  `src/mutate/MagnitudeOutlierRepair.ts`, `src/mutate/ModWeight.ts`
  (`repairOutlier`), `src/mutate/ModBias.ts` (`repairOutlier`) — reviewer: met
- **met** — Regression test that would have caught this: a creature with
  thousands of ordinary weights and **one** at 8.99×10¹⁵ must end up with that
  value reduced (repair) … Keep the existing all-weights test — evidence:
  `test/mutate/MagnitudeOutlierRepair.ts::MagnitudeOutlierRepair #4306: ModWeight walks a positive 9e15 weight into range`
  (2,000 weights at 0.5 plus one at 8986517513291761, walked to exactly 100);
  `test/score/MagnitudeSelectionPressure.ts` is unchanged — reviewer: met
- **partial** — Make the warning say what it does, and log it once per creature
  lineage or run rather than once per scored creature. Coordinate with #4304 —
  evidence: `src/architecture/Score.ts`,
  `test/score/MagnitudeOverflowWarning.ts` — reviewer: partial — reason: the
  wording and the once-per-run gate are done. For #4304, this PR changes only
  the warning block and the formula #4304 moves is untouched, but no comment has
  been posted on #4304. Remaining: whichever of this PR and #4304 merges second
  keeps the once-per-run gate and the new text.
- **missing** — Close on a quoted ARGENTINA run from the fleet that has no
  `magnitude overflow` line — reviewer: missing — reason: external: it needs
  this change deployed to the GRQ fleet, then a quoted ARGENTINA evolve log from
  GRQ-logs with no `magnitude overflow` line.
- **unrequested** — the two existing "clamps extreme initial …" tests now pin
  the RNG — reviewer: unrequested — reason: the repair consumes a draw for
  out-of-range values, so these tests pin `random()` to 0.75. That keeps them on
  the regularised clamp path they are named for, from the original 500 start.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

The repo has no `CODING-STANDARDS.md`, so the reviewer used `AGENTS.md` and
`docs/ENGINEERING_PRINCIPLES.md`.

- **violation** — an edited test no longer fails without its clamp: the repair
  path also lands 50 on 10 about half the time — evidence:
  `test/mutate/ModWeightRegularisation.ts:292` — reason: fixed in this diff (the
  start is back to 500 and the RNG is pinned to 0.75; the test went red with the
  step-6 clamp removed: `Weight 505 should be clamped to maxAbsoluteWeight 10`)
- **violation** — the same defect in the bias clamp test — evidence:
  `test/mutate/ModBiasRegularisation.ts:370` — reason: fixed in this diff (went
  red with the clamp removed:
  `Bias 505 should be clamped to maxAbsoluteBias
  10`)
- **clean** — Checked and compliant:
  - logging goes through `getLogger()`, with no `console.*` or `@std/log`
  - `delete creature.uuid` at both repair sites (creature UUID provenance)
  - neuron UUID and semantic version untouched
  - frozen values excluded
  - no timing APIs or `Deno.env` in tests
  - tests describe behaviour, not implementation
  - no new TypeScript fallback for core
  - review-enforced rules: Australian English, the NEAT vs NEAT-AI terms, and
    "what" tests rather than "how" tests

  The reviewer also suggested a ModBias regularisation-disabled test, which is
  added.

## Test Plan

- **Added** `test/mutate/MagnitudeOutlierRepair.ts`, 9 tests:
  - `shrinkOutlier` with literal values
  - ModWeight walks a positive and a negative 8986517513291761 weight to exactly
    ±100 within 200 calls
  - a frozen outlier is never repaired, with a control that another weight
    changed
  - regularisation disabled gives no targeted repair, for ModWeight and for
    ModBias
  - the repaired creature scores higher than the outlier creature at the same
    error and growthCost 1e-7
  - ModBias walks a -9e15 bias into range
  - ModBias leaves a frozen outlier unchanged
- **Added** `test/score/MagnitudeOverflowWarning.ts`: across three scores, of
  two different overflowing creatures and the first again after a cache
  invalidation, there is exactly one warning. Its text includes `unchanged` and
  `once per run` and not `Clamping to`. The weights are still 8986517513291761
  and the scores are finite. It failed on the base `Score.ts` (3 warnings).
- **Edited** `test/mutate/ModWeightRegularisation.ts` and
  `test/mutate/ModBiasRegularisation.ts` ("clamps extreme initial …"):
  - Obsolete: the premise that any single `mutate()` call clamps a 500 value.
    Under Issue #4306, half of those calls are now a one-decade repair step
    instead.
  - Kept: a single call on the regularised path clamps 500 to the limit. The
    tests keep the 500 start and their within-limit assertion, and add only an
    RNG stub that returns 0.75 (≥ `OUTLIER_REPAIR_SHARE`, asserted as a positive
    control) and a `finally` reset. No assertion was removed.
- **Test results:**
  - Targeted run:
    `deno test … test/mutate/MagnitudeOutlierRepair.ts
    test/mutate/ModWeightRegularisation.ts test/mutate/ModBiasRegularisation.ts`
    passed, 32 of 32.
  - Full gate:
    `./quality.sh --skip-discovery
    --rust-scorer-bin=<built rust_scorer>`,
    with `NEAT_AI_BACKPROP_LIB_PATH` pointing at a locally built
    `libneat_ai_backpropagation.so`. It passed:
    `ok | 9830 passed (2 steps) | 0 failed | 45 ignored (14m0s)`.
- **Not run:**
  - Discovery checks (`--skip-discovery`). The NEAT-AI-Discovery library is not
    built on this host, and this change does not touch discovery.
  - A real evolve run over the production creature.

  The two native binaries are not on this host by default. I built them from
  fresh clones of NEAT-AI-scorer and NEAT-AI-Backpropagation, outside the
  checkout, only to run the gate.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
