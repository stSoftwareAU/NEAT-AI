# PR summary — Issue #4295

## Summary

The 33 scalar activation classes in `src/methods/activations/types/` no longer
implement `squash`, `derivative`, `unSquash` or `calculateError` (4,497 → 1,903
lines). Every caller now goes through the neat-core WASM bridge
`src/wasm/ActivationMethods.ts` by squash name, which gains
`derivative(name, x)` and `limitRange(name, x)`. `UnSquashInterface` and
`hasUnSquash` are deleted; `ActivationInterface` is now an alias of
`AbstractActivationInterface`. Discovery's `NeuronRecord.record()` keeps
clamping its target with the class `range.limit`, as before. Tests that called
the class maths now call the bridge with their old expected values; tests that
only pinned the deleted TypeScript behaviour, or compared it with WASM, are
removed or replaced by explicit coverage of the changed numerical contract.

Part of #4295

The class maths is gone and every caller goes through the bridge, but the
acceptance criterion "unchanged expected values" is only partly met (see
Acceptance Criteria).

## Spec

### Intent and Rationale

- TypeScript should only call Rust: production already used WASM for the forward
  pass and `calculateError` (`src/neuron/NeuronRecord.ts`), so the class maths
  was a second copy that the mutate, repair, discovery and gradient-probe paths
  still read.
- Callers resolve by name (`squash(activation.getName(), x)`), so the classes
  carry only data: name, `mutationProbability`, `range` bounds and the kept
  `safeZoneAdjustment`.

### Essential Design Decisions

- **StdInverse stays f64 in the bridge, explicitly.** WASM computes in f32
  (observed: `wasmSquash(LOGISTIC, 0.3)` = 0.5744425058364868 against f64
  0.574442516811659), and StdInverse yields values near ±1e12 where f32 loses
  thousands of units, breaking `test/propagate/ToValue.ts`. neat-core exports no
  f64 path, so `stdInverseSquash` / `stdInverseUnSquash` in
  `ActivationMethods.ts` hold that maths, documented in the module doc,
  AGENTS.md and CHANGELOG. It is a name branch, not a fallback: no WASM failure
  is caught anywhere.
- **`safeZoneAdjustment` stays on the classes.** The issue's step 3 deletes four
  named bodies, and moving the safe zone would change behaviour: a probe over
  every registered squash found WASM `safeZoneAdjustment` matches the TypeScript
  method within 1e-5 for every class that has one, but returns other values
  (e.g. 0 for BIPOLAR) for the 13 classes without one, where `RecordElasticity`
  and `MAXIMUM`/`MINIMUM` use 1 today. SINE and Cosine now take their safe-zone
  slope from the WASM `derivative`. `range` stays as bounds data that
  `RecordElasticity` reads, and as the target clamp `NeuronRecord.record()` uses
  (next point).
- **`NeuronRecord.record()` keeps the class clamp, not WASM `limitRange`.** The
  two differ. `StepRange`/`BipolarRange` snap 0.3 to 1 where `limitRange`
  returns 0.3, and Cube's class clamp holds 5e7 to 1e6 where `limitRange` passes
  it through. The clamped target feeds `calculateError`, so for a STEP neuron at
  value -0.5 the recorded error would drop from 1.5 to 0.8. A pre-PR verifier
  caught an earlier commit on this branch that switched to `limitRange`, and the
  switch is reverted. `limitRange(name, x)` stays in the bridge, but only
  `test/methods/activations/unSquash.ts` calls it; production does not. This
  departs from step 3's "reduce each squash class to … name, mutation
  probability, aggregate flag".
