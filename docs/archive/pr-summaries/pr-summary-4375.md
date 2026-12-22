## Summary

The **Push Version Update** step in
`.github/workflows/update-package-version.yml` used to end with
`push origin || echo "Push failed or no changes to push"`. A failed push of the
auto-increment commit therefore exited 0, and the required `update-version`
check stayed green even though no bump was pushed. The step now wraps the push
in `if ! git … push origin; then … exit 1; fi`, which prints an `::error::`
annotation and fails the step. Git's own stderr, which names the cause, still
comes before the annotation. Closes #4375.

## Spec

### Intent and Rationale

- A green `update-version` check on a head that still carries the base version
  lets a PR merge without a unique bump. On Develop, `publish.yml` then finds
  that version already on JSR (HTTP 200 from the meta endpoint), prints "is
  already published on JSR; skipping publish.", skips the publish and provenance
  steps and stays green — so the merged change is silently never released.
  Failing at the push puts the cause in the check that owns it, before the
  merge.
- "No changes to push" cannot happen in this step: it runs only when
  `needs_update == 'true'`, after the commit step. So no fallback branch is
  kept.

### Essential Design Decisions

- The `::error::` line tells the reader to look at git's error above it rather
  than restating a cause. The step cannot tell a race from a revoked PAT or a
  network error, and git's stderr already names which one it was.
- The test stubs `base64` as well as `git`. The step's `base64 -w0` is GNU-only,
  and the stub lets the test run unchanged on macOS fleet hosts.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@c455a75685da — since
  2026-12-22T12:41:34Z (issue opened). Classification: **actionable**. The
  worker's check was unverified, so I ran it myself:
  `gh api "repos/stSoftwareAU/NEAT-AI/commits?sha=Develop&since=2026-12-22T12:41:34Z&path=…"`
  for `.github/workflows/update-package-version.yml`,
  `.github/workflows/publish.yml` and `INTENT.md` returned no commits for any of
  the three.
- The full `./quality.sh` cannot run in this container. It stops at its
  pre-flight with
  `❌ Native rust_scorer is required (quality.sh default) but was not found.`,
  because no `rust_scorer` binary or sibling `NEAT-AI-scorer` checkout is
  present.

## Evidence

This is a CI-only change, with no UI. The new test runs the committed `run:`
block of the step under `bash`, with stub `git` and `base64` binaries on `PATH`.

```mermaid
flowchart LR
    C[Commit Version Update] --> P{git push origin}
    P -- success --> G[step exits 0 — check green with bump pushed]
    P -- failure --> E["::error:: + exit 1 — check red"]
```

Issue numbers this diff adds as provenance: #4375 (update-package-version.yml
swallows a failed version-bump push and stays green).

## Test Plan

- Added `test/ci/VersionBumpPushFailsLoud.ts`, with two tests:
  - `update-package-version push step fails when the push fails (Issue #4375)`:
    the stub git prints a real 403 push failure and exits 1. The test asserts a
    non-zero exit, an `::error::` line, the cause text
    `The requested URL returned error: 403` in stderr, and (as a positive
    control) that `push origin` was actually reached.
  - `update-package-version push step succeeds and pushes with the per-command auth header (Issue #4375)`:
    the stub git exits 0. The test asserts exit 0, no `::error::`, and that git
    received exactly
    `-c http.https://github.com/.extraheader=AUTHORIZATION: basic STUBB64 push origin`.
- Red run: with the base-branch workflow restored, the failure test went red
  (`AssertionError: a failed push must fail the step`). It passes on the fixed
  workflow.
- No existing test was edited.
- `deno test --allow-all test/ci/*.ts`: passed on the head, 421 passed and 0
  failed. This includes `test/ci/WorkflowVersionOutputInjection.ts`, which runs
  this workflow's `check_version` step.
- `./quality.sh --lint-only` (fmt, lint, bash syntax, gitleaks and the other
  script checks) passed. `./quality.sh --check-only` (`deno check`) passed.
- Full `./quality.sh` was not completed. It fails its pre-flight because the
  container has no `rust_scorer` (see Undiscoverable Facts). The test lanes it
  would run need that binary, and this diff touches none of their code.

<!-- vibe-quality-gate-skipped reason="full ./quality.sh refused at pre-flight: Native rust_scorer is required but was not found in this container; --lint-only, --check-only and all test/ci tests were run and passed" -->

Not checked: the workflow has not been run on GitHub Actions. That happens on
this PR's own `update-version` run.
