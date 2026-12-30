import type { SquashFindings } from "@architecture/ErrorGuidedStructuralEvolution/SquashAnalysis.ts";

/** Stands in for the native analysis where a test has no real recording. */
export function noSquashes(): Promise<SquashFindings> {
  return Promise.resolve({
    candidates: [],
    harmful: [],
    cutShort: false,
    lines: [],
  });
}
