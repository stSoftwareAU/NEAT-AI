# PR summary — Issue #4248

## Summary

Re-ran the #3910 exchange patch study over the same 21 cluster-champion exports,
so the git column on the evidence page is now the observed bytes a receiver's
`git fetch` is sent, not the earlier pack-size-difference estimate.
`docs/evidence/exchange-patch-3910.json` is the harness's own output, and
`docs/evidence/exchange-patch-3910.md` carries the observed column and median,
the restated comparison (17 of 20, was 18 of 20) and an updated Decision. The
decision stands: patch transport is not adopted. Closes #4248.

## Spec

### Intent and Rationale

- The Decision rested on one observed fetch plus an estimate; it now rests on 20
  observed fetches.
- The harness was run unchanged at its last commit (`c46bfa05a9`) rather than
  restored to the tree: #4277 removed it on purpose and its note on the page
  says to check that commit out to reproduce.

### Essential Design Decisions

- The JSON is copied byte for byte from the harness output (then `deno fmt`), so
  its `commit` field names the code that ran (`c46bfa05a9`, `dirty: false`) and
  the old `gitDeltaNote` disclaimer is gone.
- The page still names no repository and keeps the anonymised `cluster-NN` file
  names, as before.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@f5b7df2ce838 — since
  2026-12-12T11:35:20Z (issue opened) — 2 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**. #4247 (`beeb4196`) is
  the change this issue was split from. #4277 (`78aa7ed7`) removed the harness
  and its `deno task` after the issue was opened, but kept the page and its
  numbers and points readers at `c46bfa05a9` to re-run, so it does not rule out
  this update. The issue's command was therefore run in a scratch worktree of
  `c46bfa05a9`, not at the head.
- The inputs are the 21 versions of the champion file published between
  2026-12-03T12:22Z and 2026-12-12T08:00Z in the private repository, fetched by
  commit SHA as the page's recipe describes. Every file's byte size, and every
  non-git field of all 20 pairs (full, gzip and patch sizes, neuron and synapse
  counts, top-level changes, exact reconstruction), matches the earlier run
  (`ae85dd4e`), so they are the same inputs.
- Run on 2026-12-15 with git 2.47.3, local `file://` remote.

## Evidence

Documentation and evidence data only; no code under `src/`, `scripts/` or
`test/` changes.

| Figure                               | Before (estimate)          | After (observed)           |
| ------------------------------------ | -------------------------- | -------------------------- |
| Median git bytes over 20 pairs       | 32,353                     | 32,299                     |
| Pairs where git < gzipped patch      | 18 of 20                   | 17 of 20                   |
| Exceptions                           | 13 → 14, 18 → 19           | 12 → 13, 13 → 14, 18 → 19  |
| Worst exception, git ÷ gzipped patch | 1.27 (4,624 against 3,654) | 1.08 (4,322 against 4,000) |

Per-pair observed fetch bytes are in the page's table and in
`result.pairs[].gitFetchBytes` of the JSON (`result.summary.medianGitFetchBytes`
is 32,299). The observed fetch is 19 to 732 B away from the old estimate per
pair.

## Test Plan

- No test changes: the harness and its tests were removed in #4277; the
  harness's own run checked every reconstruction (20 of 20 exact).
- `jq` comparison of the old and new JSON: every pair's fields other than the
  git column are identical (`true`); new JSON equals the harness output (`jq -S`
  diff empty).
- `deno fmt --check` on both evidence files: passed.
- `./quality.sh --lint-only` and `./quality.sh --check-only`: both passed
  (exit 0) on the head.

<!-- vibe-quality-gate-skipped reason="Full ./quality.sh exits 1 at preflight on this host: native libneat_ai_backpropagation is not installed (Issue #4241 requirement), unrelated to this documentation-only change. --lint-only and --check-only passed." -->
