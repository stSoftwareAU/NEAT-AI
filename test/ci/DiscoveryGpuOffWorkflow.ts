/**
 * The GPU-off lane pins the shape of `.github/workflows/discovery-gpu-off.yml`
 * (Issue #4200), so the lane cannot silently fall back to passing against no
 * Discovery library. The lane must build a pinned NEAT-AI-Discovery cdylib,
 * require it with `NEAT_AI_DISCOVERY_REQUIRE_LIB=1`, run the GPU-off and
 * teardown test files against it, and run on every pull request that is not a
 * draft.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { parse } from "@std/yaml";

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}

interface Job {
  if?: string;
  "timeout-minutes"?: number;
  env?: Record<string, string>;
  steps?: Step[];
}

interface PullRequestTrigger {
  paths?: string[];
  types?: string[];
  branches?: string[];
}

interface Workflow {
  on?: Record<string, unknown>;
  jobs?: Record<string, Job>;
}

/** One deliberate breakage of a fixture and the word its single problem must name. */
interface BreakCase {
  label: string;
  breakIt: (wf: Workflow) => void;
  mention: string;
}

const WORKFLOW = ".github/workflows/discovery-gpu-off.yml";
const JOB = "gpu-off";
const BUILD_STEP = "Build the Discovery library";
const TEST_STEP = "Run the GPU-off and teardown tests against the real library";
const DRAFT_IF =
  "github.event_name != 'pull_request' || !github.event.pull_request.draft";
const SHA = /^[0-9a-f]{40}$/;
const TEST_FILES = [
  "test/architecture/DiscoveryGpuOffProcess.ts",
  "test/architecture/DiscoveryTeardownLatch.ts",
  "test/architecture/DiscoveryTeardownWorkerInit.ts",
  "test/architecture/DiscoveryGpuPolicy.ts",
];

/**
 * Returns one problem string per broken invariant; an empty array means the
 * workflow is valid. A missing job or step is reported as a problem, never
 * thrown and never passed.
 */
function checkDiscoveryGpuOffWorkflow(wf: Workflow): string[] {
  const problems: string[] = [];

  // Invariant 1: pull_request runs on ready_for_review and milestone/* with no
  // paths filter, and the workflow has no push trigger.
  const on = wf.on ?? {};
  const pr = on.pull_request as PullRequestTrigger | null | undefined;
  if (typeof pr !== "object" || pr === null) {
    problems.push(
      "on.pull_request is missing, so the lane would never run on pull requests",
    );
  } else {
    if ("paths" in pr) {
      problems.push(
        "on.pull_request.paths must not filter the lane; every change must trigger it",
      );
    }
    if (!Array.isArray(pr.types) || !pr.types.includes("ready_for_review")) {
      problems.push(
        "on.pull_request.types must include ready_for_review so a draft that becomes ready is tested",
      );
    }
    if (!Array.isArray(pr.branches) || !pr.branches.includes("milestone/*")) {
      problems.push(
        'on.pull_request.branches must include "milestone/*" (Issue #3359)',
      );
    }
  }
  if ("push" in on) {
    problems.push(
      "on must not have a push trigger; the lane runs on pull requests only",
    );
  }

  // Invariant 2: the job skips draft pull requests and is time-bounded.
  const job = wf.jobs?.[JOB];
  if (job === undefined) {
    problems.push(`job ${JOB} is missing, so the GPU-off lane does not run`);
    return problems;
  }
  if (job.if !== DRAFT_IF) {
    problems.push(
      `job ${JOB} if must be exactly "${DRAFT_IF}" so draft pull requests are skipped`,
    );
  }
  const timeout = job["timeout-minutes"];
  if (typeof timeout !== "number" || !(timeout > 0)) {
    problems.push(
      `job ${JOB} must declare a numeric timeout-minutes greater than zero`,
    );
  }

  // Invariant 3: the job pins NEAT-AI-Discovery to a full 40-hex commit.
  const rev = job.env?.DISCOVERY_REV;
  if (typeof rev !== "string" || !SHA.test(rev)) {
    problems.push(
      `job env DISCOVERY_REV must be a 40-hex NEAT-AI-Discovery commit; got ${
        String(rev)
      }`,
    );
  }

  // Invariant 4: the build step checks out the pin, verifies the built library
  // and exports its path to the test step through GITHUB_ENV.
  const build = findStep(job, BUILD_STEP);
  if (build === undefined) {
    problems.push(`job ${JOB} must have step "${BUILD_STEP}"`);
  } else {
    const run = build.run ?? "";
    if (!run.includes('checkout --quiet "${DISCOVERY_REV}"')) {
      problems.push(
        "build step must check out the pinned DISCOVERY_REV before building (checkout --quiet)",
      );
    }
    if (!run.includes('test -f "${lib}"')) {
      problems.push(
        'build step must assert the built library exists (test -f "${lib}")',
      );
    }
    if (!run.includes("NEAT_AI_DISCOVERY_LIB_PATH=")) {
      problems.push(
        "build step must export NEAT_AI_DISCOVERY_LIB_PATH to the test step",
      );
    }
    if (!run.includes('>> "${GITHUB_ENV}"')) {
      problems.push(
        'build step must write the library path to GITHUB_ENV (>> "${GITHUB_ENV}")',
      );
    }
  }

  // Invariants 5 and 6: the test step requires the library and runs every
  // GPU-off and teardown test file.
  const test = findStep(job, TEST_STEP);
  if (test === undefined) {
    problems.push(`job ${JOB} must have step "${TEST_STEP}"`);
  } else {
    if (test.env?.NEAT_AI_DISCOVERY_REQUIRE_LIB !== "1") {
      problems.push(
        'test step must set NEAT_AI_DISCOVERY_REQUIRE_LIB: "1" so a missing library fails the job',
      );
    }
    const run = test.run ?? "";
    for (const file of TEST_FILES) {
      if (!run.includes(file)) {
        problems.push(`test step must run ${file}`);
      }
    }
  }

  return problems;
}

