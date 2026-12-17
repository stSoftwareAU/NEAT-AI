# PR summary — Issue #4295 (second pass)

## Summary

PR #4297 deleted the TypeScript squash, derivative and unSquash maths and moved
every caller onto the neat-core WASM bridge `src/wasm/ActivationMethods.ts`. Its
one partial criterion was "unchanged expected values". This PR restores two base
contracts the bridge had lost, and the tests #4297 removed with them:

- `derivative(name, x)` throws `ActivationError` (`NON_FINITE_INPUT`) for a
  non-finite `x`, for every squash. 15 of the removed class methods threw.
  Before this PR the WASM kernel returned NaN, 0, 1 or 1000 (TAN) without
  complaint.
- `squash(name, x)` returns `squash(name, 0)` for a non-finite `x`, for every
  squash but StdInverse. StdInverse returns 0 for ±Infinity, its 1/x limit,
  because its `squash(0)` is the 1/0 pole (-999999999999999.9); its NaN still
  throws `ActivationError` (`NON_FINITE_RESULT`), as in the base. Before this PR
  the bridge passed the input to WASM: `squash("LOGISTIC", NaN)` returned NaN
  and `squash("ReLU", Infinity)` returned 9007199254740991. The removed classes
  had no common rule. Only 14 of 33 returned `squash(0)` for all three
  non-finite inputs. The others returned NaN, threw `ActivationError` for NaN,
  or saturated at ±Infinity. CHANGELOG.md lists them.

