## Summary

`normaliseCreatureExport` recursed into `memetic.ancestry` with no depth limit,
and `importCheckpoint` runs it on untrusted checkpoint JSON before
`Creature.fromJSON` truncates the chain. A small crafted checkpoint therefore
failed with a stack-overflow `RangeError`. The walk now stops
`DEFAULT_ANCESTRY_DEPTH` (3) levels below the root, the same bound the load path
applies.

Closes #4412

## Spec

### Intent and Rationale

- The bound sits in the walk itself (`normaliseMemeticData`), so it covers both
  `importCheckpoint` and direct callers of the public `normaliseCreatureExport`
  and `normalised`.
- It reuses the existing `DEFAULT_ANCESTRY_DEPTH` constant, so this walk and the
  load path cannot drift apart.

### Essential Design Decisions

- Levels below the cap are left as they arrived rather than deleted.
  `truncateAncestryDepth` in `src/creature/CreatureSerialization.ts` already
  owns truncation and drops them on load.
- `remainingDepth` is a required parameter, so a new caller cannot omit the
  bound by accident.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@90bec5eccbe2 — since
  2026-12-25T14:10:29Z (issue opened). The worker's check was unverified, so
  commits since then were listed through the API for both source files the issue
  names, `src/creature/CreatureSerialization.ts`,
  `src/blackbox/MemeticInterface.ts`, both named test files and `INTENT.md`:
  none found, and the repository has no `INTENT.md`. Classification:
  **actionable**.
- On this host a plain `deno run` of the unfixed walk passed at 3,996 levels and
  overflowed at 4,093. The tests use the 10,000 levels the issue asks for.

## Evidence

Backend-only change; no UI file is touched.

**Regression tests**

- `test/creature/MemeticAncestryDepth_test.ts::importCheckpoint - deeply nested memetic ancestry imports, truncated to the cap`
- `test/creature/MemeticAncestryDepth_test.ts::normaliseCreatureExport - converts ancestry to the cap and leaves deeper levels as they arrived`

Both failed with `RangeError: Maximum call stack size exceeded` when
`src/architecture/NormaliseCreatureExport.ts` was restored to the base version,
and both pass at the head.

**Original trigger closed.** The original input, a checkpoint whose
`creature.memetic.ancestry` is nested thousands of levels deep, now imports
successfully with three ancestry levels retained. `normaliseMemeticData` is the
only recursive function in the file and its only recursive call passes
`remainingDepth - 1` behind a `remainingDepth > 0` check, so recursion is at
most three levels below the root whatever the input. No equivalent bypass
exists: the starting depth is a constant, not read from the JSON; every array
element takes the same bounded call, so a wide or branching `ancestry` cannot
add depth; and after this walk `importCheckpoint` either drops `memetic` (the
remap path) or hands it to `Creature.fromJSON`, which truncates before it walks
or clones.

## Test Plan

- Added the two tests above to `test/creature/MemeticAncestryDepth_test.ts`,
  renamed from `MemeticAncestryDepth.ts` because the security-fix gate runs only
  `*_test.*` and `*.test.*` files. The timing entry in
  `scripts/test-timings.json` moved with it; no existing test was edited. The
  first asserts the imported chain depth and the converted biases at the root
  and at the deepest retained level. The second asserts that level 3 is
  converted and level 4 is untouched, which pins the boundary on both sides.
  Result: 6 passed, 0 failed.
- `./quality.sh --lint-only` and `./quality.sh --check-only`: passed.
- Existing tests that mention memetic data, checkpoints or the callers of
  `normaliseCreatureExport` (142 files): 833 passed, 10 failed. All 10 failures
  are `RustTrainDirError: trainDir requires libneat_ai_backpropagation`, a
  native library this container lacks. The same 10 fail with the base version of
  the source file.
- The full `./quality.sh` did not run: its pre-flight stops with "Native
  rust_scorer is required (quality.sh default) but was not found".

<!-- vibe-quality-gate-skipped reason="quality.sh pre-flight requires the native rust_scorer binary, which is absent on this host; lint-only, check-only and the 142 related test files were run instead" -->

**Not checked:** the full test suite and the native training tests, for the
reasons above. No other known risk remains.
