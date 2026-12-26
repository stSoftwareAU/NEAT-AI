## Summary

Add a dependency lockfile for all 19 workflows and verify it online in the
read-only Actionlint job. Include remote steps called through both local
composite actions. Keep the existing SHA pins and workspace checkout behaviour.

Closes #4409

## Spec

### Intent and Rationale

GitHub checks action pins when loading a composite action. The original lockfile
omitted the remote steps inside `setup-neat` and `native-engine`. The runner
stopped at `actions/cache/restore` before the affected jobs could run their
checks.

### Essential Design Decisions

- Install the official
  [actions-lock CLI v0.5.1](https://github.com/github/gh-actions-lock/tree/v0.5.1)
  and use `--no-narrow` to preserve SHA references.
- The CLI follows `$/` references while actionlint rejects that syntax.
  `scripts/actions-lock.sh` converts the 14 local calls in a temporary workflow
  copy for generation and verification. The live jobs still load the actions
  from their checkout. Verification propagates failures and leaves the
  repository unchanged.
- Retain separate SHA checks for workflows, reusable workflow calls and
  composite actions. Container images remain outside lockfile coverage.
  Maintenance commands are in `CONTRIBUTING.md`.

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

## Evidence

- The regression test found 13 missing workflow pins before the fix. Seven
  workflows needed `actions/cache` v6.1.0 and six also needed
  `denoland/setup-deno`. The older cache pin remains required by
  `raven-actions/actionlint`.
- The lockfile now lists 21 distinct pins across the workflow inventories and
  four additional transitive pins. The repair updated the lockfile
  programmatically using the existing SHA references and GitHub API metadata for
  the cache tag, owner and repository.
- A local stand-in for the CLI checked that all 19 inventories exactly matched
  the remote steps in the temporary copy. A simulated CLI failure propagated its
  exit status.

## Test Plan

- `deno test -A test/ci/*.ts test/scripts/FormatConsistency.ts` passed all 516
  tests, including the regression test and the Actionlint workflow validator.
- Repository formatting, markdownlint, actionlint, Bash syntax and ShellCheck
  passed. Deno lint and type checking passed for the changed test module.

## Merge verification

GitHub CI must exercise runner-side lockfile enforcement and
`bash scripts/actions-lock.sh --verify --no-narrow`. The extension download was
blocked locally, so online verification remains pending.
