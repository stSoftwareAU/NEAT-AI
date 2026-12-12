/**
 * The Rust trainer writes the best epoch's trace beside `best.json` when the
 * request names a `traceStore` (NEAT-AI-Backpropagation#78). `trainDir` must
 * return that trace, because the TypeScript neuron state is never filled on
 * the Rust path (Issue #4241).
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { trainDir } from "@architecture/Training.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
} from "@architecture/training/NativeBackpropLibrary.ts";
import type { NeuronTrace } from "@architecture/NeuronInterfaces.ts";
import { nativeBackpropDouble } from "./_nativeBackpropDouble.ts";

const FIXTURE_DIR = new URL("../../fixtures/native-backprop/", import.meta.url);
const CAPABILITIES = Deno.readTextFileSync(
  new URL("capabilities-new.json", FIXTURE_DIR),
);
const COMPLETED_RESPONSE = Deno.readTextFileSync(
  new URL("ffi-response-new-completed.json", FIXTURE_DIR),
);
const BEST_CREATURE_JSON = (JSON.parse(COMPLETED_RESPONSE) as {
  bestCreatureJson: string;
}).bestCreatureJson;

function train(payload: string, traceStore?: string) {
  const creature = Creature.fromJSON(JSON.parse(BEST_CREATURE_JSON));
  const dataSet: DataRecordInterface[] = [
    { input: new Float32Array([0.5]), output: new Float32Array([1]) },
    { input: new Float32Array([1]), output: new Float32Array([2]) },
  ];
  const dataDir = makeDataDir(dataSet, dataSet.length, {
    input: creature.input,
    output: creature.output,
  });
  const double = nativeBackpropDouble({
    capabilities: CAPABILITIES,
    status: 0,
    payload,
  });
  closeNativeBackpropLibrary();
  try {
    assert(__installNativeBackpropLibraryForTests(double.handle));
    return trainDir(
      creature,
      dataDir,
      { iterations: 1, disableRandomSamples: true, traceStore },
      Costs.find("MSE"),
    );
  } finally {
    closeNativeBackpropLibrary();
    Deno.removeSync(dataDir, { recursive: true });
  }
}

Deno.test("Rust trainDir trace: the trainer's best trace is the result's trace", () => {
  const dir = Deno.makeTempDirSync({ prefix: "neat-rust-trace-" });
  try {
    const trace = JSON.parse(BEST_CREATURE_JSON);
    for (const neuron of trace.neurons) {
      neuron.trace = {
        count: 2,
        totalBias: 0.25,
        totalAdjustedBias: 0.5,
        hintValue: 0,
        maximumActivation: 1,
        minimumActivation: 0,
      };
    }
    const tracePath = `${dir}/best-trace.json`;
    Deno.writeTextFileSync(tracePath, JSON.stringify(trace));
    const payload = JSON.stringify({
      ...JSON.parse(COMPLETED_RESPONSE),
      bestTracePath: tracePath,
    });

    const result = train(payload, dir);

    const traced = result.trace.neurons.filter((n) =>
      (n as NeuronTrace).trace?.totalBias === 0.25
    );
    assertEquals(
      traced.length,
      trace.neurons.length,
      "every neuron the trainer traced must carry its accumulated bias",
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("Rust trainDir trace: no trace path leaves the trace without accumulations", () => {
  const result = train(COMPLETED_RESPONSE);
  for (const neuron of result.trace.neurons) {
    assertEquals((neuron as NeuronTrace).trace?.totalBias ?? 0, 0);
  }
});
