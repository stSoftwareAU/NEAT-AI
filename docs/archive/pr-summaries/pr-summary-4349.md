## Summary

Bind the GitHub Release `release` job and JSR `publish` job to the existing
Develop-only `production` Environment. Add parsed-YAML regression coverage and
document authentication compatibility. Closes #4349.

## Spec

### Intent and Rationale

- The Environment's branch restriction previously did not govern these jobs
  because neither job referenced it. Job-level bindings apply that policy while
  retaining the existing release and publication sequence.

### Essential Design Decisions

- Preserve push-to-Develop triggers, the publish branch guard, permissions,
  concurrency, version checks, WASM verification, provenance gate and SBOM
  dependency. Pages retains its separate `github-pages` Environment.
- JSR compatibility is assessed from its authentication implementation; no live
  publication, credential inspection or registry trust change is required for
  this code change. Post-deployment observations belong exclusively in
  stSoftwareAU/VibeCoder#6003.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@2120fc1943cf — since
  2026-12-21T06:30:00Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**. API revalidation also
  found no subsequent changes to the named workflows or `INTENT.md`; this
  checkout contains no `INTENT.md`.
- GitHub's API confirmed on 21 December 2026 that `production` permits only
  branch `Develop`, with no required reviewer or wait timer.
- JSR source was inspected at commit `4d2553c2cb13ec230553b2f3cf6df53cc3a8a7b1`;
  its repository/actor-based authorisation does not depend on the branch-based
  OIDC subject. No operational trust-change follow-up is needed.

## Evidence

- #4349: Bind deployment jobs to the default-branch-only production Environment.
  stSoftwareAU/VibeCoder#6003: Verify and apply default-branch-only deployment
  Environments after #5860 (existing operational record).
- Release uses the pinned action's
  [default `github.token`](https://github.com/softprops/action-gh-release/blob/b4309332981a82ec1c5618f44dd2e27cc8bfbfda/action.yml),
  with `contents: write`; it requests no OIDC permission.
- GitHub documents the
  [Environment-based subject](https://docs.github.com/en/actions/reference/security/oidc#filtering-for-a-specific-environment).
  JSR's
  [claim verifier and principal builder](https://github.com/jsr-io/jsr/blob/4d2553c2cb13ec230553b2f3cf6df53cc3a8a7b1/api/src/external/github.rs#L229)
  consume `repository_id`, `actor_id` and `aud`, without matching `sub`.
  [Publish authorisation](https://github.com/jsr-io/jsr/blob/4d2553c2cb13ec230553b2f3cf6df53cc3a8a7b1/api/src/iam.rs#L191)
  checks the linked repository and scope actor policy, which remain applicable.
- CI configuration only: validation uses parsed workflow configuration,
  executable version-step regressions and actionlint; no visual surface changes.

```mermaid
flowchart LR
    D[Push to Develop] --> E[production Environment: Develop only]
    E --> R[GitHub Release]
    E --> P[JSR publish and provenance verification]
    P --> S[SBOM for a new published version]
    B[Pages build] --> G[github-pages deployment]
```

## Test Plan

- Added `test/ci/ProductionDeploymentWorkflow.ts`: 13 tests passed. Both real
  workflows first failed against the unfixed Develop configuration with
  `release/publish must use the production Environment`, then passed after the
  bindings were added.
- The new validator covers scalar, mapping and wrapped bindings; missing,
  incorrect, dynamic and sibling-only bindings; branch/tag/event trigger
  widening; malformed input; and the allowed Develop configuration. Fixtures
  include multi-line comments and block-scalar commands containing binding
  look-alikes. Corpus: both target workflows; base had two expected findings,
  head had zero; false positives: 0, false negatives: 0 for those known defects.
  Markdown archives and test source are outside this YAML validator's scope.
- 139 targeted CI tests passed, including the new tests and existing
  `test/ci/ProvenancePublishWorkflow.ts`, `test/ci/PublishProvenanceGate.ts`,
  `test/ci/VerifyProvenance.ts`, `test/ci/SbomPublishWorkflow.ts`,
  `test/ci/SbomStepLeastPrivilege.ts`, `test/ci/PagesDeploymentWorkflow.ts`,
  `test/ci/WorkflowConcurrencyGroup.ts`,
  `test/ci/WorkflowVersionCheckStrictMode.ts`,
  `test/ci/WorkflowVersionOutputInjection.ts`,
  `test/ci/WorkflowPersistCredentialsFalse.ts`,
  `test/ci/SetupNeatCompositeAction.ts` and
  `test/ci/CodeownersPrivilegedJobCoverage.ts`.
- Another 35 tests passed in `test/creature/NeuronUuidStability.ts`,
  `test/creature/SemanticVersionStability.ts`,
  `test/scripts/PublishBranchGuard.ts`, `test/scripts/PublishWorkflow.ts` and
  `test/scripts/WorkflowLeastPrivilegePermissions.ts`. Existing tests and
  expectations were retained.
- Targeted `deno check`, `deno lint` and `deno fmt` passed.
  `actionlint .github/workflows/github-release.yml .github/workflows/publish.yml .github/workflows/pages.yml`
  passed. The production-binding rule is owned by the new test's
  `assertProductionDeployment`; no second Environment-binding validator was
  found. Existing branch/provenance/SBOM checks remain as regression coverage.
- `timeout 1200 ./quality.sh < /dev/null` **timed out (exit 124)** during the
  full test suite, without a final test summary. Dependency update, formatting,
  lint, bash syntax, type-checking, native builds and WASM verification
  completed. Optional Discovery verification was skipped because its library was
  absent. This is an incomplete gate, not a pass.
- Security review: the workflow diff adds only the two Environment references;
  no permissions, authentication inputs or dependency declarations were changed.
  No secret values were read. The documentation sweep found no contradictory
  descriptions in the current governance, security or publish/WASM guides.

## Merge verification

- Full quality-gate completion and PR CI remain unverified. Resume with
  `./quality.sh < /dev/null` in the assigned implementation phase.
- Skipped/not checked: live publishing and deployment; optional Discovery was
  unavailable. Remaining risk: the full regression suite has not completed. Push
  and PR creation remain with the assigned implementation phase.
