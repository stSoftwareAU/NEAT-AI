/**
 * Evolution, scoring and discovery run on this repository's own Rust library
 * (Issue #4494). Every job that runs one of them outside the coverage shards
 * builds it first, through one shared action. `CoverageBackpropEnv.ts` checks
 * how the shards get it.
 */
import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";

interface Step {
  uses?: string;
  run?: string;
  env?: Record<string, string>;
}

interface Workflow {
  jobs: Record<string, { steps: Step[] }>;
}

const ACTION = "./.github/actions/neat-ai-library";

const JOBS = [
  ["bench.yaml", "score-per-hour-regression"],
  ["coverage.yaml", "neat-ai-lib"],
  ["native-backprop.yml", "native-deadline"],
];

for (const [file, name] of JOBS) {
  Deno.test(`Issue #4494: ${name} builds libneat_ai before it needs it`, async () => {
    const text = await Deno.readTextFile(`.github/workflows/${file}`);
    const { steps } = (parse(text) as Workflow).jobs[name];
    const build = steps.findIndex(({ uses }) => uses === ACTION);
    assert(build >= 0, `${name} must use ${ACTION}`);
    const early = steps.slice(0, build).map(({ run }) => run ?? "");
    assertEquals(early.filter((run) => /deno (run|test|task)/.test(run)), []);
  });
}

Deno.test("Issue #4472: libneat_ai is built for any runner's CPU", async () => {
  // `.cargo/config.toml` builds for the CPU at hand. One runner builds the
  // library for all coverage shards, and theirs can lack its instructions.
  const text = await Deno.readTextFile(`${ACTION}/action.yml`);
  const { runs } = parse(text) as { runs: { steps: Step[] } };
  const builds = runs.steps.filter(({ run }) => run?.includes("cargo build"));
  const flags = builds.map(({ env }) => env?.RUSTFLAGS);
  assertEquals(flags, ["-C target-cpu=x86-64-v2"]);
});
