import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";
import {
  checkDocsOnlySteps,
  docsOnlyBreakCases,
} from "./helpers/DocsOnlyWorkflow.ts";
import { NATIVE_ENGINE_USES, nativeEnginePrepareEnv } from "./_nativeEngine.ts";

/**
 * The native deadline job runs the real NEAT-AI-Backpropagation engines
 * (Issue #4119). These checks pin the workflow's shape so the gate cannot be
 * silently weakened: the test files must run, the engine pins must stay
 * distinct, the job must be bounded, and the export step must write the engine
 * paths the tests read (an engine whose path is set is required, so exporting
 * both makes a missing engine fail the job). The engines are restored or built
 * by the native-engine action, which owns the pins (Issue #4407). The
 * frozen-training test must run too, and coverage.yaml must build the same NEW
 * engine (Issue #4240).
 */

interface Step {
  if?: string;
  id?: string;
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
const EXPORT_STEP = "Export the engine paths";
const CHECKOUT_STEP = "Checkout Code";
const NEW_STEP_ID = "new-engine";
const LEGACY_STEP_ID = "legacy-engine";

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

function findStepById(job: Job, id: string): Step {
  const step = job.steps?.find((s) => s.id === id);
  assert(step, `job ${JOB} must have a step with id "${id}"`);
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
    // The pins live in the native-engine action's prepare step (Issue #4407).
    const env = await nativeEnginePrepareEnv();
    const newRev = env.BACKPROP_NEW_REV ?? "";
    const legacyRev = env.BACKPROP_LEGACY_REV ?? "";
    const sha = /^[0-9a-f]{40}$/;
    assert(
      sha.test(newRev),
      `BACKPROP_NEW_REV must be a 40-hex commit: ${newRev}`,
    );
    assert(
      sha.test(legacyRev),
      `BACKPROP_LEGACY_REV must be a 40-hex commit: ${legacyRev}`,
    );
    assert(
      newRev !== legacyRev,
      "NEW and LEGACY engines must be distinct commits so the legacy path is really exercised",
    );
  },
);

Deno.test(
  "native-backprop.yml restores or builds both engines through the native-engine action",
  async () => {
    const job = findJob(await loadWorkflow());
    for (
      const [id, engine] of [
        [NEW_STEP_ID, "backprop-new"],
        [LEGACY_STEP_ID, "backprop-legacy"],
      ]
    ) {
      const step = findStepById(job, id);
      assertEquals(
        step.uses,
        NATIVE_ENGINE_USES,
        `step ${id} must use the action`,
      );
      assertEquals(
        step.with?.engine,
        engine,
        `step ${id} must build ${engine}`,
      );
    }
  },
);

const COVERAGE_WORKFLOW = ".github/workflows/coverage.yaml";
const COVERAGE_LIB_JOB = "backprop-lib";

function engineInput(steps: Step[] | undefined, id: string): unknown {
  return steps?.find((s) => s.id === id)?.with?.engine;
}

function firstNativeEngine(steps: Step[] | undefined): unknown {
  return steps?.find((s) => s.uses === NATIVE_ENGINE_USES)?.with?.engine;
}

function coverageBuildsNewEngine(
  nativeYaml: string,
  coverageYaml: string,
): boolean {
  const native = parse(nativeYaml) as Workflow | null;
  const coverage = parse(coverageYaml) as Workflow | null;
  const newEngine = engineInput(native?.jobs?.[JOB]?.steps, NEW_STEP_ID);
  const coverageEngine = firstNativeEngine(
    coverage?.jobs?.[COVERAGE_LIB_JOB]?.steps,
  );
  return newEngine === "backprop-new" && coverageEngine === newEngine;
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
      "coverage.yaml backprop-lib must restore the same backprop-new engine as native-backprop.yml's new-engine step",
    );
  },
);

Deno.test(
  "Issue #4240: a coverage.yaml pinned to the LEGACY engine is rejected",
  async () => {
    const nativeYaml = await Deno.readTextFile(WORKFLOW);
    const coverageYaml = await Deno.readTextFile(COVERAGE_WORKFLOW);
    const legacyCoverage = coverageYaml.replace(
      "engine: backprop-new",
      "engine: backprop-legacy",
    );
    assert(
      legacyCoverage !== coverageYaml,
      "the replacement must change coverage.yaml's engine input",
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
    const step = findStep(findJob(await loadWorkflow()), EXPORT_STEP);
    const run = step.run ?? "";
    assert(
      run.includes("GITHUB_ENV"),
      "export step must write to GITHUB_ENV",
    );
    for (
      const name of [
        "NEAT_AI_BACKPROP_DEADLINE_NEW",
        "NEAT_AI_BACKPROP_DEADLINE_LEGACY",
        "NEAT_AI_BACKPROP_LIB_PATH",
      ]
    ) {
      assert(run.includes(`${name}=`), `export step must export ${name}`);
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

/** The compatibility lane must exercise ordinary selection and normalisation. */
function runsOrdinaryRegressions(run: string): boolean {
  return [
    "test/architecture/training/RustTrainDirOrdinary.ts",
    "test/propagate/NormaliseGradients.ts",
  ].every((file) => run.includes(file));
}

Deno.test("native workflow runs ordinary trainer regressions and rejects either omission", async () => {
  const step = findStep(findJob(await loadWorkflow()), TEST_STEP);
  const run = step.run ?? "";
  assertEquals(runsOrdinaryRegressions(run), true);
  for (
    const file of [
      "test/architecture/training/RustTrainDirOrdinary.ts",
      "test/propagate/NormaliseGradients.ts",
    ]
  ) {
    assertEquals(runsOrdinaryRegressions(run.replace(file, "")), false, file);
  }
});
