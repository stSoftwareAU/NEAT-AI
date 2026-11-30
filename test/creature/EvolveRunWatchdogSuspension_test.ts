/**
 * Which stall leaves the Issue #4096 generation-11 signature — Issue #4096.
 *
 * The 7.0.62 log in Issue #4096 printed the watchdog breach line, then the
 * in-process hard-deadline lines (`… exceeded during generation 11 …` and
 * `… exceeded — stalled in fitness; interrupting …`), then exited 137. Those
 * lines come from `awaitWithinHardDeadline`'s 1 s main-thread poll
 * (`src/NEAT/HardDeadlineRace.ts`), which checks the same hard cap the
 * watchdog uses. A main thread free to run timers prints them when that cap
 * passes, a margin before the kill. Here they came after the breach line, so
 * the main thread ran a timer callback only once the watchdog thread had
 * already decided to kill.
 *
 * These cases run a child `deno run` that arms the real run watchdog past
 * generation 2 and runs a poll like that one (the real `shouldAbandonInFlight`
 * predicate on the real interval, against the watchdog's hard cap), then stalls
 * in one of two ways:
 *
 * - **Main-thread work.** A synchronous loop on the main thread. The watchdog
 *   thread kills the process while the main thread is still busy, so the poll
 *   never prints. Main-thread work inside fitness cannot leave the 7.0.62
 *   signature.
 * - **Whole-process suspension.** The child is stopped with `SIGSTOP` past both
 *   deadlines and resumed with `SIGCONT`, standing in for a host sleep or a
 *   host-wide stall. On resume both threads find their deadline passed at
 *   the same moment, and the main thread's poll prints alongside the breach
 *   line. The poll line reports how late it first saw the hard cap; a free
 *   main thread is at most about one poll interval late, so a lateness past
 *   the watchdog margin plus the interval can only come from the suspension.
 *   The test does not assert the order of the two lines: it is a race on
 *   resume.
 *
 * The fixtures read the clock and wait inside their own source text. This file
 * never reads the clock and never waits on a timer for an assertion. The 60 s
 * SIGKILL hang-guard timer in `runFixture` fires only when a regression would
 * otherwise hang the suite.
 */

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

const WATCHDOG_MODULE_URL = new URL(
  "../../src/creature/EvolveRunWatchdog.ts",
  import.meta.url,
).href;

const HARD_DEADLINE_MODULE_URL = new URL(
  "../../src/NEAT/HardDeadline.ts",
  import.meta.url,
).href;

/** The repo's deno.json, so the child resolves the `@neat/` import map. */
const DENO_JSON_PATH = fromFileUrl(
  new URL("../../deno.json", import.meta.url),
);

/** The line the fixture's in-process poll prints once the hard cap has passed. */
const POLL_LINE = "[fixture] in-process hard deadline exceeded";

const BREACH_LINE = "[Neat] Run wedged after";

/**
 * How late the poll must first see the hard cap for the stall to count as a
 * suspension. A free main thread sees the cap within one poll interval (1 s),
 * and the watchdog kills at the cap plus its 1 s margin, so a poll that runs
 * at all without a suspension is at most about 1 s late. 2 s is above both.
 */
const SUSPENDED_LATENESS_MS = 2_000;

/** Read the `late=<n>ms` figure off the first poll line, or null if absent. */
function pollLateness(stderr: string): number | null {
  const line = stderr.split("\n").find((l) => l.includes(POLL_LINE));
  const match = line === undefined ? null : /late=(\d+)ms/.exec(line);
  return match ? Number(match[1]) : null;
}

interface FixtureResult {
  code: number;
  signal: Deno.Signal | null;
  /** True when the hang-guard timer, not the fixture, ended the child. */
  guardFired: boolean;
  stderr: string;
}

/**
 * Build the fixture. It arms the run watchdog with the hard cap 2.5 s out and
 * a 1 s margin, completes generations 1 and 2 (re-arming to the hard cap),
 * enters `fitness`, starts the in-process poll `evolve()` runs during fitness,
 * and then runs `stall`.
 */
