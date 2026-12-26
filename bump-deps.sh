#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# bump-deps.sh — pre-PR dependency refresh, invoked by the automated
# dependency-bump worker before quality.sh.
#
# Internal (NEAT-AI-core, stSoftwareAU/*):
#   Advances deno.json neatCore.rev to NEAT-AI-core Develop HEAD by
#   re-running ./build.sh, which downloads the matching wasm bundle
#   and updates the pin atomically. No quarantine — internal deps
#   bump immediately. When the upstream revision cannot be looked up
#   (offline, rate limited, or no credential) the pin is left alone and
#   the run continues with the external bumps: nothing changed, so
#   there is nothing to revert (Issue #3990).
#
# External (jsr:@std/*, npm:*, https://deno.land/*):
#   Bumps Deno imports in deno.json to the latest version published
#   more than VIBE_BUMP_QUARANTINE_HOURS hours ago (default 24h).
#   The quarantine dodges fast-flagged supply-chain attacks. Runs via
#   `deno outdated --update --latest`: deno.json's `minimumDependencyAge`
#   holds the 24h window and exempts @stsoftware/*. A different window is
#   passed as `--minimum-dependency-age=<min>`, which replaces that policy,
#   exemption included (NEAT-AI-Backpropagation#261).
#
# Audit gate (two-phase, Issue #2465):
#   1. WASM smoke tests — runs a small, fast subset of `deno test`
#      specs that exercise the WASM traced activation,
#      `compute_score_components` and elastic error distribution paths.
#      This catches runtime traps (e.g. `RuntimeError: unreachable`) in
#      a freshly bumped WASM bundle that `deno check` cannot detect,
#      which was the root cause of Issue #2460's 120 silent failures.
#   2. `deno check` — static type-check, catches type errors introduced
#      by external dep bumps.
#   Either gate failing fails the script with a non-zero exit code.
#   The worker then reverts the bump.
#
# Output:
#   Prints a one-line summary of what was bumped (or "no bumps" when
#   already current).

QUARANTINE_HOURS="${VIBE_BUMP_QUARANTINE_HOURS:-24}"
# Exit code the build script uses for "upstream could not be read": the
# revision lookup failed (offline, rate limited, or no credential), or a release
# asset download was refused for a reason other than the asset being absent
# (Issues #3990, #4120). It is distinct from a genuine build failure, which is
# still exit 1. The status alone is not trusted: the build script also prints
# the marker below, and both must be present before the run is degraded to a
# skip. A bare status of 3 could have come from any command the build script
# ran.
BUILD_EXIT_UPSTREAM_UNRESOLVED=3
BUILD_UPSTREAM_UNRESOLVED_MARKER="BUILD_STATUS=upstream-unresolved"
SKIP_INTERNAL=false
SKIP_EXTERNAL=false
SKIP_SMOKE=false
DRY_RUN=false

# Resolve a portable timeout binary. macOS ships no native `timeout`; the
# coreutils variant is named `gtimeout` there. Empty string means "no
# timeout available" — in that case the smoke step still runs but cannot
# be hard-capped, which is acceptable for a local developer machine.
TIMEOUT_CMD="${TIMEOUT_CMD:-}"
if [[ -z "$TIMEOUT_CMD" ]]; then
  if command -v gtimeout >/dev/null 2>&1; then
    TIMEOUT_CMD="gtimeout"
  elif command -v timeout >/dev/null 2>&1; then
    TIMEOUT_CMD="timeout"
  fi
fi

# Curated WASM smoke specs (Issue #2465). Kept small so the gate stays
# under ~120 seconds on a slow runner. Each entry must exercise a WASM
# hot path (traced activation, compute_score_components, elastic error
# distribution) so a trapping bundle fails here instead of in main. The
# backprop specs went with the TypeScript backpropagation (Issue #4240).
WASM_SMOKE_SPECS=(
  "test/wasm/ActivateAndTraceBatch4Way.ts"
  "test/score/WasmScoreScan.ts"
  "test/wasm/ElasticDistribution.ts"
)
WASM_SMOKE_TIMEOUT_SECONDS="${BUMP_DEPS_SMOKE_TIMEOUT_SECONDS:-120}"

