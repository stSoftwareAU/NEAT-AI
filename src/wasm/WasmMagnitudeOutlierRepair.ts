/**
 * WASM transport for core's graduated magnitude repair (Issue #4340).
 * Candidate filtering, repair frequency and seeded random draws stay with
 * ModWeight and ModBias; core owns the decade step and weighted selection.
 */
import { WasmError } from "@errors/WasmError.ts";
import {
  getPickOutlierFn,
  getShrinkOutlierFn,
} from "@wasm/WasmModuleLoader.ts";
import { requireWasm } from "@wasm/WasmTopologyOps.ts";

/** One sign-preserving decade towards a positive, finite limit. */
export function shrinkOutlier(
  value: number,
  limit: number,
  shrinkFn: ReturnType<typeof getShrinkOutlierFn> = getShrinkOutlierFn(),
): number {
  const shrink = requireWasm(
    shrinkFn,
    "shrinkOutlier",
    undefined,
    "WasmMagnitudeOutlierRepair",
  );
  try {
    return shrink(value, limit);
  } catch (cause) {
    throw new WasmError(
      `Core outlier step refused: ${String(cause)}`,
      "INVALID_REQUEST",
      { cause },
    );
  }
}

/** Pick a finite outlier by decades remaining, using the host's draw in [0, 1). */
export function pickOutlier(
  values: readonly number[],
  limit: number,
  draw: number,
  pickFn: ReturnType<typeof getPickOutlierFn> = getPickOutlierFn(),
): number {
  const pick = requireWasm(
    pickFn,
    "pickOutlier",
    undefined,
    "WasmMagnitudeOutlierRepair",
  );
  try {
    return pick(new Float64Array(values), limit, draw);
  } catch (cause) {
    throw new WasmError(
      `Core outlier pick refused: ${String(cause)}`,
      "INVALID_REQUEST",
      { cause },
    );
  }
}
