## Summary

Removed `SEMGREP_APP_TOKEN` from `.github/workflows/semgrep.yml`, so the SAST
step is a plain `semgrep ci --config …` scan with the same three rule packs. A
new test fails if any workflow job puts the token in scope beside explicit rules
again.

Closes #4403

## Spec

### Intent and Rationale

- `semgrep ci` refuses a token beside `--config`. The issue says the check then
  fails; in fact it goes **green with nothing scanned**, because Semgrep
  suppresses its own errors by default. Setting the secret would have switched
  the SAST gate off silently.
- The token was dropped rather than `--config`, as the issue asks: the rule
  packs stay in the repository, where `test/ci/SemgrepRulePacks.ts` guards them.

### Essential Design Decisions

- `test/ci/SemgrepTokenConfig.ts` reads parsed YAML, so comments never count,
  and looks for the token in the whole job plus the workflow-level `env`. A
  logged-in `semgrep ci` with no explicit rules is still allowed.
- The test covers `.github/workflows/` only, not composite actions.
- `--no-suppress-errors` was not added, because the issue does not ask for it.
  It is filed separately as #4425.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@a2656f97860f — since
  2026-12-25T08:57:13Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**.
- The secret is empty today. The log of Semgrep run 51946177185 shows a blank
  `SEMGREP_APP_TOKEN`, 1157 rules run and 0 findings, so recent scans were real.

## Evidence

CI and documentation change only; there is no visual surface.

Semgrep 1.190.0 in a scratch repository, with a valid local rule file:

| `SEMGREP_APP_TOKEN` | Result                                                                   | Exit |
| ------------------- | ------------------------------------------------------------------------ | ---- |
| set to a dummy      | "Cannot run `semgrep ci` with --config while logged in"; nothing scanned | 0    |
| unset               | 1 rule run, 1 target scanned                                             | 0    |
| empty               | 1 rule run, 1 target scanned                                             | 0    |

The workflow pins 1.163.0. Its source (`cli/src/semgrep/commands/ci.py`) has the
same refusal and the same `--suppress-errors` default.

`docs/REPO_GOVERNANCE.md` no longer lists `semgrep.yml` as a privileged
workflow, and three comments that described the token are corrected.

Issue numbers cited in the diff:

- #4403: Semgrep passes SEMGREP_APP_TOKEN with `--config`
- #2743: Unpinned semgrep/semgrep container image risks SEMGREP_APP_TOKEN
- #3960: Untrackable container-image pin in the Semgrep workflow

## Test Plan

- Added `test/ci/SemgrepTokenConfig.ts` (21 tests). Against the unfixed workflow
  its two repository checks failed, naming `semgrep.yml` and job `semgrep`; they
  pass after the fix.
  - Reported: token in step, job, workflow or container `env`; token exported
    through `$GITHUB_ENV`; `--config` on a continued line; `--config=`; `-c`;
    `SEMGREP_RULES`; a clash followed by another command.
  - Not reported: no token; token with no rules; token only in a comment;
    `semgrep scan`; token in another job; `bash -c "semgrep ci"`; a later
    command's own `-f` flag.
  - A document that is not a mapping, or has no `jobs`, throws.
- Corpus run over every file in `.github/workflows/`: one report on the base
  copy (`semgrep.yml`, correct) and none at the head.
- `test/ci/WorkflowContainerImagePinning.ts` and
  `test/ci/WorkflowPersistCredentialsFalse.ts`: comments only, no assertion
  changed.
- All of `test/ci/*.ts`: 466 passed, 0 failed. `actionlint` on `semgrep.yml`,
  and `deno fmt --check`, `deno lint` and `deno check` on the touched tests:
  clean.
- The full `./quality.sh` did not run its tests: it stops early because this
  container has no native `rust_scorer`.

<!-- vibe-quality-gate-skipped reason="./quality.sh exits 1 before its tests: native rust_scorer is not installed in this container" -->
