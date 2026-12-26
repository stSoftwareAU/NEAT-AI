import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";

/**
 * Verifies PR quality gates, including CodeQL, cover milestone feature-branch
 * PRs as well as PRs into `Develop`.
 *
 * Milestone sub-issue PRs target a shared `milestone/<slug>` branch (planning
 * delivery workflow). The single-level `milestone/*` glob covers milestone
 * names without nested slashes. CodeQL retains its PR event types and its
 * Develop-only push filter (Issue #4406).
 *
 * These are "what" tests: they parse the committed workflow YAML and assert on
 * the resulting `pull_request.branches` filter, not on how it is written.
 */

interface PullRequestTrigger {
  branches?: string[];
  types?: string[];
}

interface Workflow {
  on?: {
    "pull_request"?: PullRequestTrigger;
    push?: { branches?: string[] };
  };
}

const CODEQL_WORKFLOW = ".github/workflows/codeql.yml";

const WORKFLOWS = [
  ".github/workflows/shellcheck.yml",
  ".github/workflows/spellcheck.yaml",
  ".github/workflows/dependency-review.yml",
  ".github/workflows/bench.yaml",
  CODEQL_WORKFLOW,
];

async function readWorkflow(path: string): Promise<Workflow> {
  const text = await Deno.readTextFile(path);
  // `@std/yaml` keeps `on` as the string key "on" (it is not coerced to the
  // YAML 1.1 boolean `true`), so `wf.on` is the trigger map.
  return parse(text) as Workflow;
}

for (const workflow of WORKFLOWS) {
  Deno.test(
    `${workflow} pull_request branch filter includes milestone/*`,
    async () => {
      const branches = (await readWorkflow(workflow)).on?.pull_request
        ?.branches;

      assert(
        Array.isArray(branches) && branches.length > 0,
        `${workflow} must declare a non-empty pull_request.branches filter`,
      );

      assert(
        branches.includes("milestone/*"),
        `${workflow} pull_request.branches must include 'milestone/*' so the ` +
          "gate runs on milestone sub-issue PRs; got: " +
          JSON.stringify(branches),
      );

      // The existing Develop gate must be preserved — the milestone glob is
      // additive, not a replacement.
      assert(
        branches.includes("Develop"),
        `${workflow} pull_request.branches must still include 'Develop'; got: ` +
          JSON.stringify(branches),
      );
    },
  );
}

Deno.test("CodeQL retains PR event types and Develop-only pushes", async () => {
  const workflow = await readWorkflow(CODEQL_WORKFLOW);
  assertEquals(workflow.on?.pull_request?.types, [
    "opened",
    "synchronize",
    "reopened",
    "ready_for_review",
  ]);
  assertEquals(workflow.on?.push?.branches, ["Develop"]);
});