async function loadWorkflow(): Promise<Workflow> {
  const parsed = parse(await Deno.readTextFile(WORKFLOW));
  assert(
    parsed && typeof parsed === "object",
    `${WORKFLOW} must parse to a mapping`,
  );
  return parsed as Workflow;
}

function findStep(job: Job, name: string): Step | undefined {
  return job.steps?.find((s) => s.name === name);
}

function onOf(wf: Workflow): Record<string, unknown> {
  assert(wf.on, "fixture must define on");
  return wf.on;
}

function pullRequestOf(wf: Workflow): PullRequestTrigger {
  const pr = onOf(wf).pull_request as PullRequestTrigger | undefined;
  assert(pr, "fixture must define on.pull_request");
  return pr;
}

function jobOf(wf: Workflow): Job {
  const job = wf.jobs?.[JOB];
  assert(job, `fixture must define job ${JOB}`);
  return job;
}

function jobEnvOf(wf: Workflow): Record<string, string> {
  const env = jobOf(wf).env;
  assert(env, "fixture job must define env");
  return env;
}

function stepOf(wf: Workflow, name: string): Step {
  const step = findStep(jobOf(wf), name);
  assert(step, `fixture must define step "${name}"`);
  return step;
}

function runOf(wf: Workflow, name: string): string {
  return stepOf(wf, name).run ?? "";
}

function testEnvOf(wf: Workflow): Record<string, string> {
  const env = stepOf(wf, TEST_STEP).env;
  assert(env, "fixture test step must define env");
  return env;
}

/** Drops every line containing `needle`, so one command is removed and nothing else. */
function withoutLines(run: string, needle: string): string {
  return run.split("\n").filter((line) => !line.includes(needle)).join("\n");
}

async function expectOneProblemEach(cases: BreakCase[]): Promise<void> {
  const real = await loadWorkflow();
  for (const { label, breakIt, mention } of cases) {
    const broken = structuredClone(real);
    breakIt(broken);
    const problems = checkDiscoveryGpuOffWorkflow(broken);
    assertEquals(
      problems.length,
      1,
      `${label}: expected exactly one problem, got ${JSON.stringify(problems)}`,
    );
    assertStringIncludes(problems[0], mention, label);
  }
}

Deno.test("discovery-gpu-off workflow: the real file satisfies every invariant", async () => {
  assertEquals(checkDiscoveryGpuOffWorkflow(await loadWorkflow()), []);
});

Deno.test("discovery-gpu-off workflow: each trigger invariant fails on its own", async () => {
  await expectOneProblemEach([
    {
      label: "no pull_request trigger",
      breakIt: (wf) => {
        delete wf.on?.pull_request;
      },
      mention: "pull_request",
    },
    {
      label: "push trigger added",
      breakIt: (wf) => {
        onOf(wf).push = { branches: ["main"] };
      },
      mention: "push",
    },
    {
      label: "paths filter added",
      breakIt: (wf) => {
        pullRequestOf(wf).paths = ["src/**"];
      },
      mention: "paths",
    },
    {
      label: "ready_for_review removed",
      breakIt: (wf) => {
        pullRequestOf(wf).types = ["opened", "synchronize", "reopened"];
      },
      mention: "ready_for_review",
    },
    {
      label: "milestone/* dropped",
      breakIt: (wf) => {
        pullRequestOf(wf).branches = ["*"];
      },
      mention: "milestone/*",
    },
  ]);
});