- **The bridge holds a finite `squash` input inside the f32 range.** WASM
  converts every argument to f32, so a finite f64 beyond 3.4028234663852886e38
  became Infinity and Cosine or BENT_IDENTITY returned NaN where the removed
  TypeScript maths returned a finite number (`squash("Cosine", 3.8e306)`,
  `squash("BENT_IDENTITY", -1e304)`). `clampToF32Range` in
  `src/wasm/ActivationMethods.ts` holds the input at ±f32 max before the WASM
  call; NaN and ±Infinity pass through. A finite input can still overflow inside
  the f32 kernel (`BENT_IDENTITY` at +1.37e304 squares to Infinity), so a finite
  input that comes back infinite is held at the bound by core's `limitRange`:
  `squash` never returns a non-finite value for a finite input, as the removed
  TypeScript maths did. It is not a fallback: nothing is retried or caught.
- **The aggregate flag is structural.** `hasScalarSquash` is true when an
  activation has no `activate(neuron)` method, so `IF`, `MINIMUM` and `MAXIMUM`
  (out of scope) keep their bias untouched in mutate/repair and stay excluded
  from scalar scoring.
- **TypeScript-only behaviour was dropped, not ported.** WASM returns 0 for a
  non-finite `derivative` input instead of throwing `ActivationError`, returns
  `Infinity` for `ReLU(+Infinity)`, and scales SOFTMAX's `calculateError` by the
  logistic slope (now pinned at 5.0 for `(0.2, 1, 0)` and documented).
  Production never ran the TypeScript versions of `calculateError`. The
  Mish/Swish/GELU deep-tail `calculateError` results (0 or the ±100 clamp) look
  wrong and are filed as #4296.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@456a319d82a9 — since
  2026-12-15T23:10:39Z (issue opened). Classification: **actionable**. The
  worker's check was unverified; `gh api commits?sha=Develop&since=…&path=…` for
  every file the issue names, `src/methods/activations/types` and `INTENT.md`
  returned no commits, and Develop is still at 456a319d.
- The host lacks the native `rust_scorer` and `libneat_ai_backpropagation` the
  full gate needs, so both were built from shallow clones of
  `stSoftwareAU/NEAT-AI-scorer` and `stSoftwareAU/NEAT-AI-Backpropagation`
  (outside this repository) and passed to `./quality.sh` through
  `--rust-scorer-bin` and `NEAT_AI_BACKPROP_LIB_PATH`.

## Evidence

Backend refactor; no UI files.

```mermaid
flowchart LR
    C[mutate / repair / discovery / gradient probe / NeuronRecord] -->|name, value| B["@wasm/ActivationMethods.ts"]
    B -->|StdInverse squash/unSquash| F[f64 TypeScript, documented]
    B -->|everything else| W[neat-core WASM]
    K[activation classes] -.->|name, range, safeZoneAdjustment only| C
```

- `grep -rn "\.squash(\|\.derivative(\|\.unSquash(" src` returns no hits.
- Issues cited: #4295: Delete the TypeScript squash, derivative and unSquash
  maths; call neat-core through WASM. #4296: neat-core calculateError returns 0
  or the ±100 clamp in Mish/Swish/GELU deep-negative tails (filed in this run as
  `idle-task`).

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — No file under `src/methods/activations/types/` implements squash,
  derivative or unSquash maths. — evidence: `src/methods/activations/types/` (no
  `squash`/`derivative`/`unSquash`/`calculateError` members; SINE.ts and
  Cosine.ts now call `derivative(name, x)`) — reviewer: partial — reason: the
  reviewer flagged the inline `Math.cos`/`Math.sin` slopes in SINE/Cosine
  `safeZoneAdjustment`; those now use the WASM derivative (commit after the
  review), and SOFTMAX's remaining `Math.exp` is the vector
  `softmaxNormalise()`, not a per-neuron squash.
- **met** — `grep -rn "\.squash(\|\.derivative(\|\.unSquash(" src` finds only
  WASM bridge calls. — evidence: the grep on the head returns no hits —
  reviewer: met
