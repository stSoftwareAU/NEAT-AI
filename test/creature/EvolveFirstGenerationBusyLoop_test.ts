/**
 * Issue #4067, part of #4060: a run whose caller never comes back must still end the
 * process.
 *
 * `evolveRL` waits for this thread to score its creatures. A `while (true);` never
 * lets go of the thread, so no timer here can end the run. The run's watchdog, which
 * is in the library, ends the process with SIGKILL (exit 137) and says why.
 *
 * A run of `evolveDir` needs nothing from this thread, so it ends by itself. The
 * library's own tests have its watchdog (`neat-ai/src/evolve/watchdog.rs`).
 *
 * Each case is a process of its own, so that the signal and the exit code are real.
 * The 60 s limit only stops one that would hang.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path";

const FIXTURE = new URL(
  "./fixtures/BusyLoopFirstGenerationFixture.ts",
  import.meta.url,
);
const DENO_CONFIG = new URL("../../deno.json", import.meta.url);

interface FixtureResult {
  code: number;
  signal: Deno.Signal | null;
  /** True when the hang-guard timer, not the watchdog, ended the child. */
  guardFired: boolean;
  stdout: string;
  stderr: string;
}

async function runFixture(mode: string): Promise<FixtureResult> {
  const command = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--config",
      fromFileUrl(DENO_CONFIG),
      "--allow-read",
      "--allow-write",
      "--allow-net",
      "--allow-env",
      "--allow-run",
      "--allow-ffi",
      fromFileUrl(FIXTURE),
      mode,
    ],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  });
  const child = command.spawn();
  // Hang guard only. The fixture never yields, so the guard sends SIGKILL.
  let guardFired = false;
  const guard = setTimeout(() => {
    guardFired = true;
    child.kill("SIGKILL");
  }, 60_000);
  try {
    const { code, signal, stdout, stderr } = await child.output();
    return {
      code,
      signal,
      guardFired,
      stdout: new TextDecoder().decode(stdout),
      stderr: new TextDecoder().decode(stderr),
    };
  } finally {
    clearTimeout(guard);
  }
}

Deno.test("a caller that never comes back is SIGKILLed at the end of its first generation", async () => {
  const result = await runFixture("rl");
  assert(!result.guardFired, `not the watchdog: ${result.stderr}`);
  assertEquals(result.code, 137, result.stderr);
  assertEquals(result.signal, "SIGKILL");
  for (
    const words of ["First generation wedged after", "first-generation-wedged"]
  ) {
    assertStringIncludes(result.stderr, words);
  }
});

for (const entry of ["dir", "rl"] as const) {
  Deno.test(
    `EvolveFirstGenerationBusyLoop (${entry}-return): a normal run returns and its watchdog does not keep the process alive`,
    async () => {
      const result = await runFixture(`${entry}-return`);
      assert(
        !result.guardFired,
        "the process did not exit after the run returned",
      );
      assertEquals(result.code, 0, `stderr: ${result.stderr}`);
      assert(
        result.stdout.includes("fixture-returned"),
        `stdout: ${result.stdout}`,
      );
    },
  );
}
