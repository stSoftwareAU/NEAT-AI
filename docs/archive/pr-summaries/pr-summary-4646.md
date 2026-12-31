## Summary

Fine-tune finalisation now discards a refused candidate and retains the
successful candidates. Each refusal produces a warning with the source creature
identity and cause; an info summary reports `unrepairableDropped`. Generation
and training-result tuning deliver these messages through the existing log
channel.

Part of #4646

## Spec

### Intent and Rationale

- A transient candidate refusal must not abort evolution. Catch finalisation
  failures at the candidate boundary, preserving the repair refusal itself.
- Preserve the existing WIP isolation and log plumbing, replacing its grouping
  by cause with the issue's required warning per dropped candidate.

### Essential Design Decisions

- `Tuner::finish` returns the cause from repair, memetic restoration or
  zero-weight probe removal. `improve` and `make_smaller` discard that
  candidate; pairing and request errors remain fatal.
- Warnings identify the source creature, matching the former fatal error's
  identity. The count includes refused compaction and tuned candidates in that
  `improve` call; successful calls without refusals produce no messages.
- The executor was explicitly instructed, "Do not delegate." No independent
  reviewer agents were dispatched, and no reviewer provenance is claimed below.

### Undiscoverable Facts

- The worker supplied this unverified revalidation record:

  ```text
  Intent revalidation: unverified — reviewed Develop@2dfa21568b18 — since 2026-12-31T03:03:16Z (issue opened) — NOT verified: `GRQ-21-sloth.log` is named without a directory and is not a file at the root of Develop, so it was not checked; `calls/tuning.rs` is not a file at that path on Develop and no commit since the issue was opened touched it, so it was not checked; `creature.repair` is named without a directory and is not a file at the root of Develop, so it was not checked; `discovery/construction/workshop.rs` is not a file at that path on Develop and no commit since the issue was opened touched it, so it was not checked; `libneat_ai.dylib` is named without a directory and is not a file at the root of Develop, so it was not checked; `pairing.probes` is named without a directory and is not a file at the root of Develop, so it was not checked; `request.list` is named without a directory and is not a file at the root of Develop, so it was not checked; `self.finish` is named without a directory and is not a file at the root of Develop, so it was not checked; `tuner.improve` is named without a directory and is not a file at the root of Develop, so it was not checked; `tuner.rs` is named without a directory and is not a file at the root of Develop, so it was not checked; `tuning/generation.rs` is not a file at that path on Develop and no commit since the issue was opened touched it, so it was not checked; `tuning/tuner.rs` is not a file at that path on Develop and no commit since the issue was opened touched it, so it was not checked
  ```

- Classification: **actionable**. GitHub commit-history queries since issue
  creation returned no changes on Develop for `INTENT.md`,
  `neat-ai/src/tuning/{tuner,generation,pairing}.rs`, `neat-ai/src/calls.rs`,
  `neat-ai/src/calls/tuning.rs` and
  `neat-ai/src/discovery/construction/workshop.rs`. Develop resolved to
  `2dfa21568b186be28156060a83076c2f7bcbf466`; the contents API confirmed no root
  `INTENT.md` (404). The sampler log is external, and the dylib is a build
  output.
- Initial bounded checks exhausted 900 seconds compiling cold release tests.
  After cache preparation, the full gate completed: 698 Rust tests passed; Deno
  reported 6,962 passed, one failed and one ignored. The single failure
  reproduced on unchanged Develop with a native library built from that same
  base. It is tracked separately in #4647.

## Evidence

- Backend change: deterministic Rust tests exercise candidate finalisation and
  both tuning call paths. Existing Deno tests ran against the optimised native
  library, including both repository identity/version invariants.
- `neat-ai/src/calls/tuning/tests.rs` checks warnings, source identity, cause
  and dropped count through `discovery.look` for generation and training-result
  tuning. `src/discovery/LongCall.ts` already forwards those lines to the
  configured logger; its production callers use it for both tuning calls.
- #4647: EvolveDirThreadStart fails on unchanged Develop: the constructor
  refusal fixture does not refuse. The startup test and its production paths are
  unchanged by this diff.
- #4646: Fine-tune aborts the whole evolveDir when one candidate can't be
  repaired (tuner.rs:113/167): a single bad candidate killed a GRQ sampler task
  42 min into a 3 h cap.

