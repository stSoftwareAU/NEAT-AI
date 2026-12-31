/**
 * How big the heap of V8 may become.
 *
 * @module
 */

import v8 from "node:v8";

/** The limit of the old space in bytes (Issue #3410), or 0 when V8 cannot tell. */
export function readHeapSizeLimit(): number {
  try {
    const limit = v8.getHeapStatistics().heap_size_limit;
    return Number.isFinite(limit) && limit > 0 ? limit : 0;
  } catch {
    return 0;
  }
}
