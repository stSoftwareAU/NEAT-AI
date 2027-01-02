## Summary

CI jobs that push a commit or open a pull request no longer use the
organisation's shared `ACTIONS_PUSH` token. They use a GitHub App token that is
minted on each run, covers this repository alone and expires within an hour.
With something to push and no token, the job fails and nothing is pushed. A run
that Dependabot starts pushes nothing and passes.

- **`update-package-version.yml`, `quality.yml`:** NEAT-AI-core's `bot-push`
  action gets the App's secrets in place of the shared token. A new last step
  says which secrets a failed push needs.
- **`deno-outdated.yml`, `cargo-upgrade.yml`:** the job that runs the update
  holds no secret. It hands a patch to a second job, which applies only the
  dependency files and opens the pull request.
- **`deno-pin-sync.yml`:** core's pinned workflow would fall back to
  `GITHUB_TOKEN` without the App. A new first job mints an App token, and core's
  workflow is called only if that works. When it is not called, a read-only job
  checks the committed Deno pin (not on drafts).
- **Tests and docs:** `test/ci/WorkflowPushCredentials.ts` holds every workflow
  to these rules. `docs/REPO_GOVERNANCE.md` covers set-up and each failure.

> [!WARNING]
> **The App is not set up for this repository yet.** `update-version` is a
> required check on `Develop`. Once this merges, a pull request that does not
> raise the version itself fails that check until the App exists. Dependabot's
> pull requests still pass. The weekly updates fail and open nothing. "Deno Pin
> Sync", which is not a required check, fails on pull requests, this one
> included.
>
> Owner step: before merging if possible, install the push App on NEAT-AI with
> **Contents** and **Pull requests** read and write, and set the
> `ACTIONS_PUSH_APP_CLIENT_ID` and `ACTIONS_PUSH_APP_PRIVATE_KEY` Actions
> secrets. Until then, authors can put the version bump in their own push, as
> `docs/REPO_GOVERNANCE.md` describes.

Part of #4679

## Spec

### Intent and Rationale

