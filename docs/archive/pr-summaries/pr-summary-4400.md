## Summary

The **Push Changes** step in `.github/workflows/quality.yml` base64-encoded the
`ACTIONS_PUSH` PAT into a Basic auth header and put that header on git's command
line. The step now authenticates through a Git credential helper set for that
one command. The script no longer encodes or prints the PAT, and the PAT is not
in git's arguments or `.git/config`. Closes #4400.

The PR also carries the routine `bump-deps.sh` refresh of `@stsoftware/tags`, a
runtime dependency of the published package, from 1.0.42 to 1.0.44 in
`deno.json` and `deno.lock`, and the automatic patch version increment in
`deno.json` from 9.1.80 to 9.1.81. Neither is part of the fix.

## Spec

### Intent and Rationale

- The issue's first suggested fix is to never print or transform the secret, so
  the encoding is removed rather than suppressed.
- An earlier revision of this PR added a `best-practice-ignore` marker instead.
  Review showed the scanner rejects it without a human-signed `author=` and
  `expires=`, so the marker is gone.
- The old header was captured, not printed, but it was visible in git's process
  arguments while the push ran.

### Essential Design Decisions

- `ACTIONS_PUSH` stays in the step's `env:` as `GH_PAT`. The single-quoted
  helper expands it, so git receives it over a pipe.
- The helper is scoped to `https://github.com`, keeping the host restriction the
  old header had. The empty `credential.helper=` first drops any configured
  helper, so none can store the PAT.
- The config key is `credential.https://github.com/.helper`, with a `/` ending
  the URL, as the old `http.https://github.com/.extraheader` key had. Without it
  the fleet review scan read the host as `github.com.helper=` and blocked the
  row with `a host could not be read`. The push destination is unchanged.
- `# shellcheck disable=SC2016` covers the deliberate single quotes, which
  `actionlint` would otherwise report.
- `update-package-version.yml` has the same header pattern. It is tracked by
  #4401 and is not changed here.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@a2656f97860f — since
  2026-12-25T08:57:08Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue
- No exposure was confirmed and the PAT was not rotated. The governance guide
  names the secret owner's action if historical evidence establishes exposure.

## Evidence

Both scanners below were run from VibeCoder@71ba48d19262.

- `scanSecretExfiltration`, the scan behind #4400, reports
  `encoded-secret-output` for the base `quality.yml` and nothing for this
  branch.
- `scanSecretExposure`, the fleet review scan, over this branch's `.github`
  diff: it reported `a host could not be read` before the `/` was added to the
  scope, and no finding after.
- Real git 2.47.3 offered a synthetic credential under the `https://github.com/`
  scope to `https://github.com`, with or without a path, and not to `http`,
  `api.github.com`, `github.com.evil.example`, `example.invalid` or port 8443.
- The committed run block, with only its URL scope pointed at a local HTTP
  server requiring Basic auth: the correct synthetic PAT updated the ref, a
  wrong one was refused, and neither appeared in the output. This was a one-off
  check, not a committed test.
- `actionlint` passes on the workflow.
- Backend/CI change; no visual surface changed.

```mermaid
flowchart LR
    Q[Unprivileged quality job] --> P[Specific diff patch artefact]
    P --> J[Fresh push job checkout]
    S[Step-level ACTIONS_PUSH] --> H[Credential helper]
    J --> G[git push]
    H -->|pipe| G
```

## Test Plan

- `test/ci/QualityWorkflowPushCredentials.ts` (new, 11 tests) runs the committed
  step. Its `git` shim asks real git which credential it would use, then pushes
  to a local remote.
  - A correct PAT updates the ref; a wrong one is refused. Neither leaks.
  - Controls show it detects a leak through output from a failed push, encoded
    output, git arguments, git config, Actions output and environment files, a
    diff patch, an unscoped helper and a configured `store` helper.
  - All 11 fail against the base workflow.
- `test/ci/WorkflowPersistCredentialsFalse.ts`: removed the assertion that the
  `quality.yml` push script contains the text `extraheader`.
  - Obsolete base behaviour: the step passes the PAT with
    `git -c http.<url>.extraheader=`.
  - Remaining behaviour: the PAT comes from the step's `env:` (assertion kept)
    and reaches git per command without being written to disk.
  - Covered by
    `test/ci/QualityWorkflowPushCredentials.ts::quality push authenticates without emitting or persisting credentials`.
- `deno test --allow-all test/ci/*.ts`: 456 passed, 0 failed.
- `deno test --allow-all test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts`:
  24 passed, 0 failed.
- `deno fmt --check`, `deno lint src test bench mod.ts`, `deno check` on the two
  test files, `cspell -c docs/cspell.json` on the changed workflow, test and
  Markdown files and `markdownlint-cli2`: passed.
- `timeout 240 ./quality.sh < /dev/null`: failed at preflight with
  `Native rust_scorer is required (quality.sh default) but was not found.` No
  full-gate checks ran.

Not checked: the full test suite and discovery build (no `rust_scorer` in this
container), historical Actions logs and downloaded artefacts, and a live push to
GitHub with the real PAT. If that push were refused, the `push-fixes` job would
fail.
