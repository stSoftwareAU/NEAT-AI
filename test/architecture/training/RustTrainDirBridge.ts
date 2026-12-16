/**
 * `trainDir` runs only on the Rust trainer (Issue #4241).
 *
 * Every request the Rust trainer cannot take used to be diverted to the
 * TypeScript / WASM loop without a word. Each is now a `RustTrainDirError`
 * naming the reason, through both `trainDir` and `trainDirAsync`, and a refused
 * request leaves the creature as it was. A host without the library fails with
 * the fix in the message. None of the refusal cases needs the library: the
 * request is refused before the library is looked up.
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { Creature } from "@creature";
import { Costs } from "@costs";
import type { CostInterface } from "@costs/CostInterface.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { trainDir, trainDirAsync } from "@architecture/Training.ts";
import {
  __closeNativeBackpropLibraryForTests,
  rustTrainDirUnsupportedReason,
} from "@architecture/training/RustTrainDirBridge.ts";
import {
  closeNativeBackpropLibrary,
  findNativeBackpropLibraryFromOptions,
  nativeBackpropLibFileName,
} from "@architecture/training/NativeBackpropLibrary.ts";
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
    reason: "FROZEN",
    needle: "frozen synapse",
    creature: () => {
      const creature = new Creature(2, 1);
      creature.synapses[0].frozen = true;
      return creature;
    },
    options: { iterations: 1, disableRandomSamples: true },
    cost: MSE,
  },
  {
    reason: "FROZEN",
    needle: "frozen neuron",
    creature: () => {
      const creature = new Creature(2, 1);
      creature.setNeuronFrozen(creature.neurons.length - 1, true);
      return creature;
    },
    options: { iterations: 1, disableRandomSamples: true },
    cost: MSE,
  },
  {
    reason: "FEEDBACK_LOOP",
    needle: "feedbackLoop",
    creature: () => new Creature(2, 1),
    options: { iterations: 1, disableRandomSamples: true, feedbackLoop: true },
    cost: MSE,
  }, // Issue #4240: the Rust trainer updates every neuron.
  {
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

Deno.test("Issue #4241: the options production trains with are all taken by the Rust trainer", () => {
  const creature = new Creature(2, 1);
  const eligible: TrainOptions[] = [
    { iterations: 1 },
    { iterations: 1, disableRandomSamples: true, trainingSampleRate: 0.5 },
    // Backpropagation#77: random sampling is native too.
    { iterations: 1, disableRandomSamples: false, trainingSampleRate: 0.5 },
    { iterations: 1, dropoutRate: 0, gradientOrthogonalisation: "none" },
    { iterations: 1, feedbackLoop: false },
    // A deadline, passed or not, is sent to the trainer, not refused.
    { iterations: 1, hardDeadlineTS: 1 },
    // Issue #4240: a ratio of 1 is every neuron, which is what Rust updates.
    { iterations: 1, sparseRatio: 1 },
  ];
  for (const options of eligible) {
    assertEquals(
      rustTrainDirUnsupportedReason(creature, options, MSE),
      undefined,
      JSON.stringify(options),
    );
  }
});

Deno.test("Issue #4241: the costs the Rust trainer measures with are not refused", () => {
  const creature = new Creature(2, 1);
  const options: TrainOptions = { iterations: 1 };
  const costs: CostInterface[] = [
    MSE,
    Costs.find("MAE"),
    Costs.find("RMSE"),
  ];
  for (const cost of costs) {
    assertEquals(
      rustTrainDirUnsupportedReason(creature, options, cost),
      undefined,
      cost.getName(),
    );
  }
  // GRQ's CostFX was only reachable through the removed `customCost` option;
  // NEAT-AI no longer sends it, even though the library still offers it.
  for (const cost of [Costs.find("HINGE"), new NamedCost("CostFX")]) {
    const refused = rustTrainDirUnsupportedReason(creature, options, cost);
    assertEquals(refused?.reason, "COST", cost.getName());
    assertStringIncludes(
      refused?.message ?? "",
      `cost ${cost.getName()} is not supported`,
    );
    assertStringIncludes(
      refused?.message ?? "",
      "(the Rust trainer takes MSE, MAE, RMSE)",
    );
  }
});

Deno.test("Issue #4241: a host without libneat_ai_backpropagation fails loud with the fix", async () => {
  const sandbox = await Deno.makeTempDir({ prefix: "no-backprop-lib-" });
  try {
    // A file that resolves but is not a library: resolution stops at the
    // override, so a library elsewhere on this machine cannot be picked up.
    const fakeLib = join(sandbox, nativeBackpropLibFileName());
    await Deno.writeTextFile(fakeLib, "not a shared library");
    const output = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--no-lock",
        "--config",
        fromFileUrl(new URL("../../../deno.json", import.meta.url)),
        fromFileUrl(
          new URL("fixtures/TrainDirWithoutLibrary.ts", import.meta.url),
        ),
      ],
      env: { NEAT_AI_BACKPROP_LIB_PATH: fakeLib, TMPDIR: sandbox },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    const text = new TextDecoder().decode(output.stdout) +
      new TextDecoder().decode(output.stderr);
    assertEquals(output.code, 0, text);
    assertStringIncludes(text, "REASON=LIBRARY_MISSING");
    assertStringIncludes(text, "NEAT_AI_BACKPROP_LIB_PATH");
    assertStringIncludes(
      text,
      "cargo build --release -p neat_ai_backpropagation",
    );
    assertStringIncludes(text, "--allow-ffi");
    assert(!text.includes("TRAINED"), text);
  } finally {
    await Deno.remove(sandbox, { recursive: true });
  }
});

Deno.test("Native backprop library: override file path wins", () => {
  const dir = Deno.makeTempDirSync();
  try {
    const override = join(dir, nativeBackpropLibFileName());
    Deno.writeTextFileSync(override, "");
    const found = findNativeBackpropLibraryFromOptions({
      overridePath: override,
      cwd: join(dir, "missing-cwd"),
      siblingDir: join(dir, "missing-sibling"),
      homeDir: join(dir, "missing-home"),
    });
    assertEquals(found, override);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("Native backprop library: missing candidates return null", () => {
  const dir = Deno.makeTempDirSync();
  try {
    const found = findNativeBackpropLibraryFromOptions({
      overridePath: join(dir, "nope"),
      cwd: dir,
      siblingDir: join(dir, "also-nope"),
      homeDir: join(dir, "no-home"),
    });
    assertEquals(found, null);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test({
  name:
    "Rust trainDir FFI: MSE forward-only trains (requires native libneat_ai_backpropagation)",
  fn: () => {
    closeNativeBackpropLibrary();
    __closeNativeBackpropLibraryForTests();
    const creature = new Creature(2, 1);
    const dataSet: DataRecordInterface[] = [
      { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
      { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
    ];
    const dataDir = makeDataDir(dataSet, dataSet.length, {
      input: creature.input,
      output: creature.output,
    });
    try {
      const result = trainDir(
        creature,
        dataDir,
        { iterations: 2, targetError: 0.5, disableRandomSamples: true },
        Costs.find("MSE"),
      );
      assert(Number.isFinite(result.error), "error should be finite");
      assert(result.iteration >= 1);
    } finally {
      closeNativeBackpropLibrary();
      Deno.removeSync(dataDir, { recursive: true });
    }
  },
  sanitizeResources: false,
  sanitizeOps: false,
});
