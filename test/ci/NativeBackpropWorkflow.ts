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
 * engine (Issue #4240). Training also calls libneat_ai, so the job must build
 * it and export its path before the tests (Issue #4489).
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
const LIB_STEP = "Build libneat_ai";
const CHECK_STEP = "Check the NEW library loads and advertises the deadline";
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

const ORDINARY_REGRESSIONS = [
  "test/architecture/training/RustTrainDirOrdinary.ts",
  "test/propagate/NormaliseGradients.ts",
];

/** Execute the shell step and capture argv at the external test-runner boundary. */
async function testRunnerInvocations(run: string): Promise<string[][]> {
  const dir = await Deno.makeTempDir({ prefix: "native-workflow-" });
  const log = `${dir}/argv`;
  try {
    await Deno.writeTextFile(log, "");
    await Deno.writeTextFile(
      `${dir}/deno`,
      `#!/bin/bash
printf '%s\\0' "$@" >> "$RUNNER_ARGV"
printf '\\0' >> "$RUNNER_ARGV"
`,
      { mode: 0o755 },
    );
    await Deno.writeTextFile(
      `${dir}/timeout`,
      `#!/bin/bash
shift
exec "$@"
`,
      { mode: 0o755 },
    );
    const result = await new Deno.Command("/bin/bash", {
      // cspell:ignore noprofile norc
      args: ["--noprofile", "--norc", "-c", run],
      clearEnv: true,
      env: { PATH: `${dir}:/usr/bin:/bin`, RUNNER_ARGV: log },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(result.code, 0, new TextDecoder().decode(result.stderr));
    const recorded = await Deno.readTextFile(log);
    return recorded.split("\0\0").filter(Boolean).map((args) =>
      args.split("\0")
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

async function runsOrdinaryRegressions(run: string): Promise<boolean> {
  const invocations = await testRunnerInvocations(run);
  return invocations.some((args) =>
    args[0] === "test" &&
    ORDINARY_REGRESSIONS.every((file) => args.includes(file))
  );
}

Deno.test("native workflow passes ordinary trainer regressions to the test runner", async () => {
  const step = findStep(findJob(await loadWorkflow()), TEST_STEP);
  assertEquals(await runsOrdinaryRegressions(step.run ?? ""), true);
});

Deno.test("ordinary regression coverage rejects echo-only commands", async () => {
  assertEquals(
    await runsOrdinaryRegressions(`echo ${ORDINARY_REGRESSIONS.join(" ")}`),
    false,
  );
});

for (const omitted of ORDINARY_REGRESSIONS) {
  Deno.test(`ordinary regression coverage rejects omission of ${omitted}`, async () => {
    const step = findStep(findJob(await loadWorkflow()), TEST_STEP);
    assertEquals(
      await runsOrdinaryRegressions((step.run ?? "").replace(omitted, "")),
      false,
    );
  });
}

const LIB_PATH_EXPORT =
  'echo "NEAT_AI_LIB_PATH=${GITHUB_WORKSPACE}/target/release" >> "${GITHUB_ENV}"';

/** Why the job's libneat_ai build would leave training without the library. */
function neatAiLibProblems(job: Job): string[] {
  const steps = job.steps ?? [];
  const index = (name: string) => steps.findIndex((s) => s.name === name);
  const build = index(LIB_STEP);
  if (build < 0) return ["no libneat_ai build step"];
  const lines = (steps[build].run ?? "").split("\n").map((l) => l.trim());
  const problems: string[] = [];
  for (
    const line of [
      "set -euo pipefail",
      "rustup toolchain install",
      "cargo build --release --locked",
    ]
  ) {
    if (!lines.includes(line)) problems.push(`build step must run ${line}`);
  }
  if (!lines.includes(LIB_PATH_EXPORT)) {
    problems.push("build step must export NEAT_AI_LIB_PATH");
  }
  for (const later of [CHECK_STEP, TEST_STEP]) {
    if (build >= index(later)) {
      problems.push(`libneat_ai must be built before "${later}"`);
    }
  }
  return problems;
}

Deno.test("Issue #4489: native-backprop.yml builds libneat_ai before the tests", async () => {
  assertEquals(neatAiLibProblems(findJob(await loadWorkflow())), []);
});

Deno.test("Issue #4489: a libneat_ai build after the tests is rejected", async () => {
  const job = structuredClone(findJob(await loadWorkflow()));
  assert(job.steps);
  const at = job.steps.findIndex((s) => s.name === LIB_STEP);
  job.steps.push(...job.steps.splice(at, 1));
  assert(
    neatAiLibProblems(job).some((p) => p.includes("must be built before")),
  );
});

Deno.test("Issue #4489: a libneat_ai build that exports no path is rejected", async () => {
  const job = structuredClone(findJob(await loadWorkflow()));
  const step = findStep(job, LIB_STEP);
  step.run = (step.run ?? "").replace(LIB_PATH_EXPORT, "");
  assertEquals(neatAiLibProblems(job), [
    "build step must export NEAT_AI_LIB_PATH",
  ]);
});

Deno.test("Issue #4489: a libneat_ai build that misses a command is rejected", async () => {
  const job = findJob(await loadWorkflow());
  for (
    const line of [
      "set -euo pipefail",
      "rustup toolchain install",
      "cargo build --release --locked",
    ]
  ) {
    const broken = structuredClone(job);
    const step = findStep(broken, LIB_STEP);
    step.run = (step.run ?? "").replace(line, "");
    assertEquals(neatAiLibProblems(broken), [`build step must run ${line}`]);
  }
});

const LIFECYCLE_TESTS = [
  "test/architecture/training/TrainingLifecycleParity.ts",
  "test/architecture/training/DeadlineFinalisationStages.ts",
];

async function runsLifecycleTests(run: string): Promise<boolean> {
  const invocations = await testRunnerInvocations(run);
  return invocations.some((args) =>
    args[0] === "test" && LIFECYCLE_TESTS.every((file) => args.includes(file))
  );
}

Deno.test("Issue #4489: native workflow passes the training lifecycle tests to the test runner", async () => {
  const step = findStep(findJob(await loadWorkflow()), TEST_STEP);
  assertEquals(await runsLifecycleTests(step.run ?? ""), true);
});

for (const omitted of LIFECYCLE_TESTS) {
  Deno.test(`Issue #4489: lifecycle coverage rejects omission of ${omitted}`, async () => {
    const step = findStep(findJob(await loadWorkflow()), TEST_STEP);
    assertEquals(
      await runsLifecycleTests((step.run ?? "").replace(omitted, "")),
      false,
    );
  });
}
