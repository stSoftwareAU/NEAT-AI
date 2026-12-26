## Summary

Two CI jobs held `GITHUB_TOKEN` write scopes they did not use. The `coverage`
shard job in `.github/workflows/coverage.yaml` now has its own
`permissions: contents: read` block, so it no longer inherits `checks: write`
and `pull-requests: write`. The `update-version` job in
`.github/workflows/update-package-version.yml` drops from `contents: write` to
`contents: read`. Closes #4405.

## Spec

### Intent and Rationale

- The eight shards run pull-request code and its dependencies under
  `deno test -A`. They publish no check runs or comments, so the write scopes
  only widened what a compromised step could do.
- The version bump checks out and pushes with `secrets.ACTIONS_PUSH`, so its
  default token needs no write access.

### Essential Design Decisions

- The workflow-level scopes in `coverage.yaml` stay, as the issue asks. The
  `merge` job still inherits them to publish the Test Results check and comment.
- A job-level `permissions:` block replaces the workflow-level one. A new job
  added to `coverage.yaml` without a block would inherit the write scopes, so a
  test asserts that `merge` is the only job holding any.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@bb73760bf5bf — since
  2026-12-25T09:01:12Z (issue opened) — 1 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE. Classification: actionable. The
  overlapping commit (#4401, PR #4420) changed only how the push step passes the
  PAT. The items the record left unchecked were checked with `gh api` against
  the full workflow paths: no commit touched `coverage.yaml` in that window, and
  only that one touched `update-package-version.yml`.
- The repository is public, so the version job's unauthenticated
  `git fetch origin` does not depend on the default token.

## Evidence

CI configuration only; there is no visual surface.

- Before the workflow edits, the three new workflow tests failed: the shard job
  also held `checks: write` and `pull-requests: write`, the jobs holding write
  were `coverage` and `merge`, and `update-version` held `contents: write`. All
  three pass on the head.
- `actionlint` passes on both workflows.
- The narrower tokens have not been exercised by a real workflow run yet; this
  pull request's own CI is the first.

## Test Plan

- `test/scripts/WorkflowLeastPrivilegePermissions.ts` — four tests added; the
  six existing tests are unchanged. 10 passed.
  - "coverage.yaml shard job holds only contents: read"
  - "coverage.yaml grants write scopes to the merge job alone", which also
    asserts that `merge` keeps the scopes it publishes with
  - "update-package-version.yml update-version job holds only contents: read"
  - "jobsHoldingWrite reports inherited, write-all and unknown permissions",
    which proves the check flags a job that inherits a write scope and accepts
    one narrowed to read
- That file and every test file in `test/ci/`: 459 passed, 0 failed.
- `./quality.sh --skip-tests --skip-discovery`: passed.
- The full `./quality.sh` did not run. It stops at preflight because the worker
  container has no native `rust_scorer`. The full test suite is left to CI.
