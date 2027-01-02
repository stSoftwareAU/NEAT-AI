import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";

/**
 * Verifies that the coverage.yaml, quality.yml, and spellcheck.yaml workflows
 * declare a top-level `permissions:` block granting only the minimum scopes
 * they need (Issue #2706 — least-privilege workflow hardening).
 *
 * It also checks the job-level effective permissions in coverage.yaml and
 * update-package-version.yml, so only the job that needs a write scope holds
 * one (Issue #4405).
 *
 * Without a top-level `permissions:` block, the default GITHUB_TOKEN inherits
 * whatever the repository's default permissions are, which means a drift in
 * repository settings could silently grant write access to these workflows.
 */

type Permissions = Record<string, string> | string;

interface Job {
  permissions?: Permissions;
}

interface Workflow {
  name?: string;
  permissions?: Permissions;
  jobs: Record<string, Job>;
}

async function readWorkflow(path: string): Promise<Workflow> {
  const text = await Deno.readTextFile(path);
  return parse(text) as Workflow;
}

/**
 * GitHub's rule: a job-level `permissions:` block replaces the workflow-level
 * block entirely, and the scopes it omits become `none`.
 */
function effectivePermissions(
  wf: Workflow,
  jobId: string,
): Permissions | undefined {
  const job = wf.jobs[jobId];
  if (!job) throw new Error(`workflow has no job "${jobId}"`);
  return job.permissions ?? wf.permissions;
}

/**
 * Ids of the jobs holding any write scope. An undefined effective permission
 * means the repository default (unknown), so it counts as holding write.
 */
function jobsHoldingWrite(wf: Workflow): string[] {
  return Object.keys(wf.jobs).filter((jobId) => {
    const perms = effectivePermissions(wf, jobId);
    if (perms === undefined) return true;
    if (typeof perms === "string") return perms === "write-all";
    return Object.values(perms).includes("write");
  });
}

Deno.test("coverage.yaml declares a top-level permissions block", async () => {
  const wf = await readWorkflow(".github/workflows/coverage.yaml");
  assert(wf.permissions, "coverage.yaml must declare top-level permissions");
});

Deno.test("coverage.yaml grants only the scopes it needs", async () => {
  const wf = await readWorkflow(".github/workflows/coverage.yaml");
  const perms = wf.permissions as Record<string, string>;
  // Coverage workflow uploads artifacts, posts check-run annotations via
  // EnricoMi/publish-unit-test-result-action, and uploads to Codecov.
  assertEquals(
    perms.contents,
    "read",
    "coverage.yaml must grant contents: read",
  );
  assertEquals(
    perms.checks,
    "write",
    "coverage.yaml must grant checks: write for check-run annotations",
  );
  assertEquals(
    perms["pull-requests"],
    "write",
    "coverage.yaml must grant pull-requests: write for PR annotations",
  );
});

Deno.test("quality.yml declares a top-level permissions block", async () => {
  const wf = await readWorkflow(".github/workflows/quality.yml");
  assert(wf.permissions, "quality.yml must declare top-level permissions");
});

Deno.test("quality.yml grants only contents: read for GITHUB_TOKEN", async () => {
  const wf = await readWorkflow(".github/workflows/quality.yml");
  const perms = wf.permissions as Record<string, string>;
  // quality.yml pushes back to the PR branch with the push App's token, not
  // the default GITHUB_TOKEN, so the default token can be contents: read.
  assertEquals(
    perms.contents,
    "read",
    "quality.yml must grant contents: read (push uses the App token)",
  );
  const keys = Object.keys(perms);
  assertEquals(
    keys.length,
    1,
    `quality.yml must grant only contents: read, got ${keys.join(", ")}`,
  );
});

Deno.test("spellcheck.yaml declares a top-level permissions block", async () => {
  const wf = await readWorkflow(".github/workflows/spellcheck.yaml");
  assert(wf.permissions, "spellcheck.yaml must declare top-level permissions");
});

Deno.test("spellcheck.yaml grants only contents: read (read-only)", async () => {
  const wf = await readWorkflow(".github/workflows/spellcheck.yaml");
  const perms = wf.permissions as Record<string, string>;
  assertEquals(
    perms.contents,
    "read",
    "spellcheck.yaml must grant contents: read",
  );
  const keys = Object.keys(perms);
  assertEquals(
    keys.length,
    1,
    `spellcheck.yaml must grant only contents: read, got ${keys.join(", ")}`,
  );
});

Deno.test("coverage.yaml shard job holds only contents: read (Issue #4405)", async () => {
  const wf = await readWorkflow(".github/workflows/coverage.yaml");
  assertEquals(effectivePermissions(wf, "coverage"), { contents: "read" });
});

Deno.test("coverage.yaml grants write scopes to the merge job alone (Issue #4405)", async () => {
  const wf = await readWorkflow(".github/workflows/coverage.yaml");
  assertEquals(jobsHoldingWrite(wf), ["merge"]);
  assertEquals(effectivePermissions(wf, "merge"), {
    contents: "read",
    checks: "write",
    "pull-requests": "write",
  });
});

Deno.test("update-package-version.yml update-version job holds only contents: read (Issue #4405)", async () => {
  const wf = await readWorkflow(
    ".github/workflows/update-package-version.yml",
  );
  // The push uses the App token, not the default GITHUB_TOKEN.
  assertEquals(effectivePermissions(wf, "update-version"), {
    contents: "read",
  });
});

for (
  const file of [
    "quality.yml",
    "update-package-version.yml",
    "deno-outdated.yml",
    "cargo-upgrade.yml",
  ]
) {
  Deno.test(`${file} gives no job a write scope (Issue #4679)`, async () => {
    const wf = await readWorkflow(`.github/workflows/${file}`);
    assertEquals(jobsHoldingWrite(wf), []);
  });
}

// Core's reusable workflow asks for this until NEAT-AI-core#1161 ships.
Deno.test("deno-pin-sync.yml: only the sync job holds contents: write (Issue #4679)", async () => {
  const wf = await readWorkflow(".github/workflows/deno-pin-sync.yml");
  assertEquals(jobsHoldingWrite(wf), ["deno-pin-sync"]);
  assertEquals(effectivePermissions(wf, "deno-pin-sync"), {
    contents: "write",
  });
  assertEquals(effectivePermissions(wf, "push-credentials"), {});
  assertEquals(effectivePermissions(wf, "check-pin"), { contents: "read" });
});

Deno.test("jobsHoldingWrite reports inherited, write-all and unknown permissions (Issue #4405)", () => {
  const wf = parse(`
permissions:
  checks: write
jobs:
  inherits: {}
  narrowed:
    permissions:
      contents: read
  everything:
    permissions: write-all
  readonly:
    permissions: read-all
`) as Workflow;
  assertEquals(jobsHoldingWrite(wf), ["inherits", "everything"]);

  const unrestricted = parse(`
jobs:
  defaulted: {}
`) as Workflow;
  assertEquals(jobsHoldingWrite(unrestricted), ["defaulted"]);
});
