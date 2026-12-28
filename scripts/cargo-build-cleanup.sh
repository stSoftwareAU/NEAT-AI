#!/usr/bin/env bash
# Canonical owned Cargo build lifecycle (NEAT-AI-core #914).
# Copy byte-for-byte from NEAT-AI-core alongside scripts/runlib.sh.
# Source and call cargo_build_cleanup_init ROOT [RESOLVED_TARGET], or execute:
#   bash scripts/cargo-build-cleanup.sh ROOT -- COMMAND [ARG ...]
# Descriptor 9 is inherited by descendants, keeping active output protected
# even if the supervising shell is killed.

_cargo_cleanup_lock() {
  if command -v flock >/dev/null 2>&1; then
    flock -n "$1"
  elif command -v perl >/dev/null 2>&1; then
    # macOS ships Perl, but not flock. The shell retains the same open file
    # description after Perl exits, so its kernel lock remains held.
    perl -MFcntl=:flock -e 'flock(STDIN, LOCK_EX | LOCK_NB) or exit 1' <&"$1"
  else
    return 1
  fi
}

_cargo_cleanup_reclaim() (
  local run="$1" blocks
  if [ -L "$(dirname "$run")" ] || [ -L "$run" ] || [ ! -d "$run" ] ||
    [ -L "$run/owner" ] || [ ! -f "$run/owner" ] ||
    [ -L "$run/lock" ] || [ ! -f "$run/lock" ] ||
    [ "$(cat "$run/owner")" != neat-ai-cargo-build-v1 ]; then
    echo "Rust cleanup: skipped unrecognised or symlinked output $run" >&2
    return 2
  fi
  exec 8<>"$run/lock"
  if ! _cargo_cleanup_lock 8; then
    echo "Rust cleanup: skipped active build/test output $run" >&2
    return 2
  fi
  if [ -L "$(dirname "$run")" ] || [ -L "$run" ] ||
    [ -L "$run/owner" ] || [ ! -f "$run/owner" ] ||
    [ "$(cat "$run/owner")" != neat-ai-cargo-build-v1 ]; then
    echo "Rust cleanup: skipped output whose ownership changed: $run" >&2
    return 2
  fi
  blocks=$(du -sk "$run" | awk 'NR == 1 {print $1}') || return 2
  if [[ ! "$blocks" =~ ^[0-9]+$ ]]; then
    echo "Rust cleanup: skipped output whose size could not be measured: $run" >&2
    return 2
  fi
  if rm -rf -- "$run"; then
    echo "Rust cleanup: reclaimed $((blocks * 1024)) bytes from $run" >&2
  else
    echo "Rust cleanup: could not remove $run; retry on a later run" >&2
    return 2
  fi
)

cargo_build_cleanup_exit() {
  local run="${CARGO_BUILD_CLEANUP_RUN:-}"
  [ -n "$run" ] || return 0
  CARGO_BUILD_CLEANUP_RUN=""
  exec 9>&-
  _cargo_cleanup_reclaim "$run" || true
}


# Sweep even on an already-installed fast path; no Cargo invocation required.
cargo_build_cleanup_sweep() {
  local repo root candidate count=0
  repo=$(cd "$1" && pwd -P)
  root="$repo/.rust-build-targets"
  [ -e "$root" ] || [ -L "$root" ] || return 0
  if [ -L "$root" ]; then
    echo "Rust cleanup: skipped symlinked scratch root $root" >&2
    return 0
  fi
  for candidate in "$root"/run-*; do
    [ -e "$candidate" ] || [ -L "$candidate" ] || continue
    if [ "$count" -ge 32 ]; then
      echo "Rust cleanup: sweep limit reached; remaining outputs deferred" >&2
      break
    fi
    if _cargo_cleanup_reclaim "$candidate"; then
      count=$((count + 1))
    fi
  done
}

cargo_build_cleanup_init() {
  local repo root configured
  repo=$(cd "$1" && pwd -P)
  root="$repo/.rust-build-targets"
  CARGO_BUILD_CLEANUP_RUN=""
  cargo_build_cleanup_sweep "$repo"
  configured="${CARGO_TARGET_DIR:-${CARGO_BUILD_TARGET_DIR:-${2:-}}}"
  if [ -z "$configured" ]; then
    configured=$(cd "$repo" && cargo metadata --no-deps --format-version 1 | jq -er '.target_directory | select(type == "string" and startswith("/"))') || return $?
  fi
  case "$configured" in
    /*) ;;
    *) configured="$repo/$configured" ;;
  esac
  # A caller may spell the target lexically while `pwd -P` resolved symlinks
  # in the repo path (macOS `/var` -> `/private/var`): canonicalise an
  # existing directory for the checkout-local comparison only. The caller's
  # spelling is kept for what is exported and reported.
  local configured_compare="$configured"
  if [ -d "$configured" ]; then
    configured_compare=$(cd "$configured" && pwd -P)
  fi
  export NEAT_CARGO_CLEANUP_ROOT="$repo"
  # Explicit targets are caller-owned even if they happen to be checkout-local.
  # In particular, do not replace FD9 inherited from an enclosing managed build.
  if [ -n "${CARGO_TARGET_DIR:-${CARGO_BUILD_TARGET_DIR:-}}" ] ||
    [ "$configured_compare" != "$repo/target" ]; then
    export CARGO_TARGET_DIR="$configured"
    echo "Rust cleanup: preserving operator/shared target $configured" >&2
    return 0
  fi
  if [ -L "$root" ]; then
    export CARGO_TARGET_DIR="$configured"
    echo "Rust cleanup: skipped symlinked scratch root $root" >&2
    return 0
  fi
  if ! command -v flock >/dev/null 2>&1 && ! command -v perl >/dev/null 2>&1; then
    export CARGO_TARGET_DIR="$configured"
    echo "Rust cleanup: skipped; flock or Perl is required to protect active builds" >&2
    return 0
  fi
  (umask 077; mkdir -p "$root")
  CARGO_BUILD_CLEANUP_RUN=$(mktemp -d "$root/run-XXXXXXXX")
  exec 9>"$CARGO_BUILD_CLEANUP_RUN/lock"
  if ! _cargo_cleanup_lock 9; then
    echo "Rust cleanup: cannot lock scratch output; refusing an unsafe build" >&2
    return 1
  fi
  printf '%s\n' neat-ai-cargo-build-v1 > "$CARGO_BUILD_CLEANUP_RUN/owner"
  export CARGO_TARGET_DIR="$CARGO_BUILD_CLEANUP_RUN/target"
  trap 'cargo_build_cleanup_exit' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  if [ "$#" -lt 3 ] || [ "$2" != -- ]; then
    echo 'usage: cargo-build-cleanup.sh ROOT -- COMMAND [ARG ...]' >&2
    exit 2
  fi
  cargo_build_cleanup_init "$1"
  shift 2
  "$@"
fi
