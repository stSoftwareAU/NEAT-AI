/**
 * Issue #4364 — `.github/workflows/markdown-lint.yml` set up Node with
 * `node-version: "lts/*"`, so the runner installed whatever LTS release was
 * current. Run 50948157053 (22 December 2026) got Node 26.15.0, which has the
 * critical V8 `JSON.parse` flaw fixed in 26.15.1.
 *
 * Every `actions/setup-node` step in a workflow or local composite action must
 * select one exact release at or above its line's patched floor, and the very
 * next step must assert that runtime with
 * `test "$(node --version)" = "v<pin>"`, so the job fails before anything is
 * installed if the runner serves another Node.
 */

import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";
import { fromFileUrl, join } from "@std/path";
import { coreMarkdownLintSteps } from "./_coreMarkdownLint.ts";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));

/** Lowest patched release for each supported Node major line. */
export const NODE_PATCHED_FLOORS: Readonly<Record<number, string>> = {
  26: "26.15.1",
  24: "24.24.0",
  22: "22.24.0",
};

interface Step {
  uses?: unknown;
  run?: unknown;
  with?: Record<string, unknown>;
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * Check one list of steps. Returns a problem line for every `setup-node` step
 * that floats, sits below its line's floor, is on an unsupported line, or is
 * not followed by the exact runtime assert.
 */
export function nodePinProblems(steps: Step[], where: string): string[] {
  const problems: string[] = [];
  steps.forEach((step, index) => {
    if (
      typeof step.uses !== "string" ||
      !step.uses.startsWith("actions/setup-node@")
    ) return;
    const label = `${where} step ${index + 1}`;
    const version = String(step.with?.["node-version"] ?? "");
    if (!/^\d+\.\d+\.\d+$/.test(version)) {
      problems.push(
        `${label}: node-version "${version}" is not one exact release`,
      );
      return;
    }
    const floor = NODE_PATCHED_FLOORS[Number(version.split(".")[0])];
    if (floor === undefined) {
      problems.push(`${label}: Node ${version} is not on a supported line`);
      return;
    }
    if (compareVersions(version, floor) < 0) {
      problems.push(
        `${label}: Node ${version} is below the patched floor ${floor}`,
      );
      return;
    }
    const expected = `test "$(node --version)" = "v${version}"`;
    const next = steps[index + 1];
    if (typeof next?.run !== "string" || next.run.trim() !== expected) {
      problems.push(`${label}: the next step must run: ${expected}`);
    }
  });
  return problems;
}

function stepsOf(file: string): { where: string; steps: Step[] }[] {
  const doc = parse(Deno.readTextFileSync(file)) as Record<string, unknown>;
  const where = file.slice(REPO_ROOT.length);
  const out: { where: string; steps: Step[] }[] = [];
  const jobs = (doc.jobs ?? {}) as Record<string, { steps?: Step[] }>;
  for (const [name, job] of Object.entries(jobs)) {
    if (Array.isArray(job?.steps)) {
      out.push({ where: `${where} job ${name}`, steps: job.steps });
    }
  }
  const runs = doc.runs as { steps?: Step[] } | undefined;
  if (Array.isArray(runs?.steps)) out.push({ where, steps: runs.steps });
  return out;
}

function workflowAndActionFiles(): string[] {
  const files: string[] = [];
  const workflows = join(REPO_ROOT, ".github/workflows");
  for (const entry of Deno.readDirSync(workflows)) {
    if (entry.isFile && /\.ya?ml$/.test(entry.name)) {
      files.push(join(workflows, entry.name));
    }
  }
  const actions = join(REPO_ROOT, ".github/actions");
  for (const entry of Deno.readDirSync(actions)) {
    if (!entry.isDirectory) continue;
    for (const name of ["action.yml", "action.yaml"]) {
      try {
        Deno.statSync(join(actions, entry.name, name));
        files.push(join(actions, entry.name, name));
      } catch (error) {
        if (!(error instanceof Deno.errors.NotFound)) throw error;
      }
    }
  }
  return files.sort();
}

Deno.test("Issue #4364: every setup-node step pins a patched Node and asserts it", () => {
  const problems = workflowAndActionFiles().flatMap((file) =>
    stepsOf(file).flatMap(({ where, steps }) => nodePinProblems(steps, where))
  );
  assertEquals(problems, []);
});

Deno.test("Issue #4364: the Markdown lint job runs on core's pinned Node", () => {
  // The setup-node step and its runtime assert moved into NEAT-AI-core's
  // Markdown lint action (NEAT-AI-core#1079), which pins Node 26.15.1 and
  // asserts it. The job must call that action, pinned to a commit SHA.
  const calls = stepsOf(join(REPO_ROOT, ".github/workflows/markdown-lint.yml"))
    .flatMap(({ steps }) => coreMarkdownLintSteps(steps));
  assertEquals(
    calls.length,
    1,
    "markdown-lint.yml must call NEAT-AI-core's Markdown lint action once, " +
      "pinned to a 40-character commit SHA",
  );
});

const SETUP = "actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e";

Deno.test("Issue #4364: the pin check accepts an exact patched pin with its assert", () => {
  assertEquals(
    nodePinProblems([
      { uses: SETUP, with: { "node-version": "26.15.1" } },
      { run: 'test "$(node --version)" = "v26.15.1"' },
    ], "fixture"),
    [],
  );
  assertEquals(
    nodePinProblems([
      { uses: SETUP, with: { "node-version": "24.25.0" } },
      { run: 'test "$(node --version)" = "v24.25.0"\n' },
    ], "fixture"),
    [],
  );
});

Deno.test("Issue #4364: the pin check refuses floating, old, unsupported and unchecked pins", () => {
  const cases: [Step[], string][] = [
    [
      [{ uses: SETUP, with: { "node-version": "lts/*" } }],
      "not one exact release",
    ],
    [[{ uses: SETUP }], "not one exact release"],
    [
      [{ uses: SETUP, with: { "node-version": "26.15.0" } }],
      "below the patched floor",
    ],
    [
      [{ uses: SETUP, with: { "node-version": "20.19.0" } }],
      "not on a supported line",
    ],
    [
      [{ uses: SETUP, with: { "node-version": "26.15.1" } }],
      "next step must run",
    ],
    [[
      { uses: SETUP, with: { "node-version": "26.15.1" } },
      { run: 'test "$(node --version)" = "v26.15.0"' },
    ], "next step must run"],
  ];
  for (const [steps, expected] of cases) {
    const problems = nodePinProblems(steps, "fixture");
    assertEquals(problems.length, 1, JSON.stringify(steps));
    assert(problems[0].includes(expected), problems[0]);
  }
});

Deno.test("Issue #4364: the runtime assert fails the step when another Node runs", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const node = join(dir, "node");
    await Deno.writeTextFile(node, "#!/bin/sh\necho v26.15.0\n");
    await Deno.chmod(node, 0o755);
    const result = await new Deno.Command("bash", {
      args: ["-e", "-c", 'test "$(node --version)" = "v26.15.1"'],
      env: { PATH: `${dir}:${Deno.env.get("PATH") ?? ""}` },
    }).output();
    assertEquals(result.success, false);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
