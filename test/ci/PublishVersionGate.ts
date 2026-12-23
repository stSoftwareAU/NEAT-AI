/**
 * Issue #4373 — two PRs merged at the same `deno.json` version. `publish.yml`
 * skipped the second ("already published on JSR; skipping publish") green, and
 * `github-release.yml` then tagged `v<version>` at a different commit from the
 * one JSR received.
 *
 * The fix has two halves, both pinned here:
 *
 * 1. When the version is already on JSR, the `needs_publish` step compares this
 *    commit's package contents with the commit tagged `v<version>` and fails
 *    loudly when they differ. The committed run block is executed under `bash`
 *    in a fixture git repository with a stubbed `curl`.
 * 2. The GitHub release is created by a `release` job inside `publish.yml`
 *    that `needs: publish`, runs only when a publish ran, and targets the tag
 *    at `github.sha`. Its `verify_tag` step is executed against a local
 *    fixture repository, and the workflow structure is validated.
 */

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const PUBLISH_WORKFLOW = ".github/workflows/publish.yml";
const GATE_SCRIPT = "scripts/publish_version_gate.sh";

interface Step {
  id?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
}

interface Job {
  needs?: unknown;
  if?: string;
  outputs?: Record<string, string>;
  steps?: Step[];
}

interface Workflow {
  jobs: Record<string, Job>;
}

async function loadWorkflow(): Promise<Workflow> {
  return parse(
    await Deno.readTextFile(join(REPO_ROOT, PUBLISH_WORKFLOW)),
  ) as Workflow;
}

function stepRunBlock(wf: Workflow, jobName: string, stepId: string): string {
  const step = wf.jobs[jobName]?.steps?.find((s) => s.id === stepId);
  assert(step !== undefined, `${jobName} has no step with id "${stepId}"`);
  assert(typeof step.run === "string", `step "${stepId}" has no run: block`);
  return step.run;
}

interface StepResult {
  code: number;
  stderr: string;
  /** Raw contents of the step's `$GITHUB_OUTPUT` file. */
  outputs: string;
}

const DENO_JSON = {
  name: "@test/pkg",
  version: "1.2.3",
  publish: { include: ["mod.ts", "src/**"] },
};

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "issue4373-" });
  try {
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

async function git(
  cwd: string,
  home: string,
  ...args: string[]
): Promise<string> {
  const { code, stdout, stderr } = await new Deno.Command("git", {
    args: ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args],
    cwd,
    clearEnv: true,
    env: {
      PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
      HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const err = new TextDecoder().decode(stderr);
  assertEquals(code, 0, `git ${args.join(" ")} failed: ${err}`);
  return new TextDecoder().decode(stdout).trim();
}

async function write(repo: string, rel: string, text: string): Promise<void> {
  const path = join(repo, rel);
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, text);
}

/** Build the fixture repository with a single "published" commit. */
async function makeRepo(
  root: string,
  denoJson: Record<string, unknown> = DENO_JSON,
): Promise<string> {
  const repo = join(root, "repo");
  await Deno.mkdir(repo);
  await git(repo, root, "init", "-q");
  await write(repo, "deno.json", JSON.stringify(denoJson));
  await write(repo, "mod.ts", "export const a = 1;\n");
  await write(repo, "src/a.ts", "export const a = 1;\n");
  await write(repo, "test/a_test.ts", "// test\n");
  await write(repo, "docs/notes.md", "# notes\n");
  await Deno.mkdir(join(repo, "scripts"));
  await Deno.copyFile(
    join(REPO_ROOT, GATE_SCRIPT),
    join(repo, GATE_SCRIPT),
  );
  await git(repo, root, "add", "-A");
  await git(repo, root, "commit", "-q", "-m", "published");
  return repo;
}

async function commitChange(
  repo: string,
  root: string,
  rel: string,
  text: string,
): Promise<void> {
  await write(repo, rel, text);
  await git(repo, root, "add", "-A");
  await git(repo, root, "commit", "-q", "-m", `change ${rel}`);
}

/**
 * Stub `curl` honouring the one contract the workflow relies on:
 * `curl -s -o /dev/null -w '%{http_code}' URL` prints only the status code
 * (no newline). The URL (last argument) is appended to `$STUB_CURL_LOG`.
 */
async function makeStubBin(root: string): Promise<string> {
  const bin = join(root, "bin");
  await Deno.mkdir(bin, { recursive: true });
  await Deno.writeTextFile(
    join(bin, "curl"),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "${!#}" >> "$STUB_CURL_LOG"\n' +
      "printf '%s' \"$STUB_HTTP_STATUS\"\n",
  );
  await Deno.chmod(join(bin, "curl"), 0o755);
  return bin;
}

async function runBlock(
  run: string,
  cwd: string,
  outputPath: string,
  env: Record<string, string>,
): Promise<StepResult> {
  await Deno.writeTextFile(outputPath, "");
  const { code, stderr } = await new Deno.Command("bash", {
    args: ["-c", run],
    cwd,
    clearEnv: true,
    env: { GITHUB_OUTPUT: outputPath, ...env },
    stdout: "null",
    stderr: "piped",
  }).output();
  return {
    code,
    stderr: new TextDecoder().decode(stderr),
    outputs: await Deno.readTextFile(outputPath),
  };
}

const BASE_PATH = Deno.env.get("PATH") ?? "/usr/bin:/bin";

/** Run publish.yml's `needs_publish` block in the repo with a stubbed curl. */
async function runNeedsPublish(
  root: string,
  repo: string,
  status: string,
): Promise<StepResult & { curlLog: string }> {
  const bin = await makeStubBin(root);
  const curlLog = join(root, "curl.log");
  await Deno.writeTextFile(curlLog, "");
  const run = stepRunBlock(await loadWorkflow(), "publish", "needs_publish");
  const result = await runBlock(run, repo, join(root, "github_output"), {
    PATH: `${bin}:${BASE_PATH}`,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    VERSION: "1.2.3",
    STUB_HTTP_STATUS: status,
    STUB_CURL_LOG: curlLog,
  });
  return { ...result, curlLog: await Deno.readTextFile(curlLog) };
}

Deno.test("needs_publish: 404 publishes and asks JSR for the right URL", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    const r = await runNeedsPublish(root, repo, "404");
    assertEquals(r.code, 0, r.stderr);
    assertEquals(r.outputs, "publish=true\n");
    assertEquals(r.curlLog, "https://jsr.io/@test/pkg/1.2.3_meta.json\n");
  });
});

