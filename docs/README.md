# 📚 NEAT-AI Documentation Index

Welcome to the NEAT-AI documentation. This page is the topic-by-topic table of
contents — every long-form guide in the repository has a home here.

> [!IMPORTANT]
> **NEAT-AI ≠ NEAT.** **NEAT** means the original 2002 algorithm; **NEAT-AI**
> means this project — they are no longer the same thing. See the
> [NEAT vs NEAT-AI rule in AGENTS.md](../AGENTS.md#-neat-vs-neat-ai--which-term-to-use)
> for the one canonical statement of the convention.

If you have not used NEAT-AI before, follow the **Where to start** reading path
below; it walks from a zero-knowledge introduction through to the topic guides
you are most likely to need next.

## 🧭 Where to start

A new reader should follow the docs in this order:

1. **[../README.md](../README.md)** — zero-knowledge entry point. Explains what
   NEAT-AI is, the major features, and gives a working example.
2. **[ENGINEERING_PRINCIPLES.md](ENGINEERING_PRINCIPLES.md)** — the canonical,
   family-wide engineering policy: what every change to this repository is
   measured against, whether a human or a coding agent makes it. Read it before
   your first change; you do not need `AGENTS.md` to find it.
3. **[../AGENTS.md](../AGENTS.md)** — terminology and coding conventions. Read
   this if any of the playful names (Creature, Discovery, CRISPR, Grafting,
   MCMC) are unfamiliar. In particular, see the
   [**NEAT** and **NEAT-AI** terminology entries](../AGENTS.md#-terminology) and
   the [NEAT vs NEAT-AI rule](../AGENTS.md#-neat-vs-neat-ai--which-term-to-use)
   for the convention used throughout this repository.
4. **[../CONTRIBUTING.md](../CONTRIBUTING.md)** — development setup, how to run
   the quality gate, and how to bump the pinned NEAT-AI-core dependency.
5. **This page (`docs/README.md`)** — pick a topic guide below for the feature
   you want to use.
6. **A topic guide** — each guide assumes the basics from steps 1–4 and focuses
   on a single subsystem.

Two **foundation documents** underpin every other doc — keep them open while
reading or writing:

- **[GLOSSARY.md](GLOSSARY.md)** — the canonical glossary. Every acronym
  expanded with a deeper-reading link; every themed term (Creature, Discovery,
  CRISPR, Grafting, Islands …) explained in plain language.
- **[DOC_STYLE.md](DOC_STYLE.md)** — the short documentation style guide: the
  rules (define acronyms, link themed terms, call out NEAT-vs-NEAT-AI
  differences, fact-check, keep docs small, prefer diagrams) every doc follows.

## 🗺️ Reading map

```mermaid
flowchart LR
    R[../README.md<br/>zero-knowledge entry] --> I[docs/README.md<br/>topic index]
    I --> Found[Foundation<br/>Glossary + Style guide]
    I --> Compute[Compute / WASM]
    I --> Discovery[Discovery / FFI]
    I --> Perf[Performance]
    I --> Ref[Reference]
    I --> Spec[Specialised]
    I --> Gov[Governance]
```

## ⚡ Compute / WebAssembly (WASM)

Activation, gradient flow, and the GPU/WASM compute layer.

- **[RUST_BUILD_CLEANUP.md](RUST_BUILD_CLEANUP.md)** — Rust build output
  ownership, automatic cleanup, and the family audit for Issue #4212.
- **[COMPACTION_RUST_CUTOVER.md](COMPACTION_RUST_CUTOVER.md)** — canonical Rust
  compaction migration, native coverage and staged release gates.
- **[ACTIVATION_FUNCTIONS.md](ACTIVATION_FUNCTIONS.md)** — selection guide for
  the 30+ built-in squash functions, with notes on when each is a good fit.
- **[BACKPROP_ELASTICITY.md](BACKPROP_ELASTICITY.md)** — why NEAT-AI prefers
  minimum-change weight updates and how it avoids pushing saturated activations
  further into saturation.
- **[GPU_ACCELERATION.md](GPU_ACCELERATION.md)** — Metal/Vulkan/DX12 backend
  selection via `wgpu`, and why discovery analysis is GPU-only.
- **[WASM_RESIDENT_TOPOLOGY.md](WASM_RESIDENT_TOPOLOGY.md)** — feasibility
  analysis for keeping the entire creature topology resident inside the WASM
  module.

## 🧬 Discovery / FFI (Foreign Function Interface)

Error-guided structural evolution backed by the Rust extension.

- **[DISCOVERY_GUIDE.md](DISCOVERY_GUIDE.md)** — end-to-end walkthrough of
  distributed, multi-machine discovery: caches, replay, candidate category
  limits, focus overrides, and the cost-of-growth gate.
- **[DISCOVERY_DIR.md](DISCOVERY_DIR.md)** — technical API reference for
  `Creature.discoveryDir()` and the shape of the data directory it consumes.
- **[DISCOVERY_ARCHITECTURE.md](DISCOVERY_ARCHITECTURE.md)** — internal
  architecture of the discovery pipeline: pulse generation, candidate proposals,
  success/failure caches, and the FFI handshake.

## 🚀 Performance

Tuning guides and benchmark research.

- **[PERFORMANCE_TUNING.md](PERFORMANCE_TUNING.md)** — operational tuning: WASM
  caches, thread pools, memory management, and scaling for large-scale training.
- **[RACING.md](RACING.md)** — racing / early-exit fitness scoring (Issue
  #3928): abandon a creature mid-corpus once it cannot catch the leader, with a
  Hoeffding bound, a corpus-fraction floor, and elites exempt. Off by default;
  survivors keep an exact full-corpus score.
- **[EVALUATION_ARCHIVE.md](EVALUATION_ARCHIVE.md)** — the append-only archive
  of exact `(descriptor, score)` evaluations (Issue #3929): the versioned
  descriptor, fidelity and provenance per record, the retention bound, and the
  identical-descriptor/different-score incidence check. Off by default, and
  never on the creature export.
- **[EVOLUTION_CONTROL.md](EVOLUTION_CONTROL.md)** — evolution control / model
  management (Issue #3931): the per-generation policy deciding which creatures
  earn an exact evaluation, the invariants keeping an approximate score out of
  the elite band, `previousFittest` and the export, and the false-optimum
  canary. Off by default (`strategy: "none"`), which is exact evaluation
  everywhere.
- **[PRE_SELECTION.md](PRE_SELECTION.md)** — offspring pre-selection (Issue
  #3932): breed a surplus, screen it cheaply, and evaluate only the survivors.
  The two screens, the uniform survivor draw that keeps the screen from
  collapsing diversity, and the diagnostics that catch a screen anti-correlated
  with what matters. Off by default (`ratio: 1`), which breeds exactly the
  population budget.
- **[SURROGATE_UNCERTAINTY.md](SURROGATE_UNCERTAINTY.md)** — the surrogate
  uncertainty guard (Issue #3933): mandatory uncertainty on every prediction, an
  acquisition rule with an enforced exploration floor instead of an argmax, the
  refusal to predict out-of-distribution candidates, and the signed-bias drift
  monitor that disables the surrogate path on a false-optimum signature. The
  surrogate path must not run in production without it.
- **[CHEAP_PROBLEM_BENCHMARK.md](CHEAP_PROBLEM_BENCHMARK.md)** — the
  cheap-problem benchmark harness for the surrogate techniques of the #3919
  sweep (Issue #3935): surrogate accuracy against a fully enumerated ground
  truth, multi-fidelity rank agreement, a deliberate false optimum that fires
  #3933's drift monitor, and the CI-runnable GRQ-protecting invariants. Its
  results are **not** transferable to GRQ creature scores, and the harness says
  so in every report.
- **[TRAINING_GAIN_LOG.md](TRAINING_GAIN_LOG.md)** — the training-gain log
  (Issue #3934): one record per real gradient step — the pre-training
  descriptor, the rank the memetic rule selected at, the scores either side, and
  the wall-clock — so the local-search budget rule can be measured against its
  own outcomes (Jin 2011 §5). Off by default; it observes and changes no
  selection. What it measured is in
  [evidence/memetic-gain-3934.md](evidence/memetic-gain-3934.md).
- **[evidence/island-exchange-4159.md](evidence/island-exchange-4159.md)** — the
  island-exchange study (Issue #4159): a neighbour-only ring against the global
  champion broadcast on equal budgets. A negative finding: the ring keeps
  topology diverse but does not beat the broadcast on held-out error.
- **[evidence/exchange-patch-3910.md](evidence/exchange-patch-3910.md)** — the
  island-exchange transport study (Issue #3910): a UUID-keyed patch, git's delta
  and the whole creature, measured on 20 real promotions of the cluster
  champion. Git's delta is about as small as the patch, so no patch transport is
  adopted and nothing under `src/` changes.
- **[evidence/protected-refinement-4158.md](evidence/protected-refinement-4158.md)**
  — a negative result (Issue #4158): holding major topology mutations in a
  protected pen for short refinement rounds lowered their retention and did not
  improve held-out error. Opt-in study harness only; nothing under `src/`
  changed.
- **[evidence/differential-weight-4156.md](evidence/differential-weight-4156.md)**
  — the opt-in study of differential-weight offspring and delayed population
  contraction (Issue #4156): 2 DE settings × 3 contraction policies (none, the
  existing adaptive rule, and the paper's delayed L-SHADE linear reduction) at
  equal records over 30 seeds. The result is negative on a synthetic objective,
  and nothing in `src/` changes. The paper's method was pinned only from
  excerpts (the full text could not be fetched), so the issue stays open.
- **[evidence/census-restart-4157.md](evidence/census-restart-4157.md)** — the
  offspring-census restart study (Issue #4157): census-triggered against
  plateau-triggered restarts on a synthetic objective. Negative result; run it
  with `deno task census-restart-study`.
- **[evidence/topology-weight-luck-4162.md](evidence/topology-weight-luck-4162.md)**
  — topology gains versus new-edge weight-placement luck (Issue #4162): the
  preregistered primary test (median-paired against best-draw) is no-benefit.
- **[evidence/budget-conditioned-4161.md](evidence/budget-conditioned-4161.md)**
  — one genome expressed at several connection budgets (Issue #4161): both
  encodings, a gene-ordered one and one that takes the budget as an input, were
  negative; both were harmful against independent per-budget searches on unseen
  budgets.
- **[evidence/connectivity-prior-4160.md](evidence/connectivity-prior-4160.md)**
  — initial connectivity and input fan-out as priors (Issue #4160): a negative
  result; no sparse start beat the current initialisation.
- **[evidence/lineage-targeting-4155.md](evidence/lineage-targeting-4155.md)** —
  the 30-seed study of lineage-informed and stratum-targeted offspring against
  ordinary mutation at an equal record budget (Issue #4155): no benefit, and
  lower behavioural diversity.
- **[evidence/admission-persistence-4163.md](evidence/admission-persistence-4163.md)**
  — the 20-seed study of offspring admission against durable lineage
  contribution (Issue #4163): a negative result; a capped 2:1 parent bias gave
  no benefit, and individual survival is 0 at 100 and 1000 generations.
- **[PERFORMANCE_RESEARCH.md](PERFORMANCE_RESEARCH.md)** — research notes and
  migration learnings from the WASM transition.
- **[PREDICTIVE_CODING_BENCHMARKS.md](PREDICTIVE_CODING_BENCHMARKS.md)** —
  benchmark results for the predictive-coding training mode.
- **[PROFILING_REPORT_3397.md](PROFILING_REPORT_3397.md)** — the production
  learn/sampler profiling report behind the #3396 milestone: the per-phase
  wall-clock breakdown at production topology, and each hotspot routed to the
  follow-up that addresses it (Issue #3397).
- **[SCORE_PER_HOUR_HARNESS.md](SCORE_PER_HOUR_HARNESS.md)** — the
  score-improvement-per-wall-clock-hour benchmark harness: the reproducible
  evidence gate for the #3396 evolution-performance milestone.
- **[EVOLUTION_CONFIG_SWEEP_3400.md](EVOLUTION_CONFIG_SWEEP_3400.md)** — the
  evolution-mode / population / sample-rate configuration sweep over that
  harness, and its findings (Issue #3400).

## 📖 Reference

Drop-in API and configuration material.

- **[API_REFERENCE.md](API_REFERENCE.md)** — public API index. A short surface
  map linking to the per-topic detail docs under [`api/`](api/):
  [Creature](api/CREATURE.md), [Configuration](api/CONFIGURATION.md),
  [Costs & Activations](api/COSTS_AND_ACTIVATIONS.md),
  [Evolution](api/EVOLUTION.md), [Training](api/TRAINING.md),
  [Discovery](api/DISCOVERY.md), [Interop](api/INTEROP.md),
  [Compute / WASM](api/COMPUTE.md), and [Errors](api/ERRORS.md).
- **[CONFIGURATION_GUIDE.md](CONFIGURATION_GUIDE.md)** — topic index for the
  configuration surface. The detail docs under [`config/`](config/) cover
  presets, core evolution, training, discovery, mutation adaptation,
  regularisation, population sizing, workers, logging, and recipes.
- **[OPTION_USAGE_AUDIT.md](OPTION_USAGE_AUDIT.md)** — the option-usage scan
  harness (`scripts/audit-option-usage.ts`): how every option key is enumerated
  from source and checked against consumer repositories, the built-in controls,
  and the search traps that would otherwise corrupt the audit.
- **[OPTION_AUDIT_SLICE_A.md](OPTION_AUDIT_SLICE_A.md)** — slice A of the #3505
  audit: the 46 non-`discovery*` top-level options classified `IN USE` /
  `KEEP (load-bearing default)` / `QUALIFIES`, with the per-key evidence and the
  two search faults that had to be corrected first.
- **[OPTION_AUDIT_SLICE_B.md](OPTION_AUDIT_SLICE_B.md)** — slice B of the #3505
  audit: the 33 `discovery*` top-level options plus the 3 discovery-scoped
  nested configs, with the env-var / CLI-alias forms that a camelCase-only grep
  misses and the substring false positive that hides an unset nested config.
- **[OPTION_AUDIT_SLICE_C.md](OPTION_AUDIT_SLICE_C.md)** — slice C of the #3505
  audit: the 10 population & selection nested configs and all 49 of their
  fields, why no consumer sets any of them, and how a nested field's verdict is
  resolved through its parent rather than by a name grep that collides with
  common identifiers.
- **[OPTION_AUDIT_SLICE_D.md](OPTION_AUDIT_SLICE_D.md)** — slice D of the #3505
  audit: the 12 training, regularisation & data-shaping nested configs and all
  57 of their fields, the two keys GRQ genuinely drives, and the camelCase-split
  false positive that makes the code-search index report an unset key as used.
- **[OPTION_AUDIT_SLICE_E.md](OPTION_AUDIT_SLICE_E.md)** — slice E of the #3505
  audit: the 4 runtime & infrastructure nested configs, the internal
  `RustScorerConfig`, and the 6 injection points, and why two of them are
  load-bearing in production despite zero camelCase hits in either consumer —
  they are set entirely from environment variables.
- **[OPTION_AUDIT_SLICE_F.md](OPTION_AUDIT_SLICE_F.md)** — slice F of the #3505
  audit: the 4 experimental research configs (`mcmc`, `hyperparameterEvolution`,
  `opd`, `specialist`) and all 39 of their fields, every one `QUALIFIES`, plus
  the GRQ evolution-mode sweep that advertises three of them without wiring any.
- **[OPTION_AUDIT_CONSOLIDATED.md](OPTION_AUDIT_CONSOLIDATED.md)** — the #3505
  roll-up: the six slice tables merged into one, the mechanical coverage check
  that diffs them against the harness inventory, the one gap it found
  (`mutation`), the cross-slice and cross-campaign deduplication, and the order
  the removal issues must land in.
- **[../test/fixtures/golden/README.md](../test/fixtures/golden/README.md)** —
  the golden creature fixtures: the cross-engine round-trip contract every
  implementation of the creature JSON format must satisfy (Issue #3752),
  including the canonical `memetic` wire shape — array-form `weights`, empty
  array included (Issue #3814). Editing them is a coordinated cross-repo
  breaking change.
- **[TIMEOUTS.md](TIMEOUTS.md)** — `timeoutMinutes` semantics and the absolute
  **T+15** hard cap: the two deadlines, what each phase does at the cap (abandon
  in-flight work, keep partial results, return the best creature), how the
  deadline propagates from `evolveDir` to the worker clamps, and the unchanged
  external-watchdog backstop.
- **[TROUBLESHOOTING.md](TROUBLESHOOTING.md)** — FAQ-style index of common
  problems. The detail docs under [`troubleshooting/`](troubleshooting/) cover
  WASM, discovery / FFI, memory, performance, training divergence, CI /
  quality.sh, configuration, ONNX export, and a process that does not exit after
  `evolveDir` returns (see
  [`troubleshooting/PROCESS_DOES_NOT_EXIT.md`](troubleshooting/PROCESS_DOES_NOT_EXIT.md)).

## 🧪 Specialised topics

Subsystems that only some users need.

- **[CRISPR_GUIDE.md](CRISPR_GUIDE.md)** — CRISPR (Clustered Regularly
  Interspaced Short Palindromic Repeats) gene-edit conventions, the
  append+demote pattern, and validation rules.
- **[INTELLIGENT_DESIGN.md](INTELLIGENT_DESIGN.md)** — systematic per-neuron
  squash optimisation.
- **[REPAIR_CONTRACT.md](REPAIR_CONTRACT.md)** — what the load-time repair pass
  may do and what it must refuse. The six principles a repair follows, the rule
  → element → repair table, and the two `RepairError` refusals that stop a
  "repair" handing back a creature worse than it was given (Issues #3845,
  #3848).
- **[PREDICTIVE_CODING.md](PREDICTIVE_CODING.md)** — neuroscience-inspired
  predictive-coding training mode.
- **[REINFORCEMENT_LEARNING.md](REINFORCEMENT_LEARNING.md)** — streaming-
  observation / agent-rollout pattern for episode-based tasks (Snake,
  Cart-Pole). Names the use case, documents the `Creature.activate` contract,
  shows a worked `CountingAdapter` + `Creature.evolveRL` example, and links to
  the full episode-rollout example in NEAT-AI-Examples.
- **[event-driven-evolution.md](event-driven-evolution.md)** — RFC for the
  first-class reinforcement-learning evolution API (`Creature.evolveRL`). Names
  the paradigm split between supervised batch (`evolveDir`/`evolveDataSet`) and
  reinforcement-learning evolution, specifies the class-shaped
  `EpisodeAdapter<S, A>` contract (Gym/Gymnasium return shape, default
  termination guards, seed cadence, opt-in geometric statistics), and sets out
  the migration path for the five episodic examples in NEAT-AI-Examples.
- **[MUTATION_OPERATOR_TELEMETRY.md](MUTATION_OPERATOR_TELEMETRY.md)** —
  per-operator mutation outcome telemetry (Issue #3971): which operator was
  proposed, changed nothing, was reverted, was evaluated and survived selection;
  the score-delta distribution and depth bucket of each structural change; and
  how the counters reconcile with the aggregate `MCMCDiagnostics`.
- **[GRADIENT_DEPTH_PROBE.md](GRADIENT_DEPTH_PROBE.md)** — the per-depth
  gradient-health probe (Issue #3972): gradient magnitude, exactly-zero fraction
  and sign-flip rate per depth bucket, attribution of a zero to the construct
  that caused it, the serial-chain cut, and the inertness guarantee that keeps
  it from perturbing a trained result.
- **[dna-sharing-bake-off-results.md](dna-sharing-bake-off-results.md)** —
  bake-off comparison of inter-island DNA-sharing primitives (Issue #2496).

## 🏛️ Governance and core dependency

Project-level policies, audits, and release plumbing.

- **[ENGINEERING_PRINCIPLES.md](ENGINEERING_PRINCIPLES.md)** — 🧭 **start here
  for policy.** The canonical, family-wide engineering principles read by human
  contributors and coding agents alike: test-driven development, one
  implementation owner per capability, incremental TypeScript → Rust migration
  with no fallback or shadow path, rollback by pinning, and application-agnostic
  public libraries (Issue #3978). It carries the canonical wording; the
  repository-specific files hold the local mechanics.
- **[incidents/README.md](incidents/README.md)** — blameless incident records
  for significant failures and near misses, and the template for a new one
  (principle 13, Issue #4228).
- **[../AGENTS.md](../AGENTS.md)** — coding guidelines for human and AI
  contributors (terminology, invariants, testing rules).
- **[../CONTRIBUTING.md](../CONTRIBUTING.md)** — first-time contributor guide.
- **[../SECURITY.md](../SECURITY.md)** — security disclosure policy.
- **[SECURITY_SWEEP_COVERAGE.md](SECURITY_SWEEP_COVERAGE.md)** — which `src/`
  directories the periodic trust-boundary sweep has audited, and what each pass
  concluded (Issue #3685).
- **[REPO_GOVERNANCE.md](REPO_GOVERNANCE.md)** — CI/CD code ownership
  (`.github/CODEOWNERS`) and required branch-protection settings that guard the
  privileged workflows (Issue #3187).
- **[brand/README.md](brand/README.md)** — the canonical brand home for the
  NEAT-AI repository family: the 1280×640 GitHub Social preview set and the
  transparent mark, plus how to add an asset.
- **[../CHANGELOG.md](../CHANGELOG.md)** — release notes.
- **[EXTERNAL_NEAT_AI_CORE.md](EXTERNAL_NEAT_AI_CORE.md)** — 🧭 cluster overview
  for the NEAT-AI-core dependency. Day-to-day workflow for bumping the pinned
  revision, plus links to every detail doc below.
- **[CORE_DEPENDENCY_POLICY.md](CORE_DEPENDENCY_POLICY.md)** — how NEAT-AI pins
  and consumes [NEAT-AI-core](https://github.com/stSoftwareAU/NEAT-AI-core) via
  `deno.json` + `build.sh` (rev pinning, semver, approval tiers).
- **[CI_EXTERNAL_NEAT_AI_CORE.md](CI_EXTERNAL_NEAT_AI_CORE.md)** — CI plumbing
  for `build.sh`-driven artefact sync.
- **[PARITY_GATE.md](PARITY_GATE.md)** — release checklist run after every repin
  to verify TypeScript ↔ WASM parity.
- **[PARITY_AUDITS.md](PARITY_AUDITS.md)** — archived parity audits (Issues
  #2367, #2368, #2369) consolidated into a single page. It replaces three former
  per-audit pages, which survive only as redirect stubs pointing here:
  [NEAT_AI_CORE_PARITY_AUDIT.md](NEAT_AI_CORE_PARITY_AUDIT.md),
  [RUST_SCORER_PARITY_AUDIT.md](RUST_SCORER_PARITY_AUDIT.md), and
  [WASM_ACTIVATION_PARITY_AUDIT.md](WASM_ACTIVATION_PARITY_AUDIT.md).
- **[VERSION_VISIBILITY.md](VERSION_VISIBILITY.md)** — every worker logs the
  running `@stsoftware/neat-ai` version at startup (Issue #2682). Convention,
  rationale, and how to add the line to new entry points.
- **[TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md)** — TypeScript → Rust migration
  milestone roadmap.
- **[RUST_EXTENSION_WRITE_PATH_AUDIT.md](RUST_EXTENSION_WRITE_PATH_AUDIT.md)** —
  per-extension verdict on which Rust extensions write creature JSON, pinned to
  commit SHAs so the greps can be re-run (Issue #3751).

## 🔍 Comparison with other approaches

- **[../COMPARISON.md](../COMPARISON.md)** — the concise comparison **hub**: how
  NEAT-AI compares to standard NEAT, traditional neural networks, CNNs
  (Convolutional Neural Networks), RNNs (Recurrent Neural Networks), and modern
  LLMs (Large Language Models). It carries the at-a-glance capability matrix and
  links out to the focused sub-documents under [`comparison/`](comparison/)
  (Issue #2961):
  - **[comparison/IMPLEMENTED.md](comparison/IMPLEMENTED.md)** — standard NEAT
    machinery vs the NEAT-AI extensions built on top.
  - **[comparison/ARCHITECTURES.md](comparison/ARCHITECTURES.md)** — NEAT-AI's
    evolving topology vs feedforward, CNN, RNN/LSTM, and Transformer networks.
  - **[comparison/TRAINING_PARADIGMS.md](comparison/TRAINING_PARADIGMS.md)** —
    gradient-only training vs NEAT-AI's hybrid evolution + backprop, and RL.
  - **[comparison/UNIQUE_APPROACHES.md](comparison/UNIQUE_APPROACHES.md)** — the
    12 headline NEAT-AI innovations.
  - **[comparison/ECOSYSTEM.md](comparison/ECOSYSTEM.md)** — NEAT-AI vs
    TensorFlow / PyTorch / scikit-learn.
  - **[comparison/PROS_AND_CONS.md](comparison/PROS_AND_CONS.md)** — candid
    trade-offs vs traditional neural networks.
  - **[comparison/FUTURE_WORK.md](comparison/FUTURE_WORK.md)** — gaps versus the
    modern state of the art.
  - **[comparison/REFERENCES.md](comparison/REFERENCES.md)** — consolidated
    supporting literature.

## 🚫 Out of scope for this index

The following artefacts live under `docs/` but intentionally are **not** indexed
above:

- **`pr-summary-*.md`** — per-PR summary files. They are write-once release
  notes for a single change, not topic documentation. Browse them via `git log`
  or the merged PR.
- **`archive/`** — historical material kept for context. Read on demand, not as
  part of the topic flow. Now includes:
  - `archive/pr-summaries/` — archived PR summaries.
  - `archive/research/` — DeepSeek applicability surveys
    ([`deepseek-papers-index.md`](archive/research/deepseek-papers-index.md) is
    the catalogue entry point; sibling applicability notes link from there).
  - `archive/investigations/` — closed per-issue investigation notes (e.g.
    [`issue-2418-training-bin-stream-investigation.md`](archive/investigations/issue-2418-training-bin-stream-investigation.md),
    [`issue-2515-forward-only-apply-audit.md`](archive/investigations/issue-2515-forward-only-apply-audit.md)).
- **`evidence/`** — captured artefacts referenced by individual PR summaries
  (logs, screenshots, repro scripts).
- **`models/`** — sample exported creature JSON used by the visualisation app.
- **`visualize/`, `index.html`, `index.js`, `server.ts`,
  `snapshot-schema.json`** — assets for the GitHub Pages visualisation app, not
  prose documentation.
- **`logo.png`, `cspell.json`** — legacy square logo (superseded as the README
  header by `brand/social-previews/neat-ai.png`) and spell-check dictionary.
