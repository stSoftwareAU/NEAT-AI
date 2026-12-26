## Summary

Both real-engine CI lanes now skip Deno/WASM setup, Rust builds, library checks
and integration tests for verified Markdown-only PRs. A shared Bash detector
keeps uncertain comparisons on the full execution path. Closes #4408.

## Spec

### Intent and Rationale

- Markdown-only changes cannot change these engine contracts. Skipping heavy
  steps inside each job preserves required check results and unfiltered
  triggers.
- Coverage remains unchanged because its tests check documentation too.

### Essential Design Decisions

- `scripts/ci-docs-only.sh` owns classification for both lanes. Checkout fetches
  full history; the detector verifies both PR commits and a unique merge base.
- Only a successful, non-empty merge-base-to-head diff containing exclusively
  case-sensitive `.md` paths sets `docs_only=true`. NUL delimiters preserve
  unusual filenames; disabled rename detection checks both endpoints.
- Manual events, missing or invalid commits, shallow history, empty diffs,
  unavailable merge bases and failed diffs retain heavy work. Comparison faults
  emit warnings. Conditions use `!= 'true'` so an absent output cannot skip
  work.
- Job names, draft handling, milestones, permissions and engine pins are
  preserved. Full-history checkout adds fetch work even to Markdown-only runs.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@8a7dc81160a0 — since
  2026-12-25T09:01:18Z (issue opened) — NOT verified: `coverage.yaml` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked
- Classification: actionable. Checked the full workflow paths and `INTENT.md`
  through `gh api`: neither target workflow nor `INTENT.md` changed since issue
  creation; `INTENT.md` is absent on Develop. Read overlapping commit
  `cfaea6f1e86bb2fa2d6783b951ba235cbd438ab9` and PR #4430: they narrow token
  permissions and do not contradict this change.
- The container lacks `rust_scorer`; the full quality gate stops at preflight.

## Evidence

CI and shell configuration only; no visual surface changed.

```mermaid
flowchart TD
    A[Checkout full history] --> B[Shared Bash detector]
    B --> C{Verified non-empty Markdown-only PR diff?}
    C -- Yes --> D[Skip heavy steps; job succeeds]
    C -- No or uncertain --> E[Deno/WASM setup and real-engine checks]
```

- #4408: 🟢 Skip the heavy steps of the real-engine CI lanes on docs-only PRs.
- Before implementation, both new workflow checks failed against the original
  YAML for missing history, detector and conditions; the 13 existing checks
  passed. The initial detector suite failed because the new script was absent.
- The final detector suite runs real Git commands in disposable repositories,
  including an intentionally removed tree object to exercise a real diff
  failure. No timing assertions or mocked Git output are used. No runtime saving
  is claimed.

## Test Plan

- `test/ci/DocsOnlyDetector.ts`: 13 passing cases cover additions, mixed paths,
  Markdown/code deletions, renames in both directions, Markdown renames, spaces,
  tabs, quotes and newlines, uppercase extensions, divergent branches, manual
  events, missing/invalid commits, empty diffs, unrelated history, shallow
  clones and a failed diff. Supported Markdown comparisons provide positive
  controls.
- `test/ci/DiscoveryGpuOffWorkflow.ts` and `test/ci/NativeBackpropWorkflow.ts`:
  added parsed-YAML validation using `test/ci/helpers/DocsOnlyWorkflow.ts`. Both
  real files pass; negative fixtures reject shallow checkout,
  missing/late/conditional/wrong detectors, missing event or SHA wiring, unsafe
  conditions and each individual ungated heavy step. A block-scalar-style
  trailing newline in the detector command remains accepted. Existing assertions
  are retained; no behaviour protection was removed.
- `deno test -A test/ci/*.ts`: 508 passed, 0 failed.
- Targeted `deno lint` and type checks passed. `actionlint` on both workflows,
  `shellcheck scripts/ci-docs-only.sh`, `bash -n scripts/ci-docs-only.sh` and
  `git diff --check` passed.
- `./quality.sh`: failed at preflight with
  `Native rust_scorer is required (quality.sh default) but was not found.` The
  full test suite did not run.
- `./quality.sh --skip-tests --skip-discovery`: passed, including formatting,
  lint, shell validation, repository type checks and WASM sync.

### Deno regression avoided

- Tests use the repository's Deno tooling and existing standard-library imports.

## Merge verification

Actual GitHub Actions execution is pending; this run did not push the branch.

Skipped or unverified: full quality execution beyond the missing-scorer
preflight, native Discovery builds, and hosted Actions execution. No other known
implementation risks remain.
