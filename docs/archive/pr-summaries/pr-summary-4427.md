## Summary

Seed parent construction in the best-of-R screening fixture so its activation
functions do not depend on the caller's global random stream. Closes #4427.

## Spec

### Intent and Rationale

- `seedPopulation` seeds weights and biases through its RNG argument, while
  `Creature.initialize` selects activation functions through the global RNG.
  Pinning that second stream completes the fixture's random-number setup.

### Essential Design Decisions

- Use construction seed 3, as the neighbouring history fixture does; keep the
  independent weight/bias seed and five breeding seeds unchanged.
- Retain the RNG lock, restoration in `finally`, and breeding reseeding after
  `createBreedContext`. Production code and assertions are unchanged.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@7fee87da8897 — since
  2026-12-26T12:34:06Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: actionable. The issue remains open;
  no `INTENT.md` is present.
- The reported assertion failure was not reproduced. Before the correction,
  temporary copies of the original test passed for construction seeds 0–119, 120
  seeds spaced by 1,000,003, and 120 unseeded constructions. Those temporary
  copies were removed. This is a fixture determinism correction, without a
  verified red-to-green reproduction of the intermittent symptom.

## Evidence

- #4427: Flaky test: best-of-R screening in
  test/scripts/LineageTargetingStudy.ts fails about 1 run in 60.
- #4241 (quoted gate diagnostic): TOP PRIORITY: trainDir silently falls back to
  the TypeScript loop; throw instead.
- `scripts/lib/studyHarness.ts::seedPopulation` and
  `src/Creature.ts::initialize` confirm the separate RNG sources.
- Test-only change; no visual surface changed. The existing real `breedPair`
  path exercises screening and record charging.

## Test Plan

- [x] `deno test -A --filter best-of-R test/scripts/LineageTargetingStudy.ts`:
      passed, 1 test, 15 filtered out.
- [x] `deno test -A test/scripts/LineageTargetingStudy.ts`: passed, 16 tests.
- [x] `deno fmt --check test/scripts/LineageTargetingStudy.ts`,
      `deno lint test/scripts/LineageTargetingStudy.ts`, and
      `deno check test/scripts/LineageTargetingStudy.ts`: passed.
- No assertions or expectations removed. The screening test still checks
  matching target strata, best-of-eight no worse than the first candidate, at
  least one strict improvement, and exact record charges for every screened
  candidate.
- [ ] Full quality gate: blocked before test execution by native prerequisites.
      Initial `./quality.sh` failed with
      `Native rust_scorer is required
  (quality.sh default) but was not found.`
      Built the scorer in a temporary checkout; the second attempt pointed at
      the assumed local target and failed with the same message. Cargo metadata
      located the binary in the shared target. The third attempt, with the
      resolved `--rust-scorer-bin`, failed with
      `Native libneat_ai_backpropagation is required (trainDir runs only on it,
  Issue #4241) but was not found or failed to load. There is no CLI/WASM fallback.`
      Stopped at the three-attempt limit; no full-gate pass is claimed.

## Merge verification

Full quality gate and CI remain pending. Resume after providing
`NEAT_AI_BACKPROP_LIB_PATH` with
`./quality.sh --rust-scorer-bin=/var/tmp/vibe-cargo-target/NEAT-AI-a155970c/release/rust_scorer < /dev/null`.
No PR was created and no branch was pushed by this run.

Not done or not checked: the original intermittent failure was not reproduced;
the full gate did not reach its checks or tests. Residual risk: the pinned
construction removes the observed RNG gap, but an additional cause has not been
ruled out.
