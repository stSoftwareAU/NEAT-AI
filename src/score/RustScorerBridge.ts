/**
 * @module
 *
 * Bridge to the optional external `rust_scorer` binary — an out-of-process
 * scorer that can evaluate a creature (or a directory of creatures) faster than
 * the WASM path for large datasets.
 *
 * The boundary is a subprocess, not FFI: the creature is written to a temporary
 * JSON file and the binary is invoked with absolute paths, because it resolves
 * relative paths against its own cwd. {@link tryScoreWithRustScorer} returns
 * `undefined` — meaning "caller should score with WASM" — whenever the scorer
 * is disabled, absent, or too old to honour the configured cost function
 * (Issue #2745); a genuinely corrupt dataset still throws rather than being
 * downgraded to a silent fallback.
 *
 * Output weights: `outputWeights` is passed as `--output-weights 3,1,0.5`.
 * There is no TypeScript or WASM implementation of the weighted cost, so a
 * weighted request is never skipped: a disabled, absent or too-old scorer
 * throws a {@link ScorerStrictError} (reason `OUTPUT_WEIGHTS`) instead.
 *
 * Issue #3815: an exec or parse failure throws a {@link ScorerStrictError}
 * carrying the scorer's stderr verbatim instead of logging a warning and
 * falling back. Issue #3864 made that the default, and Issue #3871 made it the
 * only behaviour — `NEAT_AI_RUST_SCORER_STRICT=0` no longer opts out, because
 * the degrading path it selected has been deleted. A missing or too-old binary
 * remains a graceful skip: "not installed" is not "degraded", and the
 * TypeScript/WASM engine is still the one that serves it.
 *
 * Configuration comes from `NeatOptions.rustScorer` layered over the
 * `NEAT_AI_RUST_SCORER_*` environment variables, both read in Rust
 * (`neat-ai/src/options/scorer.rs`). The `__`-prefixed
 * exports are test seams: under `deno test --parallel` every test file shares
 * one OS environment, so tests must override module state rather than
 * `Deno.env` (Issue #3234).
 */
import { join, resolve } from "@std/path";
import type { Creature } from "@creature";
import type { RequiredRustScorerConfig } from "@config/RustScorerConfig.ts";
import type { BuiltInCostName } from "@costs";
import { DatasetError } from "@errors/DatasetError.ts";
import {
  ScorerStrictError,
  toScorerStrictError,
} from "@errors/ScorerStrictError.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";
import { assertNotCorruptDataset } from "./ScorerFailureClassification.ts";
import {
  __getBatchRunner,
  __resetInternal,
  __setRunnerInternal,
  __setTmpDirInternal,
  buildChildEnv,
  type CommandRunner,
  outputWeightsArgs,
  refuseUnscoredOutputWeights,
  resolveProbeState,
  resolveScorerTmpDir,
} from "./RustScorerBridgeInternal.ts";

interface RustScorerResult {
  error: number;
}

let envRustScorerCache: RequiredRustScorerConfig | undefined;

/** The variables that set the scorer up. `neat-ai/src/options/scorer.rs` reads them. */
const VARIABLES = {
  enabled: "NEAT_AI_RUST_SCORER_ENABLED",
  binaryPath: "NEAT_AI_RUST_SCORER_BINARY_PATH",
  timeoutMs: "NEAT_AI_RUST_SCORER_TIMEOUT_MS",
  env: "NEAT_AI_RUST_SCORER_ENV",
  batch: "NEAT_AI_RUST_SCORER_BATCH",
  strict: "NEAT_AI_RUST_SCORER_STRICT",
};

/**
 * Variables that stand before those of the process, for tests.
 *
 * Every file of `deno test --parallel` runs in a worker of its own, but they
 * all share one environment, so one file's `Deno.env.set` would switch another
 * file's scorer (Issue #3234). Module state belongs to one worker.
 */
let testVariables: Record<string, string> = {};

/** Maximum characters of stdout/stderr preserved in a warning log line. */
const LOG_TRIM_LIMIT = 2000;

function readEnvString(key: string): string | undefined {
  try {
    const v = Deno.env.get(key);
    if (v === undefined || v.trim() === "") return undefined;
    return v;
  } catch {
    return undefined;
  }
}

/**
 * Trim untrusted child-process output for safe inclusion in a log line.
 * Collapses whitespace and caps total length so large diagnostics do not
 * overwhelm the log.
 */
function trimForLog(value: string, limit: number = LOG_TRIM_LIMIT): string {
  if (!value) return "";
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= limit) return collapsed;
  return collapsed.slice(0, limit) + "…";
}

