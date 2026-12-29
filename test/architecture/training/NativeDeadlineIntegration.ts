/**
 * Deadline behaviour through real native engines (Issue #4119).
 *
 * Each case runs `scripts/native_deadline_probe.ts` in a child process, so the
 * library and the environment are fixed before anything loads.
 * The child drives the real `trainDir` (and a real `WorkerHandler` for the
 * worker case) against a deadline-capable engine (NEW) or a legacy one (LEGACY).
 * The probe does all the clock reads and prints one JSON line; this file reads
 * no clock and no timing API (#2888 policy). The outer bound is a `timeout`
 * process guard around the child, not a measurement.
 *
 * Engines come from `NEAT_AI_BACKPROP_DEADLINE_NEW` (default: the library
 * `findNativeBackpropLibrary()` resolves, when it is deadline-capable) and
 * `NEAT_AI_BACKPROP_DEADLINE_LEGACY`. Each directory holds
 * `libneat_ai_backpropagation`; its capability is read by
 * `scripts/check_native_backprop_train.ts` in a child process (Issue #4241: no
 * CLI binary). An engine whose directory variable is set is required: a missing
 * or mis-detected one fails the case (the CI job sets both). An engine whose
 * variable is unset and that does not resolve is reported as ignored.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import {
  findNativeBackpropLibrary,
  nativeBackpropLibFileName,
} from "@architecture/training/NativeBackpropLibrary.ts";

const REPO_ROOT = fromFileUrl(new URL("../../../", import.meta.url));
const DRIVER = join(REPO_ROOT, "scripts", "native_deadline_probe.ts");
const CAPABILITY_CHECK = join(
  REPO_ROOT,
  "scripts",
  "check_native_backprop_train.ts",
);
const CONFIG = join(REPO_ROOT, "deno.json");

/** Hang guard around one probe child. Not a measurement. */
const HANG_GUARD_SECONDS = 120;

type EngineKind = "new" | "legacy";

interface Engine {
  lib: string;
}

type Capability = "deadline" | "no-deadline" | "unknown";

/** The JSON line `scripts/native_deadline_probe.ts` prints. */
interface ProbeResult {
  scenario: string;
  adapter: "ffi" | "none";
  adapterLog: string | null;
  adapterSource?: string;
  deadlineEpochMs: number | null;
  timedOut: boolean | null;
  bestMeasure: string | null;
  error: number | null;
  errorIsNaN: boolean;
  iteration: number | null;
  weightsChanged: boolean;
  weightsValid: boolean;
  settledAfterDeadlineMs: number | null;
  settledWithinGrace: boolean;
  warnings: string[];
  infos: string[];
  timedOutOnWire?: boolean;
  healthy?: boolean;
  cancelled?: boolean;
  failure?: string | null;
  evaluated?: boolean;
  queuedCount?: number;
  trackerUpdated?: boolean;
}

const LEGACY_WARNING = "does not advertise the native deadline capability";

function readEnv(name: string): string | undefined {
  try {
    const value = Deno.env.get(name)?.trim();
    return value === undefined || value === "" ? undefined : value;
  } catch {
    return undefined;
  }
}

function fileExists(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

/**
 * What the library at `lib` advertises, read by the library check in a child
 * process (one library per process: the parent may have loaded another).
 */
function capabilityOf(lib: string): Capability {
  try {
    const out = new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "--config", CONFIG, CAPABILITY_CHECK],
      env: { NEAT_AI_BACKPROP_LIB_PATH: lib },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).outputSync();
    if (!out.success) return "unknown";
    const text = new TextDecoder().decode(out.stdout);
    if (text.includes("advertises the deadline capability")) return "deadline";
    if (text.includes("no deadline capability")) return "no-deadline";
    return "unknown";
  } catch {
    return "unknown";
  }
}

type Located = { engine: Engine } | { missing: string; required: boolean };

const locatedEngines = new Map<EngineKind, Located>();

