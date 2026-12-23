## Summary

Two PRs merged at the same `deno.json` version used to publish green while only
the first commit's code reached JSR, and `github-release.yml` tagged
`v<version>` at a different commit. Now:

- `publish.yml`'s `needs_publish` step runs `scripts/publish_version_gate.sh`.
  If the version is already on JSR (HTTP 200), it is skipped only when the
  package contents (`deno.json` plus its `publish.include` paths) are unchanged
  since the commit tagged `v<version>`. Changed contents, or a missing tag, fail
  the run and list the changed files. HTTP 404 publishes. Any other status still
  attempts the publish, as before.
- The GitHub release moves into `publish.yml` as a `release` job. It needs
  `publish`, runs only when that run published, and creates the tag with
  `target_commitish` set to the run's `github.sha` (the workflow context value).
  A `verify_tag` step then fails the run if the tag names any other commit.
  `github-release.yml` is deleted.
- The semver-guarded `version` step (Issue #3684) moves from
  `github-release.yml` into the `publish` job. Its output now feeds the JSR URL
  and the release tag.

Closes #4373.

## Spec

### Intent and Rationale

- The issue asks for three things. The second (fail loudly when the contents
  changed) and the third (tag the exact published commit) are both done in this
  PR. Putting the release in the same workflow, behind `needs: publish`, ties
  the tag to the commit sent to JSR. The workflow's existing concurrency group
  then lets the next run's gate read that tag as the record of what was
  published.
- Contents are compared through git against the tag, not against JSR's file
  checksums. `deno publish` rewrites import specifiers, so the checksums JSR
  stores would never match the files in the repository.

### Essential Design Decisions

- The issue's first suggestion ("make the version unique per merged commit …
  requiring PR branches to be up to date before merge") is already in place.
  Develop's ruleset 20827306 has `strict_required_status_checks_policy: true`,
  and `update-version` is a required check. The three PRs were merged by one
  account within about 46 seconds, so that rule cannot have applied to at least
  two of them. Code cannot stop such merges. This PR makes them fail red instead
  of passing green.
- The gate deliberately over-approximates the published package
  (`SIMPLE-ON-PURPOSE`). Exclude patterns are ignored, so a change to an
  excluded file under an include path also fails. The false alarm is loud, never
  silent.
- An already-published version with no `v<version>` tag fails, because nothing
  records which commit was published. If the `release` job itself fails, the
  recovery is "Re-run failed jobs", which keeps the publish job's outputs. This
  is documented in `docs/REPO_GOVERNANCE.md` and in the workflow.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@00b2987d691b — since
  2026-12-22T11:05:21Z (issue opened). The worker's check was not verified, so I
  ran
  `gh api "repos/stSoftwareAU/NEAT-AI/commits?sha=Develop&since=2026-12-22T11:05:21Z&path=<file>"`
  for each workflow file. No commits were found, and the repository has no
  `INTENT.md`. Classification: **actionable**.
- `git ls-remote` confirmed that `v9.1.57` is a lightweight tag at `73908e8e`,
  as the issue reports.
- PRs #4346, #4370 and #4371 were merged at 10:16:39Z, 10:17:05Z and 10:17:25Z
  on 22 December 2026, all by the same account.

## Evidence

This is a CI-only change: workflows, one shell script and tests. Nothing in the
UI or runtime library changed.

```mermaid
flowchart TD
    V["publish job: version step<br/>(semver guard)"] --> J{"JSR status"}
    J -- "404 / other" --> P["deno publish + provenance gate"]
    P --> R["release job (needs: publish)<br/>tag v&lt;version&gt; at github.sha"]
    R --> VT{"verify_tag:<br/>tag == github.sha?"}
    VT -- "no" --> F0["fail"]
    J -- "200" --> T{"tag v&lt;version&gt;?"}
    T -- "missing" --> F1["fail"]
    T -- "present" --> C{"deno.json / publish.include<br/>changed since tag?"}
    C -- "yes" --> F2["fail, list files"]
    C -- "no" --> S["skip (publish=false)"]
```

- **Red against the base workflow:** I ran the head's
  `test/ci/PublishVersionGate.ts` (19 tests) with the base `publish.yml`
  restored: 13 failed and 6 passed. With the base `github-release.yml` restored
  as well, 14 failed and 5 passed.
  - Of the nine `needs_publish` tests, five failed: the source change, the
    `deno.json` change, the missing tag, the annotated tag with changed source,
    and the missing `publish.include`. The four skip/publish controls passed.
  - All four `verify_tag` tests failed, because the base has no `verify_tag`
    step.
  - Four of the five release-structure tests failed: the release is not tied to
    the publish run, and the validator's `target_commitish`, `release.needs` and
    `release.if` mutations have nothing to reject. The `fetch-depth` test
    passed. `no separate github-release.yml tag writer exists` passed until
    `github-release.yml` was restored too.
  - Every test passes at the head.
- Follow-up filed for a separate defect found while reading the workflows:
  #4375, "update-package-version.yml swallows a failed version-bump push and
  stays green".

## Test Plan

- **New: `test/ci/PublishVersionGate.ts`** (19 tests).
  - It runs the committed `needs_publish` block under `bash` in a fixture git
    repo with a stub `curl`. The stub prints only the status code, as
    `curl -s -o /dev/null -w '%{http_code}'` does.
  - Gate cases covered:
    - 404 publishes and asks for the right URL.
    - 200 with the tag at HEAD skips.
    - 200 with only test and doc changes since the tag skips (the allowed
      control).
    - 200 with a `src/` change fails and names the file (the incident).
    - 200 with a `deno.json` change fails.
    - 200 with no tag fails.
    - Annotated tags are peeled, in both the skip and fail directions.
    - 503 still attempts the publish.
    - A missing `publish.include` fails.
  - It also runs the `verify_tag` block with real `git ls-remote` against a
    local repo:
    - a lightweight tag at the expected commit passes;
    - an annotated tag at the expected commit passes;
    - a tag at another commit fails and names both SHAs;
    - a missing tag fails.
  - A workflow validator checks `needs`, `if`, `target_commitish`, `tag_name`,
    the `version` job output and `fetch-depth: 0`. It has four negative
    fixtures, and a further test checks that `github-release.yml` is absent.
- **Edited existing tests.** In each one, only `github-release.yml` was
  repointed, because it was deleted; every behaviour assertion is kept.
  - `test/ci/WorkflowVersionOutputInjection.ts`: points at `publish.yml`'s
    `version` step, with the same assertions.
  - `test/ci/WorkflowVersionCheckStrictMode.ts`: the `version` target now reads
    `publish.yml`.
  - `test/ci/ProductionDeploymentWorkflow.ts`: the `release` job target is now
    `publish.yml`. It keeps the `contents: write` assertion and adds `needs` and
    `if`.
  - `test/ci/WorkflowConcurrencyGroup.ts`: `github-release.yml` is dropped from
    `RELEASE_WORKFLOWS`; `publish.yml` is still checked.
    - Obsolete base behaviour: the generated case
      `github-release.yml never cancels an in-flight release/publish (Issue
      #2842)`,
      which read a workflow file that this PR deletes.
    - Remaining behaviour: the release now runs as a job of `publish.yml`, under
      that workflow's concurrency group, and `cancel-in-progress` must stay
      `false` so an in-flight release or publish is never interrupted.
    - Covering test:
      `test/ci/WorkflowConcurrencyGroup.ts::publish.yml never
      cancels an in-flight release/publish (Issue #2842)`.
  - `test/ci/WorkflowPersistCredentialsFalse.ts`: I removed the Issue #3353 test
    `.github/workflows/github-release.yml checkout must set persist-credentials:
    false (Issue #3353)`.
    - Obsolete base behaviour: `github-release.yml`'s `release` job checked out
      the repository and had to set `persist-credentials: false`. That workflow
      is deleted, and the replacement `release` job in `publish.yml` has no
      `actions/checkout` step, so there is no checkout left to constrain.
    - Remaining behaviour: every `actions/checkout` in every workflow, including
      the two in `publish.yml` (the `publish` and `sbom` jobs), must set
      `persist-credentials: false`.
    - Covering tests:
      `test/ci/WorkflowPersistCredentialsFalse.ts::.github/workflows/publish.yml
      release job has no persisted-credentials checkout (Issue #3353)`
      (added here; it keeps the #3353 intent on the replacement `release` job
      and fails if a checkout without `persist-credentials: false` is added),
      and
      `test/ci/WorkflowPersistCredentialsFalse.ts::workflow-conventions:
      every actions/checkout sets persist-credentials: false (Issue #3683)`.
- **Results at the head:**
  - every `test/ci/*.ts` and `test/scripts/*.ts` file run together: 845 passed,
    0 failed;
  - `./quality.sh --lint-only` passed, including shellcheck of the new script;
  - `./quality.sh --check-only` passed;
  - `actionlint .github/workflows/publish.yml` came back clean.
- **Full gate:** `./quality.sh` did not finish on this host. It exits at its
  pre-flight: "Native rust_scorer is required (quality.sh default) but was not
  found." That is a worker environment fault, not a result of this change.
  <!-- vibe-quality-gate-skipped reason="quality.sh pre-flight requires the native rust_scorer binary, which is absent on this host; lint-only, check-only and all test/ci + test/scripts tests passed" -->

## Not checked

- The new jobs have not run on GitHub yet. `softprops/action-gh-release`'s
  handling of `target_commitish` comes from its documentation, and `verify_tag`
  fails the run if it misbehaves.
- The action's README warns that `GITHUB_TOKEN` may get a 403 when a release
  tags a commit that is no longer the branch head, for example when another
  merge lands while a publish is running. If that happens the `release` job
  fails red, which is loud rather than silent, and "Re-run failed jobs" keeps
  the `publish` job's outputs. This has not been observed here.
- The full `./quality.sh` test lanes were not run here (see above).
