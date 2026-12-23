#!/usr/bin/env bash
# Decides whether publish.yml publishes deno.json's version to JSR (Issue #4373).
#
# Usage: publish_version_gate.sh <jsr-meta-http-status> <version>
#
# Writes publish=true|false to $GITHUB_OUTPUT. A version already on JSR is
# skipped only when this commit's package contents match the commit tagged
# v<version>, which publish.yml's release job tags at the commit it published.
# Otherwise the script fails: two PRs merged at one version would ship only the
# first one's code to JSR while the run stayed green.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <jsr-meta-http-status> <version>" >&2
  exit 2
fi
status="$1"
version="$2"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT must name the step output file}"

case "$status" in
  404)
    echo "${version} is not on JSR; will publish."
    echo "publish=true" >>"$GITHUB_OUTPUT"
    ;;
  200)
    tag="v${version}"
    if ! published=$(git rev-parse -q --verify "refs/tags/${tag}^{commit}"); then
      echo "::error::${version} is already on JSR, but no ${tag} tag records the commit it was published from, so this commit's package contents cannot be confirmed to match. Bump the version in deno.json." >&2
      exit 1
    fi
    # The published package is deno.json plus its publish.include paths.
    # SIMPLE-ON-PURPOSE: exclude patterns are ignored, so a change to an excluded file under an include path also fails — upgrade when that false alarm actually happens.
    includes=$(jq -r '(.publish.include // [])[]' deno.json)
    if [ -z "$includes" ]; then
      echo "::error::deno.json has no publish.include list, so the published package contents cannot be compared" >&2
      exit 1
    fi
    pathspecs=(":(glob)deno.json")
    while IFS= read -r include; do
      pathspecs+=(":(glob)${include}")
    done <<<"$includes"
    changed=$(git diff --name-only "$published" HEAD -- "${pathspecs[@]}")
    if [ -z "$changed" ]; then
      echo "${version} is already on JSR, published from ${published}; package contents are unchanged, so skipping publish."
      echo "publish=false" >>"$GITHUB_OUTPUT"
    else
      echo "::error::${version} is already on JSR, published from ${published}, but this commit changes the package contents, so JSR would never receive them. Bump the version in deno.json. Changed files:" >&2
      printf '%s\n' "$changed" >&2
      exit 1
    fi
    ;;
  *)
    echo "Unexpected HTTP ${status} from JSR meta endpoint; attempting publish." >&2
    echo "publish=true" >>"$GITHUB_OUTPUT"
    ;;
esac