```mermaid
flowchart LR
    F[Finish candidate] -->|Success| K[Keep candidate]
    F -->|Refusal| D[Discard candidate and record cause]
    D --> N[Continue making candidates]
    N --> L[Flush warnings and dropped count]
    L --> J[discovery.look]
    J --> G[Configured logger]
```

## Reproduction

- **symptom** — the reported transient IF candidate refusal aborted `evolveDir`:
  `A candidate from creature 6abf929c-e0f2-5a3c-83f1-590dd91a3dfb can't be made whole: Merging the edges from forest-f318a40417f5bca0-if0 into forest-0f01daf1d9e5a31d-if2 would change what its IF squash computes`.
- **status** — `partial` — reason: the deterministic IF fixture reproduced the
  fatal tuning call against unfixed Develop and passes after the fix; the
  original production genome and full sampler run were not replayed.
- **regression test** —
  `neat-ai/src/calls/tuning/tests.rs::a_candidate_that_cannot_be_made_whole_is_dropped_and_the_others_stay`.
  In a disposable Develop worktree, only the test module was replaced. The
  command
  `cargo test --locked --lib calls::tuning::tests::a_candidate_that_cannot_be_made_whole_is_dropped_and_the_others_stay`
  failed with
  `A candidate from creature 0050e02b-f638-54d8-aa96-4c37af043644 can't be made whole: Merging the edges from input-2 into if0 would change what its IF squash computes`.
  The same test passed with the fixed production code. No fake was involved.

## Acceptance Criteria

Executor assessment; independent reviewer verdicts were not collected because
delegation was prohibited.

- **met** — `Tuner::finish()` failures inside `improve()` and `make_smaller()`
  drop that candidate and log one warning line (creature id, cause). They do not
  abort `improve()`. Keep the candidates already found. A real error unrelated
  to any candidate (for example, no creature given) still returns `Err`. —
  evidence: `neat-ai/src/tuning/tuner.rs`,
  `neat-ai/src/tuning/tuner/tests.rs::a_candidate_that_cannot_be_made_whole_leaves_the_others`,
  `neat-ai/src/tuning/tuner/tests.rs::a_smaller_creature_that_cannot_be_made_whole_is_left_out`,
  and
  `neat-ai/src/calls/tuning/tests.rs::a_bad_round_is_fatal_even_after_candidate_refusals`.
- **met** — Regression test (Rust, `tuning/tuner.rs` tests): build a
  fittest/previous pair where one candidate's `repair()` is refused, for example
  a fixture whose pairing makes an edge merge into an IF neuron that changes its
  squash. Assert that `improve()` returns `Ok` with the other candidates, and
  that the failure is counted or logged. That test would have caught this. —
  evidence:
  `neat-ai/src/tuning/tuner/tests.rs::a_candidate_that_cannot_be_made_whole_leaves_the_others`
  retains candidates produced before and after the refusal with weights `0.75`
  and `-0.5`, plus the source identity and exact cause in the warning.
- **met** — Optional and nice: count dropped candidates (for example
  `unrepairableDropped=N`) in the fine-tune summary, so the GRQ fleet can see
  how often this happens. — evidence:
  `neat-ai/src/tuning/tuner/tests.rs::candidates_that_all_fail_each_get_a_warning`
  asserts seven warnings and a summary count of seven; both call-path tests
  assert two warnings and a summary count of two.
- **missing** — Closing needs a quoted log line from a later GRQ sampler run on
  a host that ran the fixed neat-ai version and completed fine-tuning, not
  inspection alone. — reason: external: after release, the GRQ sampler runtime
  must run the matching fixed package and native library and produce a completed
  sampler log. Record the host, package/native revision and quoted successful
  fine-tuning line. With that log assigned to `SAMPLER_LOG`, extract the
  evidence using
  `grep -n -E 'running version|Fine tuning|unrepairableDropped|\[stage\]' "$SAMPLER_LOG"`.

## Standards Review

- Independent review was not run: the executor's explicit no-delegation
  instruction takes precedence over the generic reviewer dispatch workflow. No
  review markers or reviewer verdicts are fabricated.
- Self-check: the changed code catches only finalisation failures, reuses `Log`
  and the existing journal, changes no persisted creature fields, and introduces
  no dependency imports or privileged operations for candidate isolation. Tests
  use real creatures and calls, fixed draws/seeds and literal expected outcomes.
  No baseline assertion was removed.

## Test Plan

