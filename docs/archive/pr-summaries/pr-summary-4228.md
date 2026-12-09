# PR Summary — Issue #4228

## Summary

Added blameless incident learning to the canonical family engineering policy as
principle 13 in `docs/ENGINEERING_PRINCIPLES.md`. Added
`docs/incidents/README.md` as NEAT-AI's place for incident records, with a
compact template. `AGENTS.md`, `CONTRIBUTING.md` and `docs/README.md` now link
to both, and the existing docs link test checks those links. NEAT-AI-Discovery
and NEAT-AI-scorer still do not link the canonical policy, and this run cannot
write to them. Part of #4228.

## Spec

### Intent and Rationale

- The owner asked to extend the existing canonical document rather than add a
  parallel standard, so the policy is one new principle. The new page holds only
  the location and template, and links back to the principle.
- Reviews are proportionate. An ordinary defect still needs only its failing
  regression test (principle 2). The principle says outright that a review is
  never a merge gate and that no check demands one.

### Essential Design Decisions

- No test checks the policy wording. Following #3142 and the existing
  `test/docs/EngineeringPrinciples.ts` style, the tests assert link targets
  only. The repository-wide anchor test also checks every
  `#13-learn-from-significant-failures-without-blame` citation, so renaming the
  heading breaks the build.
- Records go in `docs/incidents/`, not `docs/archive/`. `docs/README.md`
  describes the archive as "historical material … Read on demand, not as part of
  the topic flow", and these records are meant to be found.
- The principle keeps incident records (engineering history) apart from the
  evolutionary learnings of principle 12 (advisory search data). Neither feeds
  the other, and neither adds a runtime dependency.
- The sibling rollout uses the mechanism #3977 established: each sibling links
  `NEAT-AI/docs/ENGINEERING_PRINCIPLES.md` from its own agent guidance. A
  sibling that already does so picks up principle 13 with no change in that
  repository.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@43d688f98cb0 — since
  2026-12-07T18:57:20Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**.
- Sibling state read through the GitHub API on 2026-12-09: NEAT-AI-core's
  `AGENTS.md` links the canonical policy. The `AGENTS.md` files of
  NEAT-AI-Discovery and NEAT-AI-scorer contain no link to it.
  NEAT-AI-Backpropagation has no `AGENTS.md`.
- stSoftwareAU/VibeCoder#5853, the fleet-wide practice, is open and public. The
  principle links it as the practice it applies, and nothing in this change
  depends on it landing.

## Evidence

This change is documentation plus one docs test: no runtime code changes and no
UI files.

```mermaid
flowchart LR
    P["ENGINEERING_PRINCIPLES.md<br/>principle 13"] <--> I["docs/incidents/README.md<br/>location + template"]
    A["AGENTS.md"] --> P
    A --> I
    C["CONTRIBUTING.md"] --> P
    C --> I
    D["docs/README.md"] --> I
    S["Sibling AGENTS.md<br/>(NEAT-AI-core today)"] -. "links canonical policy" .-> P
```

## Acceptance Criteria

- **missing** — "Ensure each sibling points to the existing canonical policy and
  uses a suitable Markdown learning location" — reason: NEAT-AI-Discovery and
  NEAT-AI-scorer do not link the canonical policy, and NEAT-AI-core has no
  incident-record location. This run's writes reach only NEAT-AI, and none of
  this is a dependency root-cause fix the cross-repo path allows. NEAT-AI-core
  already links the whole document, so principle 13 reaches it.

## Test Plan

- `test/docs/EngineeringPrinciples.ts` (edited, additive only; no existing
  assertion removed). New tests:
  - `docs/incidents/README.md internal links resolve`
  - `the engineering principles link to the incident learning records`
  - `docs/incidents/README.md defers to the canonical engineering principles`
  - `docs index links to the incident learning records`
  - `AGENTS.md links to the incident learning records`
  - `CONTRIBUTING.md links to the incident learning records`
- TDD: these six tests ran before the docs existed and failed (12 passed, 6
  failed). After the docs change the file gives 18 passed, 0 failed.
- `deno test -A test/docs/*.ts`: 324 passed, 0 failed. This covers the
  docs-index and private-repo-reference guards on the new page.
- Gate: `./quality.sh < /dev/null` failed at the optional Discovery step with
  "❌ Discovery library file not found" after the NEAT-AI-Discovery build
  finished. This is an environment fault; the diff touches no Discovery code.
  `./quality.sh --skip-discovery < /dev/null` passed dependency update,
  `deno fmt`, `deno lint`, bash checks and `deno check`. Its test stage logged
  10,745 passing tests and no failures before my 1,500 s cap stopped it. A
  re-run of `./quality.sh --skip-discovery < /dev/null` with a 2,400 s cap
  exited 0: `ok | 10887 passed (5 steps) | 0 failed | 55 ignored (13m28s)`.
