## Summary

Use `scripts/gitleaks-scan.sh` as the sole scanner in the quality job. Remove
licence detection, the licensed action and `GITLEAKS_LICENSE`, so non-draft PRs
use the full reachable commit range, including merge diffs and commits beyond
30. Update security documentation and workflow execution tests.

Closes #4423

## Spec

### Intent and Rationale

- The pinned action excludes merges and derives endpoints from one PR-commits
  request without pagination. Reusing the existing CLI removes that separate
  path.
- Preserve draft handling, manual runs, checkout history and credential
  isolation.

### Essential Design Decisions

- `scripts/gitleaks-scan.sh` owns scanning. Reachable endpoints select
  `base..head` with first-parent merge diffs; absent or unreachable endpoints
  select the working tree. Scanner logic and download pins are unchanged.
- Validate parsed YAML and execute its shell body unchanged with a scanner stub.
  Require one unconditional CLI step, both endpoints, and propagation of clean,
  leak and scanner-error exits. Reject licensed actions and licence references.
- Remove the obsolete action-specific pin tests and their unused helpers;
  `test/ci/WorkflowActionPinning.ts` retains generic SHA/tag protection.
- A local cspell exception recognises the two Bash startup-control flag words
  that caused the earlier pre-push failure. The flags are retained.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@824d8cb7e7df — since
  2026-12-26T12:08:08Z (issue opened) — 7 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE: `base..head` is named without a
  directory and is not a file at the root of Develop, so it was not checked;
  `quality.yml` is named without a directory and is not a file at the root of
  Develop, so it was not checked; `src/gitleaks.js` is not a file at that path
  on Develop and no commit since the issue was opened touched it, so it was not
  checked
- Classification: **actionable**. Reviewed the seven commits and their PRs:
  4060e6eddbb6/#4419, 7fee87da8897/#4444, 8f078a1f59ac/#4443,
  5c902f80d280/#4439, 0058a307547f/#4437, 89d142510f6e/#4424 and
  da952b663724/#4426. They preserve this issue's scanner replacement and the
  isolated push credential. The merge-diff flag supplied by #4424 stays in use.
- Resolved incomplete checks through the commits API for
  `.github/workflows/quality.yml`, the named tests, the scanner and `INTENT.md`.
  Workflow history lists #4419; the named tests have no intervening changes.
  `INTENT.md` has empty history and its contents request returns HTTP 404.
  `base..head` denotes a Git range; the action's pinned upstream
  `src/gitleaks.js` confirms the merge exclusion and single commits request.
  Merged current Develop without conflicts before validation.
- Live Actions execution was not reproduced. Local real Gitleaks 8.30.1 detects
  a synthetic marker introduced at commit 31 and removed at commit 32; scanning
  only the first 30 returns exit 0, while the full range returns exit 1.

## Evidence

Workflow/CLI change only; no visual surface.

```mermaid
flowchart LR
    Q[Non-draft PR or manual quality job] --> C[Single CLI scanner]
    C --> R{Reachable PR endpoints?}
    R -- Yes --> H[Full base..head history including merge diffs]
    R -- No --> T[Working tree scan]
```

- #4423: Licensed gitleaks action skips merge commits and anything past a pull
  request's first 30 commits.
- `test/ci/QualityGitleaksFallback.ts::quality.yml runs one unconditional CLI scanner with PR endpoints`
  fails against current Develop's workflow with
  `gitleaks licence references are forbidden` and passes with this workflow.
- The history stub mirrors Gitleaks 8.30.1's
  [NewGitLogCmdContext](https://github.com/gitleaks/gitleaks/blob/v8.30.1/sources/git.go):
  `git log -p -U0` plus split log options. It detects a synthetic marker rather
  than implementing Gitleaks rules. The separate real-scanner experiment above
  checks the removed-leak case without a stub.

## Test Plan

- [x] Preserve checkpointed implementation and merge current Develop.
- [x] Revalidate intent and resolve the earlier spelling failure.
- [x] Run focused regression and static checks.
- [x] Attempt the full gate and record the native preflight failure.
- `deno test -A test/ci/QualityGitleaksFallback.ts test/scripts/GitleaksScanScript.ts test/ci/WorkflowActionPinning.ts test/ci/QualityWorkflowPatIsolation.ts test/ci/QualityWorkflowPushCredentials.ts test/ci/WorkflowPersistCredentialsFalse.ts`:
  **77 passed, 0 failed**.
- `test/ci/QualityGitleaksFallback.ts`: obsolete complementary licence-state
  assertions are replaced by one unconditional-scanner contract, as requested.
  Job-level secret isolation remains protected. Positive controls cover block,
  continued and correctly separated folded commands, comments and equivalent
  commands without an explicit shell prologue. Negative cases cover skipped or
  repeated scans, masked leak/error exits, licence references, incorrect
  endpoints, duplicate/missing scanners and malformed YAML structure. A long
  whitespace input with an extra argument is refused.
- Workflow corpus: the validator polices `.github/workflows/quality.yml` only.
  Base: one correct rejection; head: accepted; zero false positives or false
  negatives in those file verdicts. Markdown archives are outside its YAML
  scope. Positive and negative YAML fixtures pass their expected outcomes.
- Removed `test/ci/GitleaksActionPin.ts`: the licensed action and its helper
  consumers are gone. Its action-specific runtime and pin assertions are
  obsolete under the requirement to delete the licensed step. The unchanged
  generic action-pin tests pass for remaining workflow and composite actions.
- `test/scripts/GitleaksScanScript.ts`: retained merge-only secrets, reachable
  ranges, whole-tree fallbacks, leak exits, executable and checksum protection.
  Added clean/removed-leak 32-commit cases running the workflow's CLI command
  and scanner-error exit 2. These history cases pass on base's existing CLI; the
  base-failing workflow contract proves the routing change.
- Credential isolation, local synthetic push authentication and checkout
  credential protection pass in the existing suites named in the command.
- `deno test -A test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts`:
  **24 passed, 0 failed**.
- Targeted `deno fmt --check`, `deno lint`, `deno check`, cspell with
  `docs/cspell.json`, `actionlint .github/workflows/quality.yml`, `bash -n` and
  `git diff --check`: **passed**. Active documentation has no stale licensed
  scanner/fallback description; earlier archived summaries remain historical.
- `timeout 1080 ./quality.sh < /dev/null`: **failed at preflight** with
  `Native rust_scorer is required (quality.sh default) but was not found.` The
  supported PATH, sibling checkout and cargo-bin locations lack it; a broader
  container search also found no binary. No full-suite pass is claimed. Resume
  with `./quality.sh --rust-scorer-bin=/path/to/rust_scorer < /dev/null` after
  provisioning the required native scorer.

## Merge verification

CI and code review remain pending. Not checked: live GitHub Actions execution
and full quality checks/tests after the native preflight refusal. Remaining
risk: full-suite integration is unverified. Push and PR creation belong to the
completion phase.
