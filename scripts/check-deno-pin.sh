#!/usr/bin/env bash
# check-deno-pin.sh — every CI job installs the one Deno that `.deno-version`
# pins (Deno migration phase 0, "freeze"; Issue #1059).
#
# COPY CONTRACT (Issue #1059): this file and `.deno-version` have one home —
# NEAT-AI-core `Develop`. Every NEAT-AI family repository that installs Deno
# copies both byte-for-byte (its `family-sync` job refreshes them); a Deno
# upgrade or a change to this check is made *here* and re-copied outward,
# never edited downstream. It replaces each repository's own pin-check helper.
# See README.md → "Canonical family scripts (Issue #1001)"; gate:
# `tests/scripts/workflow_deno_version_pin.bats`.
#
# What must hold:
#   - `.deno-version` holds exactly one exact `2.9.x` release and a newline —
#     never a floating `v2.x`, which would change the toolchain under CI.
#   - every `denoland/setup-deno` step, in a workflow under `.github/workflows`
#     or a local composite action `.github/actions/*/action.y{a,}ml`, reads
#     `deno-version-file: .deno-version` and none also passes `deno-version:`
#     (the action would then ignore the file).
#   - in a workflow, the job checks the repository out before setup-deno,
#     because `deno-version-file` is read from the workspace. A composite
#     action runs inside its caller's job, so it has no checkout of its own.
#
# Usage:
#   scripts/check-deno-pin.sh                 # check the repository root
#   scripts/check-deno-pin.sh --root <dir>    # check another checkout
#   scripts/check-deno-pin.sh --pin <file> <yaml>...
#                                             # check named files (tests)
#
# Prints `steps=<n>` (setup-deno steps seen) and one line per violation.
# Exit codes:
#   0 — every step reads the pin and the pin is one exact 2.9.x release
#   1 — a violation (each one listed)
#   2 — usage error, python3/PyYAML missing, or no setup-deno step at all
#       (a vacuous sweep proves nothing)
set -euo pipefail

usage() {
  echo 'Usage: check-deno-pin.sh [--root <dir>]'
  echo '       check-deno-pin.sh --pin <file> <yaml>...'
}

root=""
pin=""
files=()
case "${1:-}" in
  "") root="$(pwd -P)" ;;
  --root)
    [[ $# -eq 2 && -d "$2" ]] || { usage >&2; exit 2; }
    root="$(cd "$2" && pwd -P)"
    ;;
  --pin)
    [[ $# -ge 3 ]] || { usage >&2; exit 2; }
    pin="$2"
    shift 2
    files=("$@")
    ;;
  -h | --help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

if ! command -v python3 >/dev/null; then
  echo 'check-deno-pin.sh: python3 is required' >&2
  exit 2
fi
if ! python3 -c 'import yaml' 2>/dev/null; then
  echo 'check-deno-pin.sh: PyYAML is required (pip install pyyaml)' >&2
  exit 2
fi

if [[ -n "$root" ]]; then
  pin="$root/.deno-version"
  shopt -s nullglob
  files=("$root"/.github/workflows/*.yml "$root"/.github/workflows/*.yaml
    "$root"/.github/actions/*/action.yml "$root"/.github/actions/*/action.yaml)
  shopt -u nullglob
fi

python3 - "$pin" "${files[@]}" <<'PY'
import os, re, sys, yaml

PIN_FILE = ".deno-version"
failures = []

pin_path = sys.argv[1]
try:
    with open(pin_path, encoding="utf-8") as fh:
        pin = fh.read()
except OSError as err:
    pin = None
    failures.append(f"{PIN_FILE}: cannot be read ({err})")
if pin is not None and not re.fullmatch(r"2\.9\.[0-9]+\n", pin):
    failures.append(f"{PIN_FILE}: must hold one exact 2.9.x release and a "
                    f"newline, got {pin!r}")

steps_seen = 0


def check(where, steps, needs_checkout):
    global steps_seen
    checked_out = not needs_checkout
    for step in steps or []:
        uses = str((step or {}).get("uses") or "")
        if uses.startswith("actions/checkout@"):
            checked_out = True
            continue
        if not uses.startswith("denoland/setup-deno@"):
            continue
        steps_seen += 1
        w = step.get("with") or {}
        version_file = w.get("deno-version-file")
        if version_file != PIN_FILE:
            failures.append(f"{where}: setup-deno must read "
                            f"deno-version-file: {PIN_FILE}, got "
                            f"{version_file!r}")
        if "deno-version" in w:
            inline = w["deno-version"]
            failures.append(f"{where}: setup-deno passes deno-version: "
                            f"{inline!r}; the pin lives in {PIN_FILE} only")
        if not checked_out:
            failures.append(f"{where}: setup-deno runs before "
                            f"actions/checkout, so {PIN_FILE} is not there")


for path in sys.argv[2:]:
    with open(path, encoding="utf-8") as fh:
        data = yaml.safe_load(fh) or {}
    name = os.path.basename(path)
    if name in ("action.yml", "action.yaml"):
        action = os.path.basename(os.path.dirname(path))
        check(f"action {action}", (data.get("runs") or {}).get("steps"), False)
    for job_name, job in (data.get("jobs") or {}).items():
        check(f"{name} job={job_name}", (job or {}).get("steps"), True)

print(f"steps={steps_seen}")
for f in failures:
    print(f)
sys.exit(1 if failures else (2 if steps_seen == 0 else 0))
PY
