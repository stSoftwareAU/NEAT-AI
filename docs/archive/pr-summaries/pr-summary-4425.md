## Summary

Added `--no-suppress-errors` to the Semgrep CI scan so scanner failures fail the
check. Extended the parsed-YAML workflow validator and documented error
propagation in `SECURITY.md`.

Closes #4425

## Spec

### Intent and Rationale

- Semgrep suppresses scanner errors by default. Disabling that default keeps an
  invalid rule file from producing a green SAST check without a completed scan.
- The existing pinned image, three rule packs, token prohibition and checkout
  security controls are preserved.

### Essential Design Decisions

- Extend `analyse` in `test/ci/SemgrepTokenConfig.ts`, reusing its YAML parsing,
  mapping checks, continuation handling, fixtures and workflow enumeration.
  Token/config and rule-pack checks remain in place.
- Inspect commands in parsed `run` steps. Shell words distinguish comments,
  quoted prose, command boundaries and config values from actual flags. Direct
  commands and `bash -c` / `sh -c` wrappers are covered; this is a static check,
  not an interpreter for dynamically constructed shell commands.
- Each recognised CI command needs its own flag; a later `--suppress-errors`
  override is rejected. Malformed workflow structures and unfinished shell
  quotes or escapes throw rather than pass silently.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@5c902f80d280 — since
  2026-12-26T12:27:05Z (issue opened) — 1 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE: `bad.yml` is named without a directory
  and is not a file at the root of Develop, so it was not checked;
  `cli/src/semgrep/commands/ci.py` is not a file at that path on Develop and no
  commit since the issue was opened touched it, so it was not checked.
  Classification: **actionable**.
- Reviewed commit `da952b663724ca9ea8f82e08a74975c57d5343a8` and merged PR #4426
  via GitHub: they remove the token conflict, but leave error suppression
  enabled. API path queries for `INTENT.md`, `bad.yml` and
  `cli/src/semgrep/commands/ci.py` returned no intervening commits. There is no
  current `INTENT.md` in this checkout. The last two paths describe scratch
  input and upstream Semgrep source, respectively.
- Independently installed Semgrep 1.163.0 in a disposable Python environment.
  Its `commands/ci.py` declares the paired suppression flag with `default=True`.
  Local valid and malformed rules reproduced the exit behaviour below without
  downloading registry rule packs.

## Evidence

CI and documentation only; no visual surface changed.

Semgrep 1.163.0, in a temporary git repository with a Python target, no app
token, metrics disabled and version checks disabled:

| Local rules    | `--no-suppress-errors` | Exit | Observed result                     |
| -------------- | ---------------------- | ---- | ----------------------------------- |
| Valid rule     | absent                 | 0    | One rule, one Python target scanned |
| Malformed YAML | absent                 | 0    | Invalid YAML; error suppressed      |
| Malformed YAML | present                | 7    | Invalid YAML; failure propagated    |
| Valid rule     | present                | 0    | One rule, one Python target scanned |

The malformed file contained `rules: [` followed by a newline. Commands used
`semgrep ci --config bad.yml --metrics=off`, with and without the new flag.
Without the flag the diagnostic included:

> There were errors during analysis but Semgrep will succeed

```mermaid
flowchart LR
    A[PR scan] --> B[semgrep ci --no-suppress-errors]
    B --> C{Scanner result}
    C -->|Successful clean scan| D[Exit 0]
    C -->|Invalid rules or scanner failure| E[Non-zero exit]
    E --> F[Failed SAST check]
```

Issue provenance checked through `gh issue view`:

- #4425: Semgrep check passes green when Semgrep itself fails (`semgrep ci`
  suppresses errors)
- #4403: Semgrep passes SEMGREP_APP_TOKEN with `--config`

## Test Plan

- `test/ci/SemgrepTokenConfig.ts::every workflow semgrep ci invocation propagates scanner errors`
  failed against the unchanged workflow, reporting `semgrep.yml`, job `semgrep`,
  and the missing `--no-suppress-errors`. It passes after the workflow change.
- Added positive and negative fixtures for inline commands, literal/folded YAML
  blocks, continuations, comments, step names, quoted/unquoted prose, shell
  wrappers, conditional commands, repeated invocations, overriding flags, config
  values and flags belonging to earlier/later commands. Malformed structure,
  quote and escape cases assert specific error messages.
- Corpus: the repository check reads every workflow YAML file. Base: one true
  finding at `.github/workflows/semgrep.yml:50`; head: zero findings. Observed
  false positives: 0; false negatives: 0 for this corpus. Markdown archives and
  TypeScript fixture sources are not workflow inputs.
- No existing test declaration or behaviour assertion was removed. Existing
  token/config fixtures still pass; only their historical exit-zero wording was
  corrected. `test/ci/SemgrepRulePacks.ts` remains unchanged and passes.
- `deno test -A test/ci/*.ts < /dev/null`: **561 passed, 0 failed** on the final
  code. This includes existing image-pinning, checkout, trigger and token/config
  regression checks. No existing fixtures needed a new environment prerequisite.
- `deno fmt --check`, `deno lint` and `deno check` on the changed TypeScript,
  formatting on `SECURITY.md`, `actionlint .github/workflows/semgrep.yml`, and
  `git diff --check`: passed.
- `timeout 300 ./quality.sh < /dev/null`: **failed at preflight**, exit 1:
  `Native rust_scorer is required (quality.sh default) but was not found.` The
  full gate did not reach its checks or tests. No fallback or gate bypass was
  introduced.
- Searched related Semgrep wording in the workflow, security policy, README,
  repository guidance and documentation. Historical PR summaries remain records
  of their original changes; current workflow/test comments no longer claim this
  guarded command exits zero on a token conflict.

## Merge verification

Remote CI and routine code review are pending; no push or PR lifecycle operation
was assigned to this executor.

Not checked: the full quality suite (missing native scorer), the pinned Docker
image runtime, and live registry rule-pack failure behaviour. The installed
pinned CLI was exercised with local rules; no production credentials were used.
