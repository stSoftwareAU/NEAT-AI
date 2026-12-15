/**
 * @module
 *
 * The bridge to NEAT-AI-core's `compact_creature` (Issue #4196).
 *
 * NEAT-AI-core's `compact_creature` runs the whole compaction pipeline — the
 * safe rules in the order of NEAT-AI's `buildSafeCompact`, the aggressive prune,
 * the post-prune cleanup, and the trace-dependent unused-neuron removal — behind
 * one entry point (core issue #779; the rule order is in core's
 * `docs/research/compaction-native-api.md`). This module is the one adapter the
 * compact, simplify, unused and variant paths route through. It sends a
 * {@link CoreCompactRequest}
 * as JSON and reads core's answer back into typed records.
 *
 * ```mermaid
 * flowchart LR
 *   C["compact / simplify /<br/>unused / variants"] --> A["coreCompactCreature<br/>(this adapter)"]
 *   A -->|"JSON request"| W["WASM compact_creature"]
 *   W --> R["core — passes, cleanup,<br/>canonical validation"]
 *   R -->|"JSON response"| A
 *   A --> M["retain carried metadata<br/>and core tag unions"]
 *   M --> C
 * ```
 *
 * `Creature.compact()`, `compactVariants()`, `compactUnused()` and `simplify()`
 * dispatch here. The live bundle must supply every requested mode; there is no
 * TypeScript rewrite fallback.
 *
 * ## What this layer owns, and what it must not
 *
 * It owns the wire shape. It does **not** decide whether a request is
 * well-formed: core refuses a malformed request, and the adapter reports that as
 * a bridge fault rather than duplicating the rule. It does not decide what may
 * be compacted either — core owns that.
 *
 * ## Fail loud, never skip
 *
 * An unavailable bundle throws a {@link WasmError}. So does an answer that is
 * not a response, a `malformed` failure, and a success that is missing or
 * ill-typed — including one whose `provenance.mode` differs from the mode that
 * was requested. A refusal core *understood* comes back as a
 * {@link CoreCompactRefusal}, which the caller reads as "no change". The input
 * creature is never returned as if compaction had succeeded.
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { Creature } from "../Creature.ts";
import { WasmError } from "@errors/WasmError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import {
  getCompactCreatureFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";
import {
  asRecord,
  callPrune,
  callRewrite,
  describe,
  type PruneRefusal,
  type PruneSynapseKey,
  readRewriteResponse,
  requiredNumber,
  requiredRecords,
  requiredString,
  requiredStrings,
  restoreCarriedMetadata,
  type WireContext,
} from "@wasm/WasmPruneShared.ts";

/** The modes exposed by core's canonical compaction entry point. */
export type CoreCompactMode =
  | "safe"
  | "aggressive"
  | "postPrune"
  | "traceDependent"
  | "tracedConstants"
  | "simplify"
  | "mergeDuplicates"
  | "cleanupOrphans"
  | "removeHidden"
  | "exactZero";

/** An observed constant supplied by the caller's training-data analysis. */
export interface TracedConstant {
  uuid: string;
  constantOutput: number;
}

/** The canonical engine's record of one constant it folded. */
export interface TracedConstantFoldRecord extends TracedConstant {
  biasFoldTargets: string[];
}

/** The activation statistics core reads for one candidate. */
export interface CoreCompactActivationTrace {
  count: number;
  maximumActivation: number;
  minimumActivation: number;
  totalActivation?: number;
}

/** One candidate neuron the trace-dependent pass may remove. */
export interface CoreCompactCandidate {
  /** `null` when the candidate has no recorded trace. */
  trace: CoreCompactActivationTrace | null;
  newbornGraceRemaining: number;
}

/**
 * A unity constant and its slot: sent in a `traceDependent` request's
 * `unitySlots`, and reported back as `unityConstant` when a removal added one.
 */
export interface CoreCompactUnitySlot {
  uuid: string;
  slot: number;
}

/**
 * The block a `traceDependent` request carries. Core refuses the request as
 * malformed when it is absent in that mode, or present in any other.
 */
export interface CoreCompactTraceDependent {
  candidates: CoreCompactCandidate[];
  shuffled: number[];
  plankConstant: number;
  unitySlots: CoreCompactUnitySlot[];
  unityUuid: string;
}

/**
 * A `compact_creature` request, in the wire shape core parses. `weightThreshold`
 * and `frozenSynapses` belong to aggressive mode and `traceDependent` to
 * traceDependent mode; `probeSynapses` belongs to `exactZero` mode. Core
 * rejects a request that sets them elsewhere.
 */
