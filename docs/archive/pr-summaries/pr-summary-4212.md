## Summary

The NEAT-AI package work merged in #4213, and its test fix and audit table
merged in #4214. The one item left was to link the follow-ups as they close. The
six family pull requests that were still open at #4214 have now merged. This PR
records that in the follow-up status table in `docs/RUST_BUILD_CLEANUP.md`,
which completes the tracker. Closes #4212.

## Spec

### Intent and Rationale

- The issue asks for follow-ups to be linked "as they close". The other
  requirements were delivered by #4213 and #4214, so this change only updates
  the existing table and its paragraph. It adds no new document and changes no
  code.

### Essential Design Decisions

- Each state in the table was read through the GitHub API in this run, not
  carried over from the #4214 record.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@cf26673b13b7 — since
  2026-12-05T06:55:38Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **partially superseded**. #4213 and
  #4214 delivered everything except the closing follow-up links, which this PR
  adds.
- States read through the GitHub API on 5 December 2026:
  - Backpropagation #223: merged 09:32 UTC, #222 closed.
  - Discovery #2592: merged 09:36 UTC, #2591 closed.
  - Forests #169: merged 09:32 UTC, #168 closed.
  - Lamarck #304: merged 09:33 UTC, #303 closed.
  - scorer #695: merged 09:38 UTC, #694 closed.
  - Examples #902: merged 09:58 UTC; it has no follow-up issue.
  - The other seven pull requests and five issues were already merged and closed
    at #4214.
- `scripts/cargo-build-cleanup.sh` on `Develop` is byte-identical (`cmp`) to
  NEAT-AI's copy in ten repositories: core, Backpropagation, Discovery, Forests,
  Lamarck, scorer, Ockham, Rebase, Refinery and Predict.
- Examples carries no copy of the helper. Its
  `common/ensure_neat_ai_native_scorer.sh` on `Develop` installs the scorer by
  calling the scorer's own `scripts/runlib.sh`.

## Evidence

Documentation-only change (`docs/RUST_BUILD_CLEANUP.md`); no code, test or UI
files.

## Test Plan

- No test was added or edited, because the diff changes only Markdown.
- `deno test -A test/scripts/RustBuildCleanup.ts < /dev/null`: 13 passed, 0
  failed (unchanged regression coverage for the cleanup lifecycle).
- `./quality.sh --skip-tests --skip-discovery < /dev/null`: exited 0. This ran
  format, lint, bash syntax, the type check and the WASM sync, and left no file
  changes.
- Full `./quality.sh < /dev/null`: exited 1 before the tests started, with
  `❌ Native rust_scorer is required (quality.sh default) but was not found.`
  This host has no `../NEAT-AI-scorer` checkout and no `rust_scorer` on PATH.

<!-- vibe-quality-gate-skipped reason="full ./quality.sh test stage needs a native rust_scorer absent on this host; --skip-tests --skip-discovery run passed and the cleanup tests passed" -->

Not checked: the full test suite (no native scorer here), and CI runs in the
family repositories beyond each pull request's merged state.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
