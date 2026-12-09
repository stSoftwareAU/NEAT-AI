# PR Summary — Issue #4228

## Summary

Principle 13 and NEAT-AI's `docs/incidents/` location already landed in #4237.
This run did NEAT-AI-core's part of the sibling rollout. It pushed branch
`neat-ai-4228-incident-learning-location` (commit `c0bb9dc5`) to
stSoftwareAU/NEAT-AI-core and declared the cross-repo PR for the worker to open.
That branch links principle 13 from core's `AGENTS.md` and adds
`docs/incidents/README.md` as core's incident location. NEAT-AI-Discovery,
NEAT-AI-scorer, NEAT-AI-Snapshot and NEAT-AI-Backpropagation still need the same
change, and this run cannot write to them. The only NEAT-AI change is this
summary. Part of #4228.

## Spec

### Intent and Rationale

- The issue asks that each sibling point to the canonical policy and keep a
  Markdown learning location. NEAT-AI's own part merged in #4237, so the
  remaining work is in the sibling repositories.
- Core's new page holds only the location and the core-specific provenance
  (crate version and commit, and the wasm bundle's SHA-256). It links NEAT-AI's
  template instead of copying it, so the template has one owner (principle 5).

### Essential Design Decisions

- NEAT-AI-core is in scope here because NEAT-AI's `deno.json` declares it
  (`neatCore.repo: "stSoftwareAU/NEAT-AI-core"`) and this run can push to it.
  The fix uses the cross-repo path: push a branch, then declare the PR with a
  marker. It does not file a follow-up issue.
- NEAT-AI's manifests do not declare the other four siblings. `deno.json` lists
  only NEAT-AI-core and `@stsoftware/tags`, and there is no `Cargo.toml` at the
  root. Under the undeclared-repository rule, this run pushed nothing to them.
  Each repository owns its own `AGENTS.md`, so the change belongs there.
- The core bullet uses the rollout mechanism from #3977: core's `AGENTS.md`
  links the canonical policy in a local bullet, as it already does for
  principles 2, 6–8 and 10.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@9e0f67720853 — since
  2026-12-07T18:57:20Z (issue opened) — 0 overlapping, 0 cited by an owner, 1
  delivered by this issue. Classification: **partially superseded** — #4237
  (`9e0f6772`) delivered principle 13, `docs/incidents/` and the NEAT-AI links.
  The sibling rollout remains.
- Sibling state, read through the GitHub API on 2026-12-09: NEAT-AI-core's
  `AGENTS.md` links the canonical policy but had no incident location. The
  `AGENTS.md`, `CONTRIBUTING.md` and `README.md` of NEAT-AI-Discovery,
  NEAT-AI-scorer, NEAT-AI-Snapshot and NEAT-AI-Backpropagation contain no link
  to `ENGINEERING_PRINCIPLES.md`. An issue search in each of the five siblings
  (incident, blameless, `ENGINEERING_PRINCIPLES`, 4228) found no open issue
  tracking this work.
- The GitHub API reports `push: true` on stSoftwareAU/NEAT-AI-core for this
  worker.

## Evidence

This run changes no NEAT-AI code or tests. The NEAT-AI-core branch is
documentation only:

- `AGENTS.md`: one new bullet in "Family-wide engineering principles" that links
  principle 13 and `docs/incidents/README.md`.
- `docs/incidents/README.md` (new): where records go, core provenance, the
  scrubbing rule, and a link to NEAT-AI's template.
- Checks run in that checkout:
  `markdownlint-cli2 AGENTS.md
  docs/incidents/README.md` reported 0 issues,
  and `deno run --allow-read scripts/check_mermaid.ts .` reported "all Mermaid
  blocks passed".

```mermaid
flowchart LR
    P["NEAT-AI<br/>ENGINEERING_PRINCIPLES.md §13"] --> T["NEAT-AI<br/>docs/incidents/ template"]
    CA["NEAT-AI-core AGENTS.md<br/>(this run's branch)"] --> P
    CA --> CI["NEAT-AI-core<br/>docs/incidents/README.md"]
    CI --> T
    O["Discovery · scorer ·<br/>Snapshot · Backpropagation"] -. "not yet linked" .-> P
```

## Acceptance Criteria

- **missing** — "Ensure each sibling points to the existing canonical policy and
  uses a suitable Markdown learning location" — reason: NEAT-AI (#4237) is done,
  and NEAT-AI-core waits on the declared cross-repo PR from branch
  `neat-ai-4228-incident-learning-location`. NEAT-AI-Discovery, NEAT-AI-scorer,
  NEAT-AI-Snapshot and NEAT-AI-Backpropagation do not link the policy and have
  no incident location. Each needs the same `AGENTS.md` bullet and
  `docs/incidents/README.md` in its own repository. NEAT-AI does not declare
  them, so this run cannot push there.

## Test Plan

- No NEAT-AI test or source changed. The NEAT-AI side was tested in #4237
  (`test/docs/EngineeringPrinciples.ts`).
- NEAT-AI-core branch: `markdownlint-cli2` and `scripts/check_mermaid.ts`
  passed, as listed under Evidence. The repository's own CI runs on the PR the
  worker opens.
