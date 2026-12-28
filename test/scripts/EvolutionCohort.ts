/**
 * The frozen evolution comparison, `bench/evolution/cohort.py` (Issue #4493):
 * a run that fails is recorded and fails the cohort, and a candidate passes
 * only when its median is no worse. The program that is measured here is a
 * Python one, so none of this needs a JavaScript engine for it.
 */
import { assert, assertEquals, assertMatch } from "@std/assert";

const COHORT = new URL("../../bench/evolution/", import.meta.url).pathname;
const SEEDS = [11, 12, 13];

/** Takes the harness's flags and writes a run that `BEHAVIOUR` describes. */
const PROGRAM = `
import json, os, sys
flags = dict(a[2:].split("=", 1) for a in sys.argv[1:])
seed = int(flags["seed"])
behaviour = json.loads(os.environ["BEHAVIOUR"]).get(str(seed), {})
print("about to run seed", seed)
if "exit" in behaviour:
    sys.exit(behaviour["exit"])
gain = behaviour.get("gain", 1.0)
generations = behaviour.get("generations", int(flags["max-generations"]) or 5)
elapsed = behaviour.get("elapsed", int(flags["time-budget-ms"]) or 1000)
curve = [
    {"generation": g + 1, "elapsedMs": elapsed * (g + 1) / generations,
     "bestFitness": -2 + gain * g / max(generations - 1, 1)}
    for g in range(generations)
]
with open(flags["out"], "w") as out:
    json.dump({
        "scoreTrajectory": curve,
        "initialBestFitness": -2,
        "finalBestFitness": -2 + gain,
        "totalElapsedMs": elapsed,
        "scorePerHour": gain * 3600000 / elapsed,
        "flags": flags,
    }, out)
`;

type Behaviour = Record<
  number,
  { exit?: number; gain?: number; generations?: number; elapsed?: number }
>;

interface Bench {
  /** Runs a cohort and answers with its exit code and what it recorded. */
  run(cohort: string, behaviour?: Behaviour): Promise<{
    code: number;
    // deno-lint-ignore no-explicit-any
    record: any;
    file: string;
  }>;
  compare(baseline: string, candidate: string): Promise<Outcome>;
}

interface Outcome {
  code: number;
  output: string;
}

