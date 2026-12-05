#!/usr/bin/env bash
# NEAT-AI orchestration; lifecycle ownership is canonical in NEAT-AI-core.
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cargo-build-cleanup.sh"

quality_rust_targets_init() {
  QUALITY_ORIGINAL_TARGET="${CARGO_TARGET_DIR:-}"
  cargo_build_cleanup_init "$1" "$(cd "$1" && pwd -P)/target"
  QUALITY_RUST_RUN="${CARGO_BUILD_CLEANUP_RUN:-}"
  # Each sibling resolves its own Cargo configuration. The lease stays open
  # here; only the direct builds receive their private --target-dir below.
  if [ -n "$QUALITY_ORIGINAL_TARGET" ]; then
    export CARGO_TARGET_DIR="$QUALITY_ORIGINAL_TARGET"
  else
    unset CARGO_TARGET_DIR
  fi
}

quality_rust_target() {
  local repo configured
  repo=$(cd "$1" && pwd -P)
  if [ -n "${QUALITY_ORIGINAL_TARGET:-${CARGO_BUILD_TARGET_DIR:-}}" ]; then
    configured="${QUALITY_ORIGINAL_TARGET:-$CARGO_BUILD_TARGET_DIR}"
    case "$configured" in
      /*) ;;
      *) configured="$repo/$configured" ;;
    esac
  else
    # Cargo resolves workspace and .cargo/config targets, including user-level
    # configuration. Never adopt a configured/shared target as owned scratch.
    configured=$(cd "$repo" && env -u CARGO_TARGET_DIR cargo metadata --no-deps --format-version 1 |
      deno eval 'const m = JSON.parse(await new Response(Deno.stdin.readable).text()); if (typeof m.target_directory !== "string" || !m.target_directory.startsWith("/")) throw new Error("Cargo target_directory must be absolute"); console.log(m.target_directory);') || return $?
  fi
  if [ -n "${QUALITY_ORIGINAL_TARGET:-${CARGO_BUILD_TARGET_DIR:-}}" ] ||
    [ "$configured" != "$repo/target" ] || [ -z "${QUALITY_RUST_RUN:-}" ]; then
    QUALITY_RUST_TARGET="$configured"
    echo "Rust cleanup: preserving operator/shared target $configured" >&2
  else
    QUALITY_RUST_TARGET="$QUALITY_RUST_RUN/$(basename "$repo")"
  fi
  export QUALITY_RUST_TARGET
}
