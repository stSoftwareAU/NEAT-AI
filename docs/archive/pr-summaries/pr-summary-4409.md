## Summary

Added the official workflow dependency lockfile and online verification to the
Actionlint job, preserving existing action and reusable-workflow SHA pins.
Documented maintenance commands and extended the workflow validator.

Closes #4409

## Spec

### Intent and Rationale

- The lockfile adds provenance checks for supported direct and transitive action
  dependencies alongside the existing SHA-pinning checks.

### Essential Design Decisions

- Use CLI v0.5.1 with `--no-narrow` to retain SHA references. The release was
  published on 19 November 2026, outside the 24-hour minimum age.
- `--ignore-local-actions` preserves the local setup action. Reusable workflows,
  local action dependencies and container images retain their separate coverage
  limitations; SHA checks remain required. Existing CLI warnings are non-fatal.
- Verification uses the read-only job token, runs across the workflow directory,
  and propagates failures. Existing PR/milestone triggers and draft handling
  stay in place.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@8a7dc81160a0 — since
  2026-12-25T09:01:20Z (issue opened) — 1 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE: `.github/workflows/actions.lock` is not
  a file at that path on Develop and no commit since the issue was opened
  touched it, so it was not checked
- Classification: **actionable**. Read commit `8a7dc81160a0` and PR #4428
  through `gh`. Completed the missing lockfile history query: empty. `INTENT.md`
  also has empty history for this window and returns 404 on Develop. PR #4428's
  stronger reusable-workflow pinning remains intact.
- The precompiled CLI download returned `Forbidden`. Generation and real-tool
  checks used the official v0.5.1 source at
  `d68b1a345a0aa02cf870cd0e0d78418d492d280d`, built outside this checkout with
  dependencies checked out at their declared versions. CI installation follows
  the official documented command; it has not run on GitHub here.
- Full-suite validation used locally built native prerequisites, including the
  backpropagation revision pinned by native CI,
  `39ff513cf37cfa3699f8d68fb1a8a6c0e4a63fb9`.

## Evidence

CI configuration only; no visual surface changed.

- [Official CLI release and documentation](https://github.com/github/gh-actions-lock/tree/v0.5.1)
  establish installation, authentication, modes and coverage limitations.
- Generated lockfile records 20 direct actions and four additional transitive
  actions. The reusable-workflow-only file has an empty dependency list.
- Online verification returned 0 for the valid workflow set. Temporary copies
  with an added, unlocked workflow and with a missing lockfile each returned 1
  with `Not pinned` findings. File snapshots confirmed verification wrote
  nothing.
- CLI warnings identify six local-action calls, existing bare SHA references and
  three upstream container images without digest pins. These limits are
  documented rather than treated as lockfile coverage.

```mermaid
flowchart LR
    PR[Pull request] --> L[Actionlint]
    L --> I[Install pinned CLI]
    I --> V[Verify lockfile and upstream metadata]
    V --> F[Fail on stale or missing entries]
    PR --> P[Existing SHA-pinning tests]
```

## Test Plan

- `test/ci/ActionlintWorkflow.ts`: retained existing assertions and added parsed
  YAML validation with block/folded commands and negative fixtures for missing
  steps, floating installation, offline/scoped verification, missing flags,
  wrong order, suppressed failures, conditional steps and token permissions. The
  live workflow test failed before implementation. A boolean `if: false` fixture
  also failed before changing the validator to reject any step condition.
- Validator corpus: the base workflow was rejected for missing installation and
  verification; the final workflow is accepted. Positive/negative fixtures have
  zero unexpected acceptances or rejections. Markdown archives and TypeScript
  source are not inputs to this YAML contract validator.
- Final focused command:
  `deno test -A test/ci/ActionlintWorkflow.ts test/ci/WorkflowActionPinning.ts test/scripts/FormatConsistency.ts`
  — **24 passed, 0 failed**. No existing behaviour assertion was removed.
- `deno lint` and `deno check` on the modified test module, `actionlint` across
  workflows, and repository-wide `deno fmt --check` — **passed**.
- Latest full `./quality.sh` run with explicit native prerequisite paths:
  **9,935 passed, 1 failed, 45 ignored**. Its sole failure was formatting in
  `CONTRIBUTING.md`, edited during the run. Formatting was corrected and both
  `test/scripts/FormatConsistency.ts` tests passed in the final focused run. The
  final validator refinement also passed that run. No fourth full-gate attempt
  was started because of the three-attempt cap.

## Merge verification

- Pending: clean combined full-gate run after the final fixes, and GitHub CI.
- Not checked: optional Discovery-library verification (library absent), and
  dependencies excluded by the CLI's documented coverage limits.
