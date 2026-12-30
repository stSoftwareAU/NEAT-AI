/** Process integration: bound hangs without asserting elapsed-time measurements. */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";

const DRIVER = new URL(
  "fixtures/EvolveDirNativeQuarantine.ts",
  import.meta.url,
);

/** The driver reads the names of the process's threads from `/proc`. */
const ON_LINUX = { ignore: Deno.build.os !== "linux" };

/** Runs the driver, and checks which of its marks came, in order. */
async function runQuarantine(args: string[], marks: string[]): Promise<void> {
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--no-lock",
      "--config",
      fromFileUrl(new URL("../../deno.json", import.meta.url)),
      fromFileUrl(DRIVER),
      ...args,
    ],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  // SIGTERM would only ask evolveDir to save its progress.
  const watchdog = setTimeout(() => child.kill("SIGKILL"), 30_000);
  const output = await child.output().finally(() => clearTimeout(watchdog));

  const [stdout, stderr] = [output.stdout, output.stderr].map((bytes) =>
    new TextDecoder().decode(bytes)
  );
  const text = `${stdout}\n${stderr}`;
  // The code that the caller set.
  assertEquals(output.code, 7, text);
  assertEquals(
    stdout.split("\n").filter((line) => /^[A-Z_]+$/.test(line)),
    marks,
    text,
  );
  assert(text.includes("quarantined — training task"), text);
}

Deno.test(
  "evolveDir's process exits while a quarantined training run goes on",
  ON_LINUX,
  () =>
    runQuarantine([], [
      "TRAINING_QUARANTINED",
      "LEFT_RUNNING",
      "EVOLVE_RETURNED",
      "CALLER_LAST_STATEMENT",
    ]),
);

Deno.test(
  "a training run can finish after evolveDir gave it up",
  ON_LINUX,
  () =>
    runQuarantine(["--late-return"], [
      "TRAINING_QUARANTINED",
      "LEFT_RUNNING",
      "EVOLVE_RETURNED",
      "NATIVE_TRAIN_FINISHED",
      "CALLER_LAST_STATEMENT",
    ]),
);

Deno.test(
  "evolveDir's process with threads=1 exits while a quarantined training run goes on",
  ON_LINUX,
  () =>
    runQuarantine(["--single-thread"], [
      "TRAINING_QUARANTINED",
      "LEFT_RUNNING",
      "EVOLVE_RETURNED",
      "CALLER_LAST_STATEMENT",
    ]),
);
