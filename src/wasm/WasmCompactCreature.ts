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
 * compact, simplify, unused and variant paths will route through once they
 * switch. It sends a {@link CoreCompactRequest}
 * as JSON and reads core's answer back into typed records.
 *
 * ```mermaid
 * flowchart LR
 *   C["compact / simplify /<br/>unused / variants"] --> A["coreCompactCreature<br/>(this adapter)"]
 *   A -->|"JSON request"| W["WASM compact_creature"]
 *   W --> R["core — passes, cleanup,<br/>canonical validation"]
 *   R -->|"JSON response"| A
 *   A --> M["restore tags / frozen<br/>core does not model"]
 *   M --> C
 * ```
 *
 * Not routed yet: `Creature.compact()`, `compactVariants()` and `compactUnused`
 * still run the TypeScript passes; #4196 switches them once full behavioural
 * parity is established. The pinned released bundle exports `compact_creature`
 * and its real answers are checked against the recorded native fixtures.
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
import { WasmError } from "@errors/WasmError.ts";
import {
  getCompactCreatureFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";
import {
  asRecord,
  callPrune,
  describe,
  type PruneRefusal,
  type PruneSynapseKey,
  requiredNumber,
  requiredRecords,
  requiredString,
  requiredStrings,
  type WireContext,
} from "@wasm/WasmPruneShared.ts";

/** The four modes core's `compact_creature` accepts. */
export type CoreCompactMode =
  | "safe"
  | "aggressive"
  | "postPrune"
  | "traceDependent";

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
  reconnectDraws: number[];
}

/**
 * A `compact_creature` request, in the wire shape core parses. `weightThreshold`
 * and `frozenSynapses` belong to aggressive mode and `traceDependent` to
 * traceDependent mode; core rejects a request that sets them elsewhere.
 */
export interface CoreCompactRequest {
  creature: CreatureExport;
  mode: CoreCompactMode;
  feedbackLoop?: boolean;
  weightThreshold?: number;
  frozenSynapses?: PruneSynapseKey[];
  traceDependent?: CoreCompactTraceDependent;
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
    (response, ctx) => readSuccess(response, ctx, request.mode),
  );
}
