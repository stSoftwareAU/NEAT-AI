#!/usr/bin/env bash
# The runner needs pins for remote steps inside workspace actions. The CLI
# follows those steps only with $/ references, which actionlint rejects.
# Analyse a temporary copy so the real jobs still use their checkout.
set -euo pipefail

case "$*" in
  "--verify --no-narrow"|"--verify-local"|"--no-narrow"|"--relock --no-narrow") ;;
  *) printf 'Usage: %s [--verify|--relock] --no-narrow | --verify-local\n' "$0" >&2; exit 2 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/.github"
cp -R .github/workflows .github/actions "$work/.github/"
(
  cd "$work"
  for file in .github/workflows/*.yml .github/workflows/*.yaml; do
    sed -E 's|^([[:space:]-]*uses:[[:space:]]*)\./\.github/actions/|\1$/.github/actions/|' "$file" > "$file.tmp"
    mv "$file.tmp" "$file"
  done
  # The copy has no .git, so name its root for the CLI.
  GH_ACTIONS_LOCK_REPO_ROOT="$work" gh actions-lock "$@"
)
if [[ $1 != --verify* ]]; then
  cp "$work/.github/workflows/actions.lock" .github/workflows/actions.lock
fi
