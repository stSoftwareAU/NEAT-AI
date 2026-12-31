/**
 * @module
 *
 * The wire to NEAT-AI-core's `refit_frozen`, which moves one frozen bias or
 * weight on purpose (Issue #4338). This layer only packs the request and
 * unpacks the answer. Core decides which value a request names.
 *
 * A bundle without the export, an answer that is not a response, or a
 * `malformed` failure throws {@link WasmError}. A refusal that core understood
 * comes back as data.
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { SynapseRole } from "@architecture/SynapseKey.ts";
import { WasmError } from "@errors/WasmError.ts";
import { getRefitFrozenFn, getWasmLoadError } from "@wasm/WasmModuleLoader.ts";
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