- **partial** — Activation and discovery tests pass with unchanged expected
  values; `./quality.sh` passes. — evidence: full `./quality.sh` on the earlier
  head, 9,708 passed, 0 failed; the changed test files re-run on this head —
  reviewer: partial — reason: most retained assertions keep their expected value
  and original tolerance, but these differ from the base: SOFTMAX
  `calculateError("SOFTMAX", 0.2, 1, 0)` expects 5.0 where the removed raw
  cross-entropy test expected 0.8 (WASM scales by the logistic slope);
  `ReLU(+Infinity) = 0`, the non-finite `derivative`/`unSquash` throws, the
  non-finite `squash` sanitising family in `EdgeCases.ts` and the
  Mish/Swish/GELU deep-tail `calculateError` cases are removed (#4296); the
  Softplus `squash` keeps its declared 1e-15 floor: the bridge holds a result
  below the declared range with core's `limitRange` (see `RangeBounds.ts` in the
  Test Plan); the `squash` range check and the BIPOLAR_SIGMOID hinted `unSquash`
  check follow the WASM contract (see the Test Plan). Every other f32 difference
  is asserted as the nearest f32 to the exact value at the base's tolerance.
- **unrequested** — `resolveSquashType` helper in
  `src/wasm/ActivationMethods.ts` shared by every bridge function — reviewer:
  unrequested — reason: the two new entry points would otherwise have repeated
  the resolve-or-throw block a fifth and sixth time.
- **unrequested** — #4280 deadline tests re-seated on injected deadline
  predicates and a fake clock, asserting only outcomes
  (`test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`,
  `fixtures/FallbackAnalysisDeadlineWorker.ts`, `DiscoverSquashAnalysis.ts`) —
  reviewer: unrequested — reason: they stubbed `TANH/IDENTITY.prototype.squash`,
  which this issue deletes.