export interface CoreCompactRequest {
  creature: CreatureExport;
  mode: CoreCompactMode;
  feedbackLoop?: boolean;
  weightThreshold?: number;
  frozenSynapses?: PruneSynapseKey[];
  traceDependent?: CoreCompactTraceDependent;
  constants?: TracedConstant[];
  selectionDraw?: number;
  neuronUUID?: string;
  mcmc?: { temperature: number; draws: number[] };
  probeSynapses?: CoreCompactProbeSynapse[];
}

/**
 * One caller-marked temporary probe edge for `exactZero` mode (core Issue
 * #967): matched by its `(from, to, type)` triple; a key without `type`
 * matches only untyped edges, and a key matching no edge is ignored.
 */
export interface CoreCompactProbeSynapse {
  fromUUID: string;
  toUUID: string;
  type?: string;
}

/** One compaction rule core applied, as core reported it. */
export interface CoreCompactStep {
  /** Core's name for the rule, e.g. `"complementBypass"`. */
  rule: string;
  /** Wire UUIDs of the neurons the rule removed. */
  removedNeurons: string[];
  /** How many neurons the rule rescaled rather than removed. */
  rescaledNeurons: number;
  /** Synapse count before the rule ran. */
  synapsesBefore: number;
  /** Synapse count after the rule ran. */
  synapsesAfter: number;
}

/** A request core understood and refused. The creature is unchanged. */
export type CoreCompactRefusal = PruneRefusal;

/** A compaction core applied, or one it found nothing to do for. */
export interface CoreCompactSuccess {
  ok: true;
  /** `"changed"` when a rule applied, `"noOp"` when none did. */
  outcome: "changed" | "noOp";
  /** The compacted creature, parsed from core's answer. Never the input. */
  creature: CreatureExport;
  steps: CoreCompactStep[];
  /** Neuron count before compaction. */
  oldNeurons: number;
  /**
   * How many fixed-point pipeline passes core ran (core Issue #894). Omitted
   * when the answer does not report one.
   */
  passes?: number;
  provenance: {
    /** The mode core ran — always the mode that was requested. */
    mode: CoreCompactMode;
    /**
     * The source revision core reports for its compaction contract, passed
     * through as given. In core's recorded answers this is the NEAT-AI commit
     * the frozen TypeScript oracle was captured from (`60d6b4e5`), not the
     * core revision that answered.
     */
    sourceRevision: string;
    /** The core crate version, when core reports one. */
    crateVersion?: string;
  };
  /** The unity constant a `traceDependent` rewrite reserved, when it did. */
  unityConstant?: CoreCompactUnitySlot;
  records?: TracedConstantFoldRecord[];
  merged?: number;
  removed?: number;
  converted?: number;
}

/**
 * Read the unity slot core reports, refusing anything that is not one rather
 * than returning a slot with a missing uuid.
 */
function readUnitySlot(
  value: unknown,
  where: string,
  ctx: WireContext,
): CoreCompactUnitySlot {
  const record = asRecord(value);
  if (!record) {
    throw new WasmError(
      `${ctx.exportName} sent ${where} as ${typeof value}, not a record: ` +
        describe(ctx.answer),
      "INVALID_REQUEST",
    );
  }
  return {
    uuid: requiredString(record, "uuid", where, ctx),
    slot: requiredNumber(record, "slot", where, ctx),
  };
}

/**
 * Read the success half of a response, refusing anything under-specified.
 *
 * `requestedMode` is what the request asked for. Core echoing a different mode
 * means the answer is not for this request, so it is refused rather than
 * trusted.
 */
