# Repository governance — CI/CD code ownership and branch protection

This page documents the repository-level controls that protect the CI/CD surface
of NEAT-AI. It accompanies the [`.github/CODEOWNERS`](../.github/CODEOWNERS)
file added for Issue #3187.

## Why the CI/CD surface needs code owners

The repository ships several **privileged** GitHub Actions workflows — jobs that
run with secrets beyond the default `GITHUB_TOKEN`:

| Workflow                                       | Privileged capability                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------- |
| `.github/workflows/publish.yml`                | `id-token: write` — OIDC tokenless publish of `@stsoftware/neat-ai` to JSR        |
| `.github/workflows/pages.yml`                  | `id-token: write` + `pages: write` — GitHub Pages deploy                          |
| `.github/workflows/update-package-version.yml` | Push App key (`update-version` job): `contents: write`                            |
| `.github/workflows/quality.yml`                | Push App key (`push-fixes` job only): `contents: write`                           |
| `.github/workflows/deno-outdated.yml`          | Push App key (`open-pull-request` job only): `contents` and `pull-requests` write |
| `.github/workflows/cargo-upgrade.yml`          | Push App key (`open-pull-request` job only): `contents` and `pull-requests` write |
| `.github/workflows/deno-pin-sync.yml`          | Push App key (`push-credentials` job, and NEAT-AI-core's); `contents: write`      |
| `.github/workflows/coverage.yaml`              | `secrets.CODECOV_TOKEN`                                                           |

`quality.yml` splits its privileged capability out of the job that runs
PR-controlled code (Issue #3607): the `quality` job executes `build.sh` and the
Deno checks with only the read-scoped default `GITHUB_TOKEN` and hands its
fmt/lint fixes on as a patch artefact, while the separate `push-fixes` job
checks out fresh, hands that patch to NEAT-AI-core's shared push as data, and is
the only place in that workflow where the push App's secrets are in scope. That
job runs one script from the checkout, and no other may run there (Issue #4673):
`.github/scripts/ensure-ubuntu-security-floors.sh` updates the runner's own
packages before the push and is given no credential. It has to run in that job,
since each job gets its own machine, and CODEOWNERS covers it like the
workflows. Secret scanning runs in `quality` through NEAT-AI-core's shared
action, without a licence secret, for non-draft PRs and manual runs.

Without a code-owner rule covering `.github/workflows/`, a single careless or
compromised account could open a pull request that quietly edits one of these
workflows. The edited workflow then runs with those secrets **the moment CI
fires** — before a human necessarily notices the diff. That is the canonical
poisoned-pipeline / secret-exfiltration path. Requiring a named code owner's
review on every CI/CD change closes it.

```mermaid
flowchart TD
    A[Contributor opens PR<br/>editing .github/workflows/*] --> B{CODEOWNERS rule<br/>covers path?}
    B -- No --> C[CI runs edited workflow<br/>with push App key / JSR OIDC / tokens]
    C --> D[Secrets exfiltrated<br/>poisoned pipeline]
    B -- Yes --> E{Code owner<br/>review approved?}
    E -- No --> F[Merge blocked<br/>attack path closed]
    E -- Yes --> G[Trusted change merges]
```

### Bot push authentication

CI jobs that push or open pull requests use a GitHub App token, not a shared,
long-lived personal access token (Issue #4679). With no App token they push
nothing and use no other credential. The job mints the token, for this
repository alone. It expires within the hour and is revoked when the job ends.
Each run mints its own, so there is nothing to renew.

Two Actions secrets hold the push App's credentials:
`ACTIONS_PUSH_APP_CLIENT_ID` and `ACTIONS_PUSH_APP_PRIVATE_KEY`.

```mermaid
flowchart TD
    S{"Both App secrets<br/>set?"} -- "yes" --> M{"Token minted for<br/>this repository?"}
    M -- "yes" --> P["Push any change, or open<br/>the pull request"]
    P --> C["Checks start"]
    M -- "no: App revoked<br/>or not installed" --> F["Job fails,<br/>nothing pushed"]
    S -- "no" --> N{"A change to push, or<br/>a weekly update?"}
    N -- "yes" --> F
    N -- "yes, run started<br/>by Dependabot" --> W["bot-push warns,<br/>job passes"]
    N -- "no" --> O["Job passes"]
```

The chart shows the version bump, formatting and weekly jobs.
`deno-pin-sync.yml` has its own table below.

**Version bump and formatting fixes.** `update-package-version.yml` (job
`update-version`, a required check on `Develop`) and `quality.yml` (job
`push-fixes`) commit and push through one action, NEAT-AI-core's
`.github/actions/bot-push` (NEAT-AI-core#1105), pinned by commit SHA. The token
has `contents: write` only, and both jobs set `allow-github-token: "false"`.

- **Secrets not set:** a change to push fails the push step, and the next step
  names the two secrets. With nothing to push, the job passes.
- **Secrets set, but the App is revoked or not installed:** the push step fails
  whether or not there is a change, because the token is minted first.
- **Push refused, or GitHub cannot be reached:** the push step fails.
- **Run started by Dependabot:** GitHub gives it no Actions secrets, so
  `bot-push` leaves the change out with a warning and the job passes.

The action hands the token to git through a credential helper for that one
command (Issues #4400 and #4401), so the token is neither in git's arguments nor
in `.git/config` nor in the log. The helper is scoped to `https://github.com`,
and any helper already configured is dropped, so none can store the token.

**Weekly dependency updates.** `deno-outdated.yml` and `cargo-upgrade.yml` run
on Mondays at 06:00 UTC. The job that runs the update has no secret and hands
over a patch. A second job, `open-pull-request`, applies only the dependency
files (`deno.json` and `deno.lock`, or `Cargo.lock`). It mints a token with
`contents: write` and `pull-requests: write`, and opens the pull request. It
mints every week, even when nothing changed. A missing or revoked App is
therefore a failed run, and no pull request is opened.

**Deno pin sync.** `deno-pin-sync.yml` mints a token first, in its
`push-credentials` job. NEAT-AI-core's reusable workflow is called only when
that works, and gets only the two App secrets. This matters because the pinned
core version would push with the job's `GITHUB_TOKEN` if the App were missing,
and such a push starts no checks.

| Run                                | `push-credentials` | Core's sync | `check-pin`          |
| ---------------------------------- | ------------------ | ----------- | -------------------- |
| App works                          | passes             | runs        | skipped              |
| App missing or refused             | fails              | skipped     | checks committed pin |
| Started by Dependabot, or a fork's | skipped            | skipped     | checks committed pin |
| Draft pull request                 | skipped            | skipped     | skipped              |

The sync job still grants `contents: write`, because the pinned core workflow
asks for it and GitHub refuses a caller that grants less.
[NEAT-AI-core#1161](https://github.com/stSoftwareAU/NEAT-AI-core/issues/1161)
(open) is to remove the fallback and that scope. Then the pin can move, the
scope can drop to `read` and `push-credentials` can go.

#### Setting up the App

On 2 January 2027 the two secrets were not set up for this repository. Only
secret names were listed. An administrator does this once:

1. Install the push App on this repository with **Contents** and **Pull
   requests** read and write.
2. Store `ACTIONS_PUSH_APP_CLIENT_ID` and `ACTIONS_PUSH_APP_PRIVATE_KEY` as
   Actions secrets.

#### Working without the App

This is for when the two secrets are not set. If they are set but the App is
revoked or not installed, `update-version` fails even on a pull request that
carries its own bump. Fix the App or its key, or delete the two secrets until
then.

- A pull request that needs a version bump or a formatting commit fails that
  job. `update-version` is required, so include the bump in your own push.
  `version` in `deno.json`, in `neat-ai/Cargo.toml` and in the `neat-ai` entry
  of `Cargo.lock` must all be the same next version.
- For formatting, run `deno fmt` and `deno lint --fix` and push the result.
- The weekly dependency workflows fail and open nothing.
- "Deno Pin Sync" fails on each pull request that is not a draft, a fork's or
  Dependabot's, and a changed Deno pin is not fetched. It is not a required
  check. `check-pin` still checks the committed pin.

#### Tests and key exposure

Core's `tests/scripts/bot_push_action.bats` runs the action against real
repositories. In this repository, `test/ci/WorkflowPushCredentials.ts` checks in
every workflow which secrets are read, where the App's two secrets may go, what
the minted token may reach, and that no push or pull request step can fall back
or hide a failure, with a broken fixture for each. It also runs the weekly
workflows' patch hand-over scripts in temporary repositories. It cannot see
inside core's pinned Deno pin sync, so it checks that the sync needs a job that
mints the token, and has no `if` that could run it past a failed one. It also
pins when each of these five workflows starts and the condition on each job.
`test/ci/BotPushWorkflows.ts` holds the two `bot-push` jobs to calling the
action, to passing it the right branch, files and patch, and to the step that
names the two secrets when the push fails.

This repository no longer reads `ACTIONS_PUSH`. The code-path review for Issues
#4400 and #4401 confirmed no exposure of it; historical Actions logs and
downloaded artefacts were not inspected. If the App's private key is exposed,
the App's owner generates a new key, updates the secret and deletes the old key.
Do not copy the old credential into an issue, log or artefact.

## Code owners

[`.github/CODEOWNERS`](../.github/CODEOWNERS) assigns the CI/CD surface to
`@stSoftwareAU/developers`. Code owners **must have write access** to the
repository, otherwise GitHub silently ignores the rule and enforces no review.
The `developers` team holds write (push) access and is the trusted human
reviewer for this repo. (The `vibe-coders` team also has write access but is the
automated worker account, so it is not used as a human code owner.)

> The `maintainers` team that some templates suggest does **not** exist in the
> `stSoftwareAU` org — pointing a rule at a non-existent team leaves it
> unenforced. `test/ci/CodeownersWorkflowsCoverage.ts` guards against that
> regression.

## Ownership must reach the code the workflow runs (Issue #3669)

Owning the workflow files alone left the gate one line short of the credential.
`permissions:` is **job-scoped**, so every step in `publish.yml`'s `publish` job
can mint the JSR OIDC token — including the steps that execute repository code:

| Executed by the `id-token: write` job | Reached via                                                    |
| ------------------------------------- | -------------------------------------------------------------- |
| `build.sh`                            | `.github/actions/setup-neat` → `run: ./build.sh --verify-only` |
| `scripts/verify_provenance.ts`        | the provenance gate step in `publish.yml`                      |
| `deno.json`                           | the version check that decides whether to publish              |

The composite action was owned; the script it runs was not — so editing
`build.sh` achieved what editing the owned `action.yml` would, without tripping
the rule. Worse, `scripts/verify_provenance.ts` **is** the control that turns a
bad publish red, so an unreviewed edit could disable the check that would report
it. `.github/CODEOWNERS` therefore also owns `/build.sh`, `/scripts/` and
`/deno.json`.

```mermaid
flowchart LR
    W[".github/workflows/publish.yml<br/>job: publish<br/>id-token: write"] --> A[".github/actions/setup-neat"]
    A --> B["build.sh"]
    W --> V["scripts/verify_provenance.ts"]
    W --> D["deno.json"]
    B & V & D --> T{"Covered by<br/>CODEOWNERS?"}
    T -- "before #3669: No" --> X["Unreviewed edit runs<br/>beside the JSR OIDC token"]
    T -- "now: Yes" --> O["Code-owner review required"]
```

`test/ci/CodeownersPrivilegedJobCoverage.ts` derives this requirement from the
workflows rather than from a hand-written list: it parses every job granting
`id-token: write`, follows local composite actions, collects each repository
file the job executes, and asserts all of them resolve to an owner. Adding a new
script to a privileged job fails that test until the gate is extended.

## Deployment Environments

The `publish` and `release` jobs in
[`.github/workflows/publish.yml`](../.github/workflows/publish.yml) both bind to
the existing `production` Environment (Issues #4349, #4373). Its deployment
policy permits only branch `Develop`, with no required reviewer or wait timer,
as confirmed by the GitHub API on 21 December 2026. The workflow triggers on
pushes to `Develop`; publishing also keeps its explicit `refs/heads/Develop` job
guard. Release tags are created from the version in `deno.json`, rather than
used as workflow triggers. The tag is created at the commit published to JSR,
and only after a publish.

The `release` job uses the default `GITHUB_TOKEN` with `contents: write`.
Publishing retains tokenless JSR OIDC with `contents: read` and
`id-token: write`. An Environment changes the
[GitHub OIDC subject](https://docs.github.com/en/actions/reference/security/oidc#filtering-for-a-specific-environment)
from branch context to Environment context. The inspected
[JSR verifier](https://github.com/jsr-io/jsr/blob/4d2553c2cb13ec230553b2f3cf6df53cc3a8a7b1/api/src/external/github.rs#L229)
reads `repository_id`, `actor_id` and `aud`, without matching `sub`;
[publish authorisation](https://github.com/jsr-io/jsr/blob/4d2553c2cb13ec230553b2f3cf6df53cc3a8a7b1/api/src/iam.rs#L191)
checks the linked repository and the scope's actor policy. The binding needs no
registry trust change; the package link and actor policy continue to apply.

The version check, WASM verification and Sigstore provenance gate remain in the
publish job. Its separate, read-only SBOM job still depends on successful
publication. Pages keeps its `github-pages` Environment and build dependency.
`test/ci/ProductionDeploymentWorkflow.ts` checks the two production bindings,
Develop-only triggers, authentication permissions, publish branch guard, SBOM
dependency and separate Pages binding. Server-side Environment policy is not
asserted by these checkout tests. Post-deployment observations belong in
[stSoftwareAU/VibeCoder#6003](https://github.com/stSoftwareAU/VibeCoder/issues/6003).

### One version, one commit (Issue #4373)

JSR keeps only the first upload of a version, so a second merge at the same
version would otherwise publish green while shipping nothing, with the release
tag pointing at different code. The `publish` job therefore asks JSR about the
`deno.json` version first (`scripts/publish_version_gate.sh`):

```mermaid
flowchart TD
    J{"JSR status for<br/>the version"} -- "404" --> P["Publish"]
    P --> R["release job tags v&lt;version&gt;<br/>at github.sha, verifies it"]
    J -- "200" --> T{"Tag v&lt;version&gt;<br/>exists?"}
    T -- "no" --> F1["Fail: published, no tag"]
    T -- "yes" --> C{"Package contents changed<br/>since the tag?"}
    C -- "yes" --> F2["Fail: list changed files,<br/>bump the version"]
    C -- "no" --> S["Skip: nothing to publish"]
    J -- "other" --> P
```

- **Already published, contents changed:** the run fails red and lists the
  changed files. Recover by bumping the version in `deno.json` through a new
  pull request.
- **Already published, contents unchanged** (`deno.json` and its
  `publish.include` paths): the run skips, as a re-run should.
- **Already published, no `v<version>` tag:** the run fails, because nothing
  proves what was published.
- **Release job fails after a publish:** use "Re-run failed jobs", which keeps
  the `publish` job's outputs. Re-running the whole workflow finds the version
  on JSR with no tag and fails.

The workflow's concurrency group serialises runs, so each run's gate sees the
previous run's tag. Develop's ruleset already requires branches to be up to date
before merge (`strict_required_status_checks_policy: true`), which makes each
pull request's auto-bumped version unique. On 22 December 2026 #4346, #4370 and
#4371 were nevertheless merged within about 46 seconds of each other, all at
9.1.57, so the rule was not applied to at least two of them; the gate turns such
a merge red instead of green.

## Required branch-protection settings

CODEOWNERS only _requests_ review; it is enforced **only** once branch
protection requires it. These are repository settings (not files in the tree),
so they must be configured once by a repository administrator on the default
branch (`Develop`):

- **Require a pull request before merging** — block direct pushes to the default
  branch.
- **Require review from Code Owners** — enforce the CODEOWNERS approval before
  merge. This is the setting that makes the rule above effective.
- **Block force-pushes** to the default branch.
- **Require linear history** — recommended if the team uses a rebase/squash
  workflow.
- **Require signed commits** — recommended; recent commits on the default branch
  carry no signature markers.

### Configuring via the GitHub CLI

An administrator can apply the core controls with:

```bash
gh api -X PUT repos/stSoftwareAU/NEAT-AI/branches/Develop/protection \
  --input - <<'JSON'
{
  "required_pull_request_reviews": {
    "require_code_owner_reviews": true,
    "required_approving_review_count": 1
  },
  "required_status_checks": null,
  "enforce_admins": true,
  "restrictions": null,
  "allow_force_pushes": false,
  "required_linear_history": true
}
JSON
```

> Branch protection cannot be asserted by the unit-test suite — it is a
> server-side setting invisible to a static checkout. The tests in
> `test/ci/CodeownersWorkflowsCoverage.ts` verify the part that _is_ visible:
> that a CODEOWNERS file exists and covers the CI/CD surface with a valid, real
> owner.
