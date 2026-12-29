/**
 * Tests for the opt-in squash budget configuration (Issue #3263):
 * its validation and the `createNeatConfig` wiring that applies the allow-list to
 * the global activation registry.
 *
 * `createNeatConfig` mutates the global squash budget, so tests reset it in a
 * `finally` block for isolation.
 */

import { assert, assertEquals, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { SquashBudgetConfig } from "@config/SquashBudgetConfig.ts";
import { Activations } from "@methods/activations/Activations.ts";
import { ActivationError } from "@errors/ActivationError.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { ValidationError } from "@errors/ValidationError.ts";

function parseSquashBudget(given: Record<string, unknown> | undefined) {
  try {
    return createNeatConfig({ squashBudget: given as SquashBudgetConfig })
      .squashBudget;
  } finally {
    Activations.resetAllowedSquashesForTesting();
    Activations.resetFixedOutputSquashForTesting();
  }
}

Deno.test("squashBudget: defaults to an empty allow-list (free mix)", () => {
  assertEquals(parseSquashBudget(undefined), {
    allowedSquashes: [],
    squashWeights: {},
    fixedOutputSquash: "",
  });
  assertEquals(parseSquashBudget({}), {
    allowedSquashes: [],
    squashWeights: {},
    fixedOutputSquash: "",
  });
});

Deno.test("squashBudget: passes through and de-duplicates names", () => {
  const parsed = parseSquashBudget({
    allowedSquashes: ["TANH", "ReLU", "TANH", " TANH "],
  });
  assertEquals(parsed.allowedSquashes, ["TANH", "ReLU"]);
});

Deno.test("squashBudget: trims fixedOutputSquash, blank means no pin", () => {
  assertEquals(
    parseSquashBudget({ fixedOutputSquash: " TANH " }).fixedOutputSquash,
    "TANH",
  );
  // Blank is the documented "no pin" default, so a parsed config can be fed
  // back through createNeatConfig unchanged.
  assertEquals(
    parseSquashBudget({ fixedOutputSquash: "  " }).fixedOutputSquash,
    "",
  );
  assertThrows(
    () => parseSquashBudget({ fixedOutputSquash: 7 }),
    ValidationError,
  );
});

Deno.test("squashBudget: normalises the squashWeights map", () => {
  const parsed = parseSquashBudget({
    squashWeights: { " IF ": 10, MINIMUM: "10", "*": 1 },
  });
  assertEquals(parsed.squashWeights, { IF: 10, MINIMUM: 10, "*": 1 });
});

Deno.test("squashBudget: rejects a non-object squashWeights", () => {
  assertThrows(
    () => parseSquashBudget({ squashWeights: ["TANH"] }),
    ValidationError,
  );
  assertThrows(
    () => parseSquashBudget({ squashWeights: "TANH=1" }),
    ValidationError,
  );
});

Deno.test("squashBudget: rejects blank keys and invalid weights", () => {
  assertThrows(
    () => parseSquashBudget({ squashWeights: { "  ": 1 } }),
    ValidationError,
  );
  assertThrows(
    () => parseSquashBudget({ squashWeights: { TANH: -1 } }),
    ConfigurationError,
  );
  assertThrows(
    () => parseSquashBudget({ squashWeights: { TANH: "heavy" } }),
    ConfigurationError,
  );
});

Deno.test("squashBudget: rejects a non-array allowedSquashes", () => {
  assertThrows(
    () => parseSquashBudget({ allowedSquashes: "TANH" }),
    ValidationError,
  );
});

Deno.test("squashBudget: rejects non-string / empty entries", () => {
  assertThrows(
    () => parseSquashBudget({ allowedSquashes: ["TANH", 3] }),
    ValidationError,
  );
  assertThrows(
    () => parseSquashBudget({ allowedSquashes: ["TANH", "  "] }),
    ValidationError,
  );
});

Deno.test("createNeatConfig: default config leaves the budget unrestricted", () => {
  try {
    const config = createNeatConfig({});
    assertEquals(config.squashBudget.allowedSquashes, []);
    assertEquals(Activations.getAllowedSquashes(), null);
  } finally {
    Activations.resetAllowedSquashesForTesting();
  }
});

Deno.test("createNeatConfig: allowedSquashes applies the global budget", () => {
  try {
    const config = createNeatConfig({
      squashBudget: { allowedSquashes: ["TANH", "RELU"] },
    });
    assertEquals(config.squashBudget.allowedSquashes, ["TANH", "RELU"]);

    const allowed = Activations.getAllowedSquashes();
    assert(allowed !== null);
    // Aliases canonicalise: RELU -> ReLU.
    assert(allowed.has("TANH"));
    assert(allowed.has("ReLU"));
    for (let i = 0; i < 100; i++) {
      assert(["TANH", "ReLU"].includes(Activations.pickRandomSquash()));
    }
  } finally {
    Activations.resetAllowedSquashesForTesting();
  }
});

Deno.test("createNeatConfig: squashWeights biases selection without a hard allow-list", () => {
  try {
    const config = createNeatConfig({
      squashBudget: { squashWeights: { IF: 20, MINIMUM: 20, "*": 1 } },
    });
    assertEquals(config.squashBudget.squashWeights, {
      IF: 20,
      MINIMUM: 20,
      "*": 1,
    });
    // No hard allow-list, so unlisted squashes stay reachable.
    assertEquals(Activations.getAllowedSquashes(), null);
    assert(Activations.getSquashWeights() !== null);

    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      const name = Activations.pickRandomSquash();
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const preferred = (counts.get("IF") ?? 0) + (counts.get("MINIMUM") ?? 0);
    assert(preferred / 2000 > 0.4, "weighted squashes should dominate");
    assert(counts.size > 4, "unlisted squashes must remain reachable");
  } finally {
    Activations.resetAllowedSquashesForTesting();
  }
});

Deno.test("createNeatConfig: unknown squashWeights name fails loud", () => {
  try {
    assertThrows(
      () =>
        createNeatConfig({
          squashBudget: { squashWeights: { NOPE_NOT_REAL: 2 } },
        }),
      ActivationError,
    );
  } finally {
    Activations.resetAllowedSquashesForTesting();
  }
});

Deno.test("createNeatConfig: unknown squash name fails loud", () => {
  try {
    assertThrows(
      () =>
        createNeatConfig({
          squashBudget: { allowedSquashes: ["NOPE_NOT_REAL"] },
        }),
      ActivationError,
    );
  } finally {
    Activations.resetAllowedSquashesForTesting();
  }
});

Deno.test("createNeatConfig: fixedOutputSquash pins the output squash", () => {
  try {
    const config = createNeatConfig({
      squashBudget: { fixedOutputSquash: "TANH" },
    });
    assertEquals(config.squashBudget.fixedOutputSquash, "TANH");
    assertEquals(Activations.getFixedOutputSquash(), "TANH");
  } finally {
    Activations.resetFixedOutputSquashForTesting();
  }
});

Deno.test("createNeatConfig: default config leaves the output squash unpinned", () => {
  try {
    const config = createNeatConfig({});
    assertEquals(config.squashBudget.fixedOutputSquash, "");
    assertEquals(Activations.getFixedOutputSquash(), null);
  } finally {
    Activations.resetFixedOutputSquashForTesting();
  }
});

Deno.test("createNeatConfig: unknown fixedOutputSquash fails loud", () => {
  try {
    assertThrows(
      () =>
        createNeatConfig({
          squashBudget: { fixedOutputSquash: "NOPE_NOT_REAL" },
        }),
      ActivationError,
    );
    assertEquals(Activations.getFixedOutputSquash(), null);
  } finally {
    Activations.resetFixedOutputSquashForTesting();
  }
});
