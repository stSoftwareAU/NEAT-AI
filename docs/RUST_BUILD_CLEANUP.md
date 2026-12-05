# Rust build artefact family audit

Audit date: 5 December 2026. Parent:
[NEAT-AI #4212](https://github.com/stSoftwareAU/NEAT-AI/issues/4212).

## NEAT-AI entry points

The audit started at `9e135f4e579ee0756a13b6d88fb2271a2a4e0002`. `quality.sh`
directly builds the sibling scorer, core and Backpropagation crates. It
delegates Discovery installation to that repository's canonical
`scripts/runlib.sh`. All Rust siblings now consume the shared cleanup lifecycle.

### Quality gate ownership

`scripts/quality-rust-targets.sh` resolves the three sibling targets and
delegates the lifecycle to the canonical core `scripts/cargo-build-cleanup.sh`,
vendored unchanged here. Private targets live under `.rust-build-targets/run-*`.
The binaries remain available until the quality gate finishes. Exit and
interruption handlers reclaim owned output and report allocated bytes; failed
builds retain their original failure status.

A later invocation reclaims up to 32 marked abandoned runs. An inherited file
lock protects live builds and tests, including children whose parent was killed.
Unknown directories, symlinks and locked runs are skipped with a reason. Locking
requires `flock` or Perl; without either, targets are preserved instead of being
reclaimed unsafely.

Cargo environment overrides and configured external targets remain operator
owned. Existing ordinary `target` directories, installed binaries, Rust
toolchains, training data and checkpoints are never swept. This intentionally
does not claim ownership of unmarked historical output from the fleet audit.
Behaviour coverage lives in `test/scripts/RustBuildCleanup.ts`.

### Nested WebAssembly and hosted workflows

`build.sh` downloads and verifies the prebuilt core
[WebAssembly (WASM)](GLOSSARY.md#-acronyms) package. It does not invoke Cargo or
wasm-pack. `bump-deps.sh` and `scripts/parity-gate.sh` delegate to this download
path; `wasm_activation/pkg` is the vendored runtime, not disposable Cargo
output.

The `native-backprop.yml` and `discovery-gpu-off.yml` workflows build pinned
Rust engines in explicit `RUNNER_TEMP` targets on GitHub-hosted Ubuntu runners.
Those targets live for the job so later native tests can load the binaries; the
ephemeral runner owns their disposal. They are not persistent unattended-host
checkouts or candidates for a filesystem-wide sweep.

## Examples

Audited `stSoftwareAU/NEAT-AI-Examples` from
`1d8a462b1685e0f54d5b40b01c29e8c17f4e4532`.
`common/ensure_neat_ai_native_scorer.sh` now delegates installation to the
scorer's canonical `scripts/runlib.sh` and exports the installed executable.
Training no longer depends on a binary inside disposable Cargo output. Discovery
already delegates to its canonical installer. Explicit executable overrides are
retained.

The Examples quality workflow deliberately caches the scorer target and Cargo
registry. It logs that this is a caller-owned cache; automatic checkout cleanup
preserves it. Dataset caches, checkpoints and example artefacts are outside
cleanup ownership.

## Explore

Inspected `stSoftwareAU/NEAT-AI-Explore` at
`7fc1443a231b93dacbd4c13b0f8d0390e5ab7761`.

No Rust build output is owned by its current automation. The tracked tree has no
Cargo manifests or Rust sources. `deno.json` tasks and `quality.sh` run Deno and
shell checks; `helpers/server.sh` serves the static site through Deno;
`.github/workflows/deploy.yml` injects a build ID, generates a dependency
inventory through Deno and publishes `docs/`. Repository references to
Discovery/scorer describe data producers, not build invocations. No Rust cleanup
change is needed in Explore at this revision.

## Canonical lifecycle and propagation

`NEAT-AI-core/scripts/cargo-build-cleanup.sh` owns locking, target allocation,
interruption handling and bounded abandoned-output reclamation. It is copied
byte-for-byte alongside `scripts/runlib.sh`; the family synchronisation paths
have been extended to carry both files. Repository wrappers own orchestration,
not a second cleanup implementation.

`runlib.sh` retains its existing installation flow, then reclaims only the
private output it owns. Existing caller targets are preserved, including a
checkout's unmarked `target/`. The installed fast path also sweeps marked stale
runs, so recovery does not require another compilation. Quality, benchmark,
parity, fuzz, soak and nested Wasm entry points keep their lease until all users
of their build products have finished.

Snapshot is data-only at `2bef9e543064ef352f58107bff7911797f86d1f1`: no Cargo
manifest, Rust source or build entry point was found. Its repository now records
that audit boundary; no deletion mechanism was added.

## Follow-up status

The implementation covers every linked follow-up below, plus Examples. Each
repository has a companion pull request. GitHub issues remain open pending
review and merge of those changes. Focused behavioural tests exercise
owned/shared targets, successful and failed runs, signals and abandoned output.
Native full-suite verification is limited by the unavailable Rust toolchain in
this workspace.

| Repository              | Follow-up                                                                  | Local coverage                                                   |
| ----------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| NEAT-AI-Backpropagation | [#222](https://github.com/stSoftwareAU/NEAT-AI-Backpropagation/issues/222) | Installer, quality and benchmarks                                |
| NEAT-AI-Discovery       | [#2591](https://github.com/stSoftwareAU/NEAT-AI-Discovery/issues/2591)     | Installer, quality, fuzz and discovery scripts                   |
| NEAT-AI-Forests         | [#168](https://github.com/stSoftwareAU/NEAT-AI-Forests/issues/168)         | Installer, quality, benchmark, parity and report                 |
| NEAT-AI-Lamarck         | [#303](https://github.com/stSoftwareAU/NEAT-AI-Lamarck/issues/303)         | Installer, quality, scorer-cost benchmark and report             |
| NEAT-AI-Ockham          | [#306](https://github.com/stSoftwareAU/NEAT-AI-Ockham/issues/306)          | Installer and quality                                            |
| NEAT-AI-Rebase          | [#152](https://github.com/stSoftwareAU/NEAT-AI-Rebase/issues/152)          | Installer and quality                                            |
| NEAT-AI-Refinery        | [#92](https://github.com/stSoftwareAU/NEAT-AI-Refinery/issues/92)          | Installer, quality, benchmark, parity and soak                   |
| NEAT-AI-Snapshot        | [#58](https://github.com/stSoftwareAU/NEAT-AI-Snapshot/issues/58)          | Data-only audit documented                                       |
| NEAT-AI-core            | [#914](https://github.com/stSoftwareAU/NEAT-AI-core/issues/914)            | Canonical helper, installer, quality, Wasm and downstream builds |
| NEAT-AI-scorer          | [#694](https://github.com/stSoftwareAU/NEAT-AI-scorer/issues/694)          | Installer, quality and benchmarks                                |
| NEAT-AI-Predict         | [#65](https://github.com/stSoftwareAU/NEAT-AI-Predict/issues/65)           | Installer, quality and parity                                    |
