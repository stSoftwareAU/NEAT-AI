# 🧭 NEAT-AI Engineering Principles

> **Summary** — The canonical engineering policy for the whole NEAT-AI
> repository family. It is written for human contributors and coding agents
> equally: one contract, one wording, no agent-only dialect. Repository-specific
> files ([`AGENTS.md`](../AGENTS.md), [`CONTRIBUTING.md`](../CONTRIBUTING.md))
> hold the local mechanics — commands, directory layout, invariants — and link
> here for the shared rules rather than restating them (Issue #3979).

## 👥 Who this applies to

Everyone who changes code in the NEAT-AI family, whether they are a person or a
coding agent. The inventory of the public repositories — every sibling and how
it depends on the others — is published once in
[`README.md` §Related Repositories](../README.md#-related-repositories); it is
not repeated here, and the private consumers below are deliberately absent from
it. What matters for policy is the three roles a repository can play:

- **Public libraries** — [NEAT-AI](https://github.com/stSoftwareAU/NEAT-AI) and
  its published siblings. Application-agnostic, and bound by principle 11.
- **Shared components** —
  [NEAT-AI-core](https://github.com/stSoftwareAU/NEAT-AI-core) above all, the
  lowest reusable layer where shared logic belongs (principle 10). The
  [TypeScript](https://www.typescriptlang.org/) (TS) → Rust migration rules
  (principles 6–9) govern everything that moves into it.
- **Private downstream consumers** — the stock-market products. They sit
  downstream of every public repository and must keep their domain behaviour to
  themselves (principle 11).

## 📜 The principles

### 1. [Test-driven development (TDD)](../CONTRIBUTING.md#2--write-failing-tests-first-tdd) comes first

Write the failing test before the behaviour. New behaviour and bug fixes both
start with a test that fails for the right reason, then the implementation that
makes it pass. See
[`CONTRIBUTING.md` §Write Failing Tests First](../CONTRIBUTING.md#2--write-failing-tests-first-tdd).

### 2. A post-release defect starts with the smallest reproducing test

When a defect is found after release — including after a capability has moved to
Rust — the first commit adds the **smallest** test that reproduces it. Fix the
canonical implementation only once that test is red. Never fix first and
reconstruct the test afterwards; a test that was never observed failing proves
nothing.

### 3. Tests describe behaviour, not implementation

A test asserts on outcomes: returned values, persisted state, raised errors. If
it would still pass after a complete internal rewrite that produced the same
outcomes, it is a behaviour test — and a migration to Rust is exactly such a
rewrite. A test that asserts _how_ the code works instead (which internal method
was called, source text grepped for a pattern, line counts) blocks the
migrations this document mandates and is not written. Timing belongs in
benchmarks, never in a unit test. The concrete list of what this rules out in
this repository is in [`AGENTS.md` §Testing](../AGENTS.md#-testing).

### 4. One implementation owner per capability

Every capability has exactly one owning implementation in exactly one
repository. Two implementations of one capability drift, and the drift is
discovered by users rather than by tests.

### 5. [Do not repeat yourself (DRY)](https://en.wikipedia.org/wiki/Don%27t_repeat_yourself) across the family

Shared behaviour, fixtures and policy are defined once and consumed everywhere
else. That includes documents: a rule stated here is **linked**, never copied,
by the repositories that follow it.

### 6. Migrate TypeScript → Rust incrementally, and finish each step

A migration is one small capability moved **completely**:

1. Prove the Rust implementation using the **existing** TypeScript tests for
   that capability; add parity fixtures only where the existing suite does not
   reach.
2. Prove parity **or a deliberate, tested and justified improvement** for every
   covered scenario. A deliberate difference is documented; it is never forced
   into byte parity, and it is never left undocumented.
3. Route the production path to Rust/core.
4. Delete the superseded TypeScript implementation, and any helper left with no
   other caller, **in the same migration**.

If core cannot yet handle a required scenario, do not cut that scenario over.
Improve core first, then return to the migration.

Step 4 is gated, not automatic: removing a superseded implementation needs a
clean [`scripts/parity-gate.sh`](PARITY_GATE.md) run pasted into the pull
request and the maintainer sign-off that
[PARITY_GATE.md §Release checklist](PARITY_GATE.md#release-checklist) requires.
[TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md) records what currently lives where.

### 7. No fallback, no shadow implementation, no long-lived dual path

Once a capability is migrated, the superseded implementation is gone. There is
no runtime fallback, no shadow execution, no dual path, and no "compatibility
copy" kept just in case. A fallback silently masks defects in the canonical
implementation, which is precisely the failure a migration is meant to expose.
Call sites fail loud with an actionable error when the native side is
unavailable, naming the fix. The worked example in this repository is the set of
WebAssembly ([WASM](GLOSSARY.md#-acronyms))-only operations, listed in
[`AGENTS.md` §WASM-only operations](../AGENTS.md#wasm-only-operations-no-ts-fallback).

### 8. Rollback is versioning and pinning, not duplicate code

The operational answer to "the new implementation is wrong in production" is to
re-pin the last known-good release, not to keep a second code path alive. Every
cross-repository dependency is therefore pinned to an immutable revision rather
than to a moving branch, so a rollback is a repin of published artefacts — for
the vendored core that means restoring `neatCore.rev` **and** its `assetSha256`,
re-running `./build.sh`, and committing the regenerated bundle together, exactly
as [CORE_DEPENDENCY_POLICY.md](CORE_DEPENDENCY_POLICY.md) sets out.

### 9. Migrations are small, independently reviewable and revertible

One capability per migration, reviewable on its own, revertible on its own. A
migration that bundles several capabilities cannot be reverted without also
reverting work that was fine.

### 10. Shared logic belongs in the lowest sensible reusable component

Logic that more than one product needs belongs in the lowest reusable component
of the family — normally NEAT-AI-core. Orchestration and policy (which
capability to run, when, with what configuration) stay with the owning product
or experiment. Pushing policy down into a shared library makes it unshareable;
keeping shared logic up in a product makes it duplicated.

### 11. Public libraries stay application-agnostic

The public NEAT-AI libraries are general-purpose. Private stock-market usage
must not leak into the public library contract, and must never be promoted as
part of it: no domain-specific naming, defaults, fixtures or assumptions in the
public Application Programming Interface (API) — the surface catalogued in
[API_REFERENCE.md](API_REFERENCE.md). Domain behaviour lives in the private
consumer.

### 12. Share evolutionary learnings, not runtime dependencies

Evolution is a continuous, decentralised search. Independent workers may
periodically exchange their fittest creatures and experimental evidence through
durable, asynchronous artefacts. A worker must not depend on another worker
being online, current, or responsive. Do not introduce a central evolution
controller, direct peer communication, distributed locks, or a mandatory shared
service merely to avoid duplicated search.

- **Learn from work already done.** Prefer cheap, opportunistic hints from
  existing scored trials, traces and statistics over new exhaustive scans. Reuse
  positive results, investigate neutral changes for possible compensated
  pruning, and learn from failures. A candidate that improves on its own
  incumbent is useful evidence even if another candidate wins the batch.
- **Evidence is advisory.** Key learnings to the relevant creature or affected
  structure, data/corpus, objective and evaluation context. Positive learnings
  are proposals to replay and independently verify; negative learnings are
  temporary, context-dependent guidance, not permanent bans. Preserve
  exploration and reconsider evidence when its context changes. Never promote a
  candidate based only on cached evidence or a proxy score.
- **Sharing is best-effort.** Use existing asynchronous persistence and
  publication boundaries where practical, with bounded time, storage and
  retries. Retain unpublished learnings locally for later retry where possible.
  Missing, stale, incompatible or corrupt evidence must not prevent otherwise
  valid local evolution or publication of a verified improvement. Ignore or
  quarantine unusable evidence with actionable diagnostics; a lost cache may
  cost efficiency but must not break correctness. Some duplicated computation is
  preferable to coordination fragility.
- **Keep the scorer authoritative.** Apply the existing validation and
  authoritative paired scoring/acceptance contract to every proposed change,
  including replay, combination and pruning. Measure verified improvement per
  unit of compute or host-hour, charging all additional work; preserve the
  ordinary search budget and retain new heuristics only on evidence of benefit.
- **Implement new optimisation and shared structural logic in Rust.** Reuse
  existing canonical core/scorer capabilities; do not add algorithms to retiring
  TypeScript paths. Keep transport, scheduling and deployment policy with the
  consumer. Optional learnings are input data, not a second compute
  implementation: their absence does not relax principle 7 or justify a
  TypeScript fallback when the required native capability is unavailable.

### 13. Learn from significant failures without blame

Repairing a significant failure is not the end of it: the family should come out
of it better able to catch that **class** of failure. Reviews are blameless and
apply to people and coding agents alike. They examine what the system did and
why its safeguards let it through, never who made the change.

- **Proportionate, not routine.** Review significant regressions and near
  misses: wrong scoring, activation or gradient results; lost evolutionary
  progress; corrupt or incompatible creatures; broken cross-engine parity;
  regressions that invalidate performance or training evidence; security
  failures or unsafe automation; repeated failures; substantial lost compute; or
  consequential downstream exposure. An ordinary, isolated defect needs only its
  failing regression test (principle 2) and the normal issue and pull-request
  evidence. A review is never a merge gate: no pull request needs one, and no
  check is added to demand one.
- **Contain first.** Restore safe operation — for example, re-pin the last
  known-good release (principle 8) or stop the harmful automation — before
  writing anything. A review never delays an urgent fix.
- **Record what can be observed.** Give the facts and their timeline; the
  provenance of the revisions, fixtures, corpora and benchmarks involved;
  causes, split into confirmed and suspected; why the existing tests and checks
  did not catch it; and what worked. Name missing evidence rather than filling
  the gap. Describe a coding agent's inputs, actions and outputs; do not
  speculate about its internal reasoning.
- **Fix the class, not just the instance.** File each preventive action — an
  independent behavioural test, a negative test, a parity fixture, better
  observability, a simpler owner — as a linked issue against the capability's
  canonical owner (principles 4 and 10). Close it on independent behavioural
  verification at the affected boundary, not on a merged document. Do not add a
  redundant gate or a "be careful" rule where a check could catch the class.
- **Keep records where readers look.** Each repository keeps its reviews as
  Markdown in its own documentation and links this principle from its own agent
  and contributor guidance, as it links the rest of this document. NEAT-AI keeps
  them in [`docs/incidents/`](incidents/README.md), with the template. A public
  library describes the failure in library terms and scrubs private downstream
  evidence — product names, data, accounts, figures — before it is committed
  (principle 11).
- **Incident records are not algorithmic hints.** An incident record is
  engineering history for people and agents to read. The evolutionary learnings
  of principle 12 are advisory data a search may consume. Neither feeds the
  other, and neither adds a shared runtime dependency between repositories or
  workers. The fleet-wide practice this applies is
  [stSoftwareAU/VibeCoder#5853](https://github.com/stSoftwareAU/VibeCoder/issues/5853).

### 14. Let evolution determine the required precision

**Let evolution decide the precision it needs, but discourage excessive
precision by constraining each experiment.** Prefer improvements that generalise
across training-data refreshes to fragile optima on one sample.

- **Quantise hard conditions.** Every newly generated or materially modified
  hard decision predicate (including an `IF` condition) in evolutionary search
  is quantised before candidate evaluation. Use a stable, scale-aware grid on
  the effective predicate, not rounding of its serialised numbers or
  sample-dependent quantile boundaries. Fit and score the actual candidate.
- **Experiment with precision; never freeze it.** Each ordinary run selects one
  positive quantisation factor at random from a documented experimental set,
  reproducibly from its seed. Explicit positive factors are useful for
  controlled experiments. There is no unquantised arm for new or modified
  conditions. Existing conditions may evolve their thresholds, relative weights,
  topology and factor in later runs, including towards finer or coarser grids.
  Quantisation alone is never a reason to freeze structure. Leave untouched
  predicates and unrelated continuous weights alone.
- **Keep one numerical contract.** Shared predicate normalisation and
  quantisation belong in Rust/core (principles 4, 5 and 10); consumers own
  experiment selection and scheduling. Preserve exact historical replay,
  existing explicit frozen contracts and authoritative scoring (principle 12).
  Do not add a separate acceptance gate or require all legacy conditions to
  migrate at once.
- **Make the experiment measurable.** Record the run factor and seed even when
  no candidate wins. Accepted new or changed predicates carry machine-readable
  factor, scheme and data/patch lineage; preserve original provenance and
  distinguish unchanged survival from later modification. Evaluate survival and
  paired score contribution on refreshed, appropriately independent data,
  accounting for exposure, unsuccessful trials and compute cost. The factor
  range and distribution are experimental settings, not permanent policy: revise
  them on evidence, preserving exploration.

## 🔁 How a migration flows

```mermaid
flowchart LR
    T["Existing TS tests<br/>for one capability"] --> P{"Rust parity or<br/>justified improvement?"}
    P -- "no" --> C["Improve NEAT-AI-core first"] --> P
    P -- "yes" --> S["Switch production path<br/>to Rust / core"]
    S --> D["Delete superseded TS<br/>in the same migration"]
    D --> V["Pin the release<br/>(rollback = repin)"]
    V -. "defect found later" .-> R["Smallest reproducing test,<br/>then fix the canonical<br/>implementation"]
```

## ✅ Before you open a pull request

A recap of the principles above, in the order they usually bite:

- [ ] The change started with a failing test (principles 1–2).
- [ ] The tests assert behaviour, not implementation (principle 3).
- [ ] Exactly one implementation owns the capability afterwards (principles
      4–5).
- [ ] Any migrated capability deleted its superseded implementation in the same
      change, with no fallback or shadow path left behind (principles 6–7).
- [ ] The change is small enough to review and revert on its own (principle 9).
- [ ] Shared logic sits in the lowest sensible component; policy stayed with its
      product (principle 10).
- [ ] Nothing application-specific entered a public library surface (principle
      11).
- [ ] Evolutionary learnings are optional, context-aware and bounded; workers
      still evolve independently without shared evidence, and proposed changes
      pass the existing authoritative acceptance gate (principle 12).
- [ ] A fix for a significant failure links its blameless review and preventive
      actions; an ordinary defect needs only its regression test (principle 13).
- [ ] New or changed evolutionary hard conditions are quantised before scoring;
      precision remains evolvable and experimental provenance is preserved
      (principle 14).

## 📚 Related reading

- [`AGENTS.md`](../AGENTS.md) — repository conventions, invariants, testing and
  logging policy for this repository.
- [`CONTRIBUTING.md`](../CONTRIBUTING.md) — setup, workflow and the quality
  gate.
- [CORE_DEPENDENCY_POLICY.md](CORE_DEPENDENCY_POLICY.md) — how the shared Rust
  core is pinned and consumed.
- [PARITY_GATE.md](PARITY_GATE.md) — the parity checklist run after every repin,
  before every release, and whenever the vendored bundle is refreshed.
- [TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md) — the migration ledger: what
  lives in TypeScript, what lives in Rust, and what is next.
- [`incidents/README.md`](incidents/README.md) — where NEAT-AI keeps its
  blameless incident records, and the template for a new one.
- [DOC_STYLE.md](DOC_STYLE.md) and [GLOSSARY.md](GLOSSARY.md) — how to write the
  docs, and the canonical [acronym table](GLOSSARY.md#-acronyms).

---

**Up to:** [`README.md`](../README.md) (entry point) ·
[`docs/README.md`](README.md) (topic index).
