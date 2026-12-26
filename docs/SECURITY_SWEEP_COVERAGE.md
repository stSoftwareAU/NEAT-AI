# 🔍 Security sweep coverage

This page records which `src/` directories the periodic **trust-boundary sweep**
has audited, and what each pass concluded. It exists so a later sweep does not
re-audit ground already cleared — a directory listed here as **clean** was read
in full under the lens below and needs re-reading only when it changes
materially.

It is a coverage ledger, not a vulnerability register. Confirmed findings are
filed as individual GitHub issues and linked from the table; the disclosure
process for anything found outside this sweep is in
[`SECURITY.md`](../SECURITY.md).

## 🔬 The lens

Every swept directory is read against the same three questions:

1. **Untrusted input → dangerous sink.** Untrusted input is anything
   deserialised from a model/creature JSON file, a dataset file on disk, or a
   network fetch, plus any caller-supplied string that could originate outside
   the developer's own code. Dangerous sinks are filesystem path construction,
   `Deno.run` / `Deno.Command`, `eval` / `new Function` / dynamic `import()`,
   shell strings, and log injection.
2. **Unbounded allocation or recursion** driven by an externally-supplied value
   — an allocation size, loop bound, or recursion depth taken straight from
   parsed file data with no cap.
3. **Privileged CI context** — anything reading secrets or env, or writing
   somewhere a CI job trusts.

A value that can only come from developer-written code in-process is **not** a
finding, but each pass records what it considered and dismissed so the next
sweep does not relitigate it.

## 📋 Coverage

| Area                                           | Pass                           | Disposition                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/wasm/`, `.github/workflows/`, and friends | #3673 (`vibe-msi7zknu-e4a289`) | Findings filed as #3667–#3672; residue tracked on #3673.                                                                                                     |
| `src/transfer/`                                | #3685                          | **Finding** → #3714 (unbounded allocation at the checkpoint deserialisation boundary).                                                                       |
| `src/intelligentDesign/` (incl. `workers/`)    | #3685                          | **Finding** → #3715 (path traversal from an unvalidated neuron `uuid`).                                                                                      |
| `src/multithreading/` worker `import()`        | #3685                          | **Resolved in-tree** — scheme allowlist added; see below. The call site was later removed with the `customCost` option.                                      |
| `bench/`, `test/`                              | —                              | Deliberately out of scope. Neither ships to consumers, and neither processes untrusted input in production. Include only if a future finding gives a reason. |

## 🔐 Resolved: worker `import()` scheme (#3685)

#3673 flagged `WorkerProcessor.ts:117` and `EpisodeWorkerProcessor.ts:127` as
taking a caller-supplied module specifier for `await import()` with no scheme
restriction, and deferred the judgement. **Resolved by adding the allowlist**
rather than by writing down a trust argument.

The trust argument was available — both values are developer configuration today
— but it is not durable. Neither the type (`AdapterDescription.url: string`,
`customCost.filePath: string`) nor the call graph prevents a value arriving from
a remote manifest such as a downloaded experiment description or a shared job
spec, and at that point an `https:` or `data:` specifier executes attacker code
inside the worker. Documenting "this can never come from an untrusted source"
would have been a claim the code does not enforce.

`assertLocalModuleSpecifier()` (`src/utils/ModuleSpecifierGuard.ts`) now runs
before the episode adapter `import()`. It rejects ASCII controls U+0000–U+001F
and U+007F in the original string before trimming, so URL parsing cannot remove
tabs/newlines to reveal a hidden scheme. After trimming, it rejects any pair of
leading `/` or `\` separators, including mixed pairs and UNC paths, to block
protocol-relative resolution (Issue #4414). Otherwise, relative paths, absolute
filesystem paths (including Windows drive letters), and `file:` URLs pass; every
other scheme — `https:`, `http:`, `data:`, `blob:`, `jsr:`, `npm:` — is rejected
with a `ValidationError` naming the scheme.

```mermaid
flowchart LR
    A[Caller config<br/>RL adapter] --> B{assertLocalModuleSpecifier}
    B -- "relative · absolute · file:" --> C["await import()"]
    B -- "controls / paired separators<br/>or disallowed scheme" --> D[ValidationError<br/>import never runs]
```

The two call sites differ in how the rejection surfaces, deliberately:

- **Custom cost** (`WorkerProcessor.loadCustomCostFromFile`) — the guard sat
  _outside_ the existing try/catch so the typed `ValidationError` reached the
  caller instead of being flattened into a generic load failure. This call site
  has since been removed with the `customCost` option, so the episode adapter is
  the one dynamic `import()` left.
- **Episode adapter** (`EpisodeWorkerProcessor.handleInit`) — the guard runs
  first inside `handleInit`, ahead of WASM init, and the rejection travels back
  over the worker protocol as `initialize: { status: "ERROR" }`, which is that
  protocol's fail-loud channel.

Regression cover: `test/utils/ModuleSpecifierGuard.ts` for the predicate, plus
`test/creature/EpisodeWorkerProcessorSpecifierGuard_test.ts`, which asserts the
remaining call site returns the guard error for remote schemes,
control-obfuscated specifiers and paired leading separators, while a local
specifier reaches import resolution. (The matching custom-cost cases in
`test/multithreading/WorkerProcessor.ts` went with the custom cost loader.)

## 📝 Observed, not filed

Recorded so a later sweep recognises these as judged rather than missed.

- **Log injection from creature strings** — low. Unvalidated `uuid` / `squash`
  values are interpolated into log lines with no newline escaping
  (`ImproveSquash.ts:205-207`, `:421-424`, `:463-466`, `:523-531`;
  `TacitKnowledge.ts:94-96`, `:159-163`, `:169-172`). A `uuid` containing a
  newline forges log records. Relevant only where logs are machine-parsed; no
  code execution. Captured on #3715 alongside the traversal in the same file.
- **`src/wasm/WasmModuleLoader.ts:507`** — not a finding. This third
  `await import()` takes a specifier built from a fixed literal relative to
  `import.meta.url`, not from caller input, so the #3685 allowlist does not
  apply to it.
- **`src/intelligentDesign/workers/deno/worker.ts:20`** — not a finding. The
  specifier is a hard-coded string literal with no interpolation.

## 🔗 Sibling docs

- **[../SECURITY.md](../SECURITY.md)** — vulnerability disclosure policy and the
  in-repo security automation.
- **[REPO_GOVERNANCE.md](REPO_GOVERNANCE.md)** — CI/CD code ownership and branch
  protection.
- **[../AGENTS.md](../AGENTS.md)** — coding conventions, including the
  secure-coding principles this sweep applies.