Some expected values still differ from the base (SOFTMAX `calculateError`, the
Mish/Swish/GELU tails owned by #4296, and the TAN `unSquash` throw), so this PR
is Part of #4295.

## Spec

### Intent and Rationale

- The WASM kernels return a silent NaN or an arbitrary number for a non-finite
  input, so a caller cannot tell a fault from a value. `GradientBlocking` counts
  a 0 slope as a dead squash. The throw is the fail-loud contract the base had.
- Both guards are input handling in the bridge, not maths, so neat-core stays
  the only owner of every finite result.

### Essential Design Decisions

- **One rule for every squash: a non-finite input is squashed as 0.** Measured
  at `9b70bc9c^`, the removed classes had no common rule. ISRU, LOGISTIC,
  LeakyReLU, Mish, ReLU, ReLU6, SOFTMAX, SOFTSIGN, SQRT, SQUARE, STEP, Swish,
  TAN and TANH returned `squash(0)` for NaN and ±Infinity. ArcTan,
  BIPOLAR_SIGMOID, HARD_TANH, Cosine and SINE returned NaN. ABSOLUTE,
  BENT_IDENTITY, COMPLEMENT, Cube, GELU, IDENTITY and StdInverse threw for NaN.
  Exponential, GAUSSIAN, LogSigmoid, SELU and Softplus returned a range bound.
  For those 19 the result now differs. The only base tests on a non-finite
  squash were ReLU's exact 0 and finiteness for 8 squashes, and both hold.
  Copying each class's guard into the bridge would have put per-class TypeScript
  behaviour back. The rule is documented in AGENTS.md, in CHANGELOG.md and in
  the `squash` doc comment.
- **StdInverse returns 0 for ±Infinity, not `squash(0)`, and still throws for
  NaN.** Its `squash(0)` is the 1/0 pole, about -1e15. 0 is the 1/x limit at
  ±Infinity, the value both the base bridge and the removed class gave there.
  NaN is not guarded: it reaches `stdInverseSquash`, and `ActivationRange.limit`
  throws `ActivationError` (`NON_FINITE_RESULT`), as in the base. So `squash`
  throws for a non-finite input only for StdInverse NaN, which is invalid rather
  than a limit.
- **The `derivative` throw covers every squash.** Measured at `9b70bc9c^`, 15 of
  the 33 removed classes threw (the base tests pinned 14 of them; SOFTMAX was
  not pinned). The other 18 returned NaN, 0 or a finite slope (ArcTan NaN,
  IDENTITY 1, ELU 1). Every production caller is guarded or sends finite values.
  `SINE`/`Cosine` `safeZoneAdjustment` and `DiscoverSquashAnalysis` check
  `Number.isFinite` first, `GradientBlocking` samples a fixed finite grid, and
  `GradientDepthProbe` reached the throwing class `derivative` in the base too.
- **`unSquash` keeps WASM's non-finite behaviour.** Only the base `TAN.unSquash`
  threw, and no production path called it. Production `toValue`
  (`src/propagate/BackPropagation.ts`) already called the WASM `unSquash` before
  #4297, so a throw there would change existing production behaviour, not
  restore it.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@b0a370657d84 — since
  2026-12-15T23:10:39Z (issue opened) — 2 overlapping, 0 cited by an owner, 1
  delivered by this issue — INCOMPLETE. Classification: **partially
  superseded**. #4297 (`9b70bc9cdb1a`) delivered the deletion and the caller
  moves. Read through `gh api`: `393732ead46d` (#4300) only drops two
  `createBackPropagationConfig` options in `GradientDepthProbe.ts`, and
  `d905e5d14f4c` (#4299) adds the score-formula export to
  `WasmStandaloneFunctions.ts`. Neither contradicts this issue. The INCOMPLETE
  entries are neat-core files and expressions, not paths in this repository. I
  queried `src/wasm/ActivationMethods.ts` and `INTENT.md` myself: only
  `9b70bc9c` touched them since the issue opened (no `INTENT.md` commits).
- The full gate needs native `rust_scorer` and `libneat_ai_backpropagation`,
  which this host lacks. Both were built from shallow clones of
  `stSoftwareAU/NEAT-AI-scorer` and `stSoftwareAU/NEAT-AI-Backpropagation`
  outside the repository and passed with `--rust-scorer-bin` and
  `NEAT_AI_BACKPROP_LIB_PATH`. The discovery library was skipped
  (`--skip-discovery`).

## Evidence

Backend change; no UI files.

```mermaid
flowchart LR
    C[TypeScript callers] -->|name, x| B["@wasm/ActivationMethods.ts"]
    B -->|"derivative, x non-finite"| E[throw ActivationError NON_FINITE_INPUT]
    B -->|"squash, x non-finite"| Z["squash as 0 (StdInverse: ±Infinity 0, NaN throws)"]
    B -->|finite x| W[neat-core WASM]
```

- Before the guards (the guard lines commented out), the three test files went
  `61 passed | 48 failed`. That covers the 42 derivative throw tests, the reason
  test, the finiteness tests for LOGISTIC, ReLU6, TANH and GAUSSIAN, and "ReLU -
  edge cases". With the squash guard alone removed, all 8 new exact-value tests
  in `EdgeCases.ts` failed. With the guards in, everything passes.
- StdInverse: with the old routing restored (`stdInverseSquash(0)` for a
  non-finite input), "StdInverse: +/-Infinity squashes as 0, not as the 1/0
  pole" fails. With a blanket `0` for every non-finite input, "StdInverse: NaN
  throws ActivationError (NON_FINITE_RESULT)" fails. With the fix both pass.
- The CHANGELOG #4295 entry now also names the three other values that differ
  from the removed classes: SOFTMAX `calculateError`, the TAN `unSquash`
  non-finite result, and the Mish/Swish/GELU tails (#4296).
- Measured with the bridge itself: at `b0a37065` (no guard) and at the head,
  every scalar squash on NaN, ±Infinity and 0. At the head every non-finite
  result equals `squash(0)`, except StdInverse, which gives 0 for ±Infinity and
  throws for NaN.
- Issues cited: #4295: Delete the TypeScript squash, derivative and unSquash
  maths; call neat-core through WASM. #4296: neat-core calculateError returns 0
  or the ±100 clamp in Mish/Swish/GELU deep-negative tails (open).

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — No file under `src/methods/activations/types/` implements squash,
  derivative or unSquash maths. — evidence: delivered by #4297 (`9b70bc9c`). No
  class under `src/methods/activations/types/` defines `squash`, `derivative` or
  `unSquash` at the head; the StdInverse f64 maths lives in the bridge, as the
  issue's step 2 allows. — reviewer: met
- **met** — `grep -rn "\.squash(\|\.derivative(\|\.unSquash(" src` finds only
  WASM bridge calls. — evidence: the grep on the head returns no hits —
  reviewer: met
- **partial** — Activation and discovery tests pass with unchanged expected
  values; `./quality.sh` passes. — evidence: every file in
  `test/methods/activations`, `test/wasm`, `test/discovery` and
  `test/propagate/ToValue.ts` passes on the working tree (exit 0);
  `./quality.sh` passed on `048f0c85`;
  `test/methods/activations/ActivationErrorIntegration.ts`,
  `test/methods/activations/EdgeCases.ts`, `test/methods/activations/ReLU.ts`
  restored with base expected values — reviewer: partial — reason: blocked:
  stSoftwareAU/NEAT-AI#4296 — the Mish/Swish/GELU deep-tail `calculateError`
  cases removed by #4297 wait on that open neat-core fix. SOFTMAX
  `calculateError(0.2, 1, 0)` stays 5.0 (base 0.8), and `TAN.unSquash`
  non-finite returns 0 instead of the base throw, for the reasons in Essential
  Design Decisions. `./quality.sh` has not been re-run on this commit.
- **met** — `squash("StdInverse", NaN)` keeps the base's `ActivationError`
  (`NON_FINITE_RESULT`) — evidence: `src/wasm/ActivationMethods.ts` sends only
  ±Infinity to 0 by way of `stdInverseSquash`; NaN reaches
  `ActivationRange.limit` unchanged — reviewer: met

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — principles 4/7 and the AGENTS.md "Scalar activation maths"
  exception list: the non-finite `squash` guard is TypeScript behaviour that was
  not documented — evidence: `src/wasm/ActivationMethods.ts` — reason: fixed in
  this diff. The guard is input handling, never a finite result. AGENTS.md now
  lists both bridge guards beside the StdInverse exception. The doc comment and
  CHANGELOG list the squashes whose pre-#4297 non-finite value differed.
- **violation** — an expectation that holds without its code: the restored
  finiteness test passes for ReLU, STEP, Exponential and SQUARE with the guard
  removed — evidence: `test/methods/activations/EdgeCases.ts` — reason: fixed in
  this diff. An exact-value test per squash was added, and all 8 cases fail with
  the guard removed.
- **clean** — typed errors from `src/errors/`, no `console.*` or `@std/log`, no
  timing APIs or `Deno.env` mutation in tests, behaviour-only assertions
  (principle 3), Australian English, NEAT/NEAT-AI naming, UUID and
  semantic-version invariants untouched. The reviewer found no rule the
  standards mark as enforced by review only. This repository has no
  `CODING-STANDARDS.md`, so the reviewer used `docs/ENGINEERING_PRINCIPLES.md`
  and `AGENTS.md`.

## Test Plan

- `test/methods/activations/ActivationErrorIntegration.ts`: restored the base
  `derivative(NaN | Infinity | -Infinity)` → `ActivationError` tests for the
  same 14 squashes, and the reason test (`NON_FINITE_INPUT`, activation `ReLU`),
  now through the bridge. Added an allowed control: `derivative(name,
  0.5)` is
  finite for the same names. The registry tests are unchanged.
- `test/methods/activations/EdgeCases.ts`: restored the base "squash handles
  non-finite inputs gracefully" block for the same 8 squashes, and added "a
  non-finite input squashes as 0" with exact values: LOGISTIC 0.5; ReLU, ReLU6,
  TANH, STEP and SQUARE 0; GAUSSIAN and Exponential 1. Added "every scalar
  squash but StdInverse squashes a non-finite input as 0", which checks
  `squash(name, x) === squash(name, 0)` for every scalar squash, and split for
  StdInverse into "+/-Infinity squashes as 0, not as the 1/0 pole" and "NaN
  throws ActivationError (NON_FINITE_RESULT)", which asserts the reason and the
  message `StdInverse: Activation NaN is not finite, rawInput: NaN`. The
  `StdInverse` class doc comment now says ±Infinity squashes to 0 and NaN
  throws.
- `test/methods/activations/ReLU.ts`: restored `squash(ReLU, Infinity) ≈ 0`.
  This PR removes no assertion.
- `./quality.sh --skip-discovery --rust-scorer-bin=<built rust_scorer>` with
  `NEAT_AI_BACKPROP_LIB_PATH` set, on `048f0c85`: exit 0,
  `ok | 9819 passed (2 steps) | 0 failed | 45 ignored (11m56s)`.

- After the StdInverse NaN fix: `deno test --parallel` over every file in
  `test/methods/activations`, `test/wasm`, `test/discovery` and
  `test/propagate/ToValue.ts` exits 0; `EdgeCases.ts` alone is
  `ok | 67 passed | 0 failed`. The full `./quality.sh` was not re-run on this
  commit; the worker re-runs it.

Not checked: the discovery GPU library lane (`--skip-discovery`), and the
issue's suggested before/after `DiscoverSquashAnalysis.ts` comparison on a
fixture creature. That comparison is about #4297's change, and this PR does not
touch `DiscoverSquashAnalysis.ts`.
