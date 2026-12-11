# PR Summary — Issue #4228

## Summary

Principle 13 and NEAT-AI's `docs/incidents/` location already landed in #4237.
This PR covers NEAT-AI-core's part of the sibling rollout. Branch
`neat-ai-4228-incident-learning-location` (commit `c0bb9dc5`) is pushed to
stSoftwareAU/NEAT-AI-core, one commit ahead of its `Develop`, and the run
declares a cross-repo PR from it for the worker to open. That branch links
principle 13 from core's `AGENTS.md` and adds `docs/incidents/README.md` as
core's incident location. NEAT-AI-Discovery, NEAT-AI-scorer, NEAT-AI-Snapshot
and NEAT-AI-Backpropagation still need the same change, and this run cannot
write to them. The NEAT-AI changes are this summary and the worker-generated
handover note `docs/archive/handover/issue-4228.md` from the interrupted earlier
run. Part of #4228.

## Spec

### Intent and Rationale

- The issue asks that each sibling point to the canonical policy and keep a
  Markdown learning location. NEAT-AI's own part merged in #4237, so the
  remaining work is in the sibling repositories.
- Core's new page holds only the location and the core-specific provenance
  (crate version and commit, and the wasm bundle's SHA-256). It links NEAT-AI's
  template instead of copying it, so the template has one owner (principle 5).

### Essential Design Decisions

- NEAT-AI-core is in scope because NEAT-AI's `deno.json` declares it
  (`neatCore.repo: "stSoftwareAU/NEAT-AI-core"`) and the GitHub API reports
  `push: true` on it for this worker. The change takes the cross-repo path: a
  pushed branch plus a declared PR, not a follow-up issue.
- NEAT-AI's manifests do not declare the other four siblings. `deno.json` names
  only NEAT-AI-core and `@stsoftware/tags`, and there is no root `Cargo.toml`.
  Under the undeclared-repository rule nothing was pushed to them; each owns its
  own `AGENTS.md`, so the change belongs in that repository.
- The core bullet follows the rollout mechanism from #3977: core's `AGENTS.md`
  links the canonical policy in a local bullet, as it already does for
  principles 2, 6–8 and 10.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@40c307997696 — since
  2026-12-07T18:57:20Z (issue opened) — 0 overlapping, 0 cited by an owner, 1
  delivered by this issue. Classification: **partially superseded** — #4237
  (`9e0f6772`) delivered principle 13, `docs/incidents/` and the NEAT-AI links.
  The sibling rollout remains.
- Sibling state, read through the GitHub API on 2026-12-09: none of the
  `AGENTS.md`, `CONTRIBUTING.md` or `README.md` files of NEAT-AI-Discovery,
  NEAT-AI-scorer, NEAT-AI-Snapshot and NEAT-AI-Backpropagation mentions
  `ENGINEERING_PRINCIPLES` (or the file is absent), and none has
  `docs/incidents/`.
- An earlier run of this issue pushed the core branch and timed out before it
  declared the PR; no PR exists on that branch yet. This run declares it.

## Evidence

No NEAT-AI code or test changes: the NEAT-AI diff is this summary plus the
worker's handover note `docs/archive/handover/issue-4228.md` (new, 44 lines).
The NEAT-AI-core branch is documentation only (`git` compare against core's
`Develop`: 1 commit ahead, 0 behind):

- `AGENTS.md`: one new bullet in "Family-wide engineering principles" that links
  principle 13 and `docs/incidents/README.md`.
- `docs/incidents/README.md` (new): where records go, core provenance, the
  scrubbing rule, and a link to NEAT-AI's template (`#-template`, the anchor of
  `## 📝 Template` in NEAT-AI's `docs/incidents/README.md`).
- Checks the earlier run ran in that checkout:
  `markdownlint-cli2 AGENTS.md
  docs/incidents/README.md` reported 0 issues,
  and `deno run --allow-read scripts/check_mermaid.ts .` reported "all Mermaid
  blocks passed". Core's CI runs on the PR the worker opens.

```mermaid
flowchart LR
    P["NEAT-AI<br/>ENGINEERING_PRINCIPLES.md §13"] --> T["NEAT-AI<br/>docs/incidents/ template"]
    CA["NEAT-AI-core AGENTS.md<br/>(declared PR branch)"] --> P
    CA --> CI["NEAT-AI-core<br/>docs/incidents/README.md"]
    CI --> T
    O["Discovery · scorer ·<br/>Snapshot · Backpropagation"] -. "not yet linked" .-> P
```

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — "Ensure each sibling points to the existing canonical policy and
  uses a suitable Markdown learning location" — evidence: NEAT-AI-core branch
  `neat-ai-4228-incident-learning-location` (`c0bb9dc5`: `AGENTS.md` bullet plus
  `docs/incidents/README.md`) — reviewer: partial — reason: NEAT-AI-core's
  change is pushed but not yet merged and has no PR. NEAT-AI-Discovery,
  NEAT-AI-scorer, NEAT-AI-Snapshot and NEAT-AI-Backpropagation have nothing yet.
  They are not declared in NEAT-AI's manifests, so this run cannot push to them.
- **unrequested** — `docs/archive/handover/issue-4228.md`, the worker-generated
  handover note from the interrupted earlier run (commit `08176293`) — reviewer:
  unrequested — reason: the worker writes this note when a run is interrupted so
  the next run can continue. No criterion asks for it.

## Test Plan

- No NEAT-AI test or source changed; the NEAT-AI diff is this summary and the
  handover note `docs/archive/handover/issue-4228.md`. The NEAT-AI side is
  covered by `test/docs/EngineeringPrinciples.ts` from #4237.
- This summary, on the final head: `deno fmt --check` clean, `markdownlint-cli2`
  0 issues, `cspell` 0 issues.
- `deno test -A test/docs/EngineeringPrinciples.ts` on the final head: 18
  passed, 0 failed.
- `./quality.sh --rust-scorer-bin=<private rust_scorer> < /dev/null` on the
  final head passed: 10,887 passed, 0 failed, 55 ignored. The flag points at a
  `rust_scorer` built from NEAT-AI-scorer `c6af5d9`, because the host's shared
  cargo target had none and the default gate stops when it finds no binary.
