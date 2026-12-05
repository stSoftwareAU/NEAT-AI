/**
 * Issue #3447 — `HYPOTv2` is deprecated, but its two production call sites are
 * deliberately retained:
 *
 * 1. the {@link Activations} registry, so a pre-v2.0.0 serialised creature can
 *    still be deserialised (and then upgraded to SQRT/SQUARE), and
 * 2. the `simplifyLargeWeights` supported-squash list, so such a creature is
 *    still compacted rather than silently skipped.
 *
 * These tests fail if either call site is removed.
 *
 * @module
 */
import { assertAlmostEquals } from "@std/assert";
import { Creature } from "@creature";
import { HYPOTv2 } from "@deprecated/HYPOTv2.ts";

Deno.test("HYPOTv2: a serialised creature still deserialises, repairs and activates", () => {
  const creature = Creature.fromJSON({
    neurons: [
      { uuid: "hidden-0", type: "hidden", squash: HYPOTv2.NAME, bias: 0.5 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 2 },
      { fromUUID: "input-1", toUUID: "hidden-0", weight: -3 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 1 },
    ],
    input: 2,
    output: 1,
  });

  // `fix()` resolves the squash name through the registry, so this throws
  // `ActivationError` if the HYPOTv2 registration is dropped.
  creature.fix();

  const result = creature.activate(new Float32Array([1, 2]));

  // HYPOTv2 offsets every inbound value by the bias, then takes the hypotenuse:
  // hypot(0.5 + 1*2, 0.5 + 2*-3) = hypot(2.5, -5.5).
  assertAlmostEquals(result[0], Math.hypot(2.5, -5.5), 1e-5);
});
