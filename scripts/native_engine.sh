#!/usr/bin/env bash
# Fetches and builds one commit-pinned Rust engine for CI (Issue #4407).
#
#   native_engine.sh prepare <engine>  fetch the pinned source; write the cache key and paths to $GITHUB_OUTPUT
#   native_engine.sh build <engine>    compile it; run only when the cache missed
#
# Engines: backprop-new, backprop-legacy, discovery. The pins and RUSTFLAGS come
# from .github/actions/native-engine, the only caller in CI.
set -euo pipefail

script="${BASH_SOURCE[0]}"
verb="${1:-}"
engine="${2:-}"

usage_error() {
  printf 'native_engine.sh: %s\n' "$*" >&2
  exit 2
}

fail() {
  printf 'native_engine.sh: %s\n' "$*" >&2
  exit 1
}

# Named variable must be non-empty; `[ ] || fail` is safe under set -e.
require() {
  [ -n "${!1:-}" ] || fail "$1 must be set"
}

case "${verb}" in
  prepare | build) ;;
  *) usage_error "unknown command '${verb}'; usage: native_engine.sh prepare|build <engine>" ;;
esac

require RUNNER_TEMP
require RUSTFLAGS

case "${engine}" in
  backprop-new)
    repo=NEAT-AI-Backpropagation
    rev_var=BACKPROP_NEW_REV
    library=libneat_ai_backpropagation.so
    ;;
  backprop-legacy)
    repo=NEAT-AI-Backpropagation
    rev_var=BACKPROP_LEGACY_REV
    library=libneat_ai_backpropagation.so
    ;;
  discovery)
    repo=NEAT-AI-Discovery
    rev_var=DISCOVERY_REV
    library=libneat_ai_discovery.so
    ;;
  *)
    usage_error "unknown engine '${engine}'; valid engines: backprop-new, backprop-legacy, discovery"
    ;;
esac

root="${RUNNER_TEMP}/native-engines/${engine}"
source_dir="${root}/source"
target_dir="${root}/target"
if [ "${engine}" = discovery ]; then
  library_dir="${target_dir}/release"
  cache_path="${target_dir}"
else
  library_dir="${root}/lib"
  cache_path="${library_dir}"
fi

is_full_sha() {
  [[ "$1" =~ ^[0-9a-f]{40}$ ]]
}

# Keeps the characters an Actions cache key can hold; everything else becomes _.
sanitise() {
  printf '%s' "$1" | tr -c 'A-Za-z0-9._=-' '_'
}

prepare() {
  require GITHUB_OUTPUT
  require RUNNER_OS
  require RUNNER_ARCH
  # ImageOS names the hosted image; an engine linked on a newer one may not load on an older one.
  require ImageOS

  rev="${!rev_var:-}"
  if ! is_full_sha "${rev}"; then
    fail "${rev_var} must be a full 40-hex commit, got '${rev}'"
  fi

  mkdir -p "${root}"
  # Only this script writes there, and it is a re-fetchable checkout.
  rm -rf "${source_dir}"
  git init --quiet "${source_dir}"
  git -C "${source_dir}" fetch --quiet --depth 1 "https://github.com/stSoftwareAU/${repo}.git" "${rev}"
  git -C "${source_dir}" checkout --quiet --detach FETCH_HEAD

  # Cargo decides freshness by mtime. Stamp every file with the pinned commit
  # time, so a restored target is not stale against this fresh checkout.
  stamp="$(TZ=UTC0 git -C "${source_dir}" log -1 --date=format-local:%Y%m%d%H%M.%S --format=%cd)"
  TZ=UTC0 find "${source_dir}" -exec touch -h -t "${stamp}" {} +

  # Run inside the source so its rust-toolchain.toml picks the compiler.
  compiler_raw="$(cd "${source_dir}" && rustc --version)"
  # Hashing this script means a change to the build commands misses the cache.
  recipe="$(git hash-object -- "${script}")"
  compiler="$(sanitise "${compiler_raw}")"
  flags="$(sanitise "${RUSTFLAGS}")"
  # ImageOS is set by the runner; require checks it above.
  # shellcheck disable=SC2154
  key="native-${engine}-${rev}-${RUNNER_OS}-${ImageOS}-${RUNNER_ARCH}-${compiler}-${flags}-${recipe}"

  {
    printf 'key=%s\n' "${key}"
    printf 'source-dir=%s\n' "${source_dir}"
    printf 'target-dir=%s\n' "${target_dir}"
    printf 'library-dir=%s\n' "${library_dir}"
    printf 'cache-path=%s\n' "${cache_path}"
    printf 'rustflags=%s\n' "${RUSTFLAGS}"
  } >> "${GITHUB_OUTPUT}"
  printf '%s\n' "${key}"
}

build() {
  if [ ! -d "${source_dir}" ]; then
    fail "${source_dir} is missing; run prepare for ${engine} first"
  fi
  case "${engine}" in
    discovery)
      (cd "${source_dir}" && CARGO_TARGET_DIR="${target_dir}" \
        cargo build --release --lib --bin neat_ai_discovery)
      (cd "${source_dir}" && CARGO_TARGET_DIR="${target_dir}" \
        cargo test --release --lib --no-run)
      (cd "${source_dir}" && CARGO_TARGET_DIR="${target_dir}" \
        cargo test --release --test issue_2588_gpu_process_worker --no-run)
      ;;
    *)
      (cd "${source_dir}" && CARGO_TARGET_DIR="${target_dir}" \
        cargo build --release -p neat_ai_backpropagation)
      built="${target_dir}/release/${library}"
      if [ ! -f "${built}" ]; then
        fail "cargo produced no ${built}"
      fi
      mkdir -p "${library_dir}"
      cp "${built}" "${library_dir}/"
      ;;
  esac
  if [ ! -f "${library_dir}/${library}" ]; then
    fail "cargo produced no ${library_dir}/${library}"
  fi
}

case "${verb}" in
  prepare) prepare ;;
  build) build ;;
esac
