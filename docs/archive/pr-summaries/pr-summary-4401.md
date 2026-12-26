## Summary

The **Push Version Update** step in
`.github/workflows/update-package-version.yml` base64-encoded the `ACTIONS_PUSH`
PAT into a Basic auth header and put that header on git's command line. The step
now supplies the PAT as step-level `GH_TOKEN`, and git gets it through a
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

- Real `gh` 2.108.0 and real git, with the options the step uses and a fake
  token: `git credential fill` returned `username=x-access-token` and the token
  as password. With an empty token it exited 128 (`could not read Username`).
- The fleet scanner's `encodedSecretCommand` check, run over this workflow's
  steps, reports `base64` for the push step on the base copy and nothing on this
  branch.
- `actionlint` passes on the workflow.
- The fix changes only the CI workflow and its tests. The `@stsoftware/tags`
  bump is the only change to the published package's dependencies. No visual
  surface changed.

```mermaid
flowchart LR
    S[secrets.ACTIONS_PUSH] -->|step env GH_TOKEN| H[gh auth git-credential]
    H -->|pipe| G[git push origin]
```

## Test Plan

- `test/ci/VersionBumpPushFailsLoud.ts` runs the committed step with stub `git`
  and `gh`; the `git` stub asks real git which credential it would send.
  - New:
    `update-package-version push step gives git the PAT only through the
    credential helper (Issue #4401)`.
    Against the base workflow it failed with `git arguments` reported as a leak;
    it passes with the fix.
  - New: three controls append a deliberate leak (encoded output, auth header
    argument, persisted config) and check that the harness reports it.
  - Edited: the successful-push test expected the exact auth header arguments,
    which this issue removes. It still checks exit 0, no `::error::` and
    `push origin`; the new test covers how the PAT is supplied. The failed-push
    test keeps all its assertions.
- `test/ci/WorkflowPersistCredentialsFalse.ts`: removed the check that this
  workflow's script contains the text `extraheader`, because the header is gone.
  The check that the PAT comes from the step's `env:` stays, and the new test
  above covers the rest by running the step. The `quality.yml` check is
  unchanged.
- `deno test` over `test/ci/`, `test/creature/NeuronUuidStability.ts` and
  `test/creature/SemanticVersionStability.ts`: 473 passed, 0 failed.
- `./quality.sh`: failed at preflight with
  `Native rust_scorer is required (quality.sh default) but was not found.`
  `./quality.sh --skip-tests --skip-discovery` passed. Both runs were before the
  `@stsoftware/tags` bump was committed.
- `@stsoftware/tags` 1.0.44: `deno check mod.ts` passes, and the 473 tests above
  were re-run with it. The test files that import the package gave 693 passed
  and 11 failed. The same 11 fail with 1.0.42, all because
  `libneat_ai_backpropagation` is not installed in this container.

Not checked: the full test suite and discovery build (no `rust_scorer` in this
container), and a live push to GitHub with the real PAT. If the live push were
refused, the `update-version` check would fail rather than pass without a bump.