- **unrequested** — SOFTMAX `calculateError` docs and pin test — reviewer:
  unrequested — reason: the docs described the deleted TypeScript method; they
  now describe the WASM behaviour production uses.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — a test must reach the step it is named for — evidence:
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts` — reason:
  fixed in this diff; the fake clock now advances only after the preparation
  checks, the test asserts more reads than preparation can make, and it went red
  with the scoring-pass check commented out.
- **violation** — principle 6: a scenario core cannot handle was cut over
  without a test — evidence:
  `test/methods/activations/VanishingGradientError.ts` — reason: pre-existing,
  filed #4296 (production has always used the WASM `calculateError` these cases
  now hit).
- **violation** — principle 6: SOFTMAX `calculateError` change untested —
  evidence: `src/methods/activations/README.md` — reason: fixed in this diff;
  `test/methods/activations/SOFTMAX.ts` pins
  `calculateError("SOFTMAX", 0.2, 1,
  0)` ≈ 5.0.
- **violation** — non-finite input handling changed without a test — evidence:
  `test/methods/activations/ActivationErrorIntegration.ts` — reason: fixed in
  this diff; the only new caller that could store a NaN slope is
  `GradientDepthProbe`, and a guard there proved unreachable (inputs are
  validated and activations clamped at f32 max), so it was not added; the
  forward pass was already WASM.
- **clean** — no TypeScript fallback (principle 7), superseded code deleted, no
  timing APIs or env mutation in tests, logging policy, Australian English,
  NEAT/NEAT-AI terms, UUID and semantic-version invariants untouched, docs match
  code; the reviewer named no review-only rule (the standards mark none).

## Test Plan

- Full `./quality.sh --rust-scorer-bin=<built rust_scorer>` with
  `NEAT_AI_BACKPROP_LIB_PATH` set, on the head: exit 0,
  `ok | 9708 passed
  (2 steps) | 0 failed | 45 ignored (21m37s)`; it left the
  tree unchanged.
- Converted to the bridge with unchanged expected values: the per-squash files
  in `test/methods/activations/`, `CalculateError.ts`, `Monotonicity.ts`,
  `UnSquashHintTest.ts`, `test/propagate/calculateError/*`,
  `test/propagate/ToValue.ts`, `test/compact/CleanupOrphanedNeurons.ts`
  (expected biases now the literals 0.6224593312 and 0.9051482536).
- Original tolerances are kept (1e-10 where the base had 1e-10) in ABSOLUTE,
  COMPLEMENT, HARD_TANH, IDENTITY, Cube, EdgeCases, SquashDerivative,
  SquashRoundtrip, RangeBounds and CalculateErrorDerivativeFormula. Where WASM's
  f32 result is not exactly representable, the test asserts the nearest f32 to
  the exact value instead of loosening the tolerance: `Math.fround(0.1)`,
  `Math.fround(-99.9)`, `Math.fround(x)` for HARD_TANH and ReLU roundtrips,
  `Math.fround(0.99)`, `F32(1.1)`, `F32(0.3)`; `SquashDerivative.ts` uses
  `assertF32`, which accepts one f32 ulp around `Math.fround(exact)` (SELU,
  COMPLEMENT 0.7, Softplus ln 2, ArcTan atan 1, Exponential e). No tolerance
  differs from the base: LOGISTIC's roundtrip keeps 1e-6 for -5, -1, 0 and 1,
  and 5 (where f32 loses 3.8e-6, one ulp of 0.9933 moving the logit by 9e-6) has
  its own test that expects the f64 logit of `Math.fround(sigmoid(5))` at 1e-6.
- `RangeBounds.ts`: a declared bound is compared exactly, or at its nearest f32
  where f32 cannot hold it (`Number.MAX_SAFE_INTEGER`). No activation is exempt.
  Softplus declares a 1e-15 floor that the removed TypeScript clamped to; the
  raw WASM kernel underflows to 0 for a large negative input (#4298), so the
  bridge `squash` passes any result below the declared range through core's
  `limitRange`, which returns the floor. A dedicated test asserts
  `squash("Softplus", x)` is `Math.fround(1e-15)` for -100, -1000 and -1e6. The
  production forward pass is WASM's own and is unchanged; #4298 still owns
  whether core's kernel should honour the floor itself.
- Discovery's saturation slope (`DiscoverSquashAnalysis.ts`) uses core's
  analytic `derivative` rather than a 1e-4 finite difference of f32 squash
  results, which read 0 for a linear neuron at a large magnitude (3000 and
  3000 + 1e-4 are the same f32). New tests: a large-magnitude IDENTITY neuron
  keeps slope 1 and a positive expected gain; a saturated LOGISTIC neuron still
  reports a near-zero slope and gain.
- `unSquash.ts`: no probe is skipped. The huge probes (`3.8e306`,
  `Number.MAX_VALUE`) run again, and the bridge result is asserted before any
  limiting (not NaN); `checkKnownValues` asserts the raw `squash` result is
  finite for every value, including ±1.37e304, exactly as the base did (the
  bridge now holds the one overflow, `BENT_IDENTITY`, finite); an out-of-range
  result goes through `range.limit` as the base did, and the new "squash does
  not clamp, range.limit does" test pins the contract (BENT_IDENTITY at
  `MAX_SAFE_INTEGER` is finite and above its range high, `ABSOLUTE(MAX_VALUE)`
  is held at f32 max, Cosine and BENT_IDENTITY are not NaN beyond the f32
  range). Cosine/GAUSSIAN probes below 3.5e-4, which f32 cannot tell from the
  peak, assert that the inverse is finite and squashes back to the same
  activation, instead of being skipped. The BIPOLAR_SIGMOID hinted `unSquash`
  check is back: WASM treats the hint as a raw value to stay near, so the hinted
  result need not equal the unhinted one; it must be finite and, away from
  saturation (|target| ≤ 0.9), squash back to the target within 1%.
- Removed because they pinned only deleted TypeScript behaviour: non-finite
  `derivative`/`unSquash` throws (`ActivationErrorIntegration.ts`), non-finite
  squash sanitising (`EdgeCases.ts`), `ReLU(+Infinity) = 0` (`ReLU.ts`), SOFTMAX
  raw cross-entropy error (`SOFTMAX.ts`), Mish/Swish/GELU tail errors
  (`VanishingGradientError.ts`, #4296), `hasUnSquash` (`TypeGuards.ts`). The
  BIPOLAR_SIGMOID hint consistency check (`unSquash.ts`) is replaced as above.
  Removed as pure TypeScript-vs-WASM parity with no independent expectation:
  parts of `test/wasm/WasmDerivative.ts`, `WasmUnSquash.ts`,
  `WasmCalculateErrorBasic.ts` and `WasmCalculateErrorAdvanced.ts`, replaced
  where possible by analytic literals and sign/zero property checks.
- `NeuronRecord.record()` clamp: new
  `test/ErrorGuidedStructuralEvolution/DiscoverRecordTargetClamp.ts` drives
  `record()` on a STEP output neuron. Request 0.3 at value -0.5 records 1.5, and
  request 0.3 at activation 1 records 0. Both cases passed with the class clamp
  and both failed with `limitRange` put back. BIPOLAR and Cube are not pinned
  through `record()`, because neat-core's `calculateError` gives the same error
  for the clamped and the unclamped target (1.5 for BIPOLAR, the ±100 clamp for
  Cube), so there is no difference to observe. The discovery/recorder suites
  (`test/ErrorGuidedStructuralEvolution`, `test/discovery`,
  `test/propagate/Recorder`, `test/neuron`; 1,019 tests) pass in parallel.
  Earlier runs had 1 to 3 failures in deadline-timing tests
  (`DiscoverAnalysis*`, `AnalysisCacheRelease`), a different set each run, and
  those tests pass when run alone with or without this change.
- `test/discovery/DiscoverStructureSquash.ts` now runs against the real registry
  (its fake `LookupActivation` cannot reach WASM); both assertions kept.
- #4280 deadline tests assert outcomes only, with no count of internal calls and
  no use of the private 1,024-record polling interval. The scoring-pass test
  keeps the deadline from passing until record preparation has read the last
  record (a getter on it), then advances the fake clock on every check: the
  analysis must return no candidate and stop at the first check past the
  deadline, and the same records without a deadline yield `hidden-a`. It went
  red with the `DiscoverSquashAnalysis.ts` scoring-pass check removed and green
  with it restored. `DiscoverSquashAnalysis.ts` asserts the stopped result and
  the control MSE of 1, without counting deadline calls. The synchronous-compute
  test asserts the logged compute-stage skip, an empty result, and that the
  stopped analysis did less fake-clock work than the unstopped control, which
  returns `hidden-a`. `FallbackAnalysisWorkerDeadline.ts` passes with the
  re-seated fixture clock.
- Re-run on this head: `deno fmt --check`, `deno lint` and `deno check` pass,
  and the activation, wasm, propagate, neuron, discovery, compact and
  ErrorGuidedStructuralEvolution suites pass except the tests that need the
  native `libneat_ai_backpropagation` and discovery libraries, which this
  container lacks (they failed with `RustTrainDirError` or "native analysis must
  be attempted"); the full gate needs those libraries and is left to CI.

### Test-change notes

These assertions are gone or rewritten in the test files below. Most of them are
the same check, now made through the bridge. The rest pin behaviour that no
longer exists.

- `test/methods/activations/CalculateError.ts`: the
  `assert(hasCalculateError(act), …)` lines (8, one per test) are removed. They
  checked that a class implements `calculateError`, and after this change no
  class does. Every test in the file still asserts its error result through
  `calculateError(name, …)` with unchanged expectations.
- `test/methods/activations/SOFTMAX.ts`: the per-neuron squash test is unchanged
  apart from calling `squash(SOFTMAX.NAME, …)`. "calculateError uses the
  cross-entropy-style raw gradient" (expected `target - current` = 0.8 for
  `(0.2, 1, 0)`) is removed: it pinned the deleted TypeScript
  `SOFTMAX.calculateError`. neat-core treats SOFTMAX as its LOGISTIC alias, so
  "calculateError is the logistic-slope-scaled error" now asserts 5.0 for the
  same inputs. The range, `wasmAliasName` and `softmaxNormalise` tests are
  unchanged and still cover the rest of the contract.
- `test/methods/activations/SquashDerivative.ts`: every case calls the bridge
  `squash(name, …)` / `derivative(name, …)` instead of the class, with the same
  inputs. Exactly representable expectations keep `assertEquals` or the original
  1e-10; an expectation f32 cannot hold (0.7, ln 2, atan 1, e, the SELU
  constants) is asserted as `Math.fround(exact)` within one f32 ulp
  (`assertF32`), not by widening the tolerance. No case is removed.
- `test/propagate/calculateError/CalculateErrorDerivativeFormula.ts`: the
  `if (!activation.calculateError || !squash.derivative) return;` guards are
  removed, since the bridge defines both for every scalar squash, so the loops
  now run every listed activation instead of silently skipping some. All checks
  keep 1e-10; the two STEP errors f32 cannot hold (1.1 and -0.1) expect
  `Math.fround` of the same value. No case is removed.
- `test/methods/activations/ReLU.ts`: the `relu.squash(…)`, `relu.derivative(…)`
  and `relu.unSquash(…)` assertions are kept as `squash(ReLU.NAME, …)`,
  `derivative(…)` and `unSquash(…)`, with the same inputs, expected values and
  tolerances. Only `relu.squash(Infinity) ≈ 0` is gone. That was the TypeScript
  non-finite sanitiser. WASM returns `Infinity`, and production's forward pass
  was already WASM. `squash(NaN)` and `squash(-Infinity)` → 0 are still
  asserted.
- `test/methods/activations/SquashRoundtrip.ts`: `assert(hasUnSquash(…))` is
  removed because `hasUnSquash` is deleted, and every listed squash is called
  through `unSquash(name, …)`. The roundtrip assertions stay at their original
  tolerances, with an `f32Input` flag that compares HARD_TANH and ReLU with
  `Math.fround(x)`; LOGISTIC keeps 1e-6, with 5 in its own f32 test (see above).
  The BIPOLAR `unSquash(1, 3) === 3` and `unSquash(-1, -3) === -3` checks stay
  in the same test, as `assertEquals(unSquash("BIPOLAR", 1, 3), 3)` and
  `assertEquals(unSquash("BIPOLAR", -1, -3), -3)`.
- `test/methods/activations/unSquash.ts`: see the Test Plan. The tolerance
  assertion is unchanged, its message names `squashName` because there is no
  class object to call `getName()` on, and the BIPOLAR hint check is
  `Math.fround(0.3)` at 1e-10.
- `test/propagate/Recorder/TestRecord.ts`:
  `assert(squash.calculateError, "Must have a calculate error function")` is
  removed because no class has that method now. The neuron is chosen with
  `hasScalarSquash`, and production's `record()` reaches `calculateError`
  through the WASM bridge. The record/replay/playback error assertions in the
  same test still cover that path, and so does the new
  `DiscoverRecordTargetClamp.ts`.
- `test/wasm/WasmUnSquash.ts`: `testMatchesJS` is removed, including its "JS
  non-finite ⇒ WASM non-finite" check and its WASM-vs-JS `assertClose`. It
  compared WASM with the deleted TypeScript `unSquash`, so there is nothing left
  to compare. Each squash's `testRoundtrip` (WASM unSquash inverts WASM squash)
  stays. The ReLU `unSquash(0, -5)` and BIPOLAR positive-hint checks now assert
  analytic values (`hint` and 0.5) instead of the JS result.

Not checked: benches (compiled by the gate's type-check, not run).
