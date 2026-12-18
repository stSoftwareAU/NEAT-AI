## Summary

Adds `bench/IfHeavyFinaliseLargeCreature.ts`, which reproduces the slow step
behind this issue's mutation-phase stalls. The step is NEAT-AI-core's cleanup
inside `finaliseExactZero`, on a creature shaped like the fleet's. Real fleet
creatures carry about 9,000 `IF` neurons. Core's `Engine::repair_if_neurons`
scans every synapse once per `IF` neuron, so every `fix()` and every seed
finalise costs O(IF × synapses):

- 17–20 s on a real fleet creature on an idle host;
- about 0.2–1.4 s on the all-`TANH` bench creature used until now.

The fix belongs in NEAT-AI-core and is written and tested there, but this run
could not push it (see Undiscoverable Facts). Part of #4281.

## Spec

### Intent and Rationale

- The new portfolio@Mac-Ultra-M2 log names every stall. `repair-fix` took 47–98
  s, `population-repair` 55–217 s and `seed-finalise` 47–254 s per creature, and
  generation 0 wedged at 2460 s. All three operations end in core's `exactZero`
  cleanup.
- The synthetic creature in `bench/GenerationStepsLargeCreature.ts` has no `IF`
  neurons, so it could not show the cost. The new bench converts about 70% of
  the hidden neurons into valid `IF` neurons, so the cost shows at the issue's
  size and the core fix can be measured against it.

### Essential Design Decisions

- No TypeScript workaround in NEAT-AI. Skipping or caching `finaliseExactZero`
  would change what `fix()` guarantees. A TypeScript copy of the cleanup is
  ruled out by AGENTS.md ("No TS fallbacks for core-owned operations").
- The bench builds its creature in the bench file rather than changing
  `test/fixtures/LargeCreatureFixture.ts`, so that fixture and its test are
  untouched.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@a90b5c0160a7 — since
  2026-12-15T03:06:17Z (issue opened) — 5 overlapping, 0 cited by an owner, 1
  delivered by this issue — INCOMPLETE: `Mac-Ultra-M2-portfolio.log` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked. Classification: **partially superseded**. #4287, #4290, #4293, #4318
  and #4321 (all merged) already deliver the stall-line naming and earlier cost
  cuts. This PR covers the remaining slow step.
- The unchecked log was checked here with `gh api`. Its newest commit is fleet
  log commit `daf6b556` (2026-12-17T23:06Z, neat-ai 9.1.33, exit 137). It is the
  source of the stall figures above.
- Measured on a real fleet creature from the sampler's creature archive (13,284
  neurons, 64,300 synapses, 9,110 `IF` neurons), at core pin `83b97ed7`:
  - **NEAT-AI, on the Linux host:** `finaliseExactZero` 20.0 s, though it
    changes nothing; `fix({ forwardOnly: true })` 16.5–18.2 s. Setting all 353
    exact-zero weights non-zero still leaves 17.7 s.
  - **Core, native:** `cleanup_creature_with_tags` 3.85–4.4 s, of which
    `repair_if_neurons` is 3.66 s.
- The core fix builds a `to_uuid` → synapse-index map once per pass. It is on
  local branch `issue-4281-if-repair-inward-index`, commit `a5406eed`, based on
  NEAT-AI-core `Develop` @ `d21304aa`:
  - **Effect:** native cleanup takes 0.32–0.50 s on two real creatures;
    `cargo test -p neat-core` and `cargo clippy -D warnings` pass.
  - **Push refused:** the worker's pre-push gate refused NEAT-AI-core with
    `[PRE_PUSH_BLOCKED] CI's cargo checks cannot be reproduced locally:
    .github/workflows/discovery-gpu-off.yml: … cannot be reproduced faithfully`.
    So no branch was pushed and no cross-repo PR was declared.
  - **Patch:** the source patch and the measurements are in the issue comment
    https://github.com/stSoftwareAU/NEAT-AI/issues/4281#issuecomment-7824688797.
  - **Owner:** NEAT-AI-core, `neat-core/src/prune_cleanup.rs`, which owns
    `Engine::repair_if_neurons`. After a core release, NEAT-AI takes it through
    the ordinary `neatCore.rev` bump and `./build.sh`.

## Evidence

Backend-only change; no UI files touched.

```mermaid
flowchart LR
    M[mutation / seed import] --> F["fix() or finaliseExactZero"]
    F --> W["WASM compact_creature (exactZero)"]
    W --> C[cleanup_creature_with_tags]
    C --> R["repair_if_neurons: one full synapse scan per IF neuron"]
    R -->|9,110 IF × 64,300 synapses| S["3.7 s native, 17-20 s WASM, 50-250 s on a loaded host"]
```

`deno bench -A bench/IfHeavyFinaliseLargeCreature.ts` on the current pin, on a
shared host (indicative only). The creature has 13,284 neurons, 79,280 synapses
and 7,490 `IF` neurons:

| Bench                                    | Avg (min … max)        |
| ---------------------------------------- | ---------------------- |
| `finaliseExactZero` (IF-heavy)           | 10.9 s (9.9 … 12.2 s)  |
| `fix({ forwardOnly: true })` (IF-heavy)  | 17.0 s (15.2 … 17.9 s) |
| `finaliseExactZero` (all-`TANH` control) | 1.1 s (0.88 … 1.3 s)   |

## Reproduction

- **symptom** —
  `[Neat] main loop stalled for 253834ms … longestOperation=operation=seed-finalise generation=0 progress=9/28 neurons=13259 synapses=64181`,
  and 47–217 s stalls labelled `repair-fix` and `population-repair`
  (portfolio@Mac-Ultra-M2, 9.1.33, fleet log commit `daf6b556`).