Deno.test("needs_publish: 200 with the tag at HEAD skips", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    await git(repo, root, "tag", "v1.2.3");
    const r = await runNeedsPublish(root, repo, "200");
    assertEquals(r.code, 0, r.stderr);
    assertEquals(r.outputs, "publish=false\n");
  });
});

Deno.test("needs_publish: 200 skips when only tests and docs changed since the tag", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    await git(repo, root, "tag", "v1.2.3");
    await write(repo, "test/a_test.ts", "// changed\n");
    await write(repo, "docs/notes.md", "# changed\n");
    await git(repo, root, "add", "-A");
    await git(repo, root, "commit", "-q", "-m", "tests and docs");
    const r = await runNeedsPublish(root, repo, "200");
    assertEquals(r.code, 0, r.stderr);
    assertEquals(r.outputs, "publish=false\n");
  });
});

Deno.test("needs_publish: 200 fails when a published source file changed (the incident)", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    await git(repo, root, "tag", "v1.2.3");
    await commitChange(repo, root, "src/a.ts", "export const a = 2;\n");
    const r = await runNeedsPublish(root, repo, "200");
    assertEquals(r.code, 1);
    assertEquals(r.outputs, "");
    assertStringIncludes(r.stderr, "already on JSR");
    assertStringIncludes(r.stderr, "src/a.ts");
  });
});

Deno.test("needs_publish: 200 fails when deno.json changed at the same version", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    await git(repo, root, "tag", "v1.2.3");
    await commitChange(
      repo,
      root,
      "deno.json",
      JSON.stringify({ ...DENO_JSON, imports: { x: "jsr:@std/x@1" } }),
    );
    const r = await runNeedsPublish(root, repo, "200");
    assertEquals(r.code, 1);
    assertEquals(r.outputs, "");
    assertStringIncludes(r.stderr, "deno.json");
  });
});

Deno.test("needs_publish: 200 with no version tag fails", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    const r = await runNeedsPublish(root, repo, "200");
    assertEquals(r.code, 1);
    assertEquals(r.outputs, "");
    assertStringIncludes(r.stderr, "no v1.2.3 tag");
  });
});

Deno.test("needs_publish: an annotated tag is peeled to its commit", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    await git(repo, root, "tag", "-a", "v1.2.3", "-m", "x");
    await commitChange(repo, root, "test/a_test.ts", "// changed\n");
    const same = await runNeedsPublish(root, repo, "200");
    assertEquals(same.code, 0, same.stderr);
    assertEquals(same.outputs, "publish=false\n");

    await commitChange(repo, root, "src/a.ts", "export const a = 3;\n");
    const changed = await runNeedsPublish(root, repo, "200");
    assertEquals(changed.code, 1);
    assertEquals(changed.outputs, "");
  });
});

Deno.test("needs_publish: an unexpected HTTP status still attempts the publish", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    const r = await runNeedsPublish(root, repo, "503");
    assertEquals(r.code, 0, r.stderr);
    assertEquals(r.outputs, "publish=true\n");
    assertStringIncludes(r.stderr, "Unexpected HTTP 503");
  });
});