function readSuccess(
  response: Record<string, unknown>,
  ctx: WireContext,
  requestedMode: CoreCompactMode,
): CoreCompactSuccess {
  const creature = asRecord(response.creature) as CreatureExport | null;
  if (!creature) {
    throw new WasmError(
      `${ctx.exportName} reported a successful compaction with no creature: ` +
        describe(ctx.answer),
      "INVALID_REQUEST",
    );
  }
  if (!Array.isArray(creature.neurons) || !Array.isArray(creature.synapses)) {
    throw new WasmError(
      `${ctx.exportName} reported a compaction whose creature has no neurons ` +
        `or synapses array: ${describe(ctx.answer)}`,
      "INVALID_REQUEST",
    );
  }

  const outcome = response.outcome;
  if (outcome !== "changed" && outcome !== "noOp") {
    throw new WasmError(
      `${ctx.exportName} reported an outcome of ${String(outcome)}, not ` +
        `"changed" or "noOp": ${describe(ctx.answer)}`,
      "INVALID_REQUEST",
    );
  }

  const provenance = asRecord(response.provenance);
  if (!provenance) {
    throw new WasmError(
      `${ctx.exportName} reported a compaction with no provenance: ` +
        describe(ctx.answer),
      "INVALID_REQUEST",
    );
  }
  if (provenance.mode !== requestedMode) {
    throw new WasmError(
      `${ctx.exportName} answered in mode ${String(provenance.mode)}, but ` +
        `${requestedMode} was requested: ${describe(ctx.answer)}`,
      "INVALID_REQUEST",
    );
  }

  return {
    ok: true,
    outcome,
    creature,
    steps: requiredRecords(response.steps, "steps", ctx).map((step, i) => ({
      rule: requiredString(step, "rule", `steps[${i}]`, ctx),
      removedNeurons: requiredStrings(
        step.removedNeurons,
        `steps[${i}].removedNeurons`,
        ctx,
      ),
      rescaledNeurons: requiredNumber(
        step,
        "rescaledNeurons",
        `steps[${i}]`,
        ctx,
      ),
      synapsesBefore: requiredNumber(
        step,
        "synapsesBefore",
        `steps[${i}]`,
        ctx,
      ),
      synapsesAfter: requiredNumber(step, "synapsesAfter", `steps[${i}]`, ctx),
    })),
    oldNeurons: requiredNumber(response, "oldNeurons", "response", ctx),
    passes: typeof response.passes === "number" ? response.passes : undefined,
    provenance: {
      mode: requestedMode,
      sourceRevision: requiredString(
        provenance,
        "sourceRevision",
        "provenance",
        ctx,
      ),
      crateVersion: typeof provenance.crateVersion === "string"
        ? provenance.crateVersion
        : undefined,
    },
    unityConstant: response.unityConstant === undefined
      ? undefined
      : readUnitySlot(response.unityConstant, "unityConstant", ctx),
    merged: requestedMode === "mergeDuplicates"
      ? requiredNumber(response, "merged", "response", ctx)
      : undefined,
    removed: requestedMode === "cleanupOrphans"
      ? requiredNumber(response, "removed", "response", ctx)
      : undefined,
    converted: requestedMode === "cleanupOrphans"
      ? requiredNumber(response, "converted", "response", ctx)
      : undefined,
    records: requestedMode === "tracedConstants"
      ? requiredRecords(response.records, "records", ctx).map((
        record,
        index,
      ) => ({
        uuid: requiredString(record, "uuid", `records[${index}]`, ctx),
        constantOutput: requiredNumber(
          record,
          "constantOutput",
          `records[${index}]`,
          ctx,
        ),
        biasFoldTargets: requiredStrings(
          record.biasFoldTargets,
          `records[${index}].biasFoldTargets`,
          ctx,
        ),
      }))
      : undefined,
  };
}

/**
 * Compact one creature through NEAT-AI-core.
 *
 * @param request The request, in the wire shape core parses. It is read, never
 *   mutated — the compacted creature comes back as a new export.
 * @param compactFn Injectable for testing an unavailable or misbehaving bundle;
 *   defaults to the loader's own pointer.
 * @param loadError Injectable for the same reason; defaults to the loader's
 *   recorded failure.
 * @returns The compacted creature and its steps, or core's refusal.
 * @throws {WasmError} When the bundle is unavailable (`MODULE_NOT_LOADED`), or
 *   when the payload never reached the compaction or core's answer is not one
 *   this bridge can trust (`INVALID_REQUEST`).
 */
export function coreCompactCreature(
  request: CoreCompactRequest,
  compactFn: ((request: string) => string) | null = getCompactCreatureFn(),
  loadError: Error | null = getWasmLoadError(),
): CoreCompactSuccess | CoreCompactRefusal {
  return callPrune(
    "compact_creature",
    "a neuron or synapse",
    compactFn,
    loadError,
    request.creature,
    () => request,
    (response, ctx) => readSuccess(response, ctx, request.mode ?? "safe"),
    // Narrow graph operations own frozen/tag fields, including intentional
    // metadata changes on conversion. Never resurrect removed fields.
    !["cleanupOrphans", "removeHidden", "mergeDuplicates"].includes(
      request.mode,
    ),
  );
}

/**
 * Fold caller-observed constant neurons through the shared Rust engine.
 * The caller owns the observations; core owns every structural rewrite.
 * A refusal throws and leaves the input untouched.
 */
export function foldTracedConstants(
  creature: CreatureExport,
  constants: TracedConstant[],
): { creature: CreatureExport; records: TracedConstantFoldRecord[] } {
  const result = coreCompactCreature({
    creature,
    mode: "tracedConstants",
    constants,
  });
  if (!result.ok) {
    throw new TopologyError(
      `Rust traced-constant compaction refused (${result.reason}): ${result.message}`,
      "INVALID_STATE",
    );
  }
  return { creature: result.creature, records: result.records! };
}

/** One safe pass, followed by an aggressive candidate from that same floor. */
export interface CoreCompactVariantsSuccess {
  ok: true;
  safe: CoreCompactSuccess;
  aggressive: CoreCompactSuccess | CoreCompactRefusal;
}

