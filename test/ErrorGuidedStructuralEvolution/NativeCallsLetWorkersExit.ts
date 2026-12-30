/**
 * Native calls let workers terminate while native work is parked (Issues #4126,
 * #4216).
 *
 * A synchronous FFI call parks a worker thread inside native code. When the
 * analysis is abandoned at its deadline, `Worker.terminate()` cannot stop that
 * thread, so the process stays alive after `evolveDir` has returned. A
 * `nonblocking: true` call runs on its own native thread and returns a promise,
 * which lets the worker terminate and the process exit.
 *
 * Deno FFI documents that a symbol declared `nonblocking: true` runs on a separate
 * thread and returns a promise, whereas a blocking call parks the calling thread
 * (https://docs.deno.com/runtime/reference/deno_namespace_apis/#deno.dlopen). The
 * C library `sleep` stand-in mirrors that contract. It cannot exercise a real
 * analysis, which needs a GPU. It pins the process-exit property of the
 * declarations that `RUST_DISCOVERY_SYMBOLS` and `NEAT_AI_SYMBOLS` ship.
 *
 * Process-level cases: each child runs under a watchdog that kills it. That
 * is a watchdog bounding a hang, not a measurement. The assertions are binary:
 * the child exited by itself with code 0, or it was still running when the
 * watchdog fired. The control arms its short watchdog only after the child has
 * printed its last statement, so start-up latency (the child is compiled on each
 * run, and that time can vary) cannot make the control pass or fail for the
 * wrong reason. A fallback watchdog from spawn stops a child that never reaches
 * that statement from hanging the suite.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

/** Stdout marker the child prints once the caller's last statement has run. */
const LAST_STATEMENT = "CALLER_LAST_STATEMENT";
/** Watchdog for a child expected to exit on its own (also the fallback). */
const EXIT_WATCHDOG_MS = 30_000;
/** Control watchdog, armed once the child has printed its last statement. */
const CONTROL_WATCHDOG_MS = 2_000;
/** How long the wedged worker sleeps. The exit must not wait for it. */
const WORKER_SLEEP_SECONDS = 120;

// cspell:disable-next-line
const LIBC = Deno.build.os === "darwin" ? "libSystem.B.dylib" : "libc.so.6";

const REPO_ROOT = new URL("../../", import.meta.url);
const REPO_CONFIG = fromFileUrl(new URL("deno.json", REPO_ROOT));

function repoModule(relative: string): string {
  return new URL(relative, REPO_ROOT).href;
}

/**
 * The worker waits for a start message, opens the C library with the chosen `nonblocking`
 * flag, announces it started, then calls the C library `sleep`.
 *
 * `"fromMessage"` takes the flag from the message the caller sends.
 * `false` hard-codes a blocking declaration, which is the control.
 */
function workerSource(nonblocking: "fromMessage" | false): string {
  const flag = nonblocking === "fromMessage"
    ? "event.data.nonblocking"
    : "false";
  return `self.addEventListener("message", (event) => {
  const lib = Deno.dlopen(${JSON.stringify(LIBC)}, {
    sleep: { parameters: ["u32"], result: "u32", nonblocking: ${flag} },
  });
  self.postMessage({ started: true });
  lib.symbols.sleep(${WORKER_SLEEP_SECONDS});
});
`;
}

/**
 * The child: starts the worker, waits for it to announce it started, terminates
 * it, then prints its last statement. The worker is always sent the flag from
 * the real `RUST_DISCOVERY_SYMBOLS` or `NEAT_AI_SYMBOLS`, which the control ignores.
 */
function childSource(symbol: string): string {
  return `import { RUST_DISCOVERY_SYMBOLS } from ${
    JSON.stringify(
      repoModule(
        "src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts",
      ),
    )
  };
import { NEAT_AI_SYMBOLS } from ${
    JSON.stringify(repoModule("src/utils/NeatAiLibrary.ts"))
  };

const worker = new Worker(new URL("./worker.ts", import.meta.url).href, {
  type: "module",
});
const started = new Promise<void>((resolve, reject) => {
  worker.addEventListener("message", (event) => {
    if ((event.data as { started?: boolean }).started === true) resolve();
  });
  worker.addEventListener("error", (event) => {
    reject(new Error("worker failed to start: " + event.message));
  });
});
worker.postMessage({
  nonblocking: { ...RUST_DISCOVERY_SYMBOLS, ...NEAT_AI_SYMBOLS }[
    ${JSON.stringify(symbol)}
  ].nonblocking,
});
await started;
worker.terminate();
console.log("${LAST_STATEMENT}");
`;
}

