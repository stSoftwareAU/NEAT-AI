/**
 * Issues #4669, #4670 and #4671: the weekly workflows that keep an issue open
 * for each known advisory, and the one that updates the Cargo packages.
 *
 * These are "what" tests: they parse the committed workflow YAML.
 */

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const WORKFLOWS = fromFileUrl(
  new URL("../../.github/workflows/", import.meta.url),
);

interface Job {
  if?: string;
  permissions?: Record<string, string>;
  steps?: { run?: string; with?: Record<string, unknown> }[];
}

interface Workflow {
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
}

async function read(name: string): Promise<Workflow> {
  return parse(await Deno.readTextFile(join(WORKFLOWS, name))) as Workflow;
}

function script(job: Job): string {
  return (job.steps ?? []).map((step) => step.run ?? "").join("\n");
}

/** Every write grant in the workflow, as `<job>: <scope>`. */
function writes(workflow: Workflow): string[] {
  return Object.entries({ workflow, ...workflow.jobs }).flatMap((
    [name, { permissions }],
  ) =>
    Object.entries(permissions ?? {})
      .filter(([, level]) => level === "write")
      .map(([scope]) => `${name}: ${scope}`)
  );
}

for (
  const [name, command] of [
    ["osv-scan.yml", "--locks deno.lock"],
    ["cargo-advisory-tracking.yml", "cargo audit --json"],
  ]
) {
  Deno.test(`${name} tracks Develop's advisories and writes only issues`, async () => {
    const workflow = await read(name);
    const track = workflow.jobs.track;
    assert(script(track).includes(command), `track must run ${command}`);
    assertEquals(
      track.if,
      "github.ref_name == github.event.repository.default_branch",
    );
    assertEquals(writes(workflow), ["track: issues"]);
    assertEquals(Object.keys(workflow.on ?? {}).sort(), [
      "schedule",
      "workflow_dispatch",
    ]);
  });
}

Deno.test("cargo-upgrade.yml holds back crates.io versions under 24 hours old", async () => {
  const { upgrade } = (await read("cargo-upgrade.yml")).jobs;
  const run = script(upgrade);
  const moved = run.indexOf("\ncargo update");
  const held = run.indexOf("family-pins.sh --hold-fresh");
  assert(moved >= 0 && held > moved, "the hold must follow the update");
  const core = upgrade.steps?.find((step) =>
    step.with?.repository === "stSoftwareAU/NEAT-AI-core"
  );
  assert(
    /^[0-9a-f]{40}$/.test(String(core?.with?.ref)),
    "the script must come from one pinned NEAT-AI-core commit",
  );
});
