## Summary

Reject ASCII controls and paired leading separators in episode adapter module
specifiers before import. Preserve ordinary relative paths, absolute paths,
Windows drive paths and `file:` URLs. Closes #4414.

## Spec

### Intent and Rationale

- URL parsing can discard tabs/newlines or interpret paired separators as a
  remote authority. Reject these ambiguous inputs in the existing policy owner,
  `assertLocalModuleSpecifier`, before the worker imports them.

### Essential Design Decisions

- Check U+0000–U+001F and U+007F in the original string before trimming; then
  reject two leading separators drawn from `/` and `\` in any combination. This
  deliberately also rejects UNC paths.
- Keep the existing scheme restriction and the worker's call to the shared
  guard. New rejection messages are fixed text and never echo the rejected
  specifier.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@8f078a1f59ac — since
  2026-12-25T15:19:11Z (issue opened) — NOT verified: `description.url` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked; `evil.example/a.ts` is not a file at that path on Develop and no
  commit since the issue was opened touched it, so it was not checked
- Classification: **actionable**. Independently queried GitHub's commits API for
  `src/utils/ModuleSpecifierGuard.ts`, `src/creature/EpisodeWorkerProcessor.ts`
  and `INTENT.md` since issue creation: each returned `[]`. The contents API
  returned HTTP 404 for `INTENT.md`. Base checkout:
  `8f078a1f59ac7d2d03f57888a0471c06f8eaf235`.
- Graft tools were not exposed in this session; direct repository reads were
  used.

## Evidence

- #4414: Episode adapter import() guard misses tab/newline-obfuscated and
  protocol-relative specifiers (src/utils/ModuleSpecifierGuard.ts:54).
- Backend-only change; verified the predicate and real
  `EpisodeWorkerProcessor.process()` initialise response without external hosts.
- The original triggers are closed with no trivial bypass within these input
  families: the raw-string check catches controls even at the edges or within a
  scheme, while the trimmed prefix check catches all four separator pairs behind
  surrounding whitespace. Existing scheme validation still runs on the remaining
  inputs. The single policy owner remains `src/utils/ModuleSpecifierGuard.ts`.

## Test Plan

- [x] Added regression tests and observed failures on unchanged base production
      code.
- [x] Applied the guard fix and observed all 16 targeted tests pass.
- [x] Updated security documentation and reviewed the scoped diff and staged
      paths.
- Added identifiers, each observed **base-failing / head-passing**:
  - `test/utils/ModuleSpecifierGuard.ts::ModuleSpecifierGuard rejects ASCII controls before trimming`
  - `test/utils/ModuleSpecifierGuard.ts::ModuleSpecifierGuard rejects paired leading separators`
  - `test/creature/EpisodeWorkerProcessorSpecifierGuard_test.ts::EpisodeWorkerProcessor: rejects control-obfuscated adapter URLs before import`
  - `test/creature/EpisodeWorkerProcessorSpecifierGuard_test.ts::EpisodeWorkerProcessor: rejects paired-separator adapter URLs before import`
- Command:
  `deno test --allow-read --allow-env --cached-only test/utils/ModuleSpecifierGuard.ts test/creature/EpisodeWorkerProcessorSpecifierGuard_test.ts`.
  Base: 12 passed, 4 failed. Predicate regressions reported
  `Expected function to throw`; worker regressions returned
  `this.adapter.assertContract is not a function` and
  `Could not convert URL to file path` instead of the guard errors. After the
  fix: **16 passed, 0 failed**.
- Predicate cases cover all 33 ASCII controls at leading, trailing, embedded and
  standalone positions, all four separator pairs with plain/space/NBSP wrappers,
  and exact `ValidationError` messages and `OTHER` reasons. Worker cases assert
  exact initialise errors through `process()`.
- Added
  `test/utils/ModuleSpecifierGuard.ts::ModuleSpecifierGuard accepts local specifiers with surrounding spaces`;
  it passes on both base and head. Existing acceptance cases and the worker's
  local-specifier control remain unchanged. No existing assertions were removed
  or weakened.
- Targeted `deno fmt --check` (five changed source/test/security files),
  `deno lint` (three source/test files), and `deno check` (guard, worker and
  both test files): **passed**. `git diff --check`: **passed**.
- `timeout 240 ./quality.sh < /dev/null`: **failed at native preflight** with
  `Native rust_scorer is required (quality.sh default) but was not found.` No
  full-suite result is claimed. No dependency or gate workaround was added.

## Merge verification

Full quality gate and CI remain unverified; this container lacks `rust_scorer`.
Push and PR creation belong to the completion phase.

Skipped/not checked: full-suite execution after the failed preflight,
remote-host imports and an HTTPS-based installation. Remaining risk: those
environments were not exercised; direct predicate and worker initialise
regressions pass locally.
