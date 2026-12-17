## Summary

CI now installs exactly Deno 2.9.9, read from a new repository-root
`.deno-version` file, instead of whatever Deno 2.x release was newest at run
time. Every `denoland/setup-deno` step uses `deno-version-file: .deno-version`.
This is phase 0 ("freeze") of the Deno migration: hosts and CI read the same
file, so moving to a new Deno is a one-line change.

## Spec

### Intent and Rationale

- `deno-version: v2.x` let two runs of the same commit build with different Deno
  releases. One pinned file removes that drift and gives hosts the same source
  of truth.

### Essential Design Decisions

- The pin lives in `.deno-version`, not in each workflow, so the SHA-pinned
  setup-deno steps stay as they were apart from one input.
- `.gitignore` ignores `.*`, so `!.deno-version` is added beside the other
  dotfile exceptions.
- `update-package-version.yml` passed no version before (setup-deno's default);
  it now reads the file too, so no CI job is left unpinned.

### Undiscoverable Facts

- `update-package-version.yml` checks out `github.head_ref`, the PR branch
  itself. An open PR whose branch predates this change has no `.deno-version`,
  so that workflow fails until the branch is updated from Develop.

## Evidence

CI-only change. `test/ci/DenoVersionPin.ts` parses every workflow and local
composite action and asserts on each setup-deno step.

## Test Plan

- New `test/ci/DenoVersionPin.ts`: red first (2 of 3 failed on the unchanged
  workflows), green after the change.
- `test/ci/ProvenancePublishWorkflow.ts`: wording only ("setup-deno v2.x" was
  stale); no assertion changed. No test removed.
- `deno test -A test/ci/*.ts test/scripts/*Workflow.ts test/docs/PrSummaryArchiveLayout.ts`
  with Deno 2.9.9: `ok | 424 passed | 0 failed`.
- `deno fmt --check` and `deno lint` clean on the touched files.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
