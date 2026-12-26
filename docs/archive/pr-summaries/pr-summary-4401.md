## Summary

The **Push Version Update** step in
`.github/workflows/update-package-version.yml` base64-encoded the `ACTIONS_PUSH`
PAT into a Basic auth header and put that header on git's command line. The step
now passes the PAT to the push command as `GH_TOKEN`, and git gets it through a
credential helper set for that one command (`gh auth git-credential`). The
script no longer encodes or prints the PAT, and the PAT is not in git's
arguments or `.git/config`. Closes #4401.

The PR also carries the routine `bump-deps.sh` refresh of `@stsoftware/tags`, a
runtime dependency of the published package, from 1.0.42 to 1.0.44 in
`deno.json` and `deno.lock`. It is not part of the fix.

## Spec

### Intent and Rationale

- The issue's suggested fix is to pass the secret only through step-level `env:`
  to the tool that needs it, and never transform it. `gh auth git-credential`
  does that, so the finding is removed rather than suppressed.
- The old header was captured in a shell variable, not printed, but it was
  visible in git's process arguments while the push ran, and GitHub's masking of
  the literal secret does not cover that encoded form.

### Essential Design Decisions

- The helper is set with `git -c`, scoped to `https://github.com`, so nothing is
  written to git config (Issue #2727). The empty `credential.helper=` first
  drops any helper already configured.
- No secret or destination is added. The step's `env:` entry that fills `GH_PAT`
  from `secrets.ACTIONS_PUSH` is unchanged from `Develop`, and the script sets
  `GH_TOKEN`, the name `gh` reads, for the push command only. The command is
  still `git push origin`.
- The config key is `credential.https://github.com/.helper`, with a `/` ending
  the URL, as the old `http.https://github.com/.extraheader` key had. PR #4419
  records that without it the fleet review scan reads the host as
  `github.com.helper=`.
- The job's `GITHUB_TOKEN` is not used for the push, because GitHub does not
  automatically run workflows for a push made with it, so the required checks
  would not run on the version commit.
- A failed push still fails the step (Issue #4375). With an empty token, `gh`
  offers no credential, so the push fails rather than going out unauthenticated.
- `quality.yml` has the same header pattern. It is tracked by #4400 (PR #4419)
  and is not changed here.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@a2656f97860f — since
  2026-12-25T08:57:10Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: actionable.
- Rotation: no exposure was found. The logs of the 20 most recent successful
  runs of this workflow were searched for the encoded `x-access-token:` prefix;
  7 of them ran the push step and none contained it. The workflow uploads no
  artefact and does not enable shell tracing. The PAT was not rotated.
- `gh` is preinstalled on the `ubuntu-latest` runner image (2.106.0 in the
  Ubuntu 24.04 image readme).

## Evidence

- Real `gh` 2.108.0 and real git were run with the helper options the step uses
  and a dummy value in `GH_TOKEN`. `git credential fill` returned
  `username=x-access-token` and the dummy value as the password. With `GH_TOKEN`
  empty it exited 128 (`could not read Username`). For a host other than
  `github.com` it offered no credential and also exited 128.
- Live push with the real PAT:
  [run 51941592931](https://github.com/stSoftwareAU/NEAT-AI/actions/runs/51941592931)
  (at `edd19d5c`) ran the credential-helper form of the **Push Version Update**
  step successfully, and its version commit `efee24ff` landed on the PR branch.
  The step has since gone back to the `GH_PAT` env name, setting `GH_TOKEN` on
  the command, and gained the `/` in the helper scope. That final form was
  checked with the tests and the real `gh` run above, not by a live push: the
  branch version is already bumped, so the workflow skips the push step.
- The fleet scanner's `encodedSecretCommand` check, run over this workflow's
  steps at `edd19d5c`, reported `base64` for the push step on the base copy and
  nothing on this branch. It was not re-run on the final form, which has no
  encoding command.
- `actionlint` passes on the workflow.
- The fix changes only the CI workflow and its tests. The `@stsoftware/tags`
  bump is the only change to the published package's dependencies. No visual
  surface changed.

```mermaid
flowchart LR
    S[secrets.ACTIONS_PUSH] -->|step env GH_PAT| P[GH_TOKEN on the push command]
    P --> H[gh auth git-credential]
    H -->|pipe| G[git push origin]
```

## Test Plan

- `test/ci/VersionBumpPushFailsLoud.ts` runs the committed step with stub `git`
  and `gh`; the `git` stub asks real git which credential it would send.
  - New:
    `update-package-version push step gives git the PAT only through the
    credential helper (Issue #4401)`.
    Against the base workflow it failed with `git arguments` reported as a leak;
    it passes with the fix. It also checks that no credential is offered to a
    host other than `github.com`, and fails if the helper's URL scope is
    removed.
  - New: three controls append a deliberate leak (encoded output, auth header
    argument, persisted config) and check that the harness reports it.
  - The failed-push test keeps all its assertions.
- Changed tests:
  - Obsolete on `Develop`: the successful-push test expected the exact
    `-c http.https://github.com/.extraheader=AUTHORIZATION: basic STUBB64 push
    origin`
    arguments, which this issue removes. Remaining: exit 0, no `::error::` and
    arguments ending `push origin`, in
    `test/ci/VersionBumpPushFailsLoud.ts::update-package-version push step succeeds and pushes to origin (Issue #4375)`.
    How the PAT reaches git is covered by
    `test/ci/VersionBumpPushFailsLoud.ts::update-package-version push step gives git the PAT only through the credential helper (Issue #4401)`.
  - Obsolete on `Develop`: the push script had to contain the text
    `extraheader`. Remaining: the PAT comes from the step's `env:`, in
    `test/ci/WorkflowPersistCredentialsFalse.ts::update-package-version.yml push step re-introduces ACTIONS_PUSH via env (Issue #2727)`.
    The per-command supply of the PAT is covered by the credential-helper test
    above, which runs the step and fails if the PAT reaches git's arguments or
    config. The `quality.yml` check is unchanged.
- `deno test` over `test/ci/*.ts`, `test/creature/NeuronUuidStability.ts` and
  `test/creature/SemanticVersionStability.ts`: 473 passed, 0 failed.
- `deno test test/docs/JekyllLiquidSafety.ts`, which scans this summary: 7
  passed, 0 failed.
- `./quality.sh --lint-only`, `./quality.sh --check-only` and `actionlint` on
  the workflow pass.
- Full `./quality.sh`: failed at preflight with
  `Native rust_scorer is required (quality.sh default) but was not found.`
- `@stsoftware/tags` 1.0.44: the test files that import the package gave 693
  passed and 11 failed. The same 11 fail with 1.0.42, all because
  `libneat_ai_backpropagation` is not installed in this container.

Not checked locally: the full test suite and discovery build (no `rust_scorer`
in this container). CI's coverage run at `6cccad82`, which has the final push
step, reported 9,746 passed, 95 skipped and 1 failed. The failure was
`test/docs/JekyllLiquidSafety.ts` rejecting an unescaped Liquid sequence in this
summary, which is now reworded.