Deno.test("discovery-gpu-off workflow: the job keeps its draft guard and time bound", async () => {
  await expectOneProblemEach([
    {
      label: "draft if removed",
      breakIt: (wf) => {
        delete jobOf(wf).if;
      },
      mention: "draft",
    },
    {
      label: "draft if weakened",
      breakIt: (wf) => {
        jobOf(wf).if = "github.event_name != 'pull_request'";
      },
      mention: "draft",
    },
    {
      label: "timeout-minutes removed",
      breakIt: (wf) => {
        delete jobOf(wf)["timeout-minutes"];
      },
      mention: "timeout-minutes",
    },
    {
      label: "timeout-minutes zero",
      breakIt: (wf) => {
        jobOf(wf)["timeout-minutes"] = 0;
      },
      mention: "timeout-minutes",
    },
    {
      label: "job removed",
      breakIt: (wf) => {
        delete wf.jobs?.[JOB];
      },
      mention: JOB,
    },
  ]);
});

Deno.test("discovery-gpu-off workflow: DISCOVERY_REV is a full 40-hex commit", async () => {
  await expectOneProblemEach([
    {
      label: "DISCOVERY_REV set to a branch name",
      breakIt: (wf) => {
        jobEnvOf(wf).DISCOVERY_REV = "main";
      },
      mention: "DISCOVERY_REV",
    },
    {
      label: "DISCOVERY_REV shortened to 39 hex digits",
      breakIt: (wf) => {
        jobEnvOf(wf).DISCOVERY_REV = "0123456789abcdef0123456789abcdef0123456";
      },
      mention: "DISCOVERY_REV",
    },
    {
      label: "DISCOVERY_REV removed",
      breakIt: (wf) => {
        delete jobEnvOf(wf).DISCOVERY_REV;
      },
      mention: "DISCOVERY_REV",
    },
  ]);
});

Deno.test("discovery-gpu-off workflow: the build step checks out, verifies and exports the library", async () => {
  await expectOneProblemEach([
    {
      label: "checkout of the pin dropped",
      breakIt: (wf) => {
        stepOf(wf, BUILD_STEP).run = withoutLines(
          runOf(wf, BUILD_STEP),
          'checkout --quiet "${DISCOVERY_REV}"',
        );
      },
      mention: "checkout",
    },
    {
      label: "test -f dropped",
      breakIt: (wf) => {
        stepOf(wf, BUILD_STEP).run = withoutLines(
          runOf(wf, BUILD_STEP),
          'test -f "${lib}"',
        );
      },
      mention: "test -f",
    },
    {
      label: "library path no longer exported",
      breakIt: (wf) => {
        stepOf(wf, BUILD_STEP).run = runOf(wf, BUILD_STEP).replace(
          "NEAT_AI_DISCOVERY_LIB_PATH=",
          "NEAT_AI_LIB=",
        );
      },
      mention: "NEAT_AI_DISCOVERY_LIB_PATH",
    },
    {
      label: "library path not written to GITHUB_ENV",
      breakIt: (wf) => {
        stepOf(wf, BUILD_STEP).run = runOf(wf, BUILD_STEP).replace(
          '>> "${GITHUB_ENV}"',
          "> /dev/null",
        );
      },
      mention: "GITHUB_ENV",
    },
    {
      label: "build step removed",
      breakIt: (wf) => {
        jobOf(wf).steps = (jobOf(wf).steps ?? []).filter((s) =>
          s.name !== BUILD_STEP
        );
      },
      mention: BUILD_STEP,
    },
  ]);
});

Deno.test("discovery-gpu-off workflow: the test step requires the library", async () => {
  await expectOneProblemEach([
    {
      label: "NEAT_AI_DISCOVERY_REQUIRE_LIB removed",
      breakIt: (wf) => {
        delete testEnvOf(wf).NEAT_AI_DISCOVERY_REQUIRE_LIB;
      },
      mention: "NEAT_AI_DISCOVERY_REQUIRE_LIB",
    },
    {
      label: "NEAT_AI_DISCOVERY_REQUIRE_LIB set to 0",
      breakIt: (wf) => {
        testEnvOf(wf).NEAT_AI_DISCOVERY_REQUIRE_LIB = "0";
      },
      mention: "NEAT_AI_DISCOVERY_REQUIRE_LIB",
    },
    {
      label: "test step removed",
      breakIt: (wf) => {
        jobOf(wf).steps = (jobOf(wf).steps ?? []).filter((s) =>
          s.name !== TEST_STEP
        );
      },
      mention: TEST_STEP,
    },
  ]);
});

Deno.test("discovery-gpu-off workflow: the test step runs every GPU-off and teardown file", async () => {
  await expectOneProblemEach(
    TEST_FILES.map((file) => ({
      label: `${file} dropped from the test step`,
      breakIt: (wf: Workflow) => {
        stepOf(wf, TEST_STEP).run = withoutLines(runOf(wf, TEST_STEP), file);
      },
      mention: file,
    })),
  );
});