/** {@link findEngine}, once per kind: each lookup starts a child process. */
function locateEngine(kind: EngineKind): Located {
  let located = locatedEngines.get(kind);
  if (located === undefined) {
    located = findEngine(kind);
    locatedEngines.set(kind, located);
  }
  return located;
}

/** Resolve one engine, or say what is missing. Runs at load. */
function findEngine(kind: EngineKind): Located {
  const envName = kind === "new"
    ? "NEAT_AI_BACKPROP_DEADLINE_NEW"
    : "NEAT_AI_BACKPROP_DEADLINE_LEGACY";
  const wanted = kind === "new"
    ? "a deadline-capable libneat_ai_backpropagation"
    : "a legacy libneat_ai_backpropagation (no deadline capability)";

  let dir = readEnv(envName);
  const required = dir !== undefined;
  if (dir === undefined && kind === "new") {
    const resolved = findNativeBackpropLibrary();
    if (resolved !== null) dir = dirname(resolved);
  }
  if (dir === undefined) {
    return { missing: `${wanted}; set ${envName} to its directory`, required };
  }

  const lib = join(dir, nativeBackpropLibFileName());
  if (!fileExists(lib)) {
    return {
      missing: `${wanted}; ${dir} must hold ${nativeBackpropLibFileName()}`,
      required,
    };
  }
  const capability = capabilityOf(lib);
  const expected: Capability = kind === "new" ? "deadline" : "no-deadline";
  if (capability !== expected) {
    return {
      missing:
        `${wanted}; ${lib} reports capability "${capability}", expected "${expected}"`,
      required,
    };
  }
  return { engine: { lib } };
}

const warnedKinds = new Set<EngineKind>();

/**
 * Register a case that needs an engine. An absent or mis-detected engine fails
 * the case when its directory variable is set and is otherwise ignored. Either
 * way the name says what is required.
 */
function nativeTest(
  kind: EngineKind,
  name: string,
  body: (engine: Engine) => Promise<void>,
): void {
  const located = locateEngine(kind);
  if ("engine" in located) {
    const engine = located.engine;
    Deno.test(name, () => body(engine));
    return;
  }
  const what = kind === "new" ? "NEW engine" : "LEGACY engine";
  const label = `[REQUIRES native engine: ${what}] ${name}`;
  if (located.required) {
    Deno.test(label, () => {
      throw new Error(
        `native deadline prerequisite missing (${what}): ${located.missing}`,
      );
    });
    return;
  }
  if (!warnedKinds.has(kind)) {
    warnedKinds.add(kind);
    const envName = kind === "new"
      ? "NEAT_AI_BACKPROP_DEADLINE_NEW"
      : "NEAT_AI_BACKPROP_DEADLINE_LEGACY";
    console.warn(
      `[NativeDeadlineIntegration] ${what} not found: ${located.missing}. ` +
        `These cases are reported as ignored (${envName} unset or wrong).`,
    );
  }
  Deno.test({ name: label, ignore: true, fn: () => {} });
}

/** The cache directory the parent would use, so the child need not fetch modules. */
function denoCacheEnv(): Record<string, string> {
  const explicit = readEnv("DENO_DIR");
  if (explicit !== undefined) return { DENO_DIR: explicit };
  const xdg = readEnv("XDG_CACHE_HOME");
  if (xdg !== undefined) return { DENO_DIR: join(xdg, "deno") };
  const home = readEnv("HOME");
  return home === undefined ? {} : { DENO_DIR: join(home, ".cache", "deno") };
}

/** One probe run: the scenario and the engine it runs against. */
interface ProbeCase {
  scenario: string;
  engine: Engine;
}

/**
 * Run one probe child with a cleared environment and an empty HOME, and parse
 * its JSON line. The library override points at the engine under test.
 */
