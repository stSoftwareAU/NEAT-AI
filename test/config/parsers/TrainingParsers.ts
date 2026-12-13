/**
 * Tests for TrainingParsers (Issue #2396).
 */

import { assertEquals, assertThrows } from "@std/assert";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { DEFAULT_QUANTUM_STEP_CONFIG } from "@config/QuantumStepConfig.ts";
import { parseQuantumStep } from "@config/parsers/TrainingParsers.ts";

Deno.test("parseQuantumStep - returns defaults", () => {
  const cfg = parseQuantumStep(undefined);
  assertEquals(cfg.minStep, DEFAULT_QUANTUM_STEP_CONFIG.minStep);
  assertEquals(cfg.maxStep, DEFAULT_QUANTUM_STEP_CONFIG.maxStep);
  assertEquals(cfg.errorScale, DEFAULT_QUANTUM_STEP_CONFIG.errorScale);
});

Deno.test("parseQuantumStep - applies overrides", () => {
  const cfg = parseQuantumStep({
    minStep: 0.0001,
    maxStep: 0.5,
    errorScale: 1.5,
  });
  assertEquals(cfg.minStep, 0.0001);
  assertEquals(cfg.maxStep, 0.5);
  assertEquals(cfg.errorScale, 1.5);
});

Deno.test("parseQuantumStep - rejects errorScale below 0", () => {
  assertThrows(
    () => parseQuantumStep({ errorScale: -0.1 }),
    ConfigurationError,
  );
});
