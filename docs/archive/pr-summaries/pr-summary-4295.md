# PR summary — Issue #4295 (second pass)

## Summary

PR #4297 deleted the TypeScript squash, derivative and unSquash maths and moved
every caller onto the neat-core WASM bridge `src/wasm/ActivationMethods.ts`. Its
one partial criterion was "unchanged expected values". This PR restores two base
contracts the bridge had lost, and the tests #4297 removed with them:

- `derivative(name, x)` throws `ActivationError` (`NON_FINITE_INPUT`) for a
  non-finite `x`, as the removed class methods did. Before this PR the WASM
  kernel returned NaN, 0, 1 or 1000 (TAN) without complaint.
- `squash(name, x)` squashes a non-finite input as 0. Before this PR
  `squash("LOGISTIC", NaN)` returned NaN and `squash("ReLU", Infinity)` returned
  9007199254740991. The removed classes returned a finite value for every
  non-finite input.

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

- **One rule for every squash: a non-finite input is squashed as 0.** The
  removed classes each had their own guard. Most returned 0, or LOGISTIC's and
  SOFTMAX's 0.5, which is `squash(0)`. GAUSSIAN, SELU, LogSigmoid, Exponential
  and Softplus returned a range bound instead, so their result now differs but
  stays finite. No base test pinned those five values, only finiteness. Copying
  each class's guard into the bridge would have put per-class TypeScript
  behaviour back. The rule is documented in AGENTS.md next to the StdInverse
  exception, in CHANGELOG.md and in the `squash` doc comment.
- **The `derivative` throw covers every squash.** In the base only 14 classes
  threw, and ArcTan returned NaN or 0. Every production caller is guarded or
  sends finite values. `SINE`/`Cosine` `safeZoneAdjustment` and
  `DiscoverSquashAnalysis` check `Number.isFinite` first, `GradientBlocking`
  samples a fixed finite grid, and `GradientDepthProbe` reached the throwing
  class `derivative` in the base too.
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
    B -->|"squash, x non-finite"| Z[squash as 0]
    B -->|finite x| W[neat-core WASM]
```

- Before the guards (the guard lines commented out), the three test files went
  `61 passed | 48 failed`. That covers the 42 derivative throw tests, the reason
  test, the finiteness tests for LOGISTIC, ReLU6, TANH and GAUSSIAN, and "ReLU -
  edge cases". With the squash guard alone removed, all 8 new exact-value tests
  in `EdgeCases.ts` failed. With the guards in, everything passes.
- Issues cited: #4295: Delete the TypeScript squash, derivative and unSquash
  maths; call neat-core through WASM. #4296: neat-core calculateError returns 0
  or the ±100 clamp in Mish/Swish/GELU deep-negative tails (open).

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — No file under `src/methods/activations/types/` implements squash,
  derivative or unSquash maths. — evidence: delivered by #4297 (`9b70bc9c`). No
  class under `src/methods/activations/types/` defines `squash`, `derivative` or
  `unSquash` at the head. — reviewer: partial — reason: the reviewer pointed at
  `SOFTMAX.softmaxNormalise`'s `Math.exp`, which is the vector normaliser across
  a layer, not a per-neuron squash. The issue asks to delete the scalar
  `squash`/`derivative`/`unSquash` bodies, and those are gone.
- **met** — `grep -rn "\.squash(\|\.derivative(\|\.unSquash(" src` finds only
  WASM bridge calls. — evidence: the grep on the head returns no hits —
  reviewer: met — reason: the reviewer also noted that step 1's
  `NeuronRecord.ts` `range.limit` caller is deliberately kept (see CHANGELOG.md:
  `limitRange` gives a different recorded error).
- **partial** — Activation and discovery tests pass with unchanged expected
  values; `./quality.sh` passes. — evidence: `./quality.sh` on `048f0c85`;
  `test/methods/activations/ActivationErrorIntegration.ts`,
  `test/methods/activations/EdgeCases.ts`, `test/methods/activations/ReLU.ts`
  restored with base expected values — reviewer: partial — reason: blocked:
  stSoftwareAU/NEAT-AI#4296 — the Mish/Swish/GELU deep-tail `calculateError`
  cases removed by #4297 wait on that neat-core fix. SOFTMAX
  `calculateError(0.2, 1, 0)` stays 5.0 (base 0.8): production always used the
  WASM value. The `TAN.unSquash` non-finite throw is not restored, for the
  reason in Essential Design Decisions.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — principles 4/7 and the AGENTS.md "Scalar activation maths"
  exception list: the non-finite `squash` guard is TypeScript behaviour that was
  not documented — evidence: `src/wasm/ActivationMethods.ts` — reason: fixed in
  this diff. The guard is input handling, never a finite result. AGENTS.md now
  lists both bridge guards beside the StdInverse exception. The doc comment and
  CHANGELOG name the five squashes whose old non-finite value differed.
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
  TANH, STEP and SQUARE 0; GAUSSIAN and Exponential 1.
- `test/methods/activations/ReLU.ts`: restored `squash(ReLU, Infinity) ≈ 0`.
  This PR removes no assertion.
- `./quality.sh --skip-discovery --rust-scorer-bin=<built rust_scorer>` with
  `NEAT_AI_BACKPROP_LIB_PATH` set, on `048f0c85`: exit 0,
  `ok | 9819 passed (2 steps) | 0 failed | 45 ignored (11m56s)`.

Not checked: the discovery GPU library lane (`--skip-discovery`), and the
issue's suggested before/after `DiscoverSquashAnalysis.ts` comparison on a
fixture creature. That comparison is about #4297's change, and this PR does not
touch `DiscoverSquashAnalysis.ts`.
