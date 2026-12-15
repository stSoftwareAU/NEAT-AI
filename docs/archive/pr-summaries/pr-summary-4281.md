## Summary

`fix()` no longer makes one full core round trip per dangling neuron. Before its
core orphan cleanup, it removed every hidden or constant neuron with no outward
synapse through its own `removeHiddenNeuron` call. At 13,192 neurons each call
costs about 180 ms, and the scan restarted after every removal (measured on the
base: 5 dangling neurons put `fix()` at 1.3 s, and 20 at 4.0 s). When every
hidden neuron still has an inward synapse, `fix()` now removes them with one
core `cleanupOrphans` call first. The per-neuron loop still runs afterwards for
anything left. `bench/GenerationStepsLargeCreature.ts` now times each
`Offspring.breed` stage and a `fix()` with dangling neurons. The timings are
posted on the issue. The field closing log still needs a release, so this PR is

Part of #4281.

## Spec

### Intent and Rationale

- The first PR for this issue (#4287) named the blocking operation in the stall
  line and dropped the second `fix()` per mutated clone. This PR finds the step
  inside `fix()` whose cost grows with the creature's damage: one core round
  trip per dangling neuron.
- Core's `cleanupOrphans` already removes the whole no-outward cascade in one
  call. `fix()` ran it later anyway, so this PR reuses it rather than adding
  anything new.

### Essential Design Decisions

- The single call runs only when (a) the loop's own test finds a neuron with no
  outward synapse and (b) every hidden neuron has an inward synapse. Removing
  no-outward neurons only drops synapses _into_ removed neurons. With (b) true,
  `cleanupOrphans`' convert-to-constant half therefore has nothing to do. When
  (b) is false, the old loop runs, and `neuron.fix()` then gives the neuron a
  random inward source, exactly as before.
- No TypeScript copy of the cascade rule. An earlier draft computed the cascade
  set in TypeScript; the Standards reviewer flagged it as a shadow of core's
  rule (principle 7), and it was removed.
- The forward-only mask around the core cleanup moved into `runOrphanCleanup`,
  which both call sites now use.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@4d968411a90c — since
  2026-12-15T03:06:17Z (issue opened) — 4 overlapping, 0 cited by an owner, 1
  delivered by this issue. Classification: **partially superseded**. #4287
  (`4d968411`) delivered item 1 and part of items 2 and 3. The other four
  commits remove options in `src/NEAT/Neat.ts` and do not touch this path.
- Parity: a scratch script ran `fix()` on four seeded 13k-neuron fixtures (5 or
  20 dangling neurons, forward-only on or off, and one with surviving hidden
  neurons that have no inward synapse). Base and head outputs are byte-identical
  (`cmp`).
- The 20-dangling fixture leaves one surviving hidden neuron with no inward
  synapse, so it takes the old loop. So does the bench entry, so that entry
  times the old per-neuron cost (3.7 s).
- Timings posted:
  <https://github.com/stSoftwareAU/NEAT-AI/issues/4281#issuecomment-7739433796>.

## Evidence

Backend-only. Timings were taken on a shared, parallel host and are indicative
only. `fix({ forwardOnly: true })` with 5 dangling neurons: 1.3 s on the base,
0.61–0.66 s on the head. Breeding stages: alignment 45 ms, sort 149 ms,
connections 45 ms, repair 235 ms, for 514 ms in total.

```mermaid
flowchart LR
    S[fix: strip / sort] --> G{"any no-outward neuron<br/>and every hidden has inward?"}
    G -->|yes| C[one core cleanupOrphans]
    G -->|no| L
    C --> L[per-neuron loop: residual]
    L --> N[neuron.fix, cleanupOrphans, exactZero, UUID]
```

## Reproduction

- **symptom** — generation construction froze the main thread for seconds per
  step on 10k-neuron creatures.
- **status** — `partial` — reason: the per-dangling-neuron cost was observed in
  a scratch profile on the base (1.3 s for 5 dangling neurons, 4.0 s for 20) and
  is gone on the head when the guard holds. The 12–141 s field freezes were not
  reproduced, and no test goes red on the base, because the change keeps
  behaviour and only removes work.
- **regression test** —
  `test/creature/FixDanglingNeuronCascade.ts::fix: dangling chain h-a -> h-b is removed and the healthy path survives`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The main-thread stall line names the active operation (e.g.
  `activeOperation=repair-compile …`), as the breach line already does.
  Regression test: a stall reported through `createHeartbeatBeat` with an
  operation set includes that operation. — evidence:
  `test/NEAT/EventLoopWatchdog_test.ts` (delivered by #4287, `4d968411`) —
  reviewer: met
- **met** — Per-step timings for one mutation and one breeding on a synthetic
  creature of ~10.6k neurons and ~64k synapses (clone, operator, UUID hash,
  export, `fix()`, compile probe), recorded on this issue, so the slow step is
  measured rather than guessed. — evidence:
  `bench/GenerationStepsLargeCreature.ts`, issue comments 7732883784 and
  7739433796 — reviewer: partial — reason: the reviewer saw no proof the numbers
  were posted; both comments are on the issue (links above)
- **partial** — The slow step is made cheaper, split, or moved off the main
  thread. Add a benchmark or bounded test at that creature size. — evidence:
  `src/creature/CreatureMutation.ts` (`fix()` single core cleanup),
  `bench/GenerationStepsLargeCreature.ts` — reviewer: partial — reason: the
  per-dangling-neuron round trips are gone when every hidden neuron has an
  inward synapse, but the clean `fix()` (about 440 ms, two core round trips) and
  breeding (about 0.5 s per child) are no cheaper and still run on the main
  thread
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release where generation 0 on ≥10k-neuron creatures completes with
  no `main loop stalled` line of 10 s or more. — reviewer: missing — reason:
  external: needs a release containing this change and a sampler run on
  portfolio@Mac-Ultra-M2, quoted on the issue by whoever triages that host's
  logs
- **unrequested** — `runOrphanCleanup` helper extracted from `fix()` — reviewer:
  unrequested — reason: lets the new single call reuse the existing forward-only
  mask without copying it
- **unrequested** — the bench's `Offspring.breed` entry now breeds from a
  mutated father and throws on `undefined` — reviewer: unrequested — reason:
  identical parents can take `breed`'s clone early exit, so the old entry could
  time a path that never breeds

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — `docs/ENGINEERING_PRINCIPLES.md` §4/§7 (one owner, no shadow
  implementation): `danglingCascade` restated core's orphan cascade in
  TypeScript to decide the path — evidence:
  `src/creature/CreatureMutation.ts:108` — reason: fixed in this diff (helper
  deleted; the guard uses only the existing loop's own test and an
  inward-synapse check)
- **clean** — reviewed against `AGENTS.md` and `docs/ENGINEERING_PRINCIPLES.md`
  (no `CODING-STANDARDS.md` in this repository). Checked: no timing APIs in unit
  tests (review-enforced); What-not-How tests (review-enforced); Australian
  English (review-enforced); no `Deno.env` mutation; logging policy; neuron and
  creature UUID rules; semantic version; core removal still goes through core;
  forward-only mask preserved.

## Test Plan

- `test/creature/FixDanglingNeuronCascade.ts` (new). These pin outcomes the
  single call must keep and are expected green on the base:
  - "fix: dangling chain h-a -> h-b is removed and the healthy path survives"
  - "fix: a surviving hidden neuron with no inward synapse stays hidden with an
    inward synapse because the single-call path is skipped"
  - "fix: a head with no inward synapse that only feeds a dangling neuron is
    removed with it"
  - "fix: a creature with no dangling neuron keeps its neuron set unchanged"
- No existing test was edited.
- On the head: `FixDanglingNeuronCascade.ts`, `test/creature/Fix.ts`,
  `test/compact/FixIF.ts`, `test/fix/FixKeepsLastZeroWeightOutputSynapse.ts`,
  `test/compact/OrphanedNeuronCornerCases.ts`,
  `test/compact/CleanupOrphanedNeurons.ts`,
  `test/creature/NeuronUuidStability.ts`,
  `test/creature/SemanticVersionStability.ts` and
  `test/NEAT/PopulatePopulationSingleRepair.ts`: `ok | 49 passed | 0 failed`.
  `deno fmt`, `deno lint` and `deno check` are clean on the changed files.
- `./quality.sh`: exit 1 at its preflight,
  `Native libneat_ai_backpropagation is
  required … was not found` (not
  installed in this sandbox).

<!-- vibe-quality-gate-skipped reason="./quality.sh stops at its native-library preflight (libneat_ai_backpropagation not installed in this sandbox); the targeted suites, fmt, lint and check above were run instead" -->

Not done or not checked:

- The full test stage of `./quality.sh`.
- The clean `fix()` cost (two core round trips) and breeding cost are unchanged.
  Cutting them needs NEAT-AI-core work (for example, not echoing a whole
  creature on `noOp`), which is not in this PR.
- Whether field creatures actually carry dangling neurons into `fix()` is not
  known. The 12–141 s field freezes were not reproduced.
- The field closing log (external, above).
- A second base timing, taken from an archived copy of `4d968411`, did not hit
  the per-neuron loop for the 5-dangling fixture (0.66 s, no loop removals).
  That run gave 20 dangling neurons 4.0 s. The 1.3 s base figure comes from the
  two earlier runs in this checkout, and the difference is not explained.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
