# PR Summary — Issue #4303

## Summary

NEAT-AI-core now owns the score formula and exports it through the WASM ABI
(NEAT-AI-core #1068). This PR moves the `neatCore` pin from `8650112` to
NEAT-AI-core `8801efd` (Develop) with `./build.sh --rev`, and adds typed
`WasmStandaloneFunctions` wrappers for the new exports. `Score.ts` is not
changed; switching it over is #4304. Closes #4303.

## Spec

### Intent and Rationale

- The score formula should have one owner. Core already had `value_penalty`,
  `magnitude_penalty`, `mean_magnitude_penalty`, `calculate_score` and
  `complexity_penalty`; #1068 exports them, plus `sum_magnitude_penalties` and
  `magnitude_cost`, so NEAT-AI can call them instead of keeping a copy.
- Failures stay loud. A wrapper never returns `undefined` and never computes
  anything in TypeScript.

### Essential Design Decisions

- **New getters in `WasmModuleLoader.ts`** (`getValuePenaltyFn`,
  `getMagnitudePenaltyFn`, `getMeanMagnitudePenaltyFn`,
  `getSumMagnitudePenaltiesFn`, `getCalculateScoreFn`, `getMagnitudeCostFn`) sit
  beside `getComputeScoreComponentsFn` / `getScanMaxWeightFn`. A bundle that
  lacks an export leaves the pointer unset.
- **New wrappers in `WasmStandaloneFunctions.ts`** (`wasmValuePenalty`,
  `wasmMagnitudePenalty`, `wasmMeanMagnitudePenalty`,
  `wasmSumMagnitudePenalties`, `wasmCalculateScore`, `wasmMagnitudeCost`) each
  go through `requireWasm(…, "WasmStandaloneFunctions")`, the same way
  `wasmComputeScoreComponents` does, so a missing bundle or export throws the
  existing named error. No second "bundle missing" error was added. The wrappers
  only marshal arguments: `wasmCalculateScore` takes an object and passes its
  fields in core's order, with a missing `semanticVersion` sent as `null`. A
  core refusal propagates as the `Error` core threw.
- The wrappers are not added to the public `src/wasm/mod.ts` facade. Callers
  inside the library import them from `WasmStandaloneFunctions.ts`, as
  `Score.ts` already does for the score scans.

### New tests

- `test/wasm/WasmScoreFormula.ts`:
  - `wasmMagnitudePenalty` matches every case of
    `test/fixtures/scoring/magnitude-penalty-corpus.json` within the corpus
    tolerance (1e-12), and ignores the sign.
  - `wasmValuePenalty` matches the corpus for the cases up to
    `maxSafeMagnitude`. Above it core's `value_penalty` is the unclamped curve
    (the clamp is `magnitude_penalty`'s job), so those cases are not compared.
  - `wasmCalculateScore` returns a literal worked out by hand in the test from
    literal numbers (`1 - 0.1 - 0.003005 - versionPenalty`): 0.896995 for
    semantic version `4.2.1`, and 0.896994 (the 1e-6 version penalty) for a
    missing, `null` or `3.x` version.
  - Core refusals surface as throws: `wasmMagnitudePenalty(NaN)`,
    `wasmCalculateScore` with a negative error or a non-whole count,
    `wasmValuePenalty` of a negative or non-finite value, and
    `wasmSumMagnitudePenalties` with a NaN.
  - `wasmMeanMagnitudePenalty` skips non-finite values and answers 0 when none
    is finite; `wasmSumMagnitudePenalties` sums weights then biases;
    `wasmMagnitudeCost()` is 100.
- `test/score/ScoreFormulaRequiresWasm.ts` follows the child-process pattern of
  `test/score/ScoreScanRequiresWasm.ts`: a child that imports only the loader
  and the wrapper module (never the auto-init module) proves each of the six new
  wrappers throws an error naming `WasmStandaloneFunctions.<wrapper>` and "never
  initialised", with a positive control that WASM really is unavailable there.

### Pin advance

- `./build.sh --rev 8801efd41f292b321fde7250b9ba8def17ef388a` updated
  `deno.json` (`neatCore.rev`, `neatCore.assetSha256`), `wasm_activation/pkg/**`
  and `src/wasm/WasmBundleSha256.ts`. None of them was edited by hand, and
  `./build.sh --verify-only` passes.
- Core commits since `8650112` are #1061 (`validate_output_weights`, for #4339),
  #1064 (frozen structure rule and refit lever, for #4338) and #1068. Nothing in
  NEAT-AI calls the #1061 or #1064 exports yet.
- `neat-core/tests/golden/` is unchanged between `8650112` and `8801efd`, so the
  compaction fixtures in `test/fixtures/compact-core/` and the expected counts
  in `test/compact/CoreCompactParity.ts` stay as they are. No existing test
  needed a change.

### Undiscoverable Facts

- Core's `value_penalty` answers the unclamped curve above `2^53 - 1` (for
  example 0.99925 at 1e16), whereas TypeScript `valuePenalty` asserts its input
  is at most `Number.MAX_SAFE_INTEGER`. `magnitudePenalty` clamps first, so the
  score is not affected; #4304 should keep that in mind when it swaps the
  bodies.

## Evidence

- Red first: before the wrappers existed, both new test files failed type
  checking because `wasmValuePenalty`, `wasmMagnitudePenalty`,
  `wasmMeanMagnitudePenalty`, `wasmSumMagnitudePenalties`, `wasmCalculateScore`
  and `wasmMagnitudeCost` were not exported. With the wrappers, all 14 cases in
  `WasmScoreFormula.ts` and all 7 in `ScoreFormulaRequiresWasm.ts` pass.
- PR #4348 review verification: `./build.sh --verify-only` passed. The targeted
  command
  `deno test --allow-read --allow-env --allow-run
  test/wasm/WasmScoreFormula.ts test/score/ScoreFormulaRequiresWasm.ts`
  passed (21 passed, 0 failed).
- `./quality.sh < /dev/null` failed at native preflight:
  `Native rust_scorer is required (quality.sh default) but was not found.` The
  full gate did not reach formatting, linting, type-checking or its test suites;
  no full-gate pass is claimed for this review run.

## Review clarification

The two findings at `wasm_activation/pkg/wasm_activation.js:2085` concern
wasm-bindgen's generated cleanup. In `sum_magnitude_penalties`, a throw before
`ptr1` is assigned leaves it undefined; once it is assigned, only the plain
`len1 = WASM_VECTOR_LEN` assignment remains in the try block. Consequently the
last-allocation guard is redundant, but its body cannot evaluate `len1 * 8` with
an undefined length. The earlier `ptr0` guard remains necessary when the second
marshalling call throws.

The generated file is left unchanged to preserve the pinned release artefact.
`build.sh`'s `verify_content_manifest` checks its hash against the committed
manifest. The same last-allocation cleanup pattern occurs in other generated
multi-array bindings, including `compute_score_components`, `scan_max_weight`
and `scan_max_bias`; these remain part of the verified bundle too. No production
behaviour or tests changed.
