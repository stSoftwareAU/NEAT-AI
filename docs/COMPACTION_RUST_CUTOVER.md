# Compaction cutover staging

This change routes existing compact, variant, simplify, observed-constant and
shared graph-cleanup operations through NEAT-AI-core. TypeScript retains request
packing, identity conversion, runtime hydration and caller-owned metadata. There
is no legacy graph-rewrite fallback.

This is a dependent migration draft. It must not ship against the currently
pinned core release: the additive modes and indexed observed-constant export
require a newer released core bundle. Locally generated bundles are test
artifacts only and must not be committed as production dependencies.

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

The final controlled large-graph comparison measured a 6.570-second median for
Rust against 9.818 seconds for the original TypeScript path: 33.08% lower
latency (1.494 times faster). The full safe and aggressive JSON candidates match
the preceding canonical implementation exactly. This resolves the earlier
54.454-second candidate regression; release acceptance still requires the
published replacement bundle and a clean full quality gate.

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
The identity-chain tag fixture uses a non-unit input weight to select the
listed-source chain rule, independently of core's exact input-relay rule.

## Local dependent-change verification

Use an isolated worktree. First build the matching candidate in NEAT-AI-core
with its normal WASM64 build and export/memory gates. Overlay only the generated
package in the isolated TypeScript worktree:

```bash
cp ../NEAT-AI-core/neat-core/wasm_activation/pkg/* wasm_activation/pkg/
# Refresh the installer's content manifest for these local bytes.
(
  cd wasm_activation/pkg
  files=(wasm_activation.js wasm_activation_bg.wasm wasm_activation.d.ts wasm_activation_bg.wasm.d.ts)
  if [[ -f package.json ]]; then files+=(package.json); fi
  shasum -a 256 "${files[@]}" > content-manifest.sha256
)
python3 - <<'PY'
import hashlib, re
path = 'src/wasm/WasmBundleSha256.ts'
source = open(path).read()
for symbol, filename in [
    ('EXPECTED_WASM_BUNDLE_SHA256', 'wasm_activation_bg.wasm'),
    ('EXPECTED_WASM_GLUE_SHA256', 'wasm_activation.js'),
]:
    digest = hashlib.sha256(open('wasm_activation/pkg/' + filename, 'rb').read()).hexdigest()
    source = re.sub(r'(' + symbol + r'\s*=\s*)"[a-f0-9]+"',
                    lambda match: match.group(1) + '"' + digest + '"', source)
open(path, 'w').write(source)
PY
deno test -A test/compact/ test/optimize/simplify/ test/wasm/CompactCreature.ts test/wasm/TracedConstantsIndexed.ts
```

The package and digest changes above must remain an uncommitted local overlay.
`build.sh` restores the released dependency. Ordinary `quality.sh` also restores
it; use `--skip-wasm` only when deliberately validating this local candidate.
Before production acceptance, repeat all gates against the released replacement.
