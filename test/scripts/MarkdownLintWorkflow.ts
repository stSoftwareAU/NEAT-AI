import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";
import { coreMarkdownLintSteps } from "../ci/_coreMarkdownLint.ts";

/**
 * Validates the Markdown Lint workflow
 * (`.github/workflows/markdown-lint.yml`) added for Issue #2507.
 *
 * The workflow runs NEAT-AI-core's shared Markdown lint action
 * (NEAT-AI-core#1079), which installs markdownlint-cli2 on a pinned Node and
 * lints all Markdown files using this repo's `.markdownlint-cli2.jsonc`
 * configuration. These tests parse the workflow YAML and assert on its
 * structural shape so the quality gate cannot silently regress.
 */

const WORKFLOW_PATH = ".github/workflows/markdown-lint.yml";

interface WorkflowStep {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  id?: string;
  with?: Record<string, unknown>;
}

interface Workflow {
  name: string;
  // `on` is reserved in YAML 1.1 and parses to boolean true; the parsed key
  // stays the literal string "on".
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, { "runs-on": string; steps: WorkflowStep[] }>;
}

async function readWorkflow(): Promise<Workflow> {
  const text = await Deno.readTextFile(WORKFLOW_PATH);
  return parse(text) as Workflow;
}

Deno.test("markdown-lint workflow file exists", async () => {
  const stat = await Deno.stat(WORKFLOW_PATH).catch(() => null);
  assert(stat?.isFile, `${WORKFLOW_PATH} must exist`);
});

Deno.test("markdown-lint workflow triggers on pull_request and push", async () => {
  const wf = await readWorkflow();
  const triggers = wf.on as Record<string, unknown>;
  assert("pull_request" in triggers, "workflow must trigger on pull_request");
  assert("push" in triggers, "workflow must trigger on push");
});

Deno.test("markdown-lint workflow grants only contents: read", async () => {
  const wf = await readWorkflow();
  assert(wf.permissions, "workflow must declare permissions");
  assert(
    wf.permissions.contents === "read",
    "workflow must grant contents: read (least privilege)",
  );
});

Deno.test("markdown-lint workflow runs NEAT-AI-core's pinned Markdown lint action", async () => {
  // The checkout, the Node setup and the markdownlint-cli2 install and run all
  // live in NEAT-AI-core's composite action (NEAT-AI-core#1079), which the job
  // calls once, pinned to a commit SHA.
  const wf = await readWorkflow();
  assertEquals(
    coreMarkdownLintSteps(wf.jobs.markdownlint.steps).length,
    1,
    "workflow must call NEAT-AI-core's Markdown lint action once, pinned to a " +
      "40-character commit SHA",
  );
});

Deno.test("markdown-lint workflow pins third-party actions to commit SHAs", async () => {
  const wf = await readWorkflow();
  const steps = wf.jobs.markdownlint.steps;
  const sha40 = /@[0-9a-f]{40}$/;
  for (const step of steps) {
    if (step.uses) {
      assert(
        sha40.test(step.uses),
        `step using ${step.uses} must pin to a 40-char commit SHA`,
      );
    }
  }
});

Deno.test("markdown-lint workflow omits the dead cross-repo Mermaid block (Issue #3228)", async () => {
  // NEAT-AI has no worker/deno/mod.ts, so the detect-deno / setup-deno /
  // check-mermaid steps could never run. They were dead cross-repo template
  // scaffolding and have been removed; assert they stay gone.
  const wf = await readWorkflow();
  const steps = wf.jobs.markdownlint.steps;
  assert(
    !steps.some((s) => s.id === "detect-deno"),
    "workflow must not include the dead detect-deno step",
  );
  assert(
    !steps.some((s) => (s.run ?? "").includes("check-mermaid")),
    "workflow must not include the dead check-mermaid step",
  );
  assert(
    !steps.some((s) => (s.run ?? "").includes("worker/deno/mod.ts")),
    "workflow must not reference the absent worker/deno/mod.ts module",
  );
});

Deno.test(".markdownlint-cli2.jsonc config is present so the workflow has globs", async () => {
  const stat = await Deno.stat(".markdownlint-cli2.jsonc").catch(() => null);
  assert(
    stat?.isFile,
    ".markdownlint-cli2.jsonc must exist to drive markdownlint-cli2 file selection",
  );
});
