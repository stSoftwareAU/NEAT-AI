#!/usr/bin/env bash
# Parity gate — verify NEAT-AI against the pinned NEAT-AI-core release.
#
# Usage:
#   scripts/parity-gate.sh              # run every gate step
#   scripts/parity-gate.sh --skip-sync  # skip WASM package sync/build.sh step
#   scripts/parity-gate.sh --skip-deno  # skip Deno parity tests
#   scripts/parity-gate.sh --dry-run    # list the steps without running
#   scripts/parity-gate.sh --help
#
# Exit codes:
#   0  all enabled steps passed
#   1  a step failed or an unknown option was supplied

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

export PATH="$HOME/.deno/bin:$PATH"

SKIP_SYNC=false
SKIP_DENO=false
DRY_RUN=false

show_help() {
  cat <<'HELP'
Usage: scripts/parity-gate.sh [OPTIONS]

Verify NEAT-AI against the pinned NEAT-AI-core release.
Runs a focused subset of the quality gate for WASM parity.

Options:
  --help, -h      Show this message and exit
  --skip-sync     Skip the `./build.sh` WASM sync step
  --skip-deno     Skip the Rust library, the Deno parity and policy tests
  --dry-run       Print the steps that would run, and the files of the parity
                  tests, without executing them

Steps (default, all enabled):
  [1/4] Core dependency policy (test/scripts/CoreDependencyPolicy.ts)
  [2/4] Sync WASM package from pinned neatCore.rev (./build.sh)
  [3/4] Build and test the Rust library (neat-ai/)
  [4/4] TypeScript/Deno parity tests (scoring + MSE + creature JSON +
        mutation + breeding + fine tuning + intelligent design +
        discovery search, cycle and replay + training)

Exit codes:
  0   All enabled steps passed
  1   A step failed or an unknown option was provided
HELP
}

for arg in "$@"; do
  case "$arg" in
    --help|-h)
      show_help
      exit 0
      ;;
    --skip-sync)
      SKIP_SYNC=true
      ;;
    --skip-deno)
      SKIP_DENO=true
      ;;
    --dry-run)
      DRY_RUN=true
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Run 'scripts/parity-gate.sh --help' for usage." >&2
      exit 1
      ;;
  esac
done

# The tests of the last step. --dry-run prints this list and the step runs it.
PARITY_TESTS=(
  test/score/WasmJsScoreParity.ts
  test/costs/MSE.ts
  test/creature/CreatureRustRoundTrip.ts
  test/mutate/RustMutationParity.ts
  test/breed/RustAlignmentParity.ts
  test/breed/RustCrossoverParity.ts
  test/breed/ParentPairs.ts
  test/NEAT/FineTuneCooperative.ts
  test/NEAT/Genus.ts
  test/NEAT/SpeciesPlateauDetector.ts
  test/breed/FitnessSharing.ts
  test/NEAT/PopulationBudget.ts
  test/NEAT/HardDeadline.ts
  test/NEAT/PerTaskTrainingTimeout.ts
  test/intelligentDesign/ImproveSquashScan.ts
  test/intelligentDesign/ImproveSquashCombine.ts
  test/intelligentDesign/TacitKnowledge.ts
  test/ErrorGuidedStructuralEvolution/RecordDirectoryAnalysisOutcome.ts
  test/discovery/DiscoveryRunner.ts
  test/discovery/DiscoveryReplayRunner.ts
  test/architecture/training/TrainingLifecycleParity.ts
)

RUN_POLICY=true
RUN_SYNC=true
RUN_RUST=true
RUN_DENO=true

if [ "$SKIP_SYNC" = true ]; then
  RUN_SYNC=false
fi
if [ "$SKIP_DENO" = true ]; then
  RUN_POLICY=false
  RUN_RUST=false
  RUN_DENO=false
fi

TOTAL=0
[ "$RUN_POLICY" = true ] && TOTAL=$((TOTAL + 1))
[ "$RUN_SYNC" = true ] && TOTAL=$((TOTAL + 1))
[ "$RUN_RUST" = true ] && TOTAL=$((TOTAL + 1))
[ "$RUN_DENO" = true ] && TOTAL=$((TOTAL + 1))

STEP=0
progress() {
  STEP=$((STEP + 1))
  echo ""
  echo "[$STEP/$TOTAL] $1"
}

if [ "$DRY_RUN" = true ]; then
  echo "DRY RUN — the following parity-gate steps would execute:"
  echo ""
  [ "$RUN_POLICY" = true ] && progress "Core dependency policy check"
  [ "$RUN_SYNC" = true ] && progress "WASM package sync from NEAT-AI-core pin"
  [ "$RUN_RUST" = true ] && progress "Rust library build and tests"
  if [ "$RUN_DENO" = true ]; then
    progress "Deno parity tests (WASM/JS scoring + MSE + creature JSON + mutation + breeding + fine tuning + intelligent design + discovery search + discovery cycle + discovery replay + training)"
    printf '  %s\n' "${PARITY_TESTS[@]}"
  fi
  echo ""
  echo "Total: $TOTAL step(s)"
  exit 0
fi

cd "$REPO_ROOT"

if [ "$RUN_POLICY" = true ]; then
  progress "Core dependency policy check..."
  deno test --no-check --config ./deno.json \
    --allow-read \
    test/scripts/CoreDependencyPolicy.ts
fi

if [ "$RUN_SYNC" = true ]; then
  progress "WASM package sync from NEAT-AI-core pin..."
  ./build.sh
fi

if [ "$RUN_RUST" = true ]; then
  progress "Rust library build and tests..."
  cargo build --release --locked --target-dir "$REPO_ROOT/target"
  cargo test --profile release-test --locked --target-dir "$REPO_ROOT/target"
fi

if [ "$RUN_DENO" = true ]; then
  progress "Deno parity tests (WASM score parity + MSE cost + creature JSON + mutation + breeding + fine tuning + intelligent design + discovery search + discovery cycle + discovery replay + training)..."
  # Discovery asks `df` how much disk space is left.
  NEAT_AI_LIB_PATH="$REPO_ROOT/target/release" deno test --config ./deno.json \
    --allow-read \
    --allow-write \
    --allow-env \
    --allow-ffi \
    --allow-run=df \
    "${PARITY_TESTS[@]}"
fi

echo ""
echo "✅ Parity gate passed ($TOTAL step(s))."
