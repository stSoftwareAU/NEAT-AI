## Summary

`.github/workflows/deno-pin-sync.yml` called NEAT-AI-core's reusable workflow at
`@Develop` and handed it this repository's push credentials. It now calls the
same workflow at the commit of core release v0.47.18, so a change to the code
that holds those credentials is reviewed here first.

The pin tests missed it because `extractUses` read only `owner/repo@ref`. It now
reads path-form references too, and a remote reference it cannot read fails the
test instead of passing unchecked.

Closes #4404

## Spec

### Intent and Rationale

- First-party code gets no exemption from SHA pinning: whoever can push to
  core's `Develop` could otherwise run code with this repository's push token
- Dependabot already covers `stSoftwareAU/NEAT-AI-core*`, so the pin needs no
  new update stream; its header comment now names both callers

### Essential Design Decisions

- `extractUses` stays a line matcher, because the tag-comment check needs line
  numbers. `unreadUses` parses the YAML and reports any remote `uses:` the
  matcher missed (flow mappings, folded scalars, `docker://`, no `@ref`)
- `extractUses` now needs `uses:` at the start of the line, so a commented-out
  reference is no longer reported
- The tag comment above a path-form action may name `owner/repo` alone, because
  tags belong to the repository. `osv-scan.yml` already does this
- Assumption: v0.47.18, core's latest release, is the pin. It is the revision
  `deno.json` already uses for `neatCore.rev`

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@89d142510f6e — since
  2026-12-25T09:00:57Z (issue opened). Checked by hand: the two commits on
  `Develop` since then (#4418, #4424) touch neither this workflow nor its tests,
  and the repository has no `INTENT.md`. Classification: **actionable**
- The called workflow still copies core's `Develop` files once pinned: it sets
  `CANONICAL_REF: Develop` itself, so the Deno pin does not go stale
- Remaining risk, owned by NEAT-AI-core: that workflow also runs the
  `scripts/check-deno-pin.sh` it has just fetched from `Develop`, in the same
  job that later mints the push token. The step is not given the secrets, but
  pinning here does not cover that script. No open core issue tracks it

## Evidence

CI configuration and tests only; no UI change.

- `gh api repos/stSoftwareAU/NEAT-AI-core/commits/v0.47.18` resolves to
  `b43748682ac5234d218184c2d1c74ca3def8c567`. The workflow file at that tag is
  the same blob (`6c21292e`) as on `Develop`, so behaviour does not change today
- `gh api repos/google/osv-scanner-action/commits/v2.3.8` resolves to the SHA
  `osv-scan.yml` pins, so the comment the test now accepts is right
- The workflows and composite actions hold 57 remote references. The old matcher
  read 50; the new one reads all 57. The other six newly read ones were already
  pinned to a SHA
- `actionlint .github/workflows/deno-pin-sync.yml`: clean

```mermaid
flowchart LR
    PR[NEAT-AI pull request] --> W["deno-pin-sync.yml"]
    W -- "pinned SHA + push secrets" --> C["core's reusable workflow"]
    C -- "fetches from core Develop" --> F[".deno-version, check-deno-pin.sh"]
```

## Test Plan

- `test/ci/ShellcheckWorkflowPinning.ts`: four new `extractUses` tests, covering
  a path-form reusable workflow, an action in a subdirectory, quoted values, and
  commented-out and local references that must not be returned
- `test/ci/WorkflowActionPinning.ts`: two new tests for `unreadUses` (four
  shapes it must report, six it must not). The Issue #2696 pin test also asserts
  that no workflow has an unread reference
- Edited expectation: the tag-comment test accepts `# owner/repo@<tag>` above a
  path-form action. Path-form actions were not checked before, and a plain
  `owner/repo` action is checked exactly as it was. No assertion was removed
- Red before the fix: with the base copy of `deno-pin-sync.yml`, both Issue
  #2696 tests fail and name line 30 (`got 'Develop'`)
- After the fix: `deno test -A --parallel test/ci/*.ts` gives 455 passed, 0
  failed; `deno fmt --check`, `deno lint` and `deno check` pass on both files
- `./quality.sh` exits 1 before its tests: this container has no native
  `rust_scorer`. The full suite was not run here
- Not checked: the pinned workflow has not run on GitHub yet; it runs on this PR

<!-- vibe-quality-gate-skipped reason="./quality.sh exits 1 before its tests: native rust_scorer is not installed in this container" -->
