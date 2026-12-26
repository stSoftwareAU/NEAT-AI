## Summary

Documented the legitimate Git Basic authentication encoding in `quality.yml` and
added the issue-permitted narrow suppression. Added execution tests for
credential handling without changing push authentication or secret scope. Closes
#4400.

## Spec

### Intent and Rationale

- The reported base64 output is captured for a per-command HTTP header, rather
  than emitted to a log or artefact. Retaining it preserves push authentication.
- The original comment overstated protection against process inspection; the
  corrected comment and governance guide state that Git's arguments contain the
  header during the push.

### Essential Design Decisions

- Keep `ACTIONS_PUSH` in the push step's `env`, with no persisted auth header.
  The suppression applies to this reviewed step, not arbitrary encoding.
- No exposure was confirmed, so rotation was not performed. The governance guide
  identifies the PAT backing `ACTIONS_PUSH` and its secret owner's
  revocation/replacement action if historical evidence establishes exposure.
- The test shim checks the resolved header using real Git, then delegates to a
  real local push. This verifies credential construction and push execution; it
  does not verify GitHub's live authorisation. A portable base64 wrapper
  implements Ubuntu's unwrapped-output option using native encoding.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@a2656f97860f — since
  2026-12-25T08:57:08Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue
- Classification: actionable. The checkout matches that reviewed revision; no
  `INTENT.md` is tracked. Issue #4400 remains open and permits narrow
  suppression of intentional safe encoding.
- Graft tools were unavailable; focused read-only searches traced the flow.

## Evidence

- #4400: 🔴 A step exposes secrets through encoded output, serialisation or
  artefacts (`.github/workflows/quality.yml`). Read via `gh issue view`.
- `quality.yml`: the only upload names `runner.temp/quality-fixes.patch` in the
  unprivileged job. The separate push job has no upload and introduces `GH_PAT`
  only in `Push Changes`. No secret dump was found in that workflow.
- `test/ci/QualityWorkflowPushCredentials.ts`: successful local ref update,
  incorrect-credential refusal, and detection controls for encoded output, local
  Git configuration, Actions output/environment files and a diff patch.
- Backend/CI change; no visual surface changed.

```mermaid
flowchart LR
    Q[Unprivileged quality job] --> P[Specific diff patch artefact]
    P --> J[Fresh push job checkout]
    S[Step-level ACTIONS_PUSH] --> H[Captured Basic header]
    J --> G[Git push]
    H --> G
```

## Test Plan

- Added seven execution tests in `test/ci/QualityWorkflowPushCredentials.ts`.
  The unchanged base run block already passed the safety tests: this is a
  documented safe-encoding finding, not a reproduced credential leak. Five
  deliberately unsafe synthetic controls are detected. No existing test or
  expectation was removed or changed.
- `deno test --allow-all test/ci/QualityWorkflowPushCredentials.ts test/ci/WorkflowPersistCredentialsFalse.ts test/ci/QualityWorkflowPatIsolation.ts test/ci/QualityWorkflowScriptInjection.ts`:
  passed, 29 tests.
- `deno test --allow-all test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts`:
  passed, 24 tests.
- Targeted `deno fmt --check`, `deno lint`, test type-checking and
  `git diff --check`: passed.
- `timeout 240 ./quality.sh < /dev/null`: failed at preflight with
  `Native rust_scorer is required (quality.sh default) but was not found.` No
  full-gate checks ran. No gate bypass or configuration workaround added.
- No new source-text matcher was added; the validator executes the parsed
  workflow run block. Existing isolation and checkout validators also passed.

## Merge verification

Full quality gate and CI remain unverified. Resume with `rust_scorer` available
on PATH (or `./quality.sh --rust-scorer-bin=/path/to/rust_scorer < /dev/null`).

Skipped/not checked: historical Actions logs and downloaded artefacts, live
GitHub authentication, credential rotation and push. Residual risk: the header
is visible to processes able to inspect Git's arguments on the runner.
