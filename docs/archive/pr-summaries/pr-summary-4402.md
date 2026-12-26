# Gitleaks fallback: scan merge commits too

## Summary

The licence-less fallback this issue asks for is already on `Develop`: PR #3962
added it for Issue #3950. It lacked one thing the issue's suggested command has,
`--diff-merges=first-parent`. `git log -p` prints no diff for a merge commit, so
a secret added while resolving a merge was reported as "no leaks found".
`scripts/gitleaks-scan.sh` now passes that flag, and `SECURITY.md` says so.

Making the check required on the rulesets still needs an administrator, so the
issue stays open for that step.

Part of #4402

## Spec

### Intent and Rationale

- Dependabot pull requests get no licence, so the fallback is their only secret
  scan. A merge commit in one was not covered.
- The flag is the smallest change that closes the gap. The download, checksum
  and unreachable-range handling already existed and are unchanged.

### Essential Design Decisions

- `GITLEAKS_LICENSE` stays out of job-level `env:`, unlike the issue's
  suggestion. That job runs pull-request code, so a job-level secret would be in
  scope for all of it (Issue #3607). The step output
  `steps.gitleaks_licence.outputs.licensed` does the same branching, and
  `test/ci/QualityGitleaksFallback.ts` enforces it.
- The CLI call stays in `scripts/gitleaks-scan.sh`, where its range checks are
  tested, rather than moving inline into the workflow.
- No `best-practice-ignore` marker was added. The audit accepts one only from an
  authorised person's verified commit.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@a2656f97860f — since
  2026-12-25T08:57:11Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: partially superseded, by PR #3962,
  which merged before this issue was opened.
- **The audit will file this again.** This is its third filing, after #3950 and
  #4036. The `CLI_INVOCATION` pattern in stSoftwareAU/VibeCoder's
  `worker/deno/lib/gitleaks_drift_scanner.ts` needs `gitleaks` followed by a
  space or line end, so it does not recognise `bash scripts/gitleaks-scan.sh .`.
  The fix belongs in that repository, which this run cannot write to.
- The licensed action has its own gaps: its pinned source passes `--no-merges`
  and reads only one page of a pull request's commits. That is separate work,
  filed as #4423.

## Evidence

CI script change with no user interface. The real gitleaks 8.30.1 was run
through the script on throwaway repositories, with a random token added only in
the merge commit:

| Script    | Merge commit | Result                   |
| --------- | ------------ | ------------------------ |
| Before    | leak planted | `no leaks found`         |
| **After** | leak planted | `leaks found: 1`, exit 1 |
| **After** | clean        | `no leaks found`, exit 0 |

Issue numbers cited in the diff:

- #4402: Gitleaks has no licence-less fallback (`.github/workflows/quality.yml`)

## Acceptance Criteria

The issue has no criteria list. This is the part left undone.

- **missing** — In each ruleset, enable **Require status checks to pass** and
  add `Quality reviews / quality` and `Quality reviews / push-fixes` — reason:
  external: a repository administrator must add both checks to the `Develop` and
  `Vibe Coder milestone branches` rulesets under Settings → Rules → Rulesets;
  neither ruleset lists them today, and the issue says the worker must not make
  this change

## Test Plan

- Added "gitleaks-scan.sh finds a leak added in a merge commit (Issue #4402)" in
  `test/scripts/GitleaksScanScript.ts`. Its stub runs `git log -p -U0` with the
  script's own `--log-opts`, as gitleaks does. The planted merge must exit 1 and
  an identical clean merge must exit 0. It failed on the unfixed script (exit 0
  where 1 was expected) and passes now.
- Edited "gitleaks-scan.sh scans the pull-request commit range when it is
  reachable" in the same file. It pinned the old `--log-opts` value, which the
  issue's suggested command replaces. It still checks the exact base and head
  range and the `--exit-code 1` arguments.
- All of `test/ci/*.ts` and `test/scripts/*.ts`: 852 passed, 0 failed.
- `shellcheck scripts/gitleaks-scan.sh` passed.
- `./quality.sh --skip-tests` passed. The full `./quality.sh` failed before
  running any test:
  `Native rust_scorer is required (quality.sh default) but was
  not found`.
  That binary is not in this container, so the rest of the test suite was not
  run here.
- Not checked here: the real release download, because this container gets HTTP
  403 for it. The script stopped with an error, as intended. That code is
  unchanged.
