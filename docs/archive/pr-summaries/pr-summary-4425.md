## Summary

Added `--no-suppress-errors` to the Semgrep CI scan so scanner failures fail the
check. Extended the parsed-YAML workflow validator and documented error
propagation in `SECURITY.md`. The package version advances from Develop’s
`9.1.95` to `9.1.96`.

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

- Develop already excludes the app token from the Semgrep job under #4403. The
  command still uses explicit rule packs and needs to propagate scanner
  failures.
- The original PR tested Semgrep 1.163.0 with local rules. Its `commands/ci.py`
  sets error suppression to `True` by default.

## Evidence

The workflow, tests, documentation and package version change. No visual surface
changed.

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
- The workflow test checks all workflow YAML files. The merged workflow at
  `.github/workflows/semgrep.yml` passes alongside the existing token and
  rule-pack tests. All existing test declarations and assertions remain in
  place.

## Merge verification

- `deno test -A test/ci/Semgrep*.ts` passed all 61 tests on the merged tree.
- Deno formatting, linting of the changed TypeScript, `deno check`,
  `actionlint .github/workflows/semgrep.yml`, Markdown linting and
  `git diff --check MERGE_HEAD` passed.

Verification excluded the full regression suite, the Docker runtime and live
registry rule-pack failures. The CLI results above come from the original local
rule experiment.
