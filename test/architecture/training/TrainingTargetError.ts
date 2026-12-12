/**
 * `trainDir` stops once it reaches `targetError` (Issue #4241).
 *
 * Restored from the TypeScript-loop test of the same name that Issue #4240
 * deleted with the TypeScript trainer. It now runs on the real Rust trainer
 * (`libneat_ai_backpropagation`), which honours `targetError` from
 * NEAT-AI-Backpropagation 0.1.59 (the `targetError` capability). The old test
 * forced the TypeScript loop with Muon; there is no TypeScript loop any more,
 * so nothing is forced.
 */
import { assert } from "@std/assert";
import { Creature } from "@creature";
import { trainDir } from "@architecture/Training.ts";
import { Costs } from "@costs";

/** Write a sequence of XOR-shaped records to a binary file. */
function writeXorDataset(path: string, samples: number): void {
  const bytesPerRecord = (2 + 1) * 4; // 2 inputs + 1 output, Float32
  const buffer = new Uint8Array(bytesPerRecord * samples);
  const view = new Float32Array(buffer.buffer);

  for (let i = 0; i < samples; i++) {
    const a = i & 1;
    const b = (i >> 1) & 1;
    view[i * 3 + 0] = a;
    view[i * 3 + 1] = b;
    view[i * 3 + 2] = a ^ b;
  }

  Deno.writeFileSync(path, buffer);
}

Deno.test("TrainingLoop - trainDir stops when it reaches the target error", () => {
  const dir = Deno.makeTempDirSync({ prefix: "training-loop-" });
  try {
    writeXorDataset(`${dir}/xor.bin`, 4);

    const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
    const result = trainDir(creature, dir, {
      iterations: 50,
      targetError: 10,
      disableRandomSamples: true,
    }, Costs.find("MSE"));

    // With such a loose target, the loop must exit within the first
    // pass rather than running all 50 iterations.
    assert(result.iteration < 50);
    assert(result.error <= 10);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