/** The `NEAT_AI_RUST_SCORER_*` variables that say something. */
export function rustScorerVariables(): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of Object.values(VARIABLES)) {
    const value = readEnvString(name);
    if (value !== undefined) found[name] = value;
  }
  return { ...found, ...testVariables };
}

/**
 * The scorer as the environment sets it up, for a caller with no options of a
 * run at hand. `createNeatConfig` lays `rustScorer` over the same variables.
 * The answer is kept for as long as the process lives.
 */
export function getEnvRustScorerConfig(): RequiredRustScorerConfig {
  envRustScorerCache ??= callNeatAi<{ config: RequiredRustScorerConfig }>(
    "options.rustScorer",
    { env: rustScorerVariables() },
  ).config;
  return envRustScorerCache;
}

function getTmpDiagnostics(): string {
  let context: string;
  try {
    // deno-lint-ignore no-explicit-any
    context = typeof (globalThis as any).WorkerGlobalScope !== "undefined" &&
        // deno-lint-ignore no-explicit-any
        globalThis instanceof (globalThis as any).WorkerGlobalScope
      ? "worker"
      : "main";
  } catch {
    context = "unknown";
  }
  const env = {
    TMPDIR: readEnvString("TMPDIR") ?? "<unset>",
    TMP: readEnvString("TMP") ?? "<unset>",
    TEMP: readEnvString("TEMP") ?? "<unset>",
  };
  return `context=${context}, TMPDIR=${env.TMPDIR}, TMP=${env.TMP}, TEMP=${env.TEMP}`;
}

async function getWritePermissionDiagnostics(path?: string): Promise<string> {
  if (!path) return "writePerm=<no-path>";
  try {
    const status = await Deno.permissions.query({ name: "write", path });
    return `writePerm(${path})=${status.state}`;
  } catch (error) {
    return `writePerm(${path})=<error:${
      error instanceof Error ? error.message : String(error)
    }>`;
  }
}

