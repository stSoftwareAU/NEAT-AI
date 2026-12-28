/**
 * NEAT-AI-core#1106 — `.github/workflows/semgrep.yml` runs NEAT-AI-core's shared
 * Semgrep action. Core holds and tests the Semgrep version, the checkout without
 * credentials (Issue #3356) and failing when the scanner fails; these tests hold
 * what this repository still chooses.
 */

import { assert, assertEquals, assertMatch } from "@std/assert";
import { parse } from "@std/yaml";

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
}
interface Workflow {
  jobs: Record<string, { container?: unknown; steps: Step[] }>;
}

const WORKFLOW = new URL(
  "../../.github/workflows/semgrep.yml",
  import.meta.url,
);
const workflow = parse(await Deno.readTextFile(WORKFLOW)) as Workflow;

Deno.test("semgrep.yml runs core's shared scan at a commit SHA", () => {
  const { container, steps } = workflow.jobs.semgrep;
  assertEquals(steps.length, 1, "the shared action is the whole job");
  // Any SHA passes: Dependabot moves the pin.
  assertMatch(
    steps[0].uses ?? "",
    /^stSoftwareAU\/NEAT-AI-core\/\.github\/actions\/semgrep@[0-9a-f]{40}$/,
  );
  assertEquals(
    container,
    undefined,
    "the runner pulls a job container before any step, so a Docker Hub outage would fail the scan",
  );
});

Deno.test("semgrep.yml keeps the security rule packs beside p/default (Issue #2698)", () => {
  const configs = String(workflow.jobs.semgrep.steps[0].with?.configs);
  assertEquals(configs.split(/\s+/), [
    "p/default",
    "p/security-audit",
    "p/owasp-top-ten",
  ]);
});

Deno.test("semgrep.yml keeps SEMGREP_APP_TOKEN out of scope (Issue #4403)", () => {
  assert(
    !JSON.stringify(workflow).includes("SEMGREP_APP_TOKEN"),
    "`semgrep ci` refuses `--config` when the token is set, so the scan would stop",
  );
});