export type CoreCompactVariantsRequest = Omit<CoreCompactRequest, "mode"> & {
  mode: "variants";
};

export function coreCompactVariants(
  request: CoreCompactVariantsRequest,
  compactFn: ((request: string) => string) | null = getCompactCreatureFn(),
  loadError: Error | null = getWasmLoadError(),
): CoreCompactVariantsSuccess | CoreCompactRefusal {
  return callRewrite(
    "compact_creature",
    "compaction variants",
    compactFn,
    loadError,
    () => request,
    (response, ctx) => {
      const decode = (mode: "safe" | "aggressive") =>
        readRewriteResponse(response[mode], ctx, (answer, innerCtx) => {
          const candidate = readSuccess(answer, innerCtx, mode);
          restoreCarriedMetadata(request.creature, candidate.creature);
          return candidate;
        });
      const safe = decode("safe");
      if (!safe.ok) {
        throw new WasmError(
          "Successful variants response contains no safe result",
          "INVALID_REQUEST",
        );
      }
      return { ok: true, safe, aggressive: decode("aggressive") };
    },
  );
}

/**
 * Finalise a creature's exact-zero edges through core's narrow `exactZero`
 * mode (core Issue #967; NEAT-AI #4266) — the single owner of exact-zero
 * finalisation in NEAT-AI. No weight, prune, role or orphan logic lives here:
 * core runs the narrow zero-weight prune (f32-underflow weights count as exact
 * zero) and the Issue #894 fixed-point orphan cleanup, fabricates no edge
 * (Issue #908), and keeps the `memetic` record.
 *
 * `probes` are caller-marked temporary edges — optimiser alignment probes the
 * caller declares removable. A marked untyped edge still at zero is removed
 * even where the last-inbound guard would keep it; the aggregate and `IF`
 * role guards still apply. A probe key matching no edge is ignored.
 *
 * A refusal throws a {@link TopologyError} naming core's reason — the creature
 * is never passed on as if it had been finalised. There is no fallback.
 */

/**
 * Finalise an export and answer the finalised creature as a new export.
 *
 * A `noOp` answer returns the input export unchanged, byte for byte.
 *
 * @param compactFn Injectable for testing an unavailable or misbehaving
 *   bundle; defaults to the loader's own pointer.
 * @param loadError Injectable for the same reason; defaults to the loader's
 *   recorded failure.
 * @throws {TopologyError} When core refuses the creature.
 * @throws {WasmError} When the bundle is unavailable or the answer is not one
 *   this bridge can trust.
 */
export function finaliseExactZeroExport(
  creature: CreatureExport,
  probes: CoreCompactProbeSynapse[] = [],
  compactFn: ((request: string) => string) | null = getCompactCreatureFn(),
  loadError: Error | null = getWasmLoadError(),
): CreatureExport {
  const request: CoreCompactRequest = {
    creature,
    mode: "exactZero",
  };
  if (probes.length > 0) request.probeSynapses = probes;
  const result = coreCompactCreature(request, compactFn, loadError);
  if (!result.ok) {
    throw new TopologyError(
      `Rust exact-zero finalisation refused (${result.reason}): ${result.message}`,
      "INVALID_STATE",
    );
  }
  return result.outcome === "noOp" ? creature : result.creature;
}

/**
 * Finalise a live creature in place.
 *
 * A `noOp` answer keeps the creature untouched. A `changed` answer reloads it
 * through {@link Creature.loadFrom}, which discards the incoming
 * creature-level `uuid` (so the first `makeUUID` recomputes it) while
 * preserving `semanticVersion` and tags.
 *
 * @param compactFn Injectable for testing an unavailable or misbehaving
 *   bundle; defaults to the loader's own pointer.
 * @param loadError Injectable for the same reason; defaults to the loader's
 *   recorded failure.
 * @throws {TopologyError} When core refuses the creature.
 * @throws {WasmError} When the bundle is unavailable or the answer is not one
 *   this bridge can trust.
 */
export function finaliseExactZero(
  creature: Creature,
  probes: CoreCompactProbeSynapse[] = [],
  compactFn: ((request: string) => string) | null = getCompactCreatureFn(),
  loadError: Error | null = getWasmLoadError(),
): void {
  const request: CoreCompactRequest = {
    creature: creature.exportJSON(),
    mode: "exactZero",
  };
  if (probes.length > 0) request.probeSynapses = probes;
  const result = coreCompactCreature(request, compactFn, loadError);
  if (!result.ok) {
    throw new TopologyError(
      `Rust exact-zero finalisation refused (${result.reason}): ${result.message}`,
      "INVALID_STATE",
    );
  }
  if (result.outcome === "changed") {
    creature.loadFrom(result.creature, false, "exactZero:finalise");
  }
}
