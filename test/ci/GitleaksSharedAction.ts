/**
 * NEAT-AI-core#1116 — the quality job of `.github/workflows/quality.yml` runs
 * NEAT-AI-core's shared secret scan. Core holds and tests the gitleaks version,
 * its verified download, scanning merges (Issue #4402), and failing when there
 * is nothing it can scan; these tests hold what this repository still chooses.
 */

import { assert, assertEquals, assertMatch } from "@std/assert";
import { parse } from "@std/yaml";

interface Step {
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  "continue-on-error"?: unknown;
}
interface Workflow {
  jobs: Record<string, { env?: Record<string, unknown>; steps: Step[] }>;
}

const WORKFLOW = new URL(
  "../../.github/workflows/quality.yml",
  import.meta.url,
);
const workflow = parse(await Deno.readTextFile(WORKFLOW)) as Workflow;

Deno.test("quality.yml runs core's shared secret scan at a commit SHA", () => {
  const scans = workflow.jobs.quality.steps.filter((s) =>
    s.uses?.includes("/actions/gitleaks@")
  );
  assertEquals(scans.length, 1, "the quality job must run the scan once");
  const [scan] = scans;
  // Any SHA passes: Dependabot moves the pin.
  assertMatch(
    scan.uses ?? "",
    /^stSoftwareAU\/NEAT-AI-core\/\.github\/actions\/gitleaks@[0-9a-f]{40}$/,
  );
  assertEquals(scan.if, undefined, "the scan must run every time");
  assertEquals(
    scan["continue-on-error"],
    undefined,
    "a secret must fail the job",
  );
});

Deno.test("quality.yml scans the commits a pull request adds", () => {
  const { steps } = workflow.jobs.quality;
  const at = steps.findIndex((s) => s.uses?.includes("/actions/gitleaks@"));
  assertEquals(steps[at].with, {
    // The job checks out the pull request's own head, which the scan reads.
    checkout: "false",
    base: "${{ github.event.pull_request.base.sha || 'origin/Develop' }}",
  });
  for (const step of steps.slice(0, at)) {
    if (step.uses?.startsWith("actions/checkout@")) {
      assertEquals(step.with?.["fetch-depth"], 0, "the scan needs history");
    }
  }
});

Deno.test("quality.yml keeps secrets out of job-level env", () => {
  for (const [id, { env }] of Object.entries(workflow.jobs)) {
    assert(
      !JSON.stringify(env ?? {}).includes("secrets."),
      `quality.yml job ${id} exposes a secret at job level`,
    );
  }
});
