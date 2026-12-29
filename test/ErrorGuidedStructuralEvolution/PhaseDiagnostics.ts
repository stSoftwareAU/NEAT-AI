import { assertEquals } from "@std/assert";

import { PhaseDiagnostics } from "@architecture/ErrorGuidedStructuralEvolution/PhaseDiagnostics.ts";

Deno.test("phase diagnostics tracks the phase a discovery is in", () => {
  const diag = new PhaseDiagnostics("initialisation");
  assertEquals(diag.getCurrentPhase(), "initialisation");

  diag.enterPhase("analysis_loop");
  assertEquals(diag.getCurrentPhase(), "analysis_loop");

  diag.enterPhase("cleanup");
  assertEquals(diag.getCurrentPhase(), "cleanup");
});
