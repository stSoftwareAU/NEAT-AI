/**
 * Batch Rust scorer bridge (Issue #2422).
 *
 * Invokes the external `rust_scorer` binary in directory mode — one process
 * per generation rather than one per creature — and reconciles the JSON map
 * response back to the in-memory population by filename stem (creature UUID).
 *
 * Contract with `NEAT-AI-scorer` (issue #17):
 *
 *   rust_scorer <creature.json | creatures_dir> <data_dir>
 *
 * When a directory is passed as the first argument, the scorer writes a
 * single JSON object to stdout keyed by the creature filename stem. Each
 * value is a record validated by `BatchScorerReconciler` — `{score, error,
 * recordCount, ...}`.
 *
 * Failures (missing keys, extra keys, malformed results, non-JSON stdout,
 * non-zero exit) surface as a {@link ScorerStrictError} carrying the scorer's
 * stderr verbatim, so generation scoring fails fast rather than silently
 * mis-scoring creatures (Issue #3815, default since Issue #3864). Issue #3871
 * removed the per-creature/WASM re-score that used to absorb them, so there is
 * no longer a fallback for the caller to choose.
 *
 * A **skip** is different from a failure and still returns `undefined`
 * results: batch mode off, the binary absent, or a binary too old to honour
 * the configured cost. Those never reached the native engine at all.
 *
 * `outputWeights` is passed as `--output-weights 3,1,0.5`. A binary that does
 * not advertise the flag throws a {@link ScorerStrictError} (reason
 * `OUTPUT_WEIGHTS`) rather than skipping, because the weighted cost has no
 * TypeScript or WASM implementation. A skipped weighted batch (batch mode off
 * or binary absent) reaches the per-creature bridge, which refuses it the same
 * way.
 *
 * @module BatchRustScorerBridge
 */

import { join, resolve } from "@std/path";
import type { Creature } from "@creature";
import type { RequiredRustScorerConfig } from "@config/RustScorerConfig.ts";
import type { BuiltInCostName } from "@costs";
import { assertOutputWeightsMatchOutputs } from "@costs/OutputWeights.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { getLogger } from "@utils/Logger.ts";
import {
  BatchScorerError,
  type BatchScorerResult,
  reconcileBatchScorerOutput,
} from "./BatchScorerReconciler.ts";
import {
  __getBatchRunner,
  buildChildEnv,
  outputWeightsArgs,
  resolveProbeState,
  resolveScorerTmpDir,
} from "./RustScorerBridgeInternal.ts";
import { assertNotCorruptDataset } from "./ScorerFailureClassification.ts";
import type { RacingPolicy } from "./RacingPolicy.ts";
import { getRacingSessionRunner } from "./RacingScorerSession.ts";
import {
  ScorerStrictError,
  toScorerStrictError,
} from "@errors/ScorerStrictError.ts";

/**
 * Outcome of a batch scorer invocation.
 *
 * On success: `results` is a `Map<Creature, BatchScorerResult>` — callers
 * walk their population and apply the scorer output per creature.
 *
 * On a skip (disabled, unavailable, batch mode turned off): `results` is
 * `undefined`. Callers should fall back to the per-creature scoring path.
 */
export interface BatchScorerRunResult {
  results: Map<Creature, BatchScorerResult> | undefined;
  /** Number of scorer processes spawned (0 when skipped, 1 on success). */
  invocations: number;
  /**
   * Issue #3928: whether the invocation actually raced. `false` when racing
   * was not requested, or was requested but the installed binary does not
   * advertise `--race-stdio` — in which case every creature was full-scored.
   */
  raced: boolean;
}

/**
 * Score an entire population in a single `rust_scorer` invocation.
 *
 * Writes every creature in `creatures` to a temporary directory (one file per
 * creature named `<uuid>.json`), spawns the scorer once with `(creatures_dir,
 * data_dir)`, parses the top-level JSON map, and maps each entry back to its
 * in-memory creature via filename stem.
 *
 * The temporary directory and creature files are always cleaned up, even on
 * failure.
 *
 * @throws {BatchScorerError} when the scorer process succeeds but its output
 *   cannot be reconciled with the expected creature set (missing/extra keys,
 *   malformed results, non-JSON stdout). Callers can catch this and decide
 *   whether to abort the generation or retry with the per-creature path.
 */