/** Write the worker and child fixtures; returns the child's path. */
async function writeFixtures(
  dir: string,
  nonblocking: "fromMessage" | false,
  symbol = "neat_ai_call_async",
): Promise<string> {
  await Deno.writeTextFile(join(dir, "worker.ts"), workerSource(nonblocking));
  const childPath = join(dir, "child.ts");
  await Deno.writeTextFile(childPath, childSource(symbol));
  return childPath;
}

/** Drain a child's output stream, reporting the text so far after each chunk. */
async function collect(
  stream: ReadableStream<Uint8Array>,
  onText?: (text: string) => void,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) {
    text += decoder.decode(chunk, { stream: true });
    onText?.(text);
  }
  return text + decoder.decode();
}

interface ChildRun {
  /** The exit code the child reported (or whatever Deno recorded on a kill). */
  code: number;
  success: boolean;
  /** True when the watchdog fired, i.e. the child did not exit on its own. */
  killedByWatchdog: boolean;
  stdout: string;
  stderr: string;
}

/**
 * Run the child until it exits on its own or the watchdog kills it.
 *
 * The watchdog is armed at spawn with the fallback bound. When `controlMS` is
 * given it is re-armed to that bound as soon as the child prints its last
 * statement, so the control measures "still alive after the caller returned",
 * not "still alive after start-up".
 */
async function runChild(
  childPath: string,
  controlMS?: number,
): Promise<ChildRun> {
  let killedByWatchdog = false;
  let child: Deno.ChildProcess | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      killedByWatchdog = true;
      try {
        // AbortSignal sends SIGTERM, which can wait for blocking FFI to drain.
        // The watchdog must enforce the hard deadline even for that control.
        child?.kill("SIGKILL");
      } catch {
        // The child may have exited just as the watchdog fired.
      }
    }, ms);
  };
  let lastStatementSeen = false;
  try {
    child = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--no-lock",
        "--config",
        REPO_CONFIG,
        childPath,
      ],
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    arm(EXIT_WATCHDOG_MS);
    const [status, stdout, stderr] = await Promise.all([
      child.status,
      collect(child.stdout, (text) => {
        if (controlMS === undefined || lastStatementSeen) return;
        if (text.includes(LAST_STATEMENT)) {
          lastStatementSeen = true;
          arm(controlMS);
        }
      }),
      collect(child.stderr),
    ]);
    return {
      code: status.code,
      success: status.success,
      killedByWatchdog,
      stdout,
      stderr,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    try {
      child?.kill("SIGKILL");
    } catch {
      // Already exited on its own: nothing left to kill.
    }
  }
}

const SKIP_WINDOWS = Deno.build.os === "windows";

for (
  const symbol of [
    "read_discovery_records_ffi",
    // Recording, analysis, and all else that goes through the neat-ai crate.
    "neat_ai_call_async",
  ]
) {
  Deno.test({
    name:
      `a worker blocked in ${symbol} does not keep the process alive after terminate (Issues #4126, #4216)`,
    ignore: SKIP_WINDOWS,
    fn: async () => {
      const dir = await Deno.makeTempDir({ prefix: "native-call-exit-" });
      try {
        const childPath = await writeFixtures(dir, "fromMessage", symbol);
        const run = await runChild(childPath);
        const output = `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`;
        assert(
          !run.killedByWatchdog,
          `child did not exit within ${EXIT_WATCHDOG_MS} ms; ${output}`,
        );
        assertEquals(run.code, 0, output);
        assertStringIncludes(run.stdout, LAST_STATEMENT, output);
      } finally {
        await Deno.remove(dir, { recursive: true });
      }
    },
  });
}

Deno.test({
  name:
    "control: a worker blocked in a blocking FFI declaration keeps the process alive after terminate (Issue #4126)",
  ignore: SKIP_WINDOWS,
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "native-call-control-" });
    try {
      const childPath = await writeFixtures(dir, false);
      const run = await runChild(childPath, CONTROL_WATCHDOG_MS);
      const output = `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`;
      assertStringIncludes(run.stdout, LAST_STATEMENT, output);
      assert(
        run.killedByWatchdog,
        `expected the process to still be alive ${CONTROL_WATCHDOG_MS} ms ` +
          `after its last statement, but it exited with code ${run.code}; ` +
          output,
      );
      assert(!run.success, output);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});
