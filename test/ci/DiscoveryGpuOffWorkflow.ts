/**
 * Declarative configuration checks for the GPU-off lane (Issue #4200).
 * Actual build, library loading, missing-library failure and test execution
 * are exercised by the workflow itself, not inferred from shell source. The
 * Discovery pin lives in the native-engine action (Issue #4407), so the
 * validator reads both the workflow and that action.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { parse } from "@std/yaml";
import {
  checkDocsOnlySteps,
  docsOnlyBreakCases,
  type DocsOnlyStep,
} from "./helpers/DocsOnlyWorkflow.ts";
import {
  ACTION_PATH,
  type ActionFile,
  NATIVE_ENGINE_USES,
} from "./_nativeEngine.ts";

interface Job {
  "timeout-minutes"?: number;
  env?: Record<string, string>;
  steps?: DocsOnlyStep[];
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
  breakIt: (wf: Workflow, action: ActionFile) => void;
  mention: string;
}

const WORKFLOW = ".github/workflows/discovery-gpu-off.yml";
const JOB = "gpu-off";
const SHA = /^[0-9a-f]{40}$/;

/**
 * Returns one problem string per broken invariant; an empty array means the
 * workflow satisfies these configuration contracts. The executable lane
 * itself verifies the build, required library and integration outcomes.
 */
function checkDiscoveryGpuOffWorkflow(
  wf: Workflow,
  action: ActionFile,
): string[] {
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

  // Invariant 2: the job is time-bounded.
  const job = wf.jobs?.[JOB];
  if (job === undefined) {
    problems.push(`job ${JOB} is missing, so the GPU-off lane does not run`);
    return problems;
  }
  const timeout = job["timeout-minutes"];
  if (typeof timeout !== "number" || !(timeout > 0)) {
    problems.push(
      `job ${JOB} must declare a numeric timeout-minutes greater than zero`,
    );
  }

  // Invariant 3: the job builds Discovery through the native-engine action.
  const engineStep = job.steps?.find((s) => s.uses === NATIVE_ENGINE_USES);
  if (engineStep === undefined) {
    problems.push(
      `job ${JOB} must build Discovery through ${NATIVE_ENGINE_USES}`,
    );
  } else if (engineStep.with?.engine !== "discovery") {
    problems.push(
      `job ${JOB} native-engine step must set engine: discovery; got ${
        String(engineStep.with?.engine)
      }`,
    );
  }

  // Invariant 4: the native-engine action pins NEAT-AI-Discovery to a full
  // 40-hex commit.
  const prepare = action.runs?.steps?.find((s) => s.id === "prepare");
  const rev = prepare?.env?.DISCOVERY_REV;
  if (typeof rev !== "string" || !SHA.test(rev)) {
    problems.push(
      `${ACTION_PATH} prepare env DISCOVERY_REV must be a 40-hex NEAT-AI-Discovery commit; got ${
        String(rev)
      }`,
    );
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

async function loadAction(): Promise<ActionFile> {
  const parsed = parse(await Deno.readTextFile(ACTION_PATH));
  assert(
    parsed && typeof parsed === "object",
    `${ACTION_PATH} must parse to a mapping`,
  );
  return parsed as ActionFile;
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

function engineStepOf(wf: Workflow): DocsOnlyStep {
  const step = jobOf(wf).steps?.find((s) => s.uses === NATIVE_ENGINE_USES);
  assert(step, `fixture job ${JOB} must use ${NATIVE_ENGINE_USES}`);
  return step;
}

function actionEnvOf(action: ActionFile): Record<string, string> {
  const prepare = action.runs?.steps?.find((s) => s.id === "prepare");
  assert(prepare?.env, "fixture action must define the prepare step env");
  return prepare.env;
}

async function expectOneProblemEach(cases: BreakCase[]): Promise<void> {
  const realWf = await loadWorkflow();
  const realAction = await loadAction();
  for (const { label, breakIt, mention } of cases) {
    const broken = structuredClone(realWf);
    const brokenAction = structuredClone(realAction);
    breakIt(broken, brokenAction);
    const problems = checkDiscoveryGpuOffWorkflow(broken, brokenAction);
    assertEquals(
      problems.length,
      1,
      `${label}: expected exactly one problem, got ${JSON.stringify(problems)}`,
    );
    assertStringIncludes(problems[0], mention, label);
  }
}

Deno.test("discovery-gpu-off workflow: the real file satisfies every invariant", async () => {
  assertEquals(
    checkDiscoveryGpuOffWorkflow(await loadWorkflow(), await loadAction()),
    [],
  );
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

Deno.test("discovery-gpu-off workflow: the job is time bounded", async () => {
  await expectOneProblemEach([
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
      breakIt: (_wf, action) => {
        actionEnvOf(action).DISCOVERY_REV = "main";
      },
      mention: "DISCOVERY_REV",
    },
    {
      label: "DISCOVERY_REV shortened to 39 hex digits",
      breakIt: (_wf, action) => {
        actionEnvOf(action).DISCOVERY_REV =
          "0123456789abcdef0123456789abcdef0123456";
      },
      mention: "DISCOVERY_REV",
    },
    {
      label: "DISCOVERY_REV removed",
      breakIt: (_wf, action) => {
        delete actionEnvOf(action).DISCOVERY_REV;
      },
      mention: "DISCOVERY_REV",
    },
  ]);
});

Deno.test("real-engine lane skips heavy steps only after a verified docs-only comparison", async () => {
  const job = (await loadWorkflow()).jobs?.[JOB];
  assert(job);
  assertEquals(checkDocsOnlySteps(job), []);
  const wrapped = structuredClone(job);
  assert(wrapped.steps);
  wrapped.steps[1].run = "bash scripts/ci-docs-only.sh\n";
  assertEquals(checkDocsOnlySteps(wrapped), []);
  for (let index = 2; index < wrapped.steps.length; index++) {
    const broken = structuredClone(job);
    assert(broken.steps);
    delete broken.steps[index].if;
    assert(checkDocsOnlySteps(broken).some((p) => p.includes("heavy steps")));
  }
  for (const [label, breakIt, mention] of docsOnlyBreakCases) {
    const broken = structuredClone(job);
    breakIt(broken);
    const problems = checkDocsOnlySteps(broken);
    assert(
      problems.some((p) => p.includes(mention)),
      `${label}: ${JSON.stringify(problems)}`,
    );
  }
});

Deno.test("discovery-gpu-off workflow: the job builds Discovery through the native-engine action", async () => {
  await expectOneProblemEach([
    {
      label: "engine input changed to a backprop engine",
      breakIt: (wf) => {
        engineStepOf(wf).with = { engine: "backprop-new" };
      },
      mention: "engine: discovery",
    },
    {
      label: "native-engine step removed",
      breakIt: (wf) => {
        jobOf(wf).steps = jobOf(wf).steps?.filter((s) =>
          s.uses !== NATIVE_ENGINE_USES
        );
      },
      mention: NATIVE_ENGINE_USES,
    },
  ]);
});