show_help() {
  cat <<'HELP'
Usage: ./bump-deps.sh [OPTIONS]

Refresh NEAT-AI-core (internal) and Deno (external) dependencies for
the Vibe Coder pre-PR worker hook, then run a two-phase audit gate:
a fast WASM smoke test followed by `deno check`.

Internal bump: advances deno.json neatCore.rev to NEAT-AI-core Develop
HEAD by invoking ./build.sh. No quarantine for stSoftwareAU/* deps.
An unreachable upstream (offline, rate limited, or no credential) is
reported as a skipped internal bump, not a failure — the pin is left
untouched and the external bumps still run.

External bump: runs `deno outdated --update --latest`, skipping registry
versions younger than 24h (deno.json `minimumDependencyAge`, which exempts
@stsoftware/*). Any other VIBE_BUMP_QUARANTINE_HOURS is passed as
`--minimum-dependency-age` and applies to every package.

Audit gate (Issue #2465):
  1. WASM smoke tests — runs a small `deno test` subset against the
     WASM topological backprop + scoring hot paths. Catches runtime
     traps in a fresh WASM bundle that `deno check` cannot detect.
     Capped at BUMP_DEPS_SMOKE_TIMEOUT_SECONDS (default 120s).
  2. `deno check` — static type-check.

Options:
  --no-internal             Skip the NEAT-AI-core neatCore.rev bump.
  --no-external             Skip the external Deno dep bump.
  --skip-smoke              Skip the WASM smoke audit gate. Use only
                            for hermetic dry-runs or when running the
                            full quality gate immediately afterwards.
  --quarantine-hours <H>    Override VIBE_BUMP_QUARANTINE_HOURS.
                            Must be a non-negative integer (default 24).
  --dry-run                 Print what would be bumped without writing
                            anything. Does not contact the network and
                            does not mutate deno.json.
  --help, -h                Show this help and exit.

Environment:
  VIBE_BUMP_QUARANTINE_HOURS   External quarantine window (default 24).
  BUMP_DEPS_SMOKE_TIMEOUT_SECONDS
                               Cap on the WASM smoke gate (default 120).
  BUMP_DEPS_DENO_FALLBACKS     Test seam: colon-separated deno locations
                               probed when deno is not on PATH.
  BUMP_DEPS_BUILD_CMD          Test seam: the build script to invoke for
                               the internal bump (default ./build.sh).

Exit codes:
  0   No-op or successful bump; both audit gates are green. Also
      returned when the internal bump was skipped because upstream
      could not be reached — nothing was written, so nothing needs
      reverting.
  1   Bump attempted but rejected (smoke gate or `deno check` failed,
      an invalid flag, or the build script failed for a reason other
      than an unreachable upstream). The worker should
      revert.
HELP
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-internal)
      SKIP_INTERNAL=true
      shift
      ;;
    --no-external)
      SKIP_EXTERNAL=true
      shift
      ;;
    --skip-smoke)
      SKIP_SMOKE=true
      shift
      ;;
    --quarantine-hours)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --quarantine-hours requires a non-negative integer" >&2
        exit 1
      fi
      QUARANTINE_HOURS="$2"
      shift 2
      ;;
    --quarantine-hours=*)
      QUARANTINE_HOURS="${1#--quarantine-hours=}"
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --help|-h)
      show_help
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      echo "Run './bump-deps.sh --help' for usage." >&2
      exit 1
      ;;
  esac
done

if ! [[ "$QUARANTINE_HOURS" =~ ^[0-9]+$ ]]; then
  echo "ERROR: quarantine hours must be a non-negative integer, got '$QUARANTINE_HOURS'" >&2
  exit 1
fi

# Resolve the `deno` binary before doing anything else. The Vibe Coder
# worker sometimes spawns this script with an unattended launchd/cron PATH
# that lacks ~/.deno/bin (the official installer location), so a bare
# `command -v deno` fails even though deno is installed (Issue #3417). Probe
# the known install locations as defence in depth — first match wins — and
# prepend the winner's directory to PATH so every later `deno` call resolves.
# The real fix is worker-side PATH bootstrap; this is a
# local hardening layer. When no candidate exists we still fail loud
# (ERROR + exit 1) rather than silently skipping the bump.
#
# BUMP_DEPS_DENO_FALLBACKS (colon-separated) overrides the probe list. It is
# a test seam and defaults to the canonical installer locations.
DENO_FALLBACK_PATHS="${BUMP_DEPS_DENO_FALLBACKS:-$HOME/.deno/bin/deno:/opt/homebrew/bin/deno:/usr/local/bin/deno}"

resolve_deno() {
  if command -v deno >/dev/null 2>&1; then
    return 0
  fi
  local candidate
  # Split the colon-separated fallback list without setting IFS globally
  # (avoids the ifs-tampering SAST finding) and without a subshell
  # (bash 3.2-safe): scope IFS to the single `read` that does the splitting.
  local candidates=()
  IFS=':' read -r -a candidates <<<"$DENO_FALLBACK_PATHS"
  for candidate in ${candidates[@]+"${candidates[@]}"}; do
    [[ -n "$candidate" ]] || continue
    if [[ -x "$candidate" ]]; then
      PATH="$(dirname "$candidate"):$PATH"
      export PATH
      echo "Resolved deno via fallback: $candidate (not on PATH)" >&2
      return 0
    fi
  done
  return 1
}

if ! resolve_deno; then
  echo "ERROR: deno is required" >&2
  echo "       deno is not on PATH and no fallback binary was found in:" >&2
  echo "       ${DENO_FALLBACK_PATHS}" >&2
  echo "       Install deno (https://deno.land) or add ~/.deno/bin to PATH." >&2
  exit 1
fi

read_neat_core_rev() {
  deno eval '
const cfg = JSON.parse(Deno.readTextFileSync("deno.json"));
console.log(cfg.neatCore?.rev ?? "");
' 2>/dev/null || echo ""
}

write_imports_to_file() {
  # Read deno.json imports and write them as JSON to "$1". Pass the
  # destination path through the environment so we never need bash's
  # ${var@Q} (bash 4.4+) — macOS still ships bash 3.2.
  BUMP_DEPS_OUT_PATH="$1" deno eval '
const out = Deno.env.get("BUMP_DEPS_OUT_PATH");
if (!out) { console.error("BUMP_DEPS_OUT_PATH unset"); Deno.exit(2); }
const cfg = JSON.parse(Deno.readTextFileSync("deno.json"));
Deno.writeTextFileSync(out, JSON.stringify(cfg.imports ?? {}, null, 2));
'
}

compute_imports_diff() {
  # Print "key: before -> after" lines for any key whose value differs
  # between the JSON files at $1 (before) and $2 (after).
  # shellcheck disable=SC2016 # JS template literals — must not be expanded by bash
  BUMP_DEPS_BEFORE_PATH="$1" BUMP_DEPS_AFTER_PATH="$2" deno eval '
const beforePath = Deno.env.get("BUMP_DEPS_BEFORE_PATH");
const afterPath = Deno.env.get("BUMP_DEPS_AFTER_PATH");
if (!beforePath || !afterPath) {
  console.error("diff paths unset");
  Deno.exit(2);
}
const a = JSON.parse(Deno.readTextFileSync(beforePath));
const b = JSON.parse(Deno.readTextFileSync(afterPath));
const out = [];
for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
  if (a[k] !== b[k]) {
    out.push(`${k}: ${a[k] ?? "<new>"} -> ${b[k] ?? "<removed>"}`);
  }
}
console.log(out.join("\n"));
'
}

INTERNAL_BEFORE="$(read_neat_core_rev)"
INTERNAL_AFTER="$INTERNAL_BEFORE"
# Non-empty when the internal bump was skipped because upstream could not be
# reached — reported in the summary, never swallowed (Issue #3990).
INTERNAL_SKIP_REASON=""

# The build script is a seam so the degraded-upstream path can be driven by a
# test without a network. It defaults to the real script.
BUILD_CMD="${BUMP_DEPS_BUILD_CMD:-./build.sh}"

# --- Internal: NEAT-AI-core neatCore.rev --------------------------------
if [[ "$SKIP_INTERNAL" == true ]]; then
  echo "Skipping internal bump (NEAT-AI-core neatCore.rev)."
elif [[ "$DRY_RUN" == true ]]; then
  echo "[dry-run] would invoke ${BUILD_CMD} to advance neatCore.rev to Develop HEAD"
else
  echo "Bumping internal: NEAT-AI-core neatCore.rev -> Develop HEAD via ${BUILD_CMD}"
  build_log="$(mktemp)"
  build_exit=0
  "$BUILD_CMD" </dev/null >"$build_log" 2>&1 || build_exit=$?
  # Replay on the stream the exit code implies, so a caller that captures only
  # stderr on failure still sees why the build stopped.
  if [[ "$build_exit" -eq 0 ]]; then
    cat "$build_log"
  else
    cat "$build_log" >&2
  fi
  if [[ "$build_exit" -eq "$BUILD_EXIT_UPSTREAM_UNRESOLVED" ]] \
    && grep -q "$BUILD_UPSTREAM_UNRESOLVED_MARKER" "$build_log"; then
    # Upstream could not be read (offline, rate limited, refused, or no
    # credential) and the build script said so explicitly. The pin and the
    # vendored bundle are untouched and still valid, so there is nothing to
    # bump — a degraded internal bump must not take the external bumps down
    # with it. Loud on stderr, and named in the summary so a run is never
    # reported as simply "current".
    INTERNAL_SKIP_REASON="upstream could not be reached (revision lookup or bundle download)"
    echo "WARNING: internal bump skipped — ${INTERNAL_SKIP_REASON}." >&2
    before_display="${INTERNAL_BEFORE:0:7}"
    [[ -n "$before_display" ]] || before_display="(unset)"
    echo "         neatCore.rev stays at ${before_display}; external bumps continue." >&2
  elif [[ "$build_exit" -ne 0 ]]; then
    echo "ERROR: ${BUILD_CMD} failed (exit ${build_exit}); internal bump aborted." >&2
    rm -f "$build_log"
    exit 1
  else
    INTERNAL_AFTER="$(read_neat_core_rev)"
  fi
  rm -f "$build_log"
fi

# --- External: Deno deps via `deno outdated` ----------------------------
EXTERNAL_DIFF=""
EXTERNAL_BUMPED_COUNT=0
OUTDATED_CMD=(deno outdated --update --latest)
if [[ "$QUARANTINE_HOURS" != 24 ]]; then
  OUTDATED_CMD+=("--minimum-dependency-age=$((QUARANTINE_HOURS * 60))")
fi

if [[ "$SKIP_EXTERNAL" == true ]]; then
  echo "Skipping external bump (Deno imports)."
elif [[ "$DRY_RUN" == true ]]; then
  echo "[dry-run] would run: ${OUTDATED_CMD[*]}"
else
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' EXIT
  before_file="$tmp_dir/imports.before.json"
  after_file="$tmp_dir/imports.after.json"
  write_imports_to_file "$before_file"

  echo "Bumping external: ${OUTDATED_CMD[*]} (quarantine ${QUARANTINE_HOURS}h)"
  outdated_log="$tmp_dir/outdated.log"
  if ! "${OUTDATED_CMD[@]}" >"$outdated_log" 2>&1; then
    cat "$outdated_log" >&2 || true
    echo "ERROR: 'deno outdated' failed; external bump aborted." >&2
    exit 1
  fi

  write_imports_to_file "$after_file"
  if ! diff -q "$before_file" "$after_file" >/dev/null 2>&1; then
    EXTERNAL_DIFF="$(compute_imports_diff "$before_file" "$after_file" || true)"
    if [[ -n "$EXTERNAL_DIFF" ]]; then
      EXTERNAL_BUMPED_COUNT="$(printf '%s\n' "$EXTERNAL_DIFF" | wc -l | tr -d ' ')"
    fi
  fi
fi

# --- Audit gate (1/2): WASM smoke tests (Issue #2465) -------------------
# Catches runtime traps in a freshly bumped WASM bundle that `deno check`
# cannot see (root cause of Issue #2460's 120 silent failures).
if [[ "$DRY_RUN" == true ]]; then
  if [[ "$SKIP_SMOKE" == true ]]; then
    echo "[dry-run] would skip WASM smoke audit gate (--skip-smoke)"
  else
    echo "[dry-run] would run WASM smoke audit gate:" \
         "${WASM_SMOKE_SPECS[*]}" \
         "(timeout ${WASM_SMOKE_TIMEOUT_SECONDS}s)"
  fi
elif [[ "$SKIP_SMOKE" == true ]]; then
  echo "Skipping WASM smoke audit gate (--skip-smoke)."
else
  echo "Audit gate (1/2): WASM smoke tests..."
  smoke_log="$(mktemp)"
  trap 'rm -f "$smoke_log"' EXIT
  smoke_cmd=(deno test --config ./deno.json --allow-all
    "${WASM_SMOKE_SPECS[@]}")
  if [[ -n "$TIMEOUT_CMD" ]]; then
    smoke_cmd=("$TIMEOUT_CMD" "$WASM_SMOKE_TIMEOUT_SECONDS" "${smoke_cmd[@]}")
  fi
  smoke_exit=0
  "${smoke_cmd[@]}" </dev/null >"$smoke_log" 2>&1 || smoke_exit=$?
  if [[ "$smoke_exit" -ne 0 ]]; then
    cat "$smoke_log" >&2 || true
    echo "" >&2
    echo "ERROR: WASM smoke audit gate failed (exit ${smoke_exit})." >&2
    echo "       Specs:" >&2
    for spec in "${WASM_SMOKE_SPECS[@]}"; do
      echo "         - $spec" >&2
    done
    if [[ "$smoke_exit" == 124 ]]; then
      echo "       Smoke gate timed out after ${WASM_SMOKE_TIMEOUT_SECONDS}s." >&2
    fi
    if [[ -n "$EXTERNAL_DIFF" ]]; then
      echo "Offending external bump(s):" >&2
      printf '%s\n' "$EXTERNAL_DIFF" | sed 's/^/  /' >&2
    fi
    if [[ "$INTERNAL_BEFORE" != "$INTERNAL_AFTER" ]]; then
      echo "Internal neatCore.rev advanced: ${INTERNAL_BEFORE:0:7} -> ${INTERNAL_AFTER:0:7}" >&2
    fi
    echo "Worker should revert this bump." >&2
    exit 1
  fi
fi

# --- Audit gate (2/2): deno check ---------------------------------------
if [[ "$DRY_RUN" != true ]]; then
  echo "Audit gate (2/2): running 'deno check'..."
  audit_log="$(mktemp)"
  trap 'rm -f "$audit_log"' EXIT
  if ! deno check >"$audit_log" 2>&1; then
    cat "$audit_log" >&2 || true
    echo "" >&2
    echo "ERROR: 'deno check' failed after dependency bumps." >&2
    if [[ -n "$EXTERNAL_DIFF" ]]; then
      echo "Offending external bump(s):" >&2
      printf '%s\n' "$EXTERNAL_DIFF" | sed 's/^/  /' >&2
    fi
    if [[ "$INTERNAL_BEFORE" != "$INTERNAL_AFTER" ]]; then
      echo "Internal neatCore.rev advanced: ${INTERNAL_BEFORE:0:7} -> ${INTERNAL_AFTER:0:7}" >&2
    fi
    echo "Worker should revert this bump." >&2
    exit 1
  fi
fi

# --- Summary ------------------------------------------------------------
parts=()
if [[ "$INTERNAL_BEFORE" != "$INTERNAL_AFTER" ]]; then
  parts+=("neatCore.rev ${INTERNAL_BEFORE:0:7} -> ${INTERNAL_AFTER:0:7}")
fi
if [[ "$EXTERNAL_BUMPED_COUNT" -gt 0 ]]; then
  parts+=("${EXTERNAL_BUMPED_COUNT} external dep(s)")
fi

if [[ -n "$INTERNAL_SKIP_REASON" ]]; then
  echo "⚠️  internal bump skipped — ${INTERNAL_SKIP_REASON} (neatCore.rev unchanged)"
fi

if [[ "$DRY_RUN" == true ]]; then
  echo "✅ dry-run complete (no changes written)"
elif [[ ${#parts[@]} -eq 0 && -n "$INTERNAL_SKIP_REASON" ]]; then
  # Currency was never established for the internal dep, so do not claim it.
  echo "✅ no external bumps; internal currency unknown (upstream unreachable)"
elif [[ ${#parts[@]} -eq 0 ]]; then
  echo "✅ no bumps — dependencies already current"
else
  # Cross-platform safe array join (bash 3.2 lacks "${arr[*]/IFS}" idioms).
  joined="${parts[0]}"
  for ((i = 1; i < ${#parts[@]}; i++)); do
    joined+="; ${parts[i]}"
  done
  echo "✅ bumped: ${joined}"
  if [[ -n "$EXTERNAL_DIFF" ]]; then
    printf '%s\n' "$EXTERNAL_DIFF" | sed 's/^/  /'
  fi
fi