- `cargo fmt --all --check`: passed after formatting.
- `cargo clippy --locked --all-targets -- -D warnings`: passed. The full gate's
  release-mode Clippy check also passed.
- `cargo test --locked --lib tuning::`: **25 passed**. Added tests in
  `neat-ai/src/tuning/tuner/tests.rs` cover success before/after a repair
  refusal, all seven attempts refused, no-warning success, and two compaction
  candidates refused while a tuned candidate survives. Tests in
  `neat-ai/src/calls/tuning/tests.rs` cover warning delivery through both tuning
  entry points (`a_generation_keeps_candidates_and_delivers_refusal_warnings`
  and `a_candidate_that_cannot_be_made_whole_is_dropped_and_the_others_stay`),
  quiet successful calls
  (`a_generation_asks_for_a_creature_and_hands_over_what_it_makes` and
  `the_same_seed_makes_the_same_candidates`), and a later invalid round
  remaining fatal with a legal-count control
  (`a_bad_round_is_fatal_even_after_candidate_refusals`).
- Quiet-success controls pin existing behaviour and are expected green on the
  unfixed base; the IF refusal regression above was observed red on base.
- `cargo test --locked --test tuning`: **5 passed**. Updated
  `neat-ai/tests/tuning.rs` to supply the log argument and assert quiet success;
  existing candidate, generation, cancellation, restoration and tag assertions
  remain. No golden expected values changed.
- `./build.sh --verify-only`: passed, including wasm64 verification.
- Focused `deno test --allow-all --parallel --preload test/_preload.ts`: **37
  passed**, using one Deno worker and the optimised native library, with scoring
  configured for CPU. Files: `test/blackbox/FineTune.ts`,
  `test/blackbox/FineTuneExactZeroProbes.ts`,
  `test/blackbox/FineTuneForwardOnlyMissingSynapses.ts`,
  `test/blackbox/FineTunePopulationZeroScore.ts`,
  `test/blackbox/FineTuneUUID.ts`, `test/creature/NeuronUuidStability.ts` and
  `test/creature/SemanticVersionStability.ts`.
- Full `./quality.sh < /dev/null`, bounded to 900 seconds: **failed, exit 1**.
  All formatting, lint, shell, type, native build and WASM checks passed, as did
  **698 release Rust tests**. Deno completed with **6,962 passed (2 steps), 1
  failed, 1 ignored**. The sole failure is
  `test/creature/EvolveDirThreadStart.ts::evolveDir fails when none of its threads start`:
  its child fixture's `assertThrows` fails with `Expected function to throw.` at
  `test/creature/fixtures/EvolveDirThreadStart.ts:18`.
- Confirmed the same failure in an unchanged Develop worktree, including a
  separately built base native library: `cargo build --locked --lib`, followed
  by
  `deno test --allow-all --filter 'evolveDir fails when none of its threads start' test/creature/EvolveDirThreadStart.ts`.
  Result: **0 passed, 1 failed, 1 filtered out**, with the same cause. Filed
  #4647 after checking open issues for the test name, thread startup and
  `RUST_MIN_STACK`. The separate startup defect was left out of this fine-tune
  change.
- The initial gate and a separate `cargo test --release --locked --no-run` each
  timed out at 900 seconds during compilation. The later full gate above
  completed its test lanes. Cargo kept the inherited two-job limit throughout;
  no test suite ran alongside another build or suite. The final gate used two
  Deno workers and disabled leak tracing.
- Documentation sweep checked the old warning wording and the fine-tune manual
  section. `docs/TIMEOUTS.md` and `CHANGELOG.md` now describe the emitted
  warning and summary text. No second owner of the finalisation error policy was
  found.

## Merge verification

- The full gate is red on the confirmed unchanged Develop startup fixture
  failure tracked in #4647. CI and independent code review remain pending.
- Outstanding external evidence: the later fixed-version GRQ sampler log above.
  No production sampler run was performed in this executor run.

No build or test job remains running. The native release build and test
executables are cached on this host. The next full validation command in the
configured build environment is below; the known unchanged-base failure is
tracked in #4647.

```bash
timeout 900 env DENO_JOBS=2 QUALITY_TRACE_LEAKS=0 \
  NEAT_AI_RUST_SCORER_BINARY_PATH="$CARGO_TARGET_DIR/debug/rust_scorer" \
  ./quality.sh < /dev/null
```
