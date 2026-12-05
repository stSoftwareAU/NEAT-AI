/** Packed transport for canonical observed-constant folding, without JSON. */
import { WasmError } from "@errors/WasmError.ts";
import { getTracedConstantsIndexedFn } from "@wasm/WasmModuleLoader.ts";

export interface IndexedTracedConstantsRequest {
  input: number;
  output: number;
  /** Includes input neurons; all neuron arrays use the same original indices. */
  biases: Float64Array;
  /** Canonical activation codes: IDENTITY=0, LOGISTIC=6, TANH=7. */
  squashes: Uint8Array;
  from: Uint32Array;
  to: Uint32Array;
  weights: Float64Array;
  indices: Uint32Array;
  values: Float64Array;
}

export interface IndexedTracedConstantsResult {
  neurons: { index: number; bias: number }[];
  /** Zero-copy packet view: [original edge index, new from index, new to index]. */
  synapseTriples: Float64Array;
  records: {
    index: number;
    constantOutput: number;
    biasFoldTargets: number[];
  }[];
}

/** Fold through the same Rust engine as the UUID-based public adapter. */
export function foldTracedConstantsIndexed(
  request: IndexedTracedConstantsRequest,
): IndexedTracedConstantsResult {
  for (const count of [request.input, request.output]) {
    if (!Number.isSafeInteger(count) || count < 0 || count > 0xFFFF_FFFF) {
      throw new WasmError(
        "Indexed constant-fold dimensions must be uint32 integers",
        "INVALID_REQUEST",
      );
    }
  }
  const fold = getTracedConstantsIndexedFn();
  if (!fold) {
    throw new WasmError(
      "WASM fold_traced_constants_indexed is unavailable",
      "MODULE_NOT_LOADED",
    );
  }
  let packet: Float64Array;
  try {
    packet = fold(
      request.input,
      request.output,
      request.biases,
      request.squashes,
      request.from,
      request.to,
      request.weights,
      request.indices,
      request.values,
    );
  } catch (cause) {
    throw new WasmError(
      `Core observed-constant folding refused: ${String(cause)}`,
      "INVALID_REQUEST",
      {
        cause: cause instanceof Error ? cause : new Error(String(cause)),
      },
    );
  }
  let cursor = 0;
  const number = (): number => {
    const value = packet[cursor++];
    if (!Number.isFinite(value)) {
      throw new WasmError(
        "Malformed indexed constant-fold response",
        "INVALID_REQUEST",
      );
    }
    return value;
  };
  const integer = (limit: number): number => {
    const value = number();
    if (!Number.isSafeInteger(value) || value < 0 || value > limit) {
      throw new WasmError(
        "Invalid indexed constant-fold response index",
        "INVALID_REQUEST",
      );
    }
    return value;
  };
  const neuronCount = integer(request.biases.length);
  const edgeCount = integer(request.weights.length);
  const recordCount = integer(request.indices.length);
  const neurons = Array.from({ length: neuronCount }, () => ({
    index: integer(request.biases.length - 1),
    bias: number(),
  }));
  const edgeEnd = cursor + edgeCount * 3;
  if (edgeEnd > packet.length) {
    throw new WasmError("Truncated indexed edge response", "INVALID_REQUEST");
  }
  const synapseTriples = packet.subarray(cursor, edgeEnd);
  for (let offset = 0; offset < synapseTriples.length; offset += 3) {
    const edge = synapseTriples[offset];
    const from = synapseTriples[offset + 1];
    const to = synapseTriples[offset + 2];
    if (
      !Number.isSafeInteger(edge) || edge < 0 ||
      edge >= request.weights.length ||
      !Number.isSafeInteger(from) || from < 0 || from >= neuronCount ||
      !Number.isSafeInteger(to) || to < 0 || to >= neuronCount
    ) {
      throw new WasmError(
        "Invalid indexed constant-fold edge response",
        "INVALID_REQUEST",
      );
    }
  }
  cursor = edgeEnd;
  const records = Array.from({ length: recordCount }, () => {
    const index = integer(request.biases.length - 1);
    const constantOutput = number();
    const count = integer(request.biases.length);
    const biasFoldTargets = Array.from(
      { length: count },
      () => integer(request.biases.length - 1),
    );
    return { index, constantOutput, biasFoldTargets };
  });
  if (cursor !== packet.length) {
    throw new WasmError(
      "Trailing indexed constant-fold response values",
      "INVALID_REQUEST",
    );
  }
  return { neurons, synapseTriples, records };
}
