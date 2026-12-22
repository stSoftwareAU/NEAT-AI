import {
  assert,
  assertEquals,
  AssertionError,
  assertThrows,
} from "@std/assert";
import { parse } from "@std/yaml";

interface Job {
  environment?: string | { name?: string; url?: string };
  if?: string;
  permissions?: Record<string, string>;
  needs?: string | string[];
}

interface Workflow {
  on?: unknown;
  jobs?: Record<string, Job>;
}

const TARGETS = [
  { file: "publish.yml", job: "release" },
  { file: "publish.yml", job: "publish" },
];

// Validate the configuration GitHub consumes, including either Environment form.
function assertProductionDeployment(workflow: Workflow, jobId: string): Job {
  assert(
    workflow && typeof workflow === "object" && !Array.isArray(workflow),
    "workflow must be a YAML mapping",
  );
  assertEquals(
    workflow.on,
    { push: { branches: ["Develop"] } },
    "deployment trigger must remain push to Develop only",
  );
  const job = workflow.jobs?.[jobId];
  assert(
    job && typeof job === "object" && !Array.isArray(job),
    `deployment job ${jobId} is missing or invalid`,
  );
  const environment = job.environment;
  assertEquals(
    typeof environment === "string" ? environment : environment?.name,
    "production",
    `${jobId} must use the production Environment`,
  );
  return job;
}

async function readWorkflow(file: string): Promise<Workflow> {
  return parse(
    await Deno.readTextFile(
      new URL(`../../.github/workflows/${file}`, import.meta.url),
    ),
  ) as Workflow;
}

function fixture(jobId: string, environment: string): Workflow {
  return parse(`
on:
  push:
    branches: [Develop]
jobs:
  ${jobId}:
${environment}
    runs-on: ubuntu-latest
    steps:
      # A wrapped command and multi-line comments must not affect job binding.
      # environment: production here would only be a comment.
      - name: Example
        run: |
          echo 'environment: production'
`) as Workflow;
}

for (const { file, job } of TARGETS) {
  Deno.test(`${file} binds ${job} on Develop to production (Issue #4349)`, async () => {
    assertProductionDeployment(await readWorkflow(file), job);
  });

  Deno.test(`${job} accepts scalar, mapping and wrapped Environment YAML`, () => {
    for (
      const environment of [
        "    environment: production",
        "    environment: {name: production}",
        "    environment:\n      name: production\n      url: https://example.com",
        "    environment:\n      name:\n        production",
      ]
    ) {
      const workflow = fixture(job, environment);
      assertEquals(
        assertProductionDeployment(workflow, job),
        workflow.jobs![job],
      );
    }
  });

  Deno.test(`${job} rejects missing or incorrect Environment bindings`, () => {
    for (
      const environment of [
        "    # environment: production",
        "    environment: staging",
        "    environment: {name: github-pages}",
        "    environment:\n      name:\n        staging",
        "    environment: {}",
        "    environment: null",
        "    environment: ${{ github.ref_name }}",
      ]
    ) {
      assertThrows(
        () => assertProductionDeployment(fixture(job, environment), job),
        AssertionError,
        `${job} must use the production Environment`,
      );
    }
    assertProductionDeployment(
      fixture(job, "    environment: production"),
      job,
    );
  });

  Deno.test(`${job} rejects branch, tag and event trigger widening`, () => {
    for (
      const trigger of [
        { push: null },
        { push: { branches: ["Develop", "feature/*"] } },
        { push: { branches: ["*"] } },
        { push: { branches: ["Develop*", "!feature/*"] } },
        { push: { "branches-ignore": ["feature/*"] } },
        { push: { tags: ["v*"] } },
        { push: { branches: ["Develop"], tags: ["v*"] } },
        { push: { branches: ["Develop"], "tags-ignore": ["private-*"] } },
        { push: { branches: ["Develop"] }, workflow_dispatch: null },
        "push",
        ["push"],
        undefined,
      ]
    ) {
      const workflow = fixture(job, "    environment: production");
      workflow.on = trigger;
      assertThrows(
        () => assertProductionDeployment(workflow, job),
        AssertionError,
        "deployment trigger must remain push to Develop only",
      );
    }
    assertProductionDeployment(
      fixture(job, "    environment: production"),
      job,
    );
  });

  Deno.test(`${job} requires its own binding, not a sibling job's`, () => {
    const workflow = fixture("unrelated", "    environment: production");
    assertThrows(
      () => assertProductionDeployment(workflow, job),
      AssertionError,
      `deployment job ${job} is missing or invalid`,
    );
    workflow.jobs![job] = {};
    assertThrows(
      () => assertProductionDeployment(workflow, job),
      AssertionError,
      `${job} must use the production Environment`,
    );
    workflow.jobs![job] = { environment: "production" };
    assertProductionDeployment(workflow, job);
  });
}

Deno.test("deployment validation fails closed on empty or malformed YAML", () => {
  for (const yaml of ["", "null", "[]", "unreadable"]) {
    assertThrows(
      () => assertProductionDeployment(parse(yaml) as Workflow, "release"),
      AssertionError,
      "workflow must be a YAML mapping",
    );
  }
  assertThrows(() => parse("jobs: ["), SyntaxError);
});

Deno.test("production jobs retain authentication and the publish branch guard", async () => {
  const publish = await readWorkflow("publish.yml");
  const release = publish.jobs!.release;
  assertEquals(release.permissions, { contents: "write" });
  assertEquals(release.needs, "publish");
  assertEquals(release.if, "needs.publish.outputs.publish == 'true'");
  assertEquals(publish.jobs!.publish.permissions, {
    contents: "read",
    "id-token": "write",
  });
  assertEquals(publish.jobs!.publish.if, "github.ref == 'refs/heads/Develop'");
  assertEquals(publish.jobs!.sbom.needs, "publish");
  assertEquals(publish.jobs!.sbom.permissions, { contents: "read" });
});

Deno.test("Pages retains its separate github-pages Environment and build dependency", async () => {
  const deploy = (await readWorkflow("pages.yml")).jobs!.deploy;
  assertEquals(deploy.environment, {
    name: "github-pages",
    url: "${{ steps.deployment.outputs.page_url }}",
  });
  assertEquals(deploy.needs, "build");
});
