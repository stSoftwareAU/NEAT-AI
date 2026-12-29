/**
 * Issue #1368: an option given as negative zero is plain zero in the config.
 *
 * In JavaScript, -0 >= 0 evaluates to true, so -0 can pass through a minimum
 * and cause subtle bugs later (e.g. 1 / -0 === -Infinity).
 */

import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { assertEquals, assertStrictEquals } from "@std/assert";

const targetError = (given: unknown) =>
  createNeatConfig({ targetError: given } as NeatOptions).targetError;
const sampleRate = (given: unknown) =>
  createNeatConfig({ discoverySampleRate: given } as NeatOptions)
    .discoverySampleRate;

for (const given of [-0, "-0", 0]) {
  const text = Object.is(given, -0) ? "-0" : JSON.stringify(given);

  // assertStrictEquals compares with Object.is, which tells -0 from 0.
  Deno.test(`a number option - ${text} is zero`, () => {
    assertStrictEquals(targetError(given), 0);
  });

  Deno.test(`discoverySampleRate - ${text} is zero`, () => {
    assertStrictEquals(sampleRate(given), 0);
  });
}

Deno.test("a number option - other numbers are unaffected", () => {
  assertEquals(targetError(0.5), 0.5);
  assertEquals(targetError("0.25"), 0.25);
});

Deno.test("discoverySampleRate - -1 means disabled (Issue #3213)", () => {
  assertEquals(sampleRate(-1), -1);
  assertEquals(sampleRate("-1"), -1);
});
