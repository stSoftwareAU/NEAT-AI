## Summary

Added `milestone/*` to CodeQL's PR target branches and extended the parsed YAML
regression tests. Closes #4406.

## Spec

### Intent and Rationale

- Milestone sub-issue PRs need CodeQL coverage before the rollup into `Develop`.
  Reuse the existing milestone branch-filter tests.

### Essential Design Decisions

- Preserve CodeQL's Develop-only push trigger as explicitly requested by #4406.
  The schedule, draft guard, permissions, action pins and analysis configuration
  are unchanged.
- Test the parsed trigger configuration rather than workflow source formatting.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@bb73760bf5bf — since
  2026-12-25T09:01:14Z (issue opened) — NOT verified: `codeql.yml` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked; `semgrep.yml` is named without a directory and is not a file at the
  root of Develop, so it was not checked
- Classification: **actionable**. Independently queried GitHub's commits API for
  `.github/workflows/codeql.yml`, `.github/workflows/semgrep.yml`,
  `test/ci/RemainingMilestoneBranchFilters.ts` and `INTENT.md` on `Develop`
  since the issue opened: all returned empty lists. The branch head was
  `bb73760bf5bf2dcde0c0086521dbcfaaec375c05`. `INTENT.md` is absent locally and
  the contents API returned HTTP 404. Issue comments contain no newer
  requirement.
- GitHub GraphQL was rate limited; REST issue and commit reads succeeded. Graft
  tools were not exposed, so file reads and searches supplied the code context.

## Evidence

- #4406: 🟡 Run CodeQL on milestone sub-issue PRs in
  .github/workflows/codeql.yml:15 — issue and comments checked through GitHub
  REST.
- CI-only change; verified through parsed workflow tests and `actionlint`.
- Documentation sweep found no other current description needing changes;
  `pr-summary-3606.md` remains the historical record of its four-workflow
  change.

```mermaid
flowchart LR
    D[Ready PR targeting Develop] --> C[CodeQL]
    M[Ready PR targeting milestone/slug] --> C
    P[Push to Develop] --> C
    S[Weekly schedule] --> C
```

## Test Plan

- Extended `test/ci/RemainingMilestoneBranchFilters.ts`: CodeQL must include
  `Develop` and `milestone/*` PR targets, retain `opened`, `synchronize`,
  `reopened`, `ready_for_review`, and keep push branches exactly `[Develop]`.
  The milestone assertion failed against the unchanged base workflow with
  `got: ["Develop"]`; all six tests pass after the workflow change.
- No existing behaviour assertions were removed or weakened. The four existing
  workflow checks still require both branches; test names omit the old issue
  suffix so the shared list can include CodeQL.
- `deno test --allow-read test/ci/RemainingMilestoneBranchFilters.ts
  test/ci/SemgrepMilestoneBranchFilter.ts`:
  passed, 7 tests.
- `deno test -A test/ci/*.ts`: passed, 451 tests. The initial broader invocation
  omitted write permission; rerunning with the suite's required permissions
  passed.
- Targeted `deno fmt --check`, `deno lint`, `deno check`,
  `actionlint .github/workflows/codeql.yml` and `git diff --check`: passed.
- `timeout 240 ./quality.sh < /dev/null`: failed at native-tool preflight:
  `Native rust_scorer is required (quality.sh default) but was not found.` No
  full-suite result is claimed.

## Merge verification

- Pending: full quality gate in an environment providing the native scorer and
  required training library; GitHub CI and code review.
- Not checked: hosted CodeQL execution and full library tests. No push was made;
  pushing belongs to the completion phase. Remaining risk: local workflow
  validation does not demonstrate a hosted scan.
