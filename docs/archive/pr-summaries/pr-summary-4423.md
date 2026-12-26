## Summary

Use `scripts/gitleaks-scan.sh` as the sole scanner in the quality job, without
licence detection, the licensed action or `GITLEAKS_LICENSE`. This covers the
full PR range, including merge diffs and commits beyond the first 30.

Closes #4423

## Spec

### Intent and Rationale

- The pinned action excludes merges and derives its endpoints from one
  PR-commits request without pagination. Reusing the existing CLI removes that
  separate scan path and its licence dependency.
- Draft handling, manual execution, checkout history, permissions and the
  isolated push credential remain as before.

### Essential Design Decisions

- `scripts/gitleaks-scan.sh` owns scanning: reachable endpoints select the full
  `base..head` history with first-parent merge diffs; missing or unreachable
  endpoints select the working tree. Its scanner logic and download pins are
  unchanged.
- The workflow contract validates parsed YAML, requires a single unconditional
  CLI step with both PR endpoints, and rejects licence references and licensed
  actions. Its parsed shell command runs unchanged against a scanner stub to
  verify one scan of the target and propagation of clean, leak and error exits.
- Retire the action-specific pin tests and their unconsumed helpers. Generic
  SHA/tag protection remains in `test/ci/WorkflowActionPinning.ts`.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@7fee87da8897 — since
  2026-12-26T12:08:08Z (issue opened) — 7 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE: `base..head` is named without a
  directory and is not a file at the root of Develop, so it was not checked;
  `quality.yml` is named without a directory and is not a file at the root of
  Develop, so it was not checked; `src/gitleaks.js` is not a file at that path
  on Develop and no commit since the issue was opened touched it, so it was not
  checked
- Classification: **actionable**. Reviewed all seven commits and associated PRs
  through the API: 4060e6eddbb6/#4419, 7fee87da8897/#4444, 8f078a1f59ac/#4443,
  5c902f80d280/#4439, 0058a307547f/#4437, 89d142510f6e/#4424 and
  da952b663724/#4426. None contradicts this change; #4424 already supplies the
  CLI merge coverage retained here.
- Resolved incomplete checks using `.github/workflows/quality.yml`: its API
  history since issue creation lists #4419 only. `base..head` is a Git range;
  `src/gitleaks.js` belongs to the upstream action. Read that file at pinned
  revision e0c47f4f8be36e29cdc102c57e68cb5cbf0e8d1e and confirmed both
  exclusions. No current `INTENT.md` is tracked; its API history query was
  empty.
- Live GitHub Actions reproduction was not performed. Local Gitleaks 8.30.1
  confirmed that a truncated first-30 range misses the synthetic leak while the
  full 32-commit range detects it.

## Evidence

Workflow/CLI change only; no visual surface.

```mermaid
flowchart LR
    Q[Non-draft PR or manual quality job] --> C[Single CLI scanner]
    C --> R{Reachable PR endpoints?}
    R -- Yes --> H[Full base..head history including merge diffs]
    R -- No --> T[Working tree scan]
```

- `test/ci/QualityGitleaksFallback.ts` failed against the unchanged workflow
  with `gitleaks licence references are forbidden`; it passes after the change.
- Local real-scanner experiment used 32 commits and a synthetic rule: marker
  added at commit 31, removed at commit 32. Truncated first-30 range: exit 0;
  full range through the script: exit 1; clean first-30 control: exit 0.
- The history stub mirrors Gitleaks 8.30.1's
  [NewGitLogCmdContext](https://github.com/gitleaks/gitleaks/blob/v8.30.1/sources/git.go):
  `git log -p -U0` plus split log options. It detects a synthetic marker rather
  than implementing Gitleaks rules.
- #4423: Licensed gitleaks action skips merge commits and anything past a pull
  request's first 30 commits.

## Test Plan

- Final targeted command:
  `deno test -A test/ci/QualityGitleaksFallback.ts test/scripts/GitleaksScanScript.ts test/ci/WorkflowActionPinning.ts test/ci/QualityWorkflowPatIsolation.ts`
  — **53 passed, 0 failed**.
- `test/ci/QualityGitleaksFallback.ts`: replaced complementary licence-state
  assertions and their condition evaluator because the issue requires deleting
  both paths in favour of one scanner. Retained job-level secret isolation.
  Fixtures cover conditional steps/shell commands, duplicate/missing scanners,
  licensed actions (plain/folded YAML), licence env/expressions/detection,
  incorrect endpoints, ignored failures, wrong jobs and malformed structure.
  Positive controls cover block commands, escaped line continuations, folded
  commands with an explicit separator, comment blocks and equivalent commands
  without the explicit `set` prologue. A 100,000-space input with an extra
  argument is rejected.
- Verifier finding 1: reproduced the folded-command acceptance defect with a
  regression that failed with `Expected function to throw` against the old
  validator. Replaced whitespace-token equality with execution of the parsed
  shell body in a temporary directory, using a stub at
  `scripts/gitleaks-scan.sh`. Persisted results prove exactly one scan with the
  target and PR endpoints; clean (0), leak (1) and scanner-error (2) exits must
  propagate. The formerly accepted folded fixture now fails because no scan
  occurs. Additional regressions reject an unescaped line break, repeated scans,
  masked leaks and masked scanner errors.
- Workflow corpus: this gate polices `.github/workflows/quality.yml` only. Base:
  one correct rejection; head: accepted; 0 false positives and 0 false negatives
  in those file verdicts. Markdown archives are outside its YAML scope. The
  positive and negative YAML fixture expectations above also pass; the folded
  fixture that skips scanning is now a negative control.
- Removed `test/ci/GitleaksActionPin.ts`: the action and all helper consumers
  are gone. Its major-version/runtime checks are obsolete under the issue's
  instruction to “delete the licensed step”. The existing generic action pinning
  suite still checks remaining workflow SHA pins and tag comments.
- `test/scripts/GitleaksScanScript.ts`: retained the merge-only regression,
  reachable range, whole-tree fallbacks, leak exit, executable and checksum
  checks. Added clean/removed-leak 32-commit cases running the workflow's own
  CLI command, plus scanner error exit 2. History tests are green on base's
  existing CLI; the red workflow contract proves the changed routing.
- Formatter, Deno lint/type checking, `bash -n`, `git diff --check` and
  `actionlint .github/workflows/quality.yml`: passed. Active documentation
  search found no stale licence/fallback description after these edits;
  historical summaries remain historical records.
- `timeout 240 ./quality.sh < /dev/null`: **failed before checks/tests** with
  `Native rust_scorer is required (quality.sh default) but was not found.` No
  full-suite pass is claimed. The environment needs the native scorer on PATH or
  `--rust-scorer-bin=/path/to/rust_scorer` before resuming the gate.

## Merge verification

- CI and independent review are pending.
- Not checked: live GitHub Actions execution and the full quality suite, blocked
  by the missing native scorer. Remaining implementation risks: none identified
  by the targeted checks.
