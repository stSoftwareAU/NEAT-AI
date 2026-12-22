/**
 * @module
 *
 * The wire to NEAT-AI-core's frozen structure rule and refit lever (Issue
 * #4338).
 *
 * Core's `check_frozen_structure` decides whether an edit kept a creature's
 * frozen parts in place, and `refit_frozen` moves one frozen bias or weight on
 * purpose. This layer owns the JSON envelope and nothing else: it does not
 * decide what "in place" means or which target a refit names, because a second
 * opinion here would be the shadow implementation the migration to core is
 * removing.
 *
 * A bundle without either export, an answer that is not a response, or a
 * `malformed` failure is a bridge fault and throws {@link WasmError}. A
 * violation or refusal core understood comes back as data.
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { SynapseRole } from "@architecture/SynapseKey.ts";
import { WasmError } from "@errors/WasmError.ts";
import {
  getCheckFrozenStructureFn,
  getRefitFrozenFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";
import { requireWasm } from "@wasm/WasmTopologyOps.ts";

/** The single frozen value to refit, named by export UUIDs. */
export type CoreFrozenRefitTarget =
  | { kind: "bias"; neuron: string }
  | { kind: "weight"; from: string; to: string; type?: SynapseRole };

/** Why core refused a refit it understood. */
export type CoreFrozenRefitReason =
  | "NOT_FOUND"
  | "NO_SUCH_NEURON"
  | "AMBIGUOUS"
  | "NOT_FROZEN"
  | "NON_FINITE";

/** Core's answer to one refit. */
export type CoreFrozenRefitResult =
  | { ok: true; creature: CreatureExport }
  | { ok: false; reason: CoreFrozenRefitReason; message: string };

interface FailureJson {
  reason?: unknown;
  message?: unknown;
  malformed?: unknown;
}

interface ResponseJson {
  ok?: unknown;
  violation?: { kind?: unknown; message?: unknown };
  creature?: unknown;
  failure?: FailureJson;
}

function call(
  fn: ((request: string) => string) | null,
  name: string,
  request: unknown,
): ResponseJson {
  const exported = requireWasm(
    fn,
    name,
    getWasmLoadError(),
    "WasmFrozenStructure",
  );
  let raw: string;
  try {
    raw = exported(JSON.stringify(request));
  } catch (cause) {
    throw new WasmError(
      `Core ${name} trapped: ${String(cause)}`,
      "INVALID_REQUEST",
      { cause: cause instanceof Error ? cause : new Error(String(cause)) },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new WasmError(
      `Core ${name} answered with something that is not JSON`,
      "INVALID_REQUEST",
      { cause: cause instanceof Error ? cause : new Error(String(cause)) },
    );
  }
  if (
    parsed === null || typeof parsed !== "object" ||
    typeof (parsed as ResponseJson).ok !== "boolean"
  ) {
    throw new WasmError(
      `Core ${name} answered without an ok flag`,
      "INVALID_REQUEST",
    );
  }
  const response = parsed as ResponseJson;
  if (response.failure?.malformed === true) {
    throw new WasmError(
      `Core ${name} could not read the request: ${
        String(response.failure.message)
      }`,
      "INVALID_REQUEST",
    );
  }
  return response;
}

/**
 * Asks core whether `after` keeps the frozen parts of `before` in place.
 *
 * @param requirePresent - When false, a frozen part missing from `after` is
 *   allowed; one that is present must still be intact.
 * @returns Core's message for the first broken frozen part, or `undefined`
 *   when every frozen part is in place.
 */
export function coreFrozenStructureViolation(
  before: CreatureExport,
  after: CreatureExport,
  requirePresent: boolean,
): string | undefined {
  const response = call(
    getCheckFrozenStructureFn(),
    "check_frozen_structure",
    { before, after, requirePresent },
  );
  if (response.ok) return undefined;
  const message = response.violation?.message;
  if (typeof message !== "string") {
    throw new WasmError(
      "Core check_frozen_structure refused without naming the violation",
      "INVALID_REQUEST",
    );
  }
  return message;
}

const REFIT_REASONS: ReadonlySet<string> = new Set<CoreFrozenRefitReason>([
  "NOT_FOUND",
  "NO_SUCH_NEURON",
  "AMBIGUOUS",
  "NOT_FROZEN",
  "NON_FINITE",
]);

/**
 * Asks core to replace one frozen bias or weight of `creature` with `value`.
 *
 * @returns The refitted creature, or the refusal core understood.
 */
export function coreRefitFrozen(
  creature: CreatureExport,
  target: CoreFrozenRefitTarget,
  value: number,
): CoreFrozenRefitResult {
  const response = call(getRefitFrozenFn(), "refit_frozen", {
    creature,
    target,
    value,
  });
  if (response.ok) {
    if (response.creature === null || typeof response.creature !== "object") {
      throw new WasmError(
        "Core refit_frozen answered ok without a creature",
        "INVALID_REQUEST",
      );
    }
    return { ok: true, creature: response.creature as CreatureExport };
  }
  const reason = response.failure?.reason;
  const message = response.failure?.message;
  if (
    typeof reason !== "string" || !REFIT_REASONS.has(reason) ||
    typeof message !== "string"
  ) {
    throw new WasmError(
      `Core refit_frozen refused with an unknown reason: ${String(reason)}`,
      "INVALID_REQUEST",
    );
  }
  return { ok: false, reason: reason as CoreFrozenRefitReason, message };
}