/** A copy of the tool with a small protocol, so that a test takes no time. */
async function withBench(use: (bench: Bench) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "evolution-cohort-" });
  try {
    await Deno.copyFile(`${COHORT}cohort.py`, `${dir}/cohort.py`);
    await Deno.writeTextFile(`${dir}/program.py`, PROGRAM);
    await Deno.writeTextFile(`${dir}/start.json`, "{}");
    await Deno.writeTextFile(`${dir}/records.json`, "[]");
    const protocol = JSON.parse(
      await Deno.readTextFile(`${COHORT}protocol.json`),
    );
    protocol.seeds = SEEDS;
    protocol.dataset.preparedSha256 = await sha256("[]");
    protocol.startingCreature.sha256 = await sha256("{}");
    protocol.cohorts.fixedGenerations.flags["max-generations"] = 4;
    await Deno.writeTextFile(`${dir}/protocol.json`, JSON.stringify(protocol));

    let runs = 0;
    const cohort = (args: string[], behaviour: Behaviour = {}) =>
      python([`${dir}/cohort.py`, ...args], {
        BEHAVIOUR: JSON.stringify(behaviour),
      });
    await use({
      async run(name, behaviour) {
        const file = `${dir}/run-${++runs}.json`;
        const { code } = await cohort([
          "run",
          name,
          `--data=${dir}`,
          `--out=${file}`,
          "--revision=test",
          "--",
          "python3",
          `${dir}/program.py`,
        ], behaviour);
        const record = JSON.parse(await Deno.readTextFile(file));
        return { code, record, file };
      },
      compare: (baseline, candidate) =>
        cohort(["compare", baseline, candidate]),
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

async function python(
  args: string[],
  env: Record<string, string>,
): Promise<Outcome> {
  const { code, stdout, stderr } = await new Deno.Command("python3", {
    args,
    env,
  }).output();
  const text = new TextDecoder();
  return { code, output: text.decode(stdout) + text.decode(stderr) };
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

Deno.test("evolution cohort: records every seed and passes against itself", async () => {
  await withBench(async ({ run, compare }) => {
    const { code, record, file } = await run("fixedGenerations", {
      12: { gain: 0.5 },
    });
    assertEquals(code, 0);
    // deno-lint-ignore no-explicit-any
    assertEquals(record.runs.map((r: any) => r.seed), SEEDS);
    assertEquals(record.runs[1].finalScore, -1.5);
    assertEquals(record.runs[0].generations, 4);
    assertEquals(record.summary.finalScore.median, -1);
    assertEquals(record.summary.finalScore.min, -1.5);
    assert(record.runs[0].peakMemoryMiB > 0);
    assert(record.runs[0].wallMs > 0);
    assertEquals((await compare(file, file)).code, 0);
  });
});

Deno.test("evolution cohort: a failed run is kept, shown and fails the comparison", async () => {
  await withBench(async ({ run, compare }) => {
    const good = await run("fixedGenerations");
    const bad = await run("fixedGenerations", { 12: { exit: 3 } });
    assertEquals(bad.code, 1);
    assertEquals(bad.record.runs.length, SEEDS.length);
    assertEquals(bad.record.runs[1].status, "failed");
    assertMatch(bad.record.runs[1].problem, /exit code 3/);
    assertMatch(bad.record.runs[1].log, /about to run seed 12/);
    assertEquals(bad.record.summary.failed, 1);
    assertEquals(bad.record.summary.finalScore, undefined);

    const outcome = await compare(good.file, bad.file);
    assertEquals(outcome.code, 1);
    assertMatch(outcome.output, /candidate failed on seed 12/);
  });
});

Deno.test("evolution cohort: a run that stops early has failed", async () => {
  await withBench(async ({ run }) => {
    const generations = await run("fixedGenerations", {
      11: { generations: 3 },
    });
    assertEquals(generations.code, 1);
    assertMatch(generations.record.runs[0].problem, /stopped after 3 gen/);

    const time = await run("equalTime", { 13: { elapsed: 60_000 } });
    assertEquals(time.code, 1);
    assertMatch(time.record.runs[2].problem, /stopped after 60000 ms/);
  });
});

Deno.test("evolution cohort: small rises are left out, and never the last", async () => {
  await withBench(async (bench) => {
    // Three rises of 0.0006 each: only the second is 0.001 above the start.
    const { record } = await bench.run("fixedGenerations", {
      [SEEDS[0]]: { gain: 0.0018 },
    });
    const { improvements } = record.runs[0];
    assertEquals(
      improvements.map(([generation]: number[]) => generation),
      [1, 3, 4],
    );
  });
});

Deno.test("evolution cohort: the median decides, with no tolerance", async () => {
  await withBench(async ({ run, compare }) => {
    const base = await run("fixedGenerations");
    const oneWorse = await run("fixedGenerations", { 11: { gain: 0.1 } });
    const passed = await compare(base.file, oneWorse.file);
    assertEquals(passed.code, 0);
    assertMatch(passed.output, /seed 11: -1.0 -> -1.9 \(worse\)/);

    const slightly = { gain: 1 - 1e-9 };
    const twoWorse = await run("fixedGenerations", {
      11: slightly,
      12: slightly,
    });
    const failed = await compare(base.file, twoWorse.file);
    assertEquals(failed.code, 1);
    assertMatch(failed.output, /FAIL: median finalScore fell/);
  });
});

Deno.test("evolution cohort: refuses results that are not comparable", async () => {
  await withBench(async ({ run, compare }) => {
    const { record, file } = await run("equalTime");
    const altered: Record<string, [RegExp, (r: typeof record) => void]> = {
      protocol: [/not run under this protocol/, (r) => r.protocolSha256 = "0"],
      seed: [/does not hold every seed/, (r) => r.runs.pop()],
      cohort: [/different cohorts/, (r) => r.cohort = "fixedGenerations"],
      host: [/measure the baseline again/, (r) => r.host.cores += 1],
      jobs: [/measure the baseline again/, (r) => r.jobs += 1],
    };
    for (const [name, [reason, alter]] of Object.entries(altered)) {
      const other = structuredClone(record);
      alter(other);
      const candidate = `${file}.${name}`;
      // deno-lint-ignore no-await-in-loop
      await Deno.writeTextFile(candidate, JSON.stringify(other));
      // deno-lint-ignore no-await-in-loop
      const { code, output } = await compare(file, candidate);
      assertEquals(code, 1, name);
      assertMatch(output, reason, name);
    }
  });
});

Deno.test("evolution cohort: the protocol names the creature that is checked in", async () => {
  const read = (file: string) => Deno.readTextFile(`${COHORT}${file}`);
  const { startingCreature } = JSON.parse(await read("protocol.json"));
  assertEquals(
    await sha256(await read(startingCreature.file)),
    startingCreature.sha256,
  );
});