- A leaked `ACTIONS_PUSH` reaches the whole organisation and does not expire.
- `GITHUB_TOKEN` is no substitute for these writers: GitHub starts no checks on
  what it pushes (Issue #2780), so required checks would never report.
- `bot-push` already mints a token for one repository with `contents: write`
  only, so its callers change and no shared logic is copied here. It cannot open
  a pull request, so the weekly jobs follow the two-job shape of
  stSoftwareAU/NEAT-AI-core#1170, which is open.

### Essential Design Decisions

- The weekly pull request job runs every week, even with nothing to update. A
  missing or revoked App then shows as a failed run, and a pull request that is
  no longer needed is still closed, as before.
- The token names `NEAT-AI` as a literal. `github.event.repository` may be empty
  in a scheduled run.
- `deno-pin-sync.yml` keeps `contents: write` on the job that calls core. The
  pinned core workflow asks for it, and GitHub refuses a caller that grants
  less. The sync has no `if`, so it cannot run past a failed or skipped gate.
- The version is raised in this pull request by hand, because its own required
  `update-version` run has no App to push with.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@6fa1713f8133 — since
  2027-01-01T07:26:29Z (issue opened) — 4 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**. #4680 and #4687 move
  pins, #4678 adds the package step and #4691 gives the version job's checkout
  the default token. All are kept.
- The organisation shares `ACTIONS_PUSH`, `CODECOV_TOKEN` and `GITLEAKS_LICENSE`
  with this repository, and it has no secrets of its own. Only names were
  listed.
- `actions.lock` was edited by hand, because this sandbox refuses the
  `gh actions-lock` extension. A script compared it with the actions every
  workflow uses and found no difference. The required check "Lint GitHub Actions
  workflows" runs the real verification.

## Evidence

CI configuration, tests and documentation only: no visual surface.

```mermaid
flowchart LR
    U["Weekly update job<br/>no secret"] -- "patch" --> O["Second job applies<br/>dependency files only"]
    Q["quality job<br/>no secret"] -- "patch" --> B["bot-push"]
    V["update-version"] --> B
    O --> M{"App token<br/>minted?"}
    B --> M
    M -- "yes" --> K["Push or pull request,<br/>checks start"]
    M -- "no" --> F["Job fails,<br/>nothing pushed"]
    M -- "no, Dependabot's run" --> W["Warning, job passes"]
    G{"deno-pin-sync:<br/>App token minted?"} -- "yes" --> S["Core's sync runs"]
    G -- "no" --> F
    G -- "no, or skipped" --> P["Committed pin checked"]
```

- **Before and after:** the new audit reports 14 problems on `Develop`'s
  workflows, in all five files, and none on this branch.
- **Fleet policy:** VibeCoder's file-scoped workflow checks report nothing on
  this branch. Its list of workflows reading the shared token goes from these
  five files to none.
- **Fails closed:** the pinned `bot-push` script was run against a temporary
  repository with no App token, and with `GITHUB_TOKEN` and `GH_TOKEN` set in
  the environment. It printed `No push credential`, exited 1 and pushed nothing.
  As `dependabot[bot]` it warned, exited 0 and pushed nothing.
- `actionlint` reports nothing.
- Issues cited: `#2780: Workflow best-practice findings`;
  `NEAT-AI-core#1161: Migrate routine CI/CD writers to repository-scoped
  short-lived credentials`.

**Not checked:** a live token, push or pull request, which need the App. The
weekly workflows were not run on GitHub; their patch scripts were run locally.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Automated tests/static workflow validation demonstrate preserved
  routine trigger and downstream check semantics — evidence:
  `test/ci/WorkflowPushCredentials.ts::update-package-version.yml starts by itself, and none of its jobs is switched off (Issue #4679)`
  — reviewer: met
- **partial** — minimum job rights — evidence:
  `test/scripts/WorkflowLeastPrivilegePermissions.ts` — reviewer: partial —
  reason: blocked: stSoftwareAU/NEAT-AI-core#1161 — four workflows hold no write
  scope; the job that calls core in `deno-pin-sync.yml` needs `contents: write`
  until core's workflow stops asking for it
- **met** — successful scoped credential handling — evidence:
  `test/ci/WorkflowPushCredentials.ts::every workflow and local action keeps the credential rules (Issue #4679)`
  — reviewer: met
- **met** — a visible failure without ambient fallback when credentials are
  unavailable — evidence:
  `test/ci/BotPushWorkflows.ts::each bot push always runs and its failure is explained (Issue #4679)`
  and
  `test/ci/WorkflowPushCredentials.ts::the credential rules reject a sync with no gate (Issue #4679)`
  — reviewer: met
- **met** — The default-branch workflow definitions no longer depend on
  shared-credential paths for routine operation — evidence:
  `test/ci/WorkflowPushCredentials.ts` — reviewer: met
- **met** — obsolete legacy wiring is removed — evidence:
  `.github/workflows/update-package-version.yml`,
  `.github/workflows/quality.yml` — reviewer: met
- **met** — Normal checks continue to run automatically — evidence:
  `test/ci/WorkflowPushCredentials.ts::a bot's push starts the pull request's workflows again (Issue #4679)`
  and
  `test/ci/WorkflowPushCredentials.ts::the committed pin is still checked when the sync cannot run (Issue #4679)`
  — reviewer: met
- **met** — Add focused documentation if necessary — evidence:
  `docs/REPO_GOVERNANCE.md` — reviewer: met
- **unrequested** — `check-pin` also runs on pull requests from forks, which had
  no pin check before — reviewer: unrequested — reason: it is read-only, and
  core's sync skips forks
- **unrequested** — `holdsWrite` moved to `test/ci/_permissions.ts` — reviewer:
  unrequested — reason: two tests held copies of it
- **unrequested** — new display names on the weekly update jobs — reviewer:
  unrequested — reason: each workflow now has two jobs to tell apart

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — a unit test must not inherit the host's state: a `GIT_DIR`
  from a git hook reached the temporary repositories — evidence:
  `test/ci/WorkflowPushCredentials.ts` (`run`) — reason: fixed in this diff
- **violation** — each rule of a gate needs a case that fails without it: five
  audit rules had none — evidence: `test/ci/WorkflowPushCredentials.ts` —
  reason: fixed in this diff
- **violation** — documentation must match the code: when a push fails without
  the App, and what the tests cover — evidence: `docs/REPO_GOVERNANCE.md` —
  reason: fixed in this diff
- **violation** — comments must match the code: a stale header and an incomplete
  list of new jobs — evidence:
  `test/scripts/WorkflowLeastPrivilegePermissions.ts`,
  `test/ci/WorkflowPushCredentials.ts` — reason: fixed in this diff
- **violation** — an assertion that could not fail, and a copied rule —
  evidence: `test/ci/WorkflowPushCredentials.ts` — reason: fixed in this diff
- **clean** — secrets handling, job permissions, the Deno pin sync gate compared
  with core's pinned workflow, the governance text compared with the pinned
  `bot-push`, test hygiene, Australian English

## Test Plan

- Added `test/ci/WorkflowPushCredentials.ts` (75 tests):
  - the audit of every workflow and local action, with 48 broken copies of the
    committed workflows and four harmless changes that must pass;
  - the triggers and job conditions of the five workflows, and that a bot's push
    starts every pull request workflow again;
  - that the committed Deno pin is checked when the sync cannot run;
  - the real patch scripts of both weekly workflows, run in temporary
    repositories: files land unchanged, nothing to update, other files left out,
    no dependency file, and no patch.
- Added `test/ci/_permissions.ts`: the write-scope rule two tests share.
- Added `test/ci/_repositoryCode.ts`: the detection of steps that run repository
  code, moved out of `test/ci/QualityWorkflowPatIsolation.ts`, with `cargo` and
  `rustup` added.

**Existing tests changed**

- `test/ci/BotPushWorkflows.ts`: `push-pat` must now be absent and the App's
  inputs present, because the issue says workflows must "no longer depend on
  shared-credential paths". "The push must be the last step" becomes "only the
  failure message may follow it", now for both jobs, with eight broken copies of
  each.
- `test/scripts/DenoOutdatedWorkflow.ts`: the two write scopes are now expected
  on the minted token, not on the job.
- `test/ci/WorkflowPersistCredentialsFalse.ts`: its skip for checkouts without
  the shared token meant it checked none. It now checks every checkout in those
  two workflows.
- `test/scripts/WorkflowLeastPrivilegePermissions.ts`: new cases for the five
  workflows; the old assertions are unchanged, and its write-scope rule is now
  shared.
- `test/ci/QualityWorkflowPatIsolation.ts`: two more refused scripts; wording
  only otherwise. `test/ci/CodeownersWorkflowsCoverage.ts`,
  `test/ci/QualityWorkflowDepBumpQuarantine.ts` and
  `test/ci/WorkflowActionPinning.ts`: comments only.

**Results**

- `test/ci/*.ts` and `test/scripts/*.ts`: 918 passed, 0 failed.
- Full `./quality.sh` passed before the Deno pin sync gate was added: 5499 tests
  passed, 0 failed, and 1 ignored by its own existing condition. It has not been
  rerun here since; after that change, the tests above and `actionlint` pass.
