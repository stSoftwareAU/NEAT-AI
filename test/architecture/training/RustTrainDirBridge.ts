/**
 * `trainDir` runs only on the Rust trainer (Issue #4241).
 *
 * Every request the Rust trainer cannot take used to be diverted to the
 * TypeScript / WASM loop without a word. Each is now a `RustTrainDirError`
 * naming the reason, through both `trainDir` and `trainDirAsync`, and a refused
 * request leaves the creature as it was. `RustTrainDirRun.ts` has the requests
 * that it does take.
 */
import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import type { CostInterface } from "@costs/CostInterface.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { trainDir, trainDirAsync } from "@architecture/Training.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import {
  RustTrainDirError,
  type RustTrainDirErrorReason,
} from "@errors/RustTrainDirError.ts";

/** A cost known only by its name, such as GRQ's CostFX seen from NEAT-AI. */
class NamedCost implements CostInterface {
  constructor(private readonly name: string) {}
  getName(): string {
    return this.name;
  }
  calculate(_target: Float32Array, _output: Float32Array): number {
    return 1;
  }
}

class ConstantCost extends NamedCost {
  constructor() {
    super("ConstantCost");
  }
}

const DATA: DataRecordInterface[] = [
  { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
  { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
];

function withDataDir<T>(creature: Creature, body: (dir: string) => T): T {
  const dir = makeDataDir(DATA, DATA.length, {
    input: creature.input,
    output: creature.output,
  });
  try {
    return body(dir);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
}

/** One request the Rust trainer cannot take, and the reason it must name. */
interface RefusedCase {
  reason: RustTrainDirErrorReason;
  /** Words the message must contain, naming the reason. */
  needle: string;
  creature: () => Creature;
  options: TrainOptions;
  cost: CostInterface;
}

const MSE = Costs.find("MSE");

const REFUSED: RefusedCase[] = [
  {
    reason: "COST",
    needle: "cost ConstantCost",
    creature: () => new Creature(2, 1),
    options: { iterations: 1, disableRandomSamples: true },
    cost: new ConstantCost(),
  },
  {
    reason: "COST",
    needle: "cost HINGE",
    creature: () => new Creature(2, 1),
    options: { iterations: 1, disableRandomSamples: true },
    cost: Costs.find("HINGE"),
  },
  {
    reason: "DROPOUT",
    needle: "dropout",
    creature: () => new Creature(2, 1),
    options: { iterations: 1, disableRandomSamples: true, dropoutRate: 0.2 },
    cost: MSE,
  },
  {
    reason: "MUON",
    needle: "Muon",
    creature: () => new Creature(2, 1),
    options: {
      iterations: 1,
      disableRandomSamples: true,
      gradientOrthogonalisation: "muon",
    },
    cost: MSE,
  },
  {
    reason: "RECURRENT",
    needle: "recurrent",
    creature: () => new Creature(2, 1, { feedbackEnabled: true }),
    options: { iterations: 1, disableRandomSamples: true },
    cost: MSE,
  },
  {
    reason: "FEEDBACK_LOOP",
    needle: "feedbackLoop",
    creature: () => new Creature(2, 1),
    options: { iterations: 1, disableRandomSamples: true, feedbackLoop: true },
    cost: MSE,
  },
  {
    // Issue #4240: the Rust trainer updates every neuron.
    reason: "SPARSE",
    needle: "sparseRatio 0.05",
    creature: () => new Creature(2, 1),
    options: { iterations: 1, disableRandomSamples: true, sparseRatio: 0.05 },
    cost: MSE,
  },
];

function assertRefusal(
  error: RustTrainDirError,
  c: RefusedCase,
): void {
  assertEquals(error.name, "RustTrainDirError");
  assertEquals(error.reason, c.reason);
  assertStringIncludes(error.message, c.needle);
  assertStringIncludes(error.message, "runs only on the Rust trainer");
}

for (const c of REFUSED) {
  Deno.test(`Issue #4241: trainDir refuses ${c.reason} (${c.needle}) and leaves the creature unchanged`, () => {
    const creature = c.creature();
    const before = JSON.stringify(creature.exportJSON());
    withDataDir(creature, (dir) => {
      const error = assertThrows(
        () => trainDir(creature, dir, c.options, c.cost),
        RustTrainDirError,
      );
      assertRefusal(error, c);
    });
    assertEquals(JSON.stringify(creature.exportJSON()), before);
  });
}

// Both entries share one refusal check, so the async one needs only a
// refusal of the cost and one of an option.
for (
  const c of REFUSED.filter((c) =>
    c.needle === "cost HINGE" || c.reason === "SPARSE"
  )
) {
  Deno.test(`Issue #4241: trainDirAsync refuses ${c.reason} (${c.needle})`, async () => {
    const creature = c.creature();
    const dir = makeDataDir(DATA, DATA.length, {
      input: creature.input,
      output: creature.output,
    });
    try {
      const error = await assertRejects(
        () => trainDirAsync(creature, dir, c.options, c.cost),
        RustTrainDirError,
      );
      assertRefusal(error, c);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  });
}

/** Weights that `creature`'s one output cannot have, and the words that say so. */
const BAD_WEIGHTS: [number[], CostInterface, string][] = [
  [[2], Costs.find("MAE"), "MAE"],
  [[2, 1], MSE, "2 weight(s)"],
  [[], MSE, "outputWeights"],
  [[0], MSE, "outputWeights[0]"],
  [[-1], MSE, "outputWeights[0]"],
  [[Number.NaN], MSE, "outputWeights[0]"],
  [[Infinity], MSE, "outputWeights[0]"],
  // Beyond what Float32 holds.
  [[2 ** -150], MSE, "outputWeights[0]"],
  [[2 ** 128], MSE, "outputWeights[0]"],
];

for (const [outputWeights, cost, needle] of BAD_WEIGHTS) {
  Deno.test(`trainDir refuses outputWeights ${JSON.stringify(outputWeights.map(String))} with ${cost.getName()} and leaves the creature unchanged`, () => {
    const creature = new Creature(2, 1);
    const before = JSON.stringify(creature.exportJSON());
    withDataDir(creature, (dir) => {
      const error = assertThrows(
        () => trainDir(creature, dir, { iterations: 1, outputWeights }, cost),
        ConfigurationError,
      );
      assertStringIncludes(error.message, needle);
    });
    assertEquals(JSON.stringify(creature.exportJSON()), before);
  });
}
