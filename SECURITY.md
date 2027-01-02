# 🔒 Security Policy

## 📌 Summary

This document describes how to **report a vulnerability** in
[NEAT-AI](./AGENTS.md#-terminology) (NeuroEvolution of Augmenting Topologies —
Artificial Intelligence) and what response you can expect. Routine code-review
hygiene (input validation, parameterised queries, secret handling) is enforced
via the **`/security-review` Claude Code skill** that contributors run before
opening a PR (see the secure-coding principles section of
[`AGENTS.md`](./AGENTS.md)) and the in-repo automation listed below:

- **Dependency review** — every PR is scanned by
  [`actions/dependency-review-action`](https://github.com/actions/dependency-review-action)
  via `.github/workflows/dependency-review.yml`. This is PR-diff scoped: it only
  flags dependencies that change within a pull request.
- **Scheduled vulnerability scan** — a weekly `deno audit`
  (`.github/workflows/osv-scan.yml`) re-checks the _whole_ resolved dependency
  tree against the published npm security advisories, catching CVEs disclosed
  against an already-merged, exact-pinned dependency between bumps. It resolves
  the full dependency tree into a lockfile for the scan. The committed
  `deno.lock` (Issue #2865) pins the exact transitive-dependency versions
  consumed at build time, so a CVE disclosed against any pinned dependency is
  caught even between bumps. Its `track` job keeps one open issue per advisory
  and npm package, and closes it once the advisory no longer applies. No
  advisory feed covers JSR packages.
- **Rust advisories** — `.github/workflows/rust.yml` runs `cargo deny` on every
  pull request. Each week `.github/workflows/cargo-advisory-tracking.yml` keeps
  one open issue per RustSec advisory and crate in `Cargo.lock`.
- **Runner packages** — the weekly jobs that hold a write token, and the job
  that pushes formatting fixes, first run
  `.github/scripts/ensure-ubuntu-security-floors.sh`, which brings the Ubuntu
  runner's packages up to their security fixes. It is stSoftwareAU/VibeCoder's
  script, copied unchanged.
- **Static analysis (SAST)** — Semgrep runs on each PR via
  `.github/workflows/semgrep.yml`, through NEAT-AI-core's shared action. A
  scanner failure (such as an invalid rule or a rule pack that cannot be
  downloaded) fails the check rather than appearing clean.
- **Secret scanning** — `.github/workflows/quality.yml` runs gitleaks in the
  quality job for non-draft PRs and manual runs, through NEAT-AI-core's shared
  action. That action holds the family's one gitleaks version and verifies its
  download. It needs no organisation licence or Actions secret. It scans the
  full PR `base..head` commit range, including each merge commit against its
  first parent, and fails when it cannot see those commits. Manual runs scan
  what the branch adds to `Develop`. Rules and allowlists live in
  `.gitleaks.toml` at the repository root, which extends the built-in ruleset
  via `useDefault`.
- **Dependency bumps** — the weekly `deno outdated` job in
  `.github/workflows/deno-outdated.yml` raises automated _freshness_ bump PRs
  (whatever is newest, honouring the 24h quarantine).
  `.github/workflows/cargo-upgrade.yml` does the same for the `neat-ai` crate's
  crates.io packages, to their newest compatible versions.
- **GitHub Actions updates** — Dependabot (`.github/dependabot.yml`) raises a PR
  each week for every action whose pin is behind.
- **Advisory-driven security updates** — Dependabot raises a PR as soon as an
  advisory in GitHub's database names a pinned crate or action, without waiting
  for a weekly run. This needs **Settings → Advanced Security → Dependabot
  security updates** to stay enabled. Deno and JSR packages have no such
  channel: the OSV scan above fails, and the bump is raised by hand or by the
  next weekly run.
- **Supply-chain quarantine on every update path** (Issue #3667) — a new
  external release is not adopted at once, whichever path raises the bump.
  `deno.json` `minimumDependencyAge` (`P1D`) holds it for 24h on every
  `deno outdated --update`, including the ones in `bump-deps.sh`, `quality.sh`
  and the weekly workflow. `cargo-upgrade.yml` holds a new crate for the same
  24h, and Dependabot's `cooldown` holds a new action for seven days. Internal
  `stSoftwareAU/*` releases are exempt, and so are Dependabot's security
  updates.
- **Local-only worker `import()` specifiers** (Issue #3685) — the worker entry
  point that dynamically imports caller-supplied code, the RL episode adapter
  (`src/creature/EpisodeWorkerProcessor.ts`), runs every specifier through
  `assertLocalModuleSpecifier()` (`src/utils/ModuleSpecifierGuard.ts`) first.
  (The custom cost loader that did the same went with the `customCost` option.)
  ASCII controls (U+0000–U+001F and U+007F) are rejected in the original string,
  before trimming. After trimming, any pair of leading `/` or `\` separators is
  rejected, including mixed pairs and UNC paths. These checks prevent
  control-obfuscated schemes and protocol-relative URLs (Issue #4414).
  Otherwise, relative paths, absolute filesystem paths, and `file:` URLs pass;
  `https:`, `http:`, `data:`, `blob:`, `jsr:` and `npm:` are rejected before
  `import()` runs. The value is developer configuration today, but neither type
  nor call graph prevented one arriving from a remote manifest — an experiment
  description or shared job spec — which would have made remote code executable
  inside a worker. The guard removes that path rather than relying on the trust
  argument holding.
- **Periodic trust-boundary sweep** — coverage per source directory, and the
  disposition of each swept area, is recorded in
  [`docs/SECURITY_SWEEP_COVERAGE.md`](./docs/SECURITY_SWEEP_COVERAGE.md) so a
  later sweep does not re-audit ground already cleared.
- **Code-owner review of the CI/CD surface** — `.github/CODEOWNERS` requires a
  review from the maintaining team (`@stSoftwareAU/developers`) on any PR that
  edits `.github/workflows/` or `.github/actions/`. Several workflows run with
  privileged credentials — `publish.yml` / `pages.yml` request
  `id-token: write`. Five read the push App's private key: `quality.yml`,
  `update-package-version.yml`, `deno-outdated.yml`, `cargo-upgrade.yml` and
  `deno-pin-sync.yml`, which passes it on to NEAT-AI-core (see
  [Bot push authentication](./docs/REPO_GOVERNANCE.md#bot-push-authentication)).
  So requiring a named owner's approval closes the poisoned-pipeline path where
  a workflow edit exfiltrates those secrets the moment CI fires. Enforcement
  additionally depends on the default branch enabling the **Require review from
  Code Owners** branch-protection rule (a repository setting that lives outside
  the tree).

For everything else, see the sibling docs: [`README.md`](./README.md),
[`AGENTS.md`](./AGENTS.md), [`CONTRIBUTING.md`](./CONTRIBUTING.md),
[`CHANGELOG.md`](./CHANGELOG.md), and [`docs/README.md`](./docs/README.md).

## 🛡️ Supported Versions

Current version only.

> [!NOTE]
> Only the current published version of `@stsoftware/neat-ai` on JSR receives
> security updates. If you are pinned to an older release, please upgrade to the
> latest version to benefit from the most recent security fixes.

## ⚠️ Reporting a Vulnerability

If you discover a security vulnerability in this project, please report it
responsibly by following these steps:

> [!WARNING]
> Do **not** create a public GitHub issue for security vulnerabilities.
> Responsible disclosure helps protect all users of this project while a fix is
> developed and coordinated.

### 📋 Reporting Process

1. **Do not** create a public GitHub issue for security vulnerabilities.
2. Use GitHub's **private vulnerability reporting** for this repository
   ([Security → Report a vulnerability](https://github.com/stSoftwareAU/NEAT-AI/security/advisories/new)),
   or email the maintainers at
   [security@stsoftware.com.au](mailto:security@stsoftware.com.au) if a
   GitHub-side report is not possible.
3. Include the following information in your report:
   - Description of the vulnerability
   - Steps to reproduce the issue
   - Potential impact assessment
   - Suggested fix (if available)

### ⏱️ Response Timeline

- **Initial Response**: You can expect an acknowledgment within 48 hours
- **Status Updates**: We will provide updates on our investigation every 7 days
- **Resolution**: We aim to resolve critical vulnerabilities within 30 days

> [!TIP]
> If you have not received an acknowledgment within 48 hours, please follow up
> to ensure your report was received.

### 📬 What to Expect

- **If accepted**: We will work with you to understand the issue, develop a fix,
  and coordinate disclosure
- **If declined**: We will provide a clear explanation of why the report does
  not qualify as a security vulnerability

### 🤝 Responsible Disclosure

We request that you:

- Allow us reasonable time to investigate and fix the issue before public
  disclosure
- Avoid accessing or modifying data that doesn't belong to you
- Act in good faith and avoid privacy violations or service disruption

Thank you for helping keep this project secure!

## 🔗 Sibling docs

- **[README.md](./README.md)** — project overview.
- **[AGENTS.md](./AGENTS.md)** — coding conventions (includes secure-coding
  principles).
- **[CONTRIBUTING.md](./CONTRIBUTING.md)** — first-time contributor guide.
- **[CHANGELOG.md](./CHANGELOG.md)** — release notes.
- **[docs/README.md](./docs/README.md)** — topic-by-topic documentation index.