Deno.test("needs_publish: 200 without publish.include fails", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root, { name: "@test/pkg", version: "1.2.3" });
    await git(repo, root, "tag", "v1.2.3");
    const r = await runNeedsPublish(root, repo, "200");
    assertEquals(r.code, 1);
    assertEquals(r.outputs, "");
    assertStringIncludes(r.stderr, "no publish.include");
  });
});

/** Run the release job's `verify_tag` step against a local fixture repo. */
async function runVerifyTag(
  root: string,
  repo: string,
  expectedSha: string,
): Promise<StepResult> {
  const run = stepRunBlock(await loadWorkflow(), "release", "verify_tag");
  return await runBlock(run, root, join(root, "github_output"), {
    PATH: BASE_PATH,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    TAG: "v1.2.3",
    EXPECTED_SHA: expectedSha,
    REPO_URL: repo,
  });
}

Deno.test("verify_tag: a lightweight tag at the published commit passes", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    await git(repo, root, "tag", "v1.2.3");
    const sha = await git(repo, root, "rev-parse", "HEAD");
    const r = await runVerifyTag(root, repo, sha);
    assertEquals(r.code, 0, r.stderr);
  });
});

Deno.test("verify_tag: an annotated tag at the published commit passes", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    await git(repo, root, "tag", "-a", "v1.2.3", "-m", "x");
    const sha = await git(repo, root, "rev-parse", "HEAD");
    const r = await runVerifyTag(root, repo, sha);
    assertEquals(r.code, 0, r.stderr);
  });
});

Deno.test("verify_tag: a tag at a different commit fails", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    await git(repo, root, "tag", "v1.2.3");
    const tagged = await git(repo, root, "rev-parse", "HEAD");
    await commitChange(repo, root, "src/a.ts", "export const a = 4;\n");
    const expected = await git(repo, root, "rev-parse", "HEAD");
    const r = await runVerifyTag(root, repo, expected);
    assertEquals(r.code, 1);
    assertStringIncludes(r.stderr, tagged);
    assertStringIncludes(r.stderr, expected);
  });
});

Deno.test("verify_tag: a missing tag fails", async () => {
  await withTempDir(async (root) => {
    const repo = await makeRepo(root);
    const sha = await git(repo, root, "rev-parse", "HEAD");
    const r = await runVerifyTag(root, repo, sha);
    assertEquals(r.code, 1);
    assertStringIncludes(r.stderr, "was not found");
  });
});

/** Assert the release is tied to the publish run (Issue #4373). */
function assertReleaseTiedToPublish(wf: Workflow): void {
  const release = wf.jobs.release;
  assertEquals(release?.needs, "publish");
  assertEquals(release?.if, "needs.publish.outputs.publish == 'true'");
  const gh = release?.steps?.find((s) =>
    s.uses?.startsWith("softprops/action-gh-release@")
  );
  assert(gh !== undefined, "release job has no softprops release step");
  assertEquals(gh.with?.target_commitish, "${{ github.sha }}");
  assertEquals(
    gh.with?.tag_name,
    "v${{ needs.publish.outputs.version }}",
  );
  const publish = wf.jobs.publish;
  assertEquals(
    publish?.outputs?.version,
    "${{ steps.version.outputs.version }}",
  );
  const checkout = publish?.steps?.find((s) =>
    s.uses?.startsWith("actions/checkout@")
  );
  assert(checkout !== undefined, "publish job has no checkout step");
  assertEquals(checkout.with?.["fetch-depth"], 0);
}

Deno.test("publish.yml ties the release to the publish run", async () => {
  assertReleaseTiedToPublish(await loadWorkflow());
});

const BREAKERS: Record<string, (wf: Workflow) => void> = {
  "target_commitish removed": (wf) => {
    const gh = wf.jobs.release.steps!.find((s) =>
      s.uses?.startsWith("softprops/")
    )!;
    delete gh.with!.target_commitish;
  },
  "release.needs removed": (wf) => {
    wf.jobs.release.needs = undefined;
  },
  "release.if removed": (wf) => {
    delete wf.jobs.release.if;
  },
  "fetch-depth set to 1": (wf) => {
    const co = wf.jobs.publish.steps!.find((s) =>
      s.uses?.startsWith("actions/checkout@")
    )!;
    co.with!["fetch-depth"] = 1;
  },
};

for (const [label, breaker] of Object.entries(BREAKERS)) {
  Deno.test(`release validator rejects: ${label}`, async () => {
    const wf = structuredClone(await loadWorkflow());
    breaker(wf);
    assertThrows(() => assertReleaseTiedToPublish(wf));
  });
}

Deno.test("no separate github-release.yml tag writer exists", async () => {
  let error: unknown;
  try {
    await Deno.lstat(join(REPO_ROOT, ".github/workflows/github-release.yml"));
  } catch (e) {
    error = e;
  }
  assert(error instanceof Deno.errors.NotFound);
});
