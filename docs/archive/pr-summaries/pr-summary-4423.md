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
- Keep draft handling and full history. The quality job checks out the PR head
  SHA only on pull requests. Manual runs use the dispatch revision without PR
  input. The privileged push job stays separate.

### Essential Design Decisions

- `scripts/gitleaks-scan.sh` owns scanning. Reachable endpoints select
  `base..head` with first-parent merge diffs; absent or unreachable endpoints
  select the working tree. Download pins are unchanged.
- Validate parsed YAML and execute its shell body unchanged with a scanner stub.
  Require one unconditional CLI step, both endpoints, and propagation of clean,
  leak and scanner-error exits. Reject licensed actions and licence references.
- Remove the obsolete action-specific pin tests and their unused helpers;
  `test/ci/WorkflowActionPinning.ts` retains generic SHA/tag protection. Remove
  the unused action from the quality workflow dependency list and the
  corresponding pin from `actions.lock`.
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

The following command passed all 111 tests with zero failures.

```bash
deno test -A test/ci/Quality*.ts test/scripts/GitleaksScanScript.ts \
  test/ci/WorkflowActionPinning.ts test/ci/WorkflowPersistCredentialsFalse.ts \
  test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts
```

- The base required complementary licensed and unlicensed scanner steps.
  Removing the licensed step makes that routing obsolete.
  `test/ci/QualityGitleaksFallback.ts::quality.yml runs one unconditional CLI scanner with PR endpoints`
  covers the remaining scan and exit propagation.
  `test/ci/QualityGitleaksFallback.ts::quality.yml keeps secrets out of job-level env`
  covers credential isolation.
- The removed `test/ci/GitleaksActionPin.ts` checked the licensed action's
  runtime and pin. That action no longer runs.
  ``test/ci/WorkflowActionPinning.ts::every workflow `uses:` is pinned to a 40-char commit SHA (Issue #2696)``
  covers the remaining action pins.
  `test/scripts/GitleaksScanScript.ts::gitleaks-scan.sh downloads and runs a release whose checksum matches`
  covers the CLI download.
- The scanner suite exercises merge-only leaks, clean and removed-leak histories
  across 32 commits, working tree scans and scanner errors.
- `test/ci/QualityWorkflowPatIsolation.ts::quality.yml isolates PR head checkout from manual runs`
  failed with the shared checkout and passed with event-specific checkouts.
- Local actionlint passed. A separate YAML comparison found the stale Gitleaks
  reference and confirmed that the updated workflow lists match the remote
  steps, including those reached through local composite actions.

## Merge verification

The full quality gate stopped at preflight because `rust_scorer` was missing.
The pinned `gh-actions-lock` extension download was blocked, so
`bash scripts/actions-lock.sh --verify --no-narrow` could not complete. Hosted
dependency verification and CodeQL analysis remain for CI.
