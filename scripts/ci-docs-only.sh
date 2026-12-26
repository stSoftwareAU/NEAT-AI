#!/usr/bin/env bash
# Skip real-engine work only after a complete, non-empty Markdown-only PR diff.
# cspell:ignore textconv
set -euo pipefail

warn() {
  echo "::warning::Docs-only comparison unavailable: $1; running heavy steps." >&2
}

is_docs_only() {
  if [[ "${CI_EVENT_NAME:-}" != pull_request ]]; then
    return 1
  fi
  local base="${PR_BASE_SHA:-}" head="${PR_HEAD_SHA:-}" merge_base shallow path
  if [[ ! "$base" =~ ^[0-9a-f]{40}$ || ! "$head" =~ ^[0-9a-f]{40}$ ]]; then
    warn "missing or invalid PR revisions"
    return 1
  fi
  if ! shallow=$(git rev-parse --is-shallow-repository) || [[ "$shallow" != false ]]; then
    warn "checkout history is incomplete"
    return 1
  fi
  if ! git cat-file -e "${base}^{commit}" || ! git cat-file -e "${head}^{commit}"; then
    warn "PR commit is missing"
    return 1
  fi
  if ! merge_base=$(git merge-base --all "$base" "$head") ||
    [[ ! "$merge_base" =~ ^[0-9a-f]{40}$ ]] ||
    ! git merge-base --is-ancestor "$merge_base" "$base" ||
    ! git merge-base --is-ancestor "$merge_base" "$head"; then
    warn "cannot verify a unique merge base"
    return 1
  fi
  # Keep git's exit status: a process substitution would hide a failed diff.
  if ! git diff --no-ext-diff --no-textconv --no-renames --name-only -z "$merge_base" "$head" -- > "$changed_paths"; then
    warn "git diff failed"
    return 1
  fi
  local has_changes=false
  while IFS= read -r -d '' path; do
    has_changes=true
    case "$path" in
      *.md) ;;
      *) return 1 ;;
    esac
  done < "$changed_paths"
  [[ "$has_changes" == true ]]
}

changed_paths=$(mktemp)
trap 'rm -f "$changed_paths"' EXIT
docs_only=false
if is_docs_only; then
  docs_only=true
fi
printf 'docs_only=%s\n' "$docs_only" >> "${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"
echo "Real-engine lane: docs_only=$docs_only"