- **status** — `partial` — reason: the slow step was reproduced on a real fleet
  creature (`finaliseExactZero` 20.0 s, `fix()` 16.5–18.2 s on an idle host) and
  on the new synthetic bench (10.9 s and 17.0 s). The fix is in NEAT-AI-core and
  could not be pushed, so no before/after run exists on this branch. The bench
  measures the cost but does not assert on it.
- **regression test** — `bench/IfHeavyFinaliseLargeCreature.ts` (benchmark,
  indicative timings; no unit test asserts the timing, per AGENTS.md)

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The main-thread stall line names the active operation (e.g.
  `activeOperation=repair-compile …`), as the breach line already does.
  Regression test: a stall reported through `createHeartbeatBeat` with an
  operation set includes that operation. — evidence:
  `src/NEAT/EventLoopWatchdog.ts` and `test/NEAT/EventLoopWatchdog_test.ts`
  (#4287, #4318); the new field log names every stall — reviewer: met
- **met** — Per-step timings for one mutation and one breeding on a synthetic
  creature of ~10.6k neurons and ~64k synapses (clone, operator, UUID hash,
  export, `fix()`, compile probe), recorded on this issue, so the slow step is
  measured rather than guessed. — evidence:
  `bench/GenerationStepsLargeCreature.ts` (#4290), per-step tables in the issue
  comments, and the real-creature per-stage timings in issue comment 7824688797
  — reviewer: partial — reason: the reviewer could see only the checkout, not
  the issue comments. The mutation and breeding step tables were posted on the
  issue by earlier runs, and this run added the per-stage breakdown that names
  the slow step.
- **partial** — The slow step is made cheaper, split, or moved off the main
  thread. Add a benchmark or bounded test at that creature size. — evidence:
  `bench/IfHeavyFinaliseLargeCreature.ts` — reviewer: partial — reason: the
  benchmark at that size is added and the slow step is identified. The fix
  (NEAT-AI-core `repair_if_neurons` inward index, 3.85–4.4 s → 0.32–0.50 s
  native) is written but could not be pushed from this run (`PRE_PUSH_BLOCKED`).
  It needs to land in NEAT-AI-core, be released, and be taken in through a
  `neatCore.rev` bump.
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release where generation 0 on ≥10k-neuron creatures completes with
  no `main loop stalled` line of 10 s or more. — reviewer: missing — reason:
  external: the portfolio@Mac-Ultra-M2 sampler must run a NEAT-AI release that
  includes the core fix and push its log to the fleet log repository. The newest
  log (`daf6b556`, 9.1.33) still wedges. Then the `main loop stalled` lines in
  that log must show no line of 10 s or more in generation 0.
- **unrequested** — the bench builds an `IF`-heavy creature, a property the
  issue does not name — reviewer: unrequested — reason: real fleet creatures are
  about 69% `IF` neurons, and that density is what makes the step slow; the
  all-`TANH` control keeps the issue's original shape alongside it

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — the reviewer checked the diff against AGENTS.md and
  `docs/ENGINEERING_PRINCIPLES.md` (the repository has no `CODING-STANDARDS.md`)
  and found no violations. It checked:
  - timing APIs are used only in `bench/`, with none in `test/`;
  - no `Deno.env` mutation;
  - neuron UUIDs are unchanged and the JSON is UUID-only;
  - synapse identity `(from, to, type)`: no repeated triples, multiple roles
    only into `IF` targets, every `IF` has all three roles;
  - `semanticVersion` is untouched;
  - validation runs only outside the timed region;
  - no TypeScript fallback for core-owned operations (principle 7);
  - no forbidden dependencies; Australian English; NEAT-AI terminology.

  It found no rule marked as enforced by review only. Optional notes:
  `console.log` and a plain `Error` in the bench, both outside the `src/` rules.

## Test Plan

- Added `bench/IfHeavyFinaliseLargeCreature.ts`. It loads its creature with
  validation and throws if the creature is invalid or has no `IF` neurons.
  `deno fmt`, `deno lint` and `deno check` are clean on it. One
  `deno bench -A bench/IfHeavyFinaliseLargeCreature.ts` run gave the table under
  Evidence.
- No existing test changed. No production code changed in this repository.
- Core fix, on the local branch only: `cargo test -p neat-core` passed (with two
  new tests in `neat-core/src/prune_cleanup.rs`:
  `only_the_if_missing_a_role_is_downgraded` and
  `rewrite_flattens_only_the_if_whose_condition_is_static`);
  `cargo clippy -p neat-core --all-targets -- -D warnings` was clean.
- Full gate:
  `NEAT_AI_RUST_SCORER_BINARY_PATH=… NEAT_AI_BACKPROP_LIB_PATH=… ./quality.sh --skip-discovery`
  ended `FAILED | 9838 passed (2 steps) | 1 failed | 45 ignored (27m59s)`. The
  one failure was `test/docs/ArchiveDocsNoPrivateRepoSlugs.ts`
  (`no private
  stSoftwareAU repo slugs or links in docs/archive (#3455)`),
  raised by private repo names in this summary. The summary was reworded, and
  that test file then passed (`ok | 1 passed | 0 failed`). The full gate was not
  re-run after that summary-only edit because the run deadline would not cover
  it.
- Not done: no before/after run of the NEAT-AI bench against the fixed core,
  because the core change has no release. The field stall has not been
  re-measured.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
