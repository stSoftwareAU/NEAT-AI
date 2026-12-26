import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";
import {
  checkDocsOnlySteps,
  docsOnlyBreakCases,
} from "./helpers/DocsOnlyWorkflow.ts";

/**
 * The native deadline job runs the real NEAT-AI-Backpropagation engines
 * (Issue #4119). These checks pin the workflow's shape so the gate cannot be
 * silently weakened: the test files must run, the engine pins must stay
 * distinct, the job must be bounded, and the build step must export the engine
 * paths the tests read (an engine whose path is set is required, so exporting
 * both makes a missing engine fail the job). The frozen-training test must run
 * too, and coverage.yaml must build the same NEW engine (Issue #4240).
 */

interface Step {
  if?: string;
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

interface Workflow {
  on?: Record<string, unknown>;
  jobs?: Record<string, Job>;
}

const WORKFLOW = ".github/workflows/native-backprop.yml";
const JOB = "native-deadline";
const TEST_STEP = "Run the native deadline tests against the real engines";
const BUILD_STEP = "Build the NEW and LEGACY engines";
const CHECKOUT_STEP = "Checkout Code";

Deno.test("native-backprop workflow covers all pull request paths and skips drafts", async () => {
  const wf = await loadWorkflow();
  const pr = wf.on?.pull_request as
    | { paths?: string[]; types?: string[] }
    | undefined;
  assert(pr, "workflow must trigger on pull requests");
  assertEquals(
    pr.paths,
    undefined,
    "all dependencies must trigger the workflow",
  );
  assert(pr.types?.includes("ready_for_review"));
  assertEquals(
    findJob(wf).if,
    "github.event_name != 'pull_request' || !github.event.pull_request.draft",
  );
});

async function loadWorkflow(): Promise<Workflow> {
  return parse(await Deno.readTextFile(WORKFLOW)) as Workflow;
}

function findJob(wf: Workflow): Job {
  const job = wf.jobs?.[JOB];
  assert(job, `workflow must define job ${JOB}`);
  return job;
}

function findStep(job: Job, name: string): Step {
  const step = job.steps?.find((s) => s.name === name);
  assert(step, `job ${JOB} must have step "${name}"`);
  return step;
}

Deno.test(
  "Issue #4241: native-backprop.yml uses no retired switch and builds no CLI binary",
  async () => {
    const text = await Deno.readTextFile(WORKFLOW);
    for (
      const retired of [
        "NEAT_AI_BACKPROP_ENABLED",
        "NEAT_AI_BACKPROP_REQUIRE_FFI",
        "NEAT_AI_BACKPROP_REQUIRE_LEGACY",
        "NEAT_AI_BACKPROP_BINARY_PATH",
        'release/neat_ai_backpropagation"',
      ]
    ) {
      assert(!text.includes(retired), `workflow must not mention ${retired}`);
    }
  },
);

Deno.test(
  "native-backprop.yml test step runs the native engine test files",
  async () => {
    const step = findStep(findJob(await loadWorkflow()), TEST_STEP);
    const run = step.run ?? "";
    for (
      const file of [
        "test/architecture/training/NativeDeadlineIntegration.ts",
        "test/architecture/training/NativeBackpropCapabilities.ts",
        "test/architecture/training/RustTrainDirDeadline.ts",
        "test/architecture/training/RustTrainDirFrozen.ts",
      ]
    ) {
      assert(run.includes(file), `test step must run ${file}`);
    }
  },
);

Deno.test(
  "native-backprop.yml pins NEW and LEGACY engines to distinct 40-hex commits",
  async () => {
    const env = findJob(await loadWorkflow()).env ?? {};
    const newRev = env.NEW_ENGINE_REV ?? "";
    const legacyRev = env.LEGACY_ENGINE_REV ?? "";
    const sha = /^[0-9a-f]{40}$/;
    assert(
      sha.test(newRev),
      `NEW_ENGINE_REV must be a 40-hex commit: ${newRev}`,
    );
    assert(
      sha.test(legacyRev),
      `LEGACY_ENGINE_REV must be a 40-hex commit: ${legacyRev}`,
    );
    assert(
      newRev !== legacyRev,
      "NEW and LEGACY engines must be distinct commits so the legacy path is really exercised",
    );
  },
);

const COVERAGE_WORKFLOW = ".github/workflows/coverage.yaml";
const COVERAGE_LIB_JOB = "backprop-lib";

function coverageBuildsNewEngine(
  nativeYaml: string,
  coverageYaml: string,
): boolean {
  const native = parse(nativeYaml) as Workflow | null;
  const coverage = parse(coverageYaml) as Workflow | null;
  const newRev = native?.jobs?.[JOB]?.env?.NEW_ENGINE_REV;
  const coverageRev = coverage?.jobs?.[COVERAGE_LIB_JOB]?.env?.ENGINE_REV;
  if (typeof newRev !== "string" || typeof coverageRev !== "string") {
    return false;
  }
  return /^[0-9a-f]{40}$/.test(coverageRev) && coverageRev === newRev;
}

// The native job runs RustTrainDirFrozen.ts against its NEW engine, so the
// coverage shards must build that same engine, which keeps frozen values
// (FROZEN_MIN_VERSION, Issue #4240).
Deno.test(
  "Issue #4240: coverage.yaml builds the native workflow's NEW engine",
  async () => {
    const nativeYaml = await Deno.readTextFile(WORKFLOW);
    const coverageYaml = await Deno.readTextFile(COVERAGE_WORKFLOW);
    assert(
      coverageBuildsNewEngine(nativeYaml, coverageYaml),
      "coverage.yaml backprop-lib ENGINE_REV must equal NEW_ENGINE_REV",
    );
  },
);

Deno.test(
  "Issue #4240: a coverage.yaml pinned to the LEGACY engine is rejected",
  async () => {
    const nativeYaml = await Deno.readTextFile(WORKFLOW);
    const coverageYaml = await Deno.readTextFile(COVERAGE_WORKFLOW);
    const env = findJob(parse(nativeYaml) as Workflow).env ?? {};
    const newRev = env.NEW_ENGINE_REV ?? "";
    const legacyRev = env.LEGACY_ENGINE_REV ?? "";
    const legacyCoverage = coverageYaml.replace(
      `ENGINE_REV: ${newRev}`,
      `ENGINE_REV: ${legacyRev}`,
    );
    assert(
      legacyCoverage !== coverageYaml,
      "the replacement must change coverage.yaml's ENGINE_REV",
    );
    assertEquals(coverageBuildsNewEngine(nativeYaml, legacyCoverage), false);
  },
);

Deno.test(
  "native-backprop.yml has no push trigger and gates milestone/* branches",
  async () => {
    const wf = await loadWorkflow();
    const on = wf.on ?? {};
    assert(!("push" in on), "workflow must not trigger on push");
    const pr = on.pull_request as { branches?: string[] } | undefined;
    assert(pr, "workflow must trigger on pull_request");
    assert(
      pr.branches?.includes("milestone/*"),
      `pull_request.branches must include "milestone/*"; got ${
        JSON.stringify(pr.branches)
      }`,
    );
  },
);

Deno.test(
  "native-backprop.yml job is time-bounded and checkout does not persist credentials",
  async () => {
    const job = findJob(await loadWorkflow());
    assert(
      typeof job["timeout-minutes"] === "number" && job["timeout-minutes"] > 0,
      "job must declare a positive timeout-minutes",
    );
    const checkout = findStep(job, CHECKOUT_STEP);
    assertEquals(
      checkout.with?.["persist-credentials"],
      false,
      "checkout must set persist-credentials: false",
    );
  },
);

Deno.test(
  "native-backprop.yml build step exports the engine paths to GITHUB_ENV",
  async () => {
    const step = findStep(findJob(await loadWorkflow()), BUILD_STEP);
    const run = step.run ?? "";
    assert(
      run.includes("GITHUB_ENV"),
      "build step must write to GITHUB_ENV",
    );
    for (
      const name of [
        "NEAT_AI_BACKPROP_DEADLINE_NEW",
        "NEAT_AI_BACKPROP_DEADLINE_LEGACY",
        "NEAT_AI_BACKPROP_LIB_PATH",
      ]
    ) {
      assert(run.includes(`${name}=`), `build step must export ${name}`);
    }
  },
);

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
