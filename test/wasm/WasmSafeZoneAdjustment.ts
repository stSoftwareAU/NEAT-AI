/**
 * neat-core's `safeZoneAdjustment`: how useful it is to send error through a
 * neuron, from 0 (not at all) to 1 (fully).
 *
 * The expected values in `test/data/safe-zone-adjustment.json` were captured
 * from the TypeScript implementation before Issue #4417 deleted it. Each
 * squash maps `"<error>/<weight>"` to one value per entry of `inputs`.
 */
import { assertAlmostEquals, assertEquals } from "@std/assert";
import { safeZoneAdjustment } from "@wasm/mod.ts";
import captured from "../data/safe-zone-adjustment.json" with { type: "json" };

// The captured values are f64 and WASM works in f32.
const TOLERANCE = 1e-4;

const { inputs, errors, weights } = captured;

for (const [squash, expected] of Object.entries(captured.squashes)) {
  Deno.test(`WASM safeZoneAdjustment: ${squash} matches the captured values`, () => {
    for (const [key, values] of Object.entries(expected)) {
      const [error, weight] = key.split("/").map(Number);
      inputs.forEach((x, i) =>
        assertAlmostEquals(
          safeZoneAdjustment(squash, x, error, weight),
          values[i],
          TOLERANCE,
          `${squash} at x=${x}, error=${error}, weight=${weight}`,
        )
      );
    }
  });
}

for (
  const [squash, expected] of [
    ["BIPOLAR", 0], // discontinuous
    ["MINIMUM", 0],
    ["MAXIMUM", 0],
    ["IF", 0],
    ["COMPLEMENT", 1], // linear, so it never saturates
  ] as const
) {
  Deno.test(`WASM safeZoneAdjustment: ${squash} is always ${expected}`, () => {
    for (const x of inputs) {
      for (const error of errors) {
        for (const weight of weights) {
          assertEquals(safeZoneAdjustment(squash, x, error, weight), expected);
        }
      }
    }
  });
}

Deno.test("WASM safeZoneAdjustment: a non-finite input is never useful", () => {
  for (const x of [Infinity, -Infinity, NaN]) {
    for (const error of errors) {
      assertEquals(safeZoneAdjustment("TANH", x, error, 1), 0);
    }
  }
});