function fixture(stall: string): string {
  return `
import { armRunWatchdog } from "${WATCHDOG_MODULE_URL}";
import {
  HARD_DEADLINE_WATCHDOG_INTERVAL_MS,
  shouldAbandonInFlight,
} from "${HARD_DEADLINE_MODULE_URL}";
Deno.addSignalListener("SIGTERM", () => {});
const hard = Date.now() + 2_500;
const w = armRunWatchdog({
  timeoutMinutes: 1,
  startMS: Date.now(),
  firstGenerationDeadlineMS: Date.now() + 3_600_000,
  hardDeadlineMS: hard,
  now: Date.now,
  marginMS: 1_000,
});
await new Promise((resolve) => setTimeout(resolve, 1_100));
w.generationCompleted(1);
w.generationCompleted(2);
w.setPhase("fitness");
let polled = false;
setInterval(() => {
  const now = Date.now();
  if (!polled && shouldAbandonInFlight(2, hard, now)) {
    polled = true;
    console.warn("${POLL_LINE} — stalled in fitness; late=" + (now - hard) + "ms");
  }
}, HARD_DEADLINE_WATCHDOG_INTERVAL_MS);
${stall}
await new Promise((resolve) => setTimeout(resolve, 30_000));
`;
}

/** A synchronous main-thread loop that never yields. */
const MAIN_THREAD_WORK = "for (;;) {}";

/**
 * Suspend the whole process from before the hard cap until well past the
 * watchdog deadline (hard cap + margin), then resume it. A helper shell sends
 * the signals, because a stopped process cannot resume itself.
 */
const WHOLE_PROCESS_SUSPENSION = `
new Deno.Command("sh", {
  args: ["-c", "kill -STOP " + Deno.pid + "; sleep 5; kill -CONT " + Deno.pid],
  stdin: "null",
  stdout: "null",
  stderr: "null",
}).spawn();
`;

async function runFixture(body: string): Promise<FixtureResult> {
  const dir = await Deno.makeTempDir({
    prefix: "evolve-run-watchdog-suspension-",
  });
  try {
    const fixturePath = join(dir, "fixture.ts");
    await Deno.writeTextFile(fixturePath, body);
    const command = new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "--no-lock", "-c", DENO_JSON_PATH, fixturePath],
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    });
    const child = command.spawn();
    // Hang guard only. SIGTERM cannot end a fixture that swallows it.
    let guardFired = false;
    const guard = setTimeout(() => {
      guardFired = true;
      child.kill("SIGKILL");
    }, 60_000);
    try {
      const { code, signal, stderr } = await child.output();
      return {
        code,
        signal,
        guardFired,
        stderr: new TextDecoder().decode(stderr),
      };
    } finally {
      clearTimeout(guard);
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** The watchdog, not the hang guard, ended the child with a breach line. */
function assertKilledByWatchdog(result: FixtureResult): void {
  assert(
    !result.guardFired,
    "the hang guard ended the process, not the watchdog",
  );
  assertEquals(result.code, 137, `stderr: ${result.stderr}`);
  assertEquals(result.signal, "SIGKILL");
  assert(
    result.stderr.includes(BREACH_LINE),
    `breach line missing from stderr: ${result.stderr}`,
  );
  assert(
    result.stderr.includes("inFlightPhase=fitness"),
    `stderr: ${result.stderr}`,
  );
}

Deno.test("EvolveRunWatchdogSuspension: main-thread work in fitness past the hard cap is killed before the in-process poll can print (Issue #4096)", async () => {
  const result = await runFixture(fixture(MAIN_THREAD_WORK));
  assertKilledByWatchdog(result);
  assert(
    !result.stderr.includes(POLL_LINE),
    `a busy main thread must not print the in-process line: ${result.stderr}`,
  );
});

Deno.test("EvolveRunWatchdogSuspension: a whole-process suspension past both deadlines first sees the hard cap later than a free main thread could (Issue #4096)", async () => {
  // On resume, the watchdog thread and the main thread race, and the kill
  // sometimes lands before the poll prints. Each attempt must still be a
  // watchdog kill, and one of up to five attempts must print the poll line
  // late enough that only the suspension explains it.
  const attempts: string[] = [];
  let lateness: number | null = null;
  for (let attempt = 0; attempt < 5 && lateness === null; attempt++) {
    // deno-lint-ignore no-await-in-loop
    const result = await runFixture(fixture(WHOLE_PROCESS_SUSPENSION));
    assertKilledByWatchdog(result);
    attempts.push(result.stderr);
    lateness = pollLateness(result.stderr);
  }
  assert(
    lateness !== null,
    `no attempt printed the in-process line: ${attempts.join("\n---\n")}`,
  );
  assert(
    lateness >= SUSPENDED_LATENESS_MS,
    `the poll saw the cap only ${lateness} ms late, within what a free main thread gives: ${
      attempts.join("\n---\n")
    }`,
  );
});