async function writeCreatureTempFile(
  creature: Creature,
  tmpDir?: string,
): Promise<string> {
  const baseDir = tmpDir ?? ".";
  const fileName = `neat-rust-scorer-${crypto.randomUUID()}.json`;
  const tmpPath = join(baseDir, fileName);
  try {
    // Ensure explicit scorer temp dirs are created in worker contexts.
    await Deno.mkdir(baseDir, { recursive: true });
    await Deno.writeTextFile(tmpPath, JSON.stringify(creature.exportJSON()));
    // Return an absolute path so callers can hand it to subprocesses that may
    // run with a different cwd (e.g. worker pools).
    return resolve(Deno.cwd(), tmpPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const perm = await getWritePermissionDiagnostics(baseDir);
    throw new Error(
      `failed to create/write rust scorer temp creature file: ${detail}; ${getTmpDiagnostics()}; ${perm}`,
    );
  }
}

export async function tryScoreWithRustScorer(
  creature: Creature,
  dataDir: string,
  override?: RequiredRustScorerConfig,
  costName?: BuiltInCostName,
  outputWeights?: readonly number[],
): Promise<RustScorerResult | undefined> {
  const config = override ?? getEnvRustScorerConfig();
  if (!config.enabled) {
    if (outputWeights !== undefined) {
      refuseUnscoredOutputWeights("rust_scorer is disabled");
    }
    return undefined;
  }

  const probe = await resolveProbeState(config);
  if (!probe.available) {
    if (outputWeights !== undefined) {
      refuseUnscoredOutputWeights(
        `rust_scorer at ${config.binaryPath} is not available`,
      );
    }
    return undefined;
  }
  // Checked before the cost fallback below: a weighted request has no WASM
  // path to fall back to.
  const weightArgs = outputWeightsArgs(probe, outputWeights);

  // Issue #2745: When a non-MSE cost is configured but the probed binary is
  // too old to advertise `--cost`, fall back to WASM rather than silently
  // letting the Rust side compute MSE. MSE is the binary's historical
  // default so it stays compatible without `--cost`.
  if (
    costName !== undefined && !probe.costSupported && costName !== "MSE"
  ) {
    if (!probe.warned) {
      getLogger().warn(
        `[NEAT-AI] Rust scorer at ${config.binaryPath} does not advertise --cost; ` +
          `falling back to WASM scoring for cost=${costName}.`,
      );
      probe.warned = true;
    }
    return undefined;
  }

  let creaturePath: string | undefined;
  try {
    const tmpDir = resolveScorerTmpDir(dataDir);
    creaturePath = await writeCreatureTempFile(creature, tmpDir);
    // rust_scorer resolves relative paths against its own process cwd, which
    // may not match the Deno/worker cwd. Always hand it absolute paths.
    const absoluteDataDir = resolve(Deno.cwd(), dataDir);
    // Issue #2745: Prepend `--cost <NAME>` when the configured cost is
    // a built-in and the binary supports the flag. This stops the Rust
    // path from silently computing MSE while the TS layer trains against
    // a different cost.
    const costArgs = costName !== undefined && probe.costSupported
      ? ["--cost", costName]
      : [];
    const args = [...costArgs, ...weightArgs, creaturePath, absoluteDataDir];
    const result = await __getBatchRunner()(
      config.binaryPath,
      args,
      {
        env: buildChildEnv(config.env),
        timeoutMs: config.timeoutMs,
      },
    );

    if (!result.success) {
      // Issue #3541: a rejected *dataset* is not retryable on another backend.
      // Fail loud with the scorer's own diagnostic instead of demoting it to a
      // warning and letting the WASM re-read die on a bare assertion.
      assertNotCorruptDataset(result.stderr, result.code, dataDir);
      // Issue #3815 / #3871: a dead native path is fatal. There is no WASM
      // fallback left to reconcile the run to green.
      throw new ScorerStrictError(
        `Rust scorer call failed (exit ${result.code}) for data dir ${dataDir}`,
        "EXEC_FAILURE",
        { exitCode: result.code, stderr: result.stderr },
      );
    }

    let parsed: { error?: unknown };
    try {
      parsed = JSON.parse(result.stdout) as { error?: unknown };
    } catch (parseError) {
      const detail = parseError instanceof Error
        ? parseError.message
        : String(parseError);
      throw new ScorerStrictError(
        `Rust scorer returned invalid (non-JSON) output (parse error: ${detail}); stdout: ${
          trimForLog(result.stdout)
        }`,
        "INVALID_OUTPUT",
        { exitCode: result.code, stderr: result.stderr, cause: parseError },
      );
    }

    const error = Number(parsed.error);
    if (!Number.isFinite(error)) {
      throw new ScorerStrictError(
        `Rust scorer returned a non-finite error value: ${
          JSON.stringify(parsed.error)
        }`,
        "INVALID_OUTPUT",
        { exitCode: result.code, stderr: result.stderr },
      );
    }
    return { error };
  } catch (error) {
    // Issue #3541: a data fault must not be absorbed into "scorer unavailable"
    // — no backend can read a corrupt dataset, so it propagates.
    if (error instanceof DatasetError) throw error;
    // Issue #3815: strict-mode failures propagate with their verbatim stderr.
    if (error instanceof ScorerStrictError) throw error;
    // Issue #3871: the probe said the binary was there, so an invocation that
    // blew up mid-flight is a genuine backend fault, not a graceful skip.
    throw toScorerStrictError(
      error,
      "Rust scorer invocation failed",
      "EXEC_FAILURE",
    );
  } finally {
    if (creaturePath) {
      try {
        await Deno.remove(creaturePath);
      } catch {
        // Ignore temp cleanup errors.
      }
    }
  }
}

export function __resetRustScorerBridgeForTests(): void {
  __resetInternal();
  envRustScorerCache = undefined;
  testVariables = {};
}

export function __setRustScorerRunnerForTests(runner: CommandRunner): void {
  __setRunnerInternal(runner);
}

/**
 * Force the scorer temp directory in-process for tests (Issue #4034).
 *
 * Prefer this over `Deno.env.set("NEAT_AI_RUST_SCORER_TMP_DIR")`: it mutates
 * only this isolate's module state, so parallel test files never race on the
 * shared process environment. Cleared by `__resetRustScorerBridgeForTests`.
 */
export function __setRustScorerTmpDirForTests(dir: string): void {
  __setTmpDirInternal(dir);
}

/**
 * Force scorer config in-process for tests (Issue #3234).
 *
 * Prefer this over `Deno.env.set("NEAT_AI_RUST_SCORER_*")`: it mutates only
 * this isolate's module state, so parallel test files can each force their own
 * enabled/batch config without racing on the shared process environment.
 * Cleared by `__resetRustScorerBridgeForTests`.
 */
export function __setRustScorerConfigForTests(
  given: { enabled?: boolean; binaryPath?: string; batch?: boolean },
): void {
  for (const [name, value] of Object.entries(given)) {
    testVariables[VARIABLES[name as keyof typeof given]] = String(value);
  }
  envRustScorerCache = undefined;
}
