/** Issue #4502: what a run does when the system refuses it threads (GRQ #5815). */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { EvolutionThreads } from "@multithreading/EvolutionThreads.ts";
import { lanesOn } from "@multithreading/EvolveLanes.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { distantCreature, distantData } from "../_endlessTraining.ts";

Deno.test("evolveDir fails when none of its threads start", async () => {
  const dir = await Deno.makeTempDir({ prefix: "thread-start-" });
  try {
    const output = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--no-lock",
        "--config",
        fromFileUrl(new URL("../../deno.json", import.meta.url)),
        fromFileUrl(
          new URL("fixtures/EvolveDirThreadStart.ts", import.meta.url),
        ),
      ],
      env: { TMPDIR: dir },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(60_000),
    }).output();
    const text = new TextDecoder().decode(output.stdout) +
      new TextDecoder().decode(output.stderr);
    assertEquals(output.code, 0, text);
    assertStringIncludes(text, "NONE_STARTED");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a run goes on with the threads that started", async () => {
  const dir = distantData();
  const threads = Object.assign(
    new EvolutionThreads({ threads: 2, long: 1 }),
    { refused: ["no memory for thread 3", "no memory for thread 4"] },
  );
  const config = createNeatConfig({ threads: 3, costName: "MSE" });
  const logger = getLogger();
  const warnings: string[] = [];
  setLogger({
    ...logger,
    warn: (...args: unknown[]) => warnings.push(args.join(" ")),
  });
  try {
    const lanes = lanesOn(threads, dir, config);
    const answers = await Promise.all(
      lanes.map((lane) => lane.train(distantCreature(), { iterations: 1 })),
    );

    assertEquals(warnings, [
      "[Creature.evolveDir] 2 of 4 threads did not start, and the run goes on " +
      "with the others: no memory for thread 3",
    ]);
    assertEquals(
      answers.map(({ train, error }) => [train !== undefined, error]),
      [[true, undefined], [true, undefined]],
    );
  } finally {
    setLogger(logger);
    threads.stop();
    await Deno.remove(dir, { recursive: true });
  }
});
