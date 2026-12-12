/**
 * Tests for `chooseDiscoveryCompleteOutcome` (Issue #2737).
 *
 * The mapping picks the `discovery_complete` event's `outcome` label from a
 * minimal projection of `DiscoverResult`. The critical guarantee is that a
 * heap-driven analysis-extension abort surfaces as `"heap_critical_skip"`,
 * not the catch-all `"no_change"` — otherwise callers cannot tell a
 * memory-pressure skip apart from a clean "found nothing" run.
 *
 * Issue #4245: a skipped or cut-short analysis phase (the result's
 * `analysisOutcome` is present and not `completed`) with no improvement is
 * reported as `"analysis_incomplete"`, not `"no_change"`.
 */
import { assertEquals } from "@std/assert";
import { chooseDiscoveryCompleteOutcome } from "@neat/DiscoveryOutcome.ts";
import type { DiscoveryAnalysisOutcome } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";

Deno.test("chooseDiscoveryCompleteOutcome: no inputs → no_change", () => {
  assertEquals(chooseDiscoveryCompleteOutcome({}), "no_change");
});

Deno.test(
  "chooseDiscoveryCompleteOutcome: improvedCreature present → improved",
  () => {
    assertEquals(
      chooseDiscoveryCompleteOutcome({ improvedCreature: { foo: "bar" } }),
      "improved",
    );
  },
);

Deno.test(
  "chooseDiscoveryCompleteOutcome: heap abort wins over no improvement → heap_critical_skip",
  () => {
    assertEquals(
      chooseDiscoveryCompleteOutcome({
        heapAbortedAtExtensionBoundary: true,
      }),
      "heap_critical_skip",
    );
  },
);

Deno.test(
  "chooseDiscoveryCompleteOutcome: heap abort wins over improvedCreature → heap_critical_skip",
  () => {
    // In practice DataRecorder will not set both fields, but the helper
    // must defend the precedence so a stale `improvedCreature` from a
    // previous run cannot mask a memory-pressure skip.
    assertEquals(
      chooseDiscoveryCompleteOutcome({
        heapAbortedAtExtensionBoundary: true,
        improvedCreature: { foo: "bar" },
      }),
      "heap_critical_skip",
    );
  },
);

Deno.test(
  "chooseDiscoveryCompleteOutcome: heapAbortedAtExtensionBoundary=false preserves the regular precedence",
  () => {
    assertEquals(
      chooseDiscoveryCompleteOutcome({
        heapAbortedAtExtensionBoundary: false,
        improvedCreature: { foo: "bar" },
      }),
      "improved",
    );
    assertEquals(
      chooseDiscoveryCompleteOutcome({
        heapAbortedAtExtensionBoundary: false,
      }),
      "no_change",
    );
  },
);

Deno.test("chooseDiscoveryCompleteOutcome: every cut-short analysisOutcome without an improvement → analysis_incomplete", () => {
  const cutShort: ReadonlyArray<DiscoveryAnalysisOutcome> = [
    "heap-aborted",
    "stalled",
    "analysis-timeout",
    "skipped-max-neurons",
    "native-analysis-unavailable",
    "native-analysis-partial",
    "skipped-discovery-unavailable",
    "skipped-recording-failed",
    "skipped-record-coverage",
    "skipped-heap-critical",
  ];
  for (const analysisOutcome of cutShort) {
    assertEquals(
      chooseDiscoveryCompleteOutcome({ analysisOutcome }),
      "analysis_incomplete",
      `analysisOutcome "${analysisOutcome}" should be analysis_incomplete`,
    );
  }
});

Deno.test("chooseDiscoveryCompleteOutcome: analysisOutcome completed without an improvement → no_change", () => {
  assertEquals(
    chooseDiscoveryCompleteOutcome({ analysisOutcome: "completed" }),
    "no_change",
  );
});

Deno.test("chooseDiscoveryCompleteOutcome: improvedCreature wins over a cut-short analysisOutcome → improved", () => {
  for (
    const analysisOutcome of [
      "analysis-timeout",
      "native-analysis-partial",
    ] as const
  ) {
    assertEquals(
      chooseDiscoveryCompleteOutcome({
        analysisOutcome,
        improvedCreature: { foo: "bar" },
      }),
      "improved",
      `analysisOutcome "${analysisOutcome}" with an improvement should be improved`,
    );
  }
});

Deno.test("chooseDiscoveryCompleteOutcome: heap label wins over skipped-heap-critical analysisOutcome → heap_critical_skip", () => {
  assertEquals(
    chooseDiscoveryCompleteOutcome({
      heapAbortedAtExtensionBoundary: true,
      analysisOutcome: "skipped-heap-critical",
    }),
    "heap_critical_skip",
  );
});