export async function tryBatchScoreWithRustScorer(
  creatures: readonly Creature[],
  dataDir: string,
  config: RequiredRustScorerConfig,
  costName?: BuiltInCostName,
  racingPolicy?: RacingPolicy,
  outputWeights?: readonly number[],
): Promise<BatchScorerRunResult> {
  if (!config.enabled || !config.batch) {
    return { results: undefined, invocations: 0, raced: false };
  }
  if (creatures.length === 0) {
    return { results: new Map(), invocations: 0, raced: false };
  }

  const probe = await resolveProbeState(config);
  if (!probe.available) {
    return { results: undefined, invocations: 0, raced: false };
  }
  // A weighted request has no WASM path to fall back to, so a binary without
  // `--output-weights` fails loud here rather than below the cost fallback.
  const weightArgs = outputWeightsArgs(probe, outputWeights);
  for (const creature of creatures) {
    assertOutputWeightsMatchOutputs(outputWeights, creature.output);
  }

  // Issue #3928: racing needs the scorer's stdio early-exit surface. A binary
  // without it can only full-score; say so once rather than letting an
  // operator believe a race they configured is running.
  const racing = racingPolicy !== undefined && probe.racingSupported;
  if (racingPolicy !== undefined && !probe.racingSupported && !probe.warned) {
    getLogger().warn(
      `[NEAT-AI] Rust scorer at ${config.binaryPath} does not advertise ` +
        `--race-stdio; racing is disabled and every creature is scored over ` +
        `the whole corpus (NEAT-AI-scorer#308 surface missing).`,
    );
    probe.warned = true;
  }

  // Issue #2745: When a non-MSE cost is configured but the probed binary is
  // too old to support `--cost`, fall back rather than letting the Rust side
  // silently compute MSE and disagree with the TS layer.
  if (
    costName !== undefined && !probe.costSupported && costName !== "MSE"
  ) {
    if (!probe.warned) {
      getLogger().warn(
        `[NEAT-AI] Rust scorer at ${config.binaryPath} does not advertise --cost; ` +
          `falling back to WASM scoring for cost=${costName} (batch mode).`,
      );
      probe.warned = true;
    }
    return { results: undefined, invocations: 0, raced: false };
  }

  // Map each creature to the filename stem used on disk. UUID is the stable,
  // already-assigned identity (makeUUID is idempotent for creatures that
  // already have one).
  const creatureByStem = new Map<string, Creature>();
  for (const creature of creatures) {
    const uuid = creature.uuid ?? CreatureUtil.makeUUID(creature);
    if (creatureByStem.has(uuid)) {
      // Duplicate UUIDs in the input list are a caller bug — Fitness.calculate
      // deduplicates upstream. Failing fast prevents silent stem collisions.
      throw new Error(
        `Batch scorer: duplicate creature UUID in input list: ${uuid}`,
      );
    }
    creatureByStem.set(uuid, creature);
  }

  const expectedStems = Array.from(creatureByStem.keys());
  const runCommand = __getBatchRunner();

  const tmpBase = resolveScorerTmpDir(dataDir);
  const creaturesDir = await Deno.makeTempDir({
    dir: tmpBase,
    prefix: "neat-rust-scorer-batch-",
  });

  try {
    // Write every creature to `<uuid>.json` inside the batch directory.
    // Using the UUID as the stem keeps the reconciliation unambiguous.
    await Promise.all(
      expectedStems.map(async (stem) => {
        const creature = creatureByStem.get(stem)!;
        const path = join(creaturesDir, `${stem}.json`);
        await Deno.writeTextFile(
          path,
          JSON.stringify(creature.exportJSON()),
        );
      }),
    );

    const absoluteCreaturesDir = resolve(Deno.cwd(), creaturesDir);
    const absoluteDataDir = resolve(Deno.cwd(), dataDir);

    // Issue #2745: Prepend `--cost <NAME>` so the Rust scorer computes the
    // same cost as the TS training loop instead of its built-in default.
    const costArgs = costName !== undefined && probe.costSupported
      ? ["--cost", costName]
      : [];
    const flagArgs = [...costArgs, ...weightArgs];
    // Issue #3928: `--race-stdio` turns the invocation into a conversation —
    // the scorer publishes running partial scores and this side answers with
    // the policy's verdict after every chunk.
    const args = racing
      ? [...flagArgs, "--race-stdio", absoluteCreaturesDir, absoluteDataDir]
      : [...flagArgs, absoluteCreaturesDir, absoluteDataDir];

    const result = racing
      ? await getRacingSessionRunner()({
        binaryPath: config.binaryPath,
        args,
        env: buildChildEnv(config.env),
        timeoutMs: config.timeoutMs,
        onChunk: (event) => racingPolicy!.onChunk(event.partials),
      })
      : await runCommand(
        config.binaryPath,
        args,
        {
          env: buildChildEnv(config.env),
          timeoutMs: config.timeoutMs,
        },
      );

    if (!result.success) {
      // Issue #3541: classify before signalling a retryable batch failure — a
      // corrupt dataset fails identically on the per-creature and WASM paths.
      assertNotCorruptDataset(result.stderr, result.code, absoluteDataDir);
      // Issue #3815 / #3871: the failure is escalated unconditionally — there
      // is no per-creature fallback left to reconcile a dead native batch path
      // to a green run. The stderr is carried verbatim; the trimmed log line is
      // what made #3810 so hard to find.
      throw new ScorerStrictError(
        `Rust scorer batch call failed (exit ${result.code}) for ${expectedStems.length} creature(s) in ${absoluteDataDir}`,
        "EXEC_FAILURE",
        { exitCode: result.code, stderr: result.stderr },
      );
    }

    // `reconcileBatchScorerOutput` throws `BatchScorerError` on any parse or
    // key-set mismatch, so missing/extra keys surface as explicit errors per
    // the issue acceptance criteria.
    let reconciled: Map<string, BatchScorerResult>;
    try {
      reconciled = reconcileBatchScorerOutput(result.stdout, expectedStems);
    } catch (error) {
      throw toScorerStrictError(
        error,
        "Rust scorer batch output could not be reconciled",
        "INVALID_OUTPUT",
        result.stderr,
      );
    }

    const byCreature = new Map<Creature, BatchScorerResult>();
    for (const [stem, record] of reconciled) {
      const creature = creatureByStem.get(stem);
      if (!creature) {
        // Defensive — reconcile already rejects extras, so this is unreachable
        // unless the reconciler contract changes.
        throw new BatchScorerError(
          `Batch scorer returned result for unknown stem: ${stem}`,
          "EXTRA_KEYS",
          { extraKeys: [stem] },
        );
      }
      byCreature.set(creature, record);
    }

    return { results: byCreature, invocations: 1, raced: racing };
  } finally {
    try {
      await Deno.remove(creaturesDir, { recursive: true });
    } catch {
      // Ignore cleanup errors — temp dir leak is less bad than masking the
      // underlying failure.
    }
  }
}
