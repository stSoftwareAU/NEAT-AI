import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";
import { NATIVE_ENGINE_USES, nativeEnginePrepareEnv } from "./_nativeEngine.ts";

/**
 * trainDir runs only on libneat_ai_backpropagation (Issue #4241). Coverage
 * shards therefore get the real library from the `backprop-lib` job, point
 * NEAT_AI_BACKPROP_LIB_PATH at it, and carry none of the switches that once
 * forced the retired TypeScript / WASM path (Issue #3765). The job restores or
 * builds that library through the native-engine action, which owns the pin and
 * the portable RUSTFLAGS (Issue #4407).
 */

interface Step {
  name?: string;
  uses?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
}

interface Job {
  needs?: string | string[];
  if?: string;
  env?: Record<string, string>;
  steps?: Step[];
}

interface Workflow {
  jobs?: Record<string, Job>;
}

const COVERAGE_WORKFLOW = ".github/workflows/coverage.yaml";

async function readWorkflow(): Promise<Workflow> {
  return parse(await Deno.readTextFile(COVERAGE_WORKFLOW)) as Workflow;
}

function needsOf(job: Job): string[] {
  if (job.needs === undefined) return [];
  return Array.isArray(job.needs) ? job.needs : [job.needs];
}

for (
  const { title, artifact, variable } of [
    {
      title: "Issue #4241: coverage shards run with the trainDir library",
      artifact: "backprop-lib",
      variable: "NEAT_AI_BACKPROP_LIB_PATH",
    },
    {
      title: "Issue #4467: coverage shards run with libneat_ai",
      artifact: "neat-ai-lib",
      variable: "NEAT_AI_LIB_PATH",
    },
  ]
) {
  Deno.test(title, async () => {
    const wf = await readWorkflow();
    const coverage = wf.jobs?.coverage;
    assert(coverage, "coverage.yaml must define a `coverage` job");
    assert(
      needsOf(coverage).includes(artifact),
      `coverage shards must wait for the \`${artifact}\` build`,
    );
    assert(
      (coverage.if ?? "").includes("!cancelled()"),
      "a failed library build must fail the required shards, not skip them",
    );

    const steps = coverage.steps ?? [];
    const download = steps.findIndex((s) =>
      (s.uses ?? "").startsWith("actions/download-artifact@") &&
      s.with?.name === artifact
    );
    const run = steps.findIndex((s) => s.name === "Run test shard");
    assert(download >= 0, `each shard must download the ${artifact} artifact`);
    assert(
      run > download,
      "the library must be downloaded before the tests run",
    );
    assertEquals(
      steps[run].env?.[variable],
      steps[download].with?.path,
      `${variable} must point at the downloaded library`,
    );
  });
}

Deno.test("Issue #4241: the backprop-lib job builds a pinned engine", async () => {
  const wf = await readWorkflow();
  const job = wf.jobs?.["backprop-lib"];
  assert(job, "coverage.yaml must define a `backprop-lib` job");
  const engine = (job.steps ?? []).find((s) => s.uses === NATIVE_ENGINE_USES);
  assert(engine, "backprop-lib must build through the native-engine action");
  assertEquals(
    engine.with?.engine,
    "backprop-new",
    "backprop-lib must build the NEW engine",
  );
  const pin = (await nativeEnginePrepareEnv()).BACKPROP_NEW_REV ?? "";
  assert(
    /^[0-9a-f]{40}$/.test(pin),
    `the native-engine action must pin BACKPROP_NEW_REV to a full commit SHA, got: ${pin}`,
  );
  const upload = (job.steps ?? []).find((s) =>
    (s.uses ?? "").startsWith("actions/upload-artifact@")
  );
  assertEquals(upload?.with?.name, "backprop-lib");
  assertEquals(upload?.with?.["if-no-files-found"], "error");
});

Deno.test("Issue #4241: coverage.yaml carries no retired trainDir switch", async () => {
  const source = await Deno.readTextFile(COVERAGE_WORKFLOW);
  for (
    const retired of [
      "NEAT_AI_BACKPROP_ENABLED",
      "NEAT_AI_BACKPROP_REQUIRE_FFI",
      "NEAT_AI_BACKPROP_BINARY_PATH",
    ]
  ) {
    assert(
      !source.includes(retired),
      `${COVERAGE_WORKFLOW} must not set ${retired}`,
    );
  }
});

Deno.test("Issue #4241: the shared library is built for any runner's CPU", async () => {
  // NEAT-AI-Backpropagation's .cargo/config.toml builds with
  // `target-cpu=native`. The library is built on one runner and loaded on
  // others, so a native build can die with SIGILL (exit 132) on a shard whose
  // CPU lacks the builder's instructions. An exported RUSTFLAGS replaces that
  // config list, so the native-engine action must set a portable baseline.
  const wf = await readWorkflow();
  const job = wf.jobs?.["backprop-lib"];
  assert(job, "coverage.yaml must define a `backprop-lib` job");
  assert(
    (job.steps ?? []).some((s) => s.uses === NATIVE_ENGINE_USES),
    "backprop-lib must build through the native-engine action",
  );
  const flags = (await nativeEnginePrepareEnv()).RUSTFLAGS ?? "";
  assert(
    /target-cpu=x86-64(-v2)?\b/.test(flags),
    `the native-engine action must set a portable target-cpu in RUSTFLAGS, got: ${flags}`,
  );
  assert(
    !flags.includes("native"),
    "the native-engine action must not build for native",
  );
});
