import { assertEquals, assertThrows } from "@std/assert";
import {
  pickOutlier,
  shrinkOutlier,
} from "@wasm/WasmMagnitudeOutlierRepair.ts";
import { initWasmActivation } from "@wasm/WasmModuleLoader.ts";
import { WasmError } from "@errors/WasmError.ts";

Deno.test("outlier repair refuses an unavailable WASM export", () => {
  for (
    const repair of [
      () => shrinkOutlier(1000, 100, null),
      () => pickOutlier([1000], 100, 0.5, null),
    ]
  ) {
    assertThrows(repair, Error, "requires the NEAT-AI-core WASM bundle");
  }
});

Deno.test("outlier repair transports core refusals through WASM", async () => {
  assertEquals(await initWasmActivation(), true);
  // Controls reach both exports with the same valid limit, candidate and draw.
  assertEquals(shrinkOutlier(1000, 100), 100);
  assertEquals(pickOutlier([1000], 100, 0.5), 0);

  const cases: [() => number, string][] = [
    [() => shrinkOutlier(1000, 0), "must be a finite number greater than zero"],
    [
      () => pickOutlier([1000], 0, 0.5),
      "must be a finite number greater than zero",
    ],
    [
      () => shrinkOutlier(Infinity, 100),
      "outlier candidate 0 is inf; it must be finite",
    ],
    [
      () => pickOutlier([Infinity], 100, 0.5),
      "outlier candidate 0 is inf; it must be finite",
    ],
    [() => shrinkOutlier(100, 100), "which is not beyond the limit 100"],
    [() => pickOutlier([100], 100, 0.5), "which is not beyond the limit 100"],
    [() => pickOutlier([], 100, 0.5), "needs at least one candidate value"],
    [() => pickOutlier([1000], 100, 1), "must be in [0, 1)"],
    [() => pickOutlier([1000], 100, NaN), "must be in [0, 1)"],
  ];
  for (const [repair, message] of cases) {
    const error = assertThrows(repair, WasmError, message);
    assertEquals(error.reason, "INVALID_REQUEST");
  }
});
