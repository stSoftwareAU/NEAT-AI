/**
 * Issue #2685 — Producer-step attribution for the WASM compile gate.
 *
 * The producer-side compile gate now threads a `producerStep` label so the
 * single-line warning and the periodic
 * histogram both attribute a bad topology to the step that emitted it.
 *
 * These tests engineer a deterministic gate rejection via the existing
 * `__setProducerCompileGateProbeForTesting` seam and assert that:
 *
 *  - `passesProducerCompileGate` includes `step=...` in its warning line
 *    and records the rejection in the histogram.
 *  - The histogram is flushed as a sorted summary log line.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Creature } from "@creature";
import {
  __getProducerStepHistogramSnapshotForTesting,
  __resetProducerStepHistogramForTesting,
  __setProducerCompileGateProbeForTesting,
  __setProducerStepLogIntervalMsForTesting,
  flushProducerStepHistogram,
  getProducerStep,
  passesProducerCompileGate,
  type ProducerCompileResult,
  setProducerStep,
  withProducerStep,
} from "@wasm/ProducerCompileGuard.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../_initWasm.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

const REJECT_PROBE = (): ProducerCompileResult => ({
  ok: false,
  trapMessage: "test-forced rejection (issue #2685)",
});

function captureLogs(): {
  warnings: string[];
  infos: string[];
  dispose: () => void;
} {
  const warnings: string[] = [];
  const infos: string[] = [];
  const previous = getLogger();
  setLogger({
    debug() {},
    info(...args: unknown[]) {
      infos.push(args.map((a) => String(a)).join(" "));
    },
    warn(...args: unknown[]) {
      warnings.push(args.map((a) => String(a)).join(" "));
    },
    error(...args: unknown[]) {
      warnings.push(args.map((a) => String(a)).join(" "));
    },
  });
  return {
    warnings,
    infos,
    dispose() {
      setLogger(previous);
    },
  };
}

function buildHealthyCreature(): Creature {
  const c = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });
  c.fix();
  return c;
}

Deno.test(
  "Issue #2685: setProducerStep / getProducerStep round-trip and withProducerStep restores the previous label",
  () => {
    setProducerStep(undefined);
    assertEquals(getProducerStep(), undefined);
    setProducerStep("Outer");
    assertEquals(getProducerStep(), "Outer");
    const result = withProducerStep("Inner", () => {
      assertEquals(getProducerStep(), "Inner");
      return 42;
    });
    assertEquals(result, 42);
    assertEquals(getProducerStep(), "Outer");
    setProducerStep(undefined);
  },
);

Deno.test(
  "Issue #2685: passesProducerCompileGate warns with step=... and records a histogram entry",
  async () => {
    await initWasmForTests();
    __resetProducerStepHistogramForTesting();
    const restore = __setProducerCompileGateProbeForTesting(REJECT_PROBE);
    const capture = captureLogs();
    try {
      const healthy = buildHealthyCreature();
      const accepted = withProducerStep(
        "crisprInsertSubgraph",
        () => passesProducerCompileGate(healthy, "CRISPR"),
      );
      assertEquals(accepted, false);
      const warn = capture.warnings.find((w) =>
        w.includes("[CRISPR]") && w.includes("step=crisprInsertSubgraph")
      );
      assert(
        warn !== undefined,
        `expected warn line tagged with step, got: ${
          capture.warnings.join("\n")
        }`,
      );
      const hist = __getProducerStepHistogramSnapshotForTesting();
      assertEquals(hist.get("crisprInsertSubgraph"), 1);
    } finally {
      capture.dispose();
      restore();
      __resetProducerStepHistogramForTesting();
    }
  },
);

Deno.test(
  "Issue #2685: passesProducerCompileGate falls back to producer name in the histogram when no step is set",
  async () => {
    await initWasmForTests();
    __resetProducerStepHistogramForTesting();
    const restore = __setProducerCompileGateProbeForTesting(REJECT_PROBE);
    const capture = captureLogs();
    try {
      const healthy = buildHealthyCreature();
      setProducerStep(undefined);
      const accepted = passesProducerCompileGate(healthy, "Discovery/legacy");
      assertEquals(accepted, false);
      const hist = __getProducerStepHistogramSnapshotForTesting();
      assertEquals(hist.get("Discovery/legacy"), 1);
    } finally {
      capture.dispose();
      restore();
      __resetProducerStepHistogramForTesting();
    }
  },
);

Deno.test(
  "Issue #2685: flushProducerStepHistogram emits a single sorted info line then clears the histogram",
  async () => {
    await initWasmForTests();
    __resetProducerStepHistogramForTesting();
    const restore = __setProducerCompileGateProbeForTesting(REJECT_PROBE);
    // Set a very long interval so auto-flush never fires during the test;
    // we trigger the flush explicitly below to assert the sorted shape.
    const restoreInterval = __setProducerStepLogIntervalMsForTesting(
      60 * 60 * 1000,
    );
    const capture = captureLogs();
    try {
      const healthy = buildHealthyCreature();
      withProducerStep(
        "AddNeuron",
        () => passesProducerCompileGate(healthy, "Mutator"),
      );
      withProducerStep(
        "AddNeuron",
        () => passesProducerCompileGate(healthy, "Mutator"),
      );
      withProducerStep(
        "ModWeight",
        () => passesProducerCompileGate(healthy, "Mutator"),
      );
      flushProducerStepHistogram();
      const summary = capture.infos.find((i) =>
        i.includes("[ProducerCompileGate]") && i.includes("step rejects")
      );
      assert(
        summary !== undefined,
        `expected a summary info line, got: ${capture.infos.join("\n")}`,
      );
      assertStringIncludes(summary, "AddNeuron=2");
      assertStringIncludes(summary, "ModWeight=1");
      // Ensure AddNeuron appears before ModWeight (sorted by frequency).
      const idxAdd = summary.indexOf("AddNeuron=2");
      const idxMod = summary.indexOf("ModWeight=1");
      assert(idxAdd >= 0 && idxMod >= 0 && idxAdd < idxMod);
      const histAfter = __getProducerStepHistogramSnapshotForTesting();
      assertEquals(histAfter.size, 0, "flush must clear the histogram");
    } finally {
      capture.dispose();
      restoreInterval();
      restore();
      __resetProducerStepHistogramForTesting();
    }
  },
);
