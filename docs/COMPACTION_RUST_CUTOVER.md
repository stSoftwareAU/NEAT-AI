# Compaction Rust cutover

This change routes existing compact, variant, simplify, observed-constant and
shared graph-cleanup operations through NEAT-AI-core. TypeScript retains request
packing, identity conversion, runtime hydration and caller-owned metadata. There
is no legacy graph-rewrite fallback.

The migration pins released NEAT-AI-core v0.38.0, revision
`8de7623455ac7a5386d0a4df626206c5b366da6b` (contains core PR #935 for issue
#908). `build.sh` downloaded the published wasm64 bundle and verified its
release sidecar. The archive SHA-256 is
`a9a059b60eadefdcef67866b00f6c93b8f8312460d0d03a2988db9e89520b50b`. Native
parity fixtures are copied verbatim from that same revision, except that the
trace-dependent requests drop the reconnect-draws field core still accepts and
ignores for ABI parity. Trace-dependent unused-neuron removal no longer
manufactures a zero-weight reconnect, so NEAT-AI no longer sends that field.
Locally generated bundles remain test artifacts and are not production
dependencies.

## Release sequence

1. Land and release the canonical core changes, including metadata/frozen
   eligibility, simplify selection, MCMC draws, traced constants, narrow
   `mergeDuplicates`, `cleanupOrphans` and `removeHidden` operations, and the
   indexed observed-constant transport and `has_duplicate_synapses_indexed`
   duplicate preflight. The `variants` mode must compute its shared safe pass
   once before deriving the aggressive candidate.
2. Download the released wasm64 asset using `build.sh`. Update its exact
   released revision pin, generated glue, bytes, provenance and digest files
   together. Verify published checksums; never promote the local test bundle.
3. Refresh the exact native JSON response fixture from that core revision.
   Additive fields change serde's malformed-field diagnostic, which is part of
   this fixture's exact comparison. Do not remove this live parity test.
4. Run compaction/simplification/cleanup/metadata integration tests, the full
   quality gate, scoring parity gate and family ownership guard. Record genuine
   permission/environment failures separately from passing focused controls.
5. Benchmark the representative forest and Examples prune workload against the
   original implementation, using the same data and real Rust scorer. Resolve
   the observed large-graph performance regression before accepting cutover.
6. Publish NEAT-AI, then update Examples and financial-forests production pins
   to that released package. Run their integration tests and artifact-boundary
   inventories. Producer-boundary prevention remains separately tracked work.

## Current performance gate

The single-request variants transport avoids computing the safe pass twice.
Indexed observed-constant folding returns a typed edge view rather than
allocating one intermediate object per edge. These are transport changes, not
graph rules. Runtime duplicate coalescing first sends packed endpoints and roles
to the canonical Rust preflight; a duplicate-free graph needs no JSON round
trip.

The published bundle's controlled large-graph comparison measured a 6.394-second
median for Rust against 9.818 seconds for the original TypeScript path: 34.88%
lower latency (1.536 times faster). After one warm-up, the three measured runs
were 6,393.852, 6,408.880 and 6,237.690 milliseconds. The complete safe and
aggressive JSON candidates are byte-identical to the preceding canonical
candidate. The real Rust scorer returns the same scores and errors; both
compacted candidates improve the original score. This resolves the earlier
54.454-second candidate regression. The benchmark driver and original evidence
live in core's `docs/research/compaction-migration-*` artifacts.

## Retired helper coverage

Helper-only tests move to actual canonical native execution, not summary-only
historical captures. Public TypeScript integration tests remain.

| Retired helper            | Native execution coverage                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| ParallelBridgeMerge       | `compact_parallel_bridge.rs` frozen legacy bridge/corner/ordering/exactness captures; metadata tests retain tag unions          |
| SimplifyLargeWeights      | `compact_simplify_large_weights.rs` frozen rescale captures, including deprecated MEAN/HYPOT/HYPOTv2, output and penalty checks |
| AggressivePrune           | `compact_aggressive_prune.rs` frozen maximum/frozen/last-input captures; TypeScript candidate selection tests remain            |
| RemoveBackwardSynapses    | `compact_backward_synapse.rs` exact backward repair and forward no-op captures                                                  |
| ConstantFold / IfCollapse | Native constant/IF fold cases; TypeScript whole-pipeline output and metadata tests remain                                       |
| Zero-weight pruning       | `compact_zero_weight.rs` exact zero, IF role, last inbound, nonfinite repair and aggregate safety cases                         |
| DeadSubgraphPruning       | `compact_dead_subgraph_parity.rs`; TypeScript public compact test retains original count and 256 output assertions              |
| ConstantMerge             | Native IF roles/slot/fixpoint tests plus `compact_forest_retirement.rs`, `compact_tags.rs` frozen-constant and metadata tests   |

Fixture changes preserve observable contracts. MAXIMUM zero edges are retained
because deleting a zero term changes negative-input outputs. Role-preservation
coverage uses a valid IF consumer; non-IF role labels are canonicalized by core.
An emptied IF branch is restored with a unit-weight edge from a zero-bias
support constant, because core no longer manufactures a zero-weight synapse
(core issue #908). The identity-chain tag fixture uses a non-unit input weight
to select the listed-source chain rule, independently of core's exact
input-relay rule.

## Published-artifact verification

Use the normal installer and parity gate to reproduce the exact release:

```bash
./build.sh --rev 8de7623455ac7a5386d0a4df626206c5b366da6b
scripts/parity-gate.sh
./quality.sh
```

The installer verifies the published sidecar and memory model, then writes the
pin, package manifest and loader digests together. The live compaction tests
compare the installed WASM against the native fixtures from the same revision.
Do not substitute a locally built package for release acceptance.
