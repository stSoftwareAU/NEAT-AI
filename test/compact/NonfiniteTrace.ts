/** Regression coverage for unobserved WASM training traces (Issue #4217). */
import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { Creature } from "@creature";
import { compactUnused } from "@compact/CompactUnused.ts";
import { finaliseTraining } from "@architecture/training/TrainingTeardown.ts";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import {
  bulkUnpackNeuronState,
  freeTrainingState,
  initTrainingState,
  wasmAccumulateBiasPersistent4Way,
} from "@wasm/WasmTrainingState.ts";
import {
  coreCompactCreature,
  type CoreCompactRequest,
} from "@wasm/WasmCompactCreature.ts";
import { getCompactCreatureFn } from "@wasm/WasmModuleLoader.ts";
import { WasmError } from "@errors/WasmError.ts";

function fixture(): Creature {
  return Creature.fromJSON({
    input: 1,
    output: 1,
    forwardOnly: true,
    neurons: [
      { uuid: "hidden-0", type: "hidden", squash: "TANH", bias: 0.3 },
      { uuid: "hidden-1", type: "hidden", squash: "TANH", bias: 0.2 },
      { uuid: "output-0", type: "output", squash: "LOGISTIC", bias: 0.1 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.5 },
      { fromUUID: "hidden-0", toUUID: "hidden-1", weight: 0.8 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.9 },
    ],
  });
}

function finalise(creature: Creature, plankConstant = 1e-7) {
  return finaliseTraining(
    creature,
    {
      iteration: 1,
      bestError: 0.125,
      bestCreatureJSON: exportJSONWithRuntimeIds(creature),
      bestTraceJSON: creature.traceJSON(),
      sparseConfig: { traceNeeded: () => true } as never,
      timedOut: true,
    },
    createBackPropagationConfig({ plankConstant }),
    1,
    false,
    undefined,
    "sentinel-task",
  );
}

Deno.test("finaliseTraining retains a counted WASM trace with no activation observations", () => {
  const creature = fixture();
  try {
    assert(
      initTrainingState(creature.synapses.length, creature.neurons.length),
    );
    assert(
      wasmAccumulateBiasPersistent4Way(0, [1, 1, 1, 1], [0, 0, 0, 0], [
        0,
        0,
        0,
        0,
      ], createBackPropagationConfig()),
    );
    const states = creature.neurons.map((_, index) =>
      creature.state.node(index)
    );
    assert(bulkUnpackNeuronState(states, states.length));
    assertEquals(states[1].count, 1);
    assertEquals(states[1].minimumActivation, Infinity);
    assertEquals(states[1].maximumActivation, -Infinity);
    const trained = creature.exportJSON();
    const result = finalise(creature);
    assertEquals(result.ID, "sentinel-task");
    assertEquals(result.error, 0.125);
    assertEquals(result.iteration, 1);
    assert(result.trace);
    assertEquals(creature.exportJSON(), trained);
  } finally {
    freeTrainingState();
    creature.dispose();
  }
});

for (
  const [field, value] of [
    ["minimumActivation", Infinity],
    ["maximumActivation", -Infinity],
    ["minimumActivation", NaN],
    ["totalActivation", Infinity],
    ["count", 0],
  ] as const
) {
  Deno.test(`compactUnused sends absent observation for ${field}=${value}`, () => {
    const creature = fixture();
    const state = creature.state.node(1);
    state.count = 1;
    state.minimumActivation = 0;
    state.maximumActivation = 1;
    state.totalActivation = 1;
    state[field] = value;
    let request: CoreCompactRequest | undefined;
    const native = getCompactCreatureFn();
    assert(native);
    try {
      compactUnused(creature.traceJSON(), 1e-7, (text) => {
        request = JSON.parse(text);
        assertEquals(request!.traceDependent!.candidates[0].trace, null);
        return native(text);
      });
      assert(request);
    } finally {
      creature.dispose();
    }
  });
}

Deno.test("rewrite transport names the path of a nonfinite graph number", () => {
  const creature = fixture();
  const exported = creature.exportJSON();
  exported.neurons[0].bias = NaN;
  try {
    const error = assertThrows(
      () => coreCompactCreature({ creature: exported, mode: "safe" }),
      WasmError,
    );
    assertStringIncludes(error.message, "$.creature.neurons[0].bias");
    assertStringIncludes(error.message, "NaN");
  } finally {
    creature.dispose();
  }
});

Deno.test("finaliseTraining retains trained result when optional compaction request is refused", () => {
  const creature = fixture();
  const trained = creature.exportJSON();
  try {
    const result = finalise(creature, Infinity);
    assertEquals(result.compact, undefined);
    assertEquals(result.ID, "sentinel-task");
    assertEquals(result.error, 0.125);
    assertEquals(creature.exportJSON(), trained);
  } finally {
    creature.dispose();
  }
});

for (
  const response of [
    "not JSON",
    JSON.stringify({
      failure: {
        malformed: true,
        reason: "MALFORMED_REQUEST",
        message: "missing ok",
      },
    }),
    JSON.stringify({ ok: true }),
    JSON.stringify({
      ok: false,
      failure: { malformed: true, message: "incomplete failure" },
    }),
  ]
) {
  Deno.test(`finaliseTraining propagates malformed Rust response ${response}`, () => {
    const creature = fixture();
    const original = Creature.prototype.compactVariants;
    Creature.prototype.compactVariants = () => {
      coreCompactCreature(
        { creature: creature.exportJSON(), mode: "safe" },
        () => response,
      );
      throw new Error("malformed response unexpectedly accepted");
    };
    try {
      assertThrows(() => finalise(creature), WasmError);
    } finally {
      Creature.prototype.compactVariants = original;
      creature.dispose();
    }
  });
}

Deno.test("finaliseTraining retains trained result after a decoded Rust request refusal", () => {
  const creature = fixture();
  const trained = creature.exportJSON();
  const original = Creature.prototype.compactVariants;
  Creature.prototype.compactVariants = () => {
    coreCompactCreature(
      { creature: creature.exportJSON(), mode: "safe" },
      () =>
        JSON.stringify({
          ok: false,
          failure: {
            malformed: true,
            reason: "MALFORMED_REQUEST",
            message: "unsupported request field",
          },
        }),
    );
    throw new Error("request refusal unexpectedly accepted");
  };
  try {
    const result = finalise(creature);
    assertEquals(result.compact, undefined);
    assertEquals(result.error, 0.125);
    assertEquals(creature.exportJSON(), trained);
  } finally {
    Creature.prototype.compactVariants = original;
    creature.dispose();
  }
});

Deno.test("finaliseTraining still fails loudly when WASM is unavailable", () => {
  const creature = fixture();
  const original = Creature.prototype.compactVariants;
  Creature.prototype.compactVariants = () => {
    coreCompactCreature(
      { creature: creature.exportJSON(), mode: "safe" },
      null,
    );
    throw new Error("missing WASM unexpectedly accepted");
  };
  try {
    const error = assertThrows(() => finalise(creature), WasmError);
    assertEquals(error.reason, "MODULE_NOT_LOADED");
  } finally {
    Creature.prototype.compactVariants = original;
    creature.dispose();
  }
});
