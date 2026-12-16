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
removed. The full `./quality.sh` passes. Closes #4295.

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
- **met** — Activation and discovery tests pass with unchanged expected values;
  `./quality.sh` passes. — evidence: full `./quality.sh` on the head, 9,708
  passed, 0 failed — reviewer: partial — reason: the reviewer could not run the
  gate, which has since passed; every retained assertion keeps its expected
  value, and the removed cases pinned only TypeScript behaviour that production
  never ran (step 3 asks for those TypeScript-only tests to go) or pure
  TypeScript-vs-WASM parity; tolerances were widened only for f32 rounding (all
  listed in the Test Plan).
- **unrequested** — `resolveSquashType` helper in
  `src/wasm/ActivationMethods.ts` shared by every bridge function — reviewer:
  unrequested — reason: the two new entry points would otherwise have repeated
  the resolve-or-throw block a fifth and sixth time.
- **unrequested** — #4280 deadline tests re-seated on deadline-check reads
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
- f32 tolerances widened (1e-10 → 1e-5/1e-6) in ABSOLUTE, COMPLEMENT, HARD_TANH,
  IDENTITY, EdgeCases, SquashRoundtrip, SquashDerivative,
  CalculateErrorDerivativeFormula (STEP, IDENTITY); RangeBounds allows f32
  rounding slack; `unSquash.ts` drops probes beyond the f32 maximum and, for
  Cosine/GAUSSIAN, below the 3.5e-4 f32-resolvable peak.
- Removed because they pinned only deleted TypeScript behaviour: non-finite
  `derivative`/`unSquash` throws (`ActivationErrorIntegration.ts`), non-finite
  squash sanitising (`EdgeCases.ts`), `ReLU(+Infinity) = 0` (`ReLU.ts`), SOFTMAX
  raw cross-entropy error (`SOFTMAX.ts`), Mish/Swish/GELU tail errors
  (`VanishingGradientError.ts`, #4296), BIPOLAR_SIGMOID hint consistency
  (`unSquash.ts`), `hasUnSquash` (`TypeGuards.ts`). Removed as pure
  TypeScript-vs-WASM parity with no independent expectation: parts of
  `test/wasm/WasmDerivative.ts`, `WasmUnSquash.ts`, `WasmCalculateErrorBasic.ts`
  and `WasmCalculateErrorAdvanced.ts`, replaced where possible by analytic
  literals and sign/zero property checks.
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
- #4280 deadline tests: the scoring-pass test went red with the
  `DiscoverSquashAnalysis.ts` scoring-pass check commented out and green with it
  restored; `FallbackAnalysisWorkerDeadline.ts` passes with the re-seated
  fixture clock.

### Test-change notes

These assertions are gone or rewritten in the test files below. Most of them are
the same check, now made through the bridge. The rest pin behaviour that no
longer exists.

- `test/methods/activations/CalculateError.ts`: the
  `assert(hasCalculateError(act), …)` lines (8, one per test) are removed. They
  checked that a class implements `calculateError`, and after this change no
  class does. Every test in the file still asserts its error result through
  `calculateError(name, …)` with unchanged expectations.
- `test/methods/activations/ReLU.ts`: the `relu.squash(…)`, `relu.derivative(…)`
  and `relu.unSquash(…)` assertions are kept as `squash(ReLU.NAME, …)`,
  `derivative(…)` and `unSquash(…)`, with the same inputs, expected values and
  tolerances. Only `relu.squash(Infinity) ≈ 0` is gone. That was the TypeScript
  non-finite sanitiser. WASM returns `Infinity`, and production's forward pass
  was already WASM. `squash(NaN)` and `squash(-Infinity)` → 0 are still
  asserted.
- `test/methods/activations/SquashRoundtrip.ts`: `assert(hasUnSquash(…))` is
  removed because `hasUnSquash` is deleted, and every listed squash is called
  through `unSquash(name, …)`. The roundtrip assertions stay. The BIPOLAR
  `unSquash(1, 3) === 3` and `unSquash(-1, -3) === -3` checks stay in the same
  test, as `assertEquals(unSquash("BIPOLAR", 1, 3), 3)` and
  `assertEquals(unSquash("BIPOLAR", -1, -3), -3)`.
- `test/methods/activations/unSquash.ts`: the tolerance assertion is unchanged.
  Only its message is reformatted, naming `squashName` because there is no class
  object to call `getName()` on. Probes beyond the f32 maximum, and Cosine and
  GAUSSIAN probes below 3.5e-4, are skipped (see above). The BIPOLAR_SIGMOID
  hint-consistency check is removed (see above).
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