async function runProbe(probe: ProbeCase): Promise<ProbeResult> {
  const sandbox = await Deno.makeTempDir({ prefix: "native-deadline-probe-" });
  try {
    const home = join(sandbox, "home");
    const workDir = join(sandbox, "cwd");
    await Deno.mkdir(home);
    await Deno.mkdir(workDir);

    const env: Record<string, string> = {
      PATH: readEnv("PATH") ?? "",
      HOME: home,
      ...denoCacheEnv(),
      NEAT_AI_BACKPROP_LIB_PATH: probe.engine.lib,
      // Training also needs libneat_ai (Issue #4489), which may be built
      // outside this checkout's `target/`.
      NEAT_AI_LIB_PATH: readEnv("NEAT_AI_LIB_PATH") ?? "",
      // The scheduler deliberately leaves mode selection to Rust. Seed 3
      // draws ordinary in the pinned engine, keeping this a deadline probe.
      ...(probe.scenario === "scheduler-productive"
        ? { NEAT_AI_BACKPROP_SEED: "3" }
        : {}),
    };

    const guard = Deno.build.os === "darwin" ? "gtimeout" : "timeout";
    const out = await new Deno.Command(guard, {
      args: [
        "--kill-after=5",
        String(HANG_GUARD_SECONDS),
        Deno.execPath(),
        "run",
        "-A",
        "--config",
        CONFIG,
        DRIVER,
        probe.scenario,
      ],
      cwd: workDir,
      env,
      clearEnv: true,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();

    const stdout = new TextDecoder().decode(out.stdout);
    const stderr = new TextDecoder().decode(out.stderr).trim();
    if (!out.success) {
      const cause = out.code === 124
        ? `exceeded the ${HANG_GUARD_SECONDS} s hang guard`
        : `exit ${out.code}`;
      throw new Error(`${probe.scenario}: ${cause}; stderr: ${stderr}`);
    }
    const lastLine = stdout.trimEnd().split("\n").at(-1) ?? "";
    return JSON.parse(lastLine) as ProbeResult;
  } finally {
    await Deno.remove(sandbox, { recursive: true });
  }
}

function legacyWarningsIn(result: ProbeResult): string[] {
  return result.warnings.filter((message) => message.includes(LEGACY_WARNING));
}

// --- (1) and (2) a productive run stops at the deadline, keeping its learning ---

nativeTest(
  "new",
  "native deadline: FFI productive run stops at the deadline and keeps its learning",
  async (engine) => {
    const result = await runProbe({
      scenario: "ffi-productive",
      engine,
    });
    assertEquals(result.adapter, "ffi");
    assertStringIncludes(result.adapterLog ?? "", "using FFI");
    assertEquals(result.timedOut, true);
    assertEquals(result.weightsChanged, true);
    assertEquals(result.weightsValid, true);
    assertEquals(
      result.settledWithinGrace,
      true,
      `settled ${result.settledAfterDeadlineMs} ms after the deadline; expected within the training task watchdog grace`,
    );
    assert(
      result.bestMeasure === "partial" || result.bestMeasure === "full",
      `bestMeasure must be partial or full for a run that learned, got ${result.bestMeasure}`,
    );
    if (result.error !== null) {
      assertEquals(
        result.bestMeasure,
        "full",
        "a finite error may come only from a full measure",
      );
    }
    assertEquals(legacyWarningsIn(result).length, 0);
  },
);

// --- (3) a run that is out of time before any useful work -------------------

nativeTest(
  "new",
  "native deadline: FFI run already out of time stops unmeasured with the weights unchanged",
  async (engine) => {
    const result = await runProbe({
      scenario: "ffi-expired",
      engine,
    });
    assertEquals(result.adapter, "ffi");
    assertEquals(result.timedOut, true);
    assertEquals(result.bestMeasure, "unmeasured");
    assertEquals(result.error, null, "no measure, so no error");
    assertEquals(result.errorIsNaN, true);
    assertEquals(result.weightsChanged, false);
    assertEquals(result.weightsValid, true);
  },
);

// --- (4) a legacy engine is warned about, never stopped natively ------------

nativeTest(
  "legacy",
  "native deadline: a legacy FFI engine is warned and not stopped natively",
  async (engine) => {
    const result = await runProbe({
      scenario: "legacy-ffi",
      engine,
    });
    assertEquals(result.adapter, "ffi");
    assertEquals(result.timedOut, null, "a legacy engine reports no timeout");
    assertEquals(result.errorIsNaN, false);
    assert(result.error !== null, "a legacy run returns a finite error");
    const warnings = legacyWarningsIn(result);
    assertEquals(warnings.length, 1);
    assertStringIncludes(warnings[0], "NOT enforced natively");
    assert(
      !result.infos.some((message) =>
        message.includes("stopped by the native deadline")
      ),
      "a legacy engine must not be reported as stopped by the native deadline",
    );
  },
);

// --- (5) the same run through a real worker boundary ------------------------

nativeTest(
  "new",
  "native deadline: a productive run through a real worker settles at the deadline on a healthy worker",
  async (engine) => {
    const result = await runProbe({
      scenario: "worker-productive",
      engine,
    });
    assertEquals(result.adapter, "ffi");
    assertEquals(result.failure, null, "the worker must answer, not reject");
    assertEquals(result.cancelled, false);
    assertEquals(result.healthy, true, "the worker must stay in service");
    assertEquals(
      result.timedOutOnWire,
      true,
      "timedOut must cross the worker boundary",
    );
    assertEquals(
      result.timedOut,
      true,
      "the deadline stop must reach the wire",
    );
    assert(
      result.bestMeasure === "partial" || result.bestMeasure === "full",
      `bestMeasure must be partial or full, got ${result.bestMeasure}`,
    );
    if (result.bestMeasure === "partial") {
      assertEquals(
        result.error,
        0.5,
        "a partial measure carries the creature's pre-training error tag",
      );
    } else {
      assertEquals(result.errorIsNaN, false);
      assert(result.error !== null, "a full measure returns a finite mse");
    }
    assertEquals(
      result.evaluated,
      true,
      "a deadline-stopped result with a finite error goes through evaluation",
    );
    assertEquals(
      result.settledWithinGrace,
      true,
      `settled ${result.settledAfterDeadlineMs} ms after the deadline; expected within the training task watchdog grace`,
    );
    assertEquals(result.weightsChanged, true);
    assertEquals(result.weightsValid, true);
  },
);

// --- (6) the real scheduler, worker and native engine end to end -------------

nativeTest(
  "new",
  "native deadline: scheduleTraining queues a deadline-stopped native result on a healthy worker",
  async (engine) => {
    const result = await runProbe({
      scenario: "scheduler-productive",
      engine,
    });
    assertEquals(result.adapter, "ffi");
    assertEquals(
      result.failure,
      null,
      "the scheduler must not record a failure",
    );
    assertEquals(result.cancelled, false);
    assertEquals(result.healthy, true, "the worker must stay in service");
    assertEquals(result.queuedCount, 1, "exactly one result is queued");
    assertEquals(
      result.timedOut,
      true,
      "the deadline stop must reach the queue",
    );
    assertEquals(result.evaluated, true, "the queued result is not a failure");
    assert(
      result.bestMeasure === "partial" || result.bestMeasure === "full",
      `bestMeasure must be partial or full, got ${result.bestMeasure}`,
    );
    if (result.bestMeasure === "full") {
      assertEquals(
        result.trackerUpdated,
        true,
        "a full measure is scored like any other result",
      );
    } else {
      assertEquals(
        result.trackerUpdated,
        false,
        "a partial measure is queued without being scored into the regression tracker",
      );
    }
    assertEquals(
      result.settledWithinGrace,
      true,
      `settled ${result.settledAfterDeadlineMs} ms after the deadline; expected within the training task watchdog grace`,
    );
    assertEquals(result.weightsChanged, true);
    assertEquals(result.weightsValid, true);
  },
);
