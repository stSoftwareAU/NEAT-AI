import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
} from "@std/assert";
import { join } from "@std/path";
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
  __closeNativeBackpropLibraryForTests,
  __setRustTrainDirEnabledForTests,
  canUseRustTrainDir,
  findRustTrainDirBinary,
  findRustTrainDirBinaryFromOptions,
  isRustTrainDirEnabled,
  parseRustTrainDirEnabledFlag,
  rustTrainDirRefusalReason,
  rustTrainDirSkipReason,
} from "@architecture/training/RustTrainDirBridge.ts";
import {
  closeNativeBackpropLibrary,
  findNativeBackpropLibrary,
  findNativeBackpropLibraryFromOptions,
  isNativeBackpropAvailable,
  nativeBackpropLibFileName,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { prepareTraining } from "@architecture/training/TrainingSetup.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";

class ConstantCost implements CostInterface {
  getName(): string {
    return "ConstantCost";
  }
  calculate(_target: Float32Array, _output: Float32Array): number {
    return 1;
  }
}

Deno.test("Rust trainDir binary: override file path wins", () => {
  const dir = Deno.makeTempDirSync();
  try {
    const override = join(dir, "neat_ai_backpropagation");
    Deno.writeTextFileSync(override, "");
    const found = findRustTrainDirBinaryFromOptions({
      overridePath: override,
      cwd: join(dir, "missing-cwd"),
      siblingPath: join(dir, "missing-sibling"),
    });
    assertEquals(found, override);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("Rust trainDir binary: missing candidates return null", () => {
  const dir = Deno.makeTempDirSync();
  try {
    const found = findRustTrainDirBinaryFromOptions({
      overridePath: join(dir, "nope"),
      cwd: dir,
      siblingPath: join(dir, "also-nope"),
    });
    assertEquals(found, null);
  } finally {
    Deno.removeSync(dir, { recursive: true });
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

Deno.test("Rust trainDir: custom cost cannot go to Rust", () => {
  const creature = new Creature(2, 1);
  const uuid = CreatureUtil.makeUUID(creature);
  const setup = prepareTraining(
    creature,
    { iterations: 1, disableRandomSamples: true },
    uuid.substring(Math.max(0, uuid.length - 8)),
  );
  assertEquals(
    canUseRustTrainDir(
      creature,
      { iterations: 1 },
      new ConstantCost(),
      setup,
      true,
    ),
    false,
  );
  assertEquals(
    rustTrainDirSkipReason(
      creature,
      { iterations: 1 },
      new ConstantCost(),
      setup,
    )?.includes("MSE only"),
    true,
  );
  assertEquals(
    rustTrainDirRefusalReason(
      creature,
      { iterations: 1 },
      new ConstantCost(),
      setup,
    ),
    undefined,
  );
});

Deno.test("Rust trainDir flag: only explicit off disables a default-on feature", () => {
  assertEquals(parseRustTrainDirEnabledFlag(undefined), true);
  assertEquals(parseRustTrainDirEnabledFlag("0"), false);
  assertEquals(parseRustTrainDirEnabledFlag("false"), false);
  assertEquals(parseRustTrainDirEnabledFlag("NO"), false);
  assertEquals(parseRustTrainDirEnabledFlag("off"), false);
  assertEquals(parseRustTrainDirEnabledFlag("1"), true);
  assertEquals(parseRustTrainDirEnabledFlag("true"), true);
  assertEquals(parseRustTrainDirEnabledFlag("yes"), true);
  assertEquals(parseRustTrainDirEnabledFlag("on"), true);
  assertEquals(parseRustTrainDirEnabledFlag("enabled"), true);
  assertEquals(parseRustTrainDirEnabledFlag("  ON  "), true);
});

Deno.test("Rust trainDir is on by default unless NEAT_AI_BACKPROP_ENABLED=0", () => {
  const raw = Deno.env.get("NEAT_AI_BACKPROP_ENABLED");
  const expected = raw === undefined ||
    !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
  assertEquals(isRustTrainDirEnabled(), expected);
  const creature = new Creature(2, 1);
  const uuid = CreatureUtil.makeUUID(creature);
  const setup = prepareTraining(
    creature,
    { iterations: 1, disableRandomSamples: true },
    uuid.substring(Math.max(0, uuid.length - 8)),
  );
  assertEquals(
    canUseRustTrainDir(
      creature,
      { iterations: 1 },
      Costs.find("MSE"),
      setup,
      false,
    ),
    false,
  );
  if (
    findNativeBackpropLibrary() !== null || findRustTrainDirBinary() !== null
  ) {
    assertEquals(
      canUseRustTrainDir(
        creature,
        { iterations: 1 },
        Costs.find("MSE"),
        setup,
        true,
      ),
      true,
    );
  }
});

/** Two-record data directory shaped for `creature`. */
function twoRecordDataDir(creature: Creature): string {
  const dataSet: DataRecordInterface[] = [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ];
  return makeDataDir(dataSet, dataSet.length, {
    input: creature.input,
    output: creature.output,
  });
}

/**
 * Issue #4241: with Rust enabled, a request neat_ai_backpropagation cannot
 * train is an error that names the reason. It never trains on the TypeScript
 * loop instead.
 */
const UNSUPPORTED_REQUESTS: Array<{
  name: string;
  creature: () => Creature;
  options: TrainOptions;
  cost: () => CostInterface;
  needle: string;
}> = [
  {
    name: "custom cost",
    creature: () => new Creature(2, 1),
    options: { iterations: 1, disableRandomSamples: true },
    cost: () => new ConstantCost(),
    needle: "MSE only",
  },
  {
    name: "dropout",
    creature: () => new Creature(2, 1),
    options: { iterations: 1, disableRandomSamples: true, dropoutRate: 0.2 },
    cost: () => Costs.find("MSE"),
    needle: "dropout",
  },
  {
    name: "Muon",
    creature: () => new Creature(2, 1),
    options: {
      iterations: 1,
      disableRandomSamples: true,
      gradientOrthogonalisation: "muon",
    },
    cost: () => Costs.find("MSE"),
    needle: "Muon",
  },
  {
    name: "recurrent",
    creature: () => new Creature(2, 1, { feedbackEnabled: true }),
    options: { iterations: 1, disableRandomSamples: true },
    cost: () => Costs.find("MSE"),
    needle: "recurrent",
  },
  {
    name: "feedbackLoop",
    creature: () => new Creature(2, 1),
    options: { iterations: 1, disableRandomSamples: true, feedbackLoop: true },
    cost: () => Costs.find("MSE"),
    needle: "feedbackLoop",
  },
];

for (const c of UNSUPPORTED_REQUESTS) {
  Deno.test(`Rust trainDir: ${c.name} throws and names the reason (Issue #4241)`, () => {
    const creature = c.creature();
    const dataDir = twoRecordDataDir(creature);
    __setRustTrainDirEnabledForTests(true);
    try {
      const error = assertThrows(
        () => trainDir(creature, dataDir, c.options, c.cost()),
        ConfigurationError,
      );
      assertEquals(error.reason, "UNSUPPORTED_BY_NATIVE_TRAINER");
      assert(
        error.message.includes(c.needle),
        `the error should name ${c.needle}, got ${error.message}`,
      );
    } finally {
      __setRustTrainDirEnabledForTests(undefined);
      Deno.removeSync(dataDir, { recursive: true });
    }
  });

  Deno.test(`Rust trainDirAsync: ${c.name} rejects and names the reason (Issue #4241)`, async () => {
    const creature = c.creature();
    const dataDir = twoRecordDataDir(creature);
    __setRustTrainDirEnabledForTests(true);
    try {
      const error = await assertRejects(
        () => trainDirAsync(creature, dataDir, c.options, c.cost()),
        ConfigurationError,
      );
      assertEquals(error.reason, "UNSUPPORTED_BY_NATIVE_TRAINER");
      assert(error.message.includes(c.needle));
    } finally {
      __setRustTrainDirEnabledForTests(undefined);
      await Deno.remove(dataDir, { recursive: true });
    }
  });
}

Deno.test("Rust trainDir: an explicit opt-out still trains a custom cost on the TypeScript loop", () => {
  const creature = new Creature(2, 1);
  const dataDir = twoRecordDataDir(creature);
  __setRustTrainDirEnabledForTests(false);
  try {
    const result = trainDir(
      creature,
      dataDir,
      { iterations: 1, disableRandomSamples: true },
      new ConstantCost(),
    );
    assert(Number.isFinite(result.error), "error should be finite");
    assert(result.iteration >= 1);
  } finally {
    __setRustTrainDirEnabledForTests(undefined);
    Deno.removeSync(dataDir, { recursive: true });
  }
});

Deno.test("Rust trainDir: an expired hard deadline is not a reason to skip Rust (Issue #4241)", () => {
  const creature = new Creature(2, 1);
  const options: TrainOptions = {
    iterations: 1,
    disableRandomSamples: true,
    hardDeadlineTS: 1,
  };
  const uuid = CreatureUtil.makeUUID(creature);
  const setup = prepareTraining(
    creature,
    options,
    uuid.substring(Math.max(0, uuid.length - 8)),
  );
  assertEquals(
    rustTrainDirSkipReason(creature, options, Costs.find("MSE"), setup),
    undefined,
  );
});

Deno.test("Rust trainDir: non-backprop options skip the Rust app", () => {
  const forward = new Creature(2, 1);
  const recurrent = new Creature(2, 1, { feedbackEnabled: true });
  const mse = Costs.find("MSE");
  const cases: Array<{
    name: string;
    creature: Creature;
    options: TrainOptions;
    cost: CostInterface;
    needle: string;
  }> = [
    {
      name: "predictive coding",
      creature: forward,
      options: { iterations: 1, predictiveCoding: { enabled: true } },
      cost: mse,
      needle: "predictive coding",
    },
    {
      name: "custom cost",
      creature: forward,
      options: { iterations: 1 },
      cost: new ConstantCost(),
      needle: "MSE only",
    },
    {
      name: "dropout",
      creature: forward,
      options: { iterations: 1, dropoutRate: 0.2 },
      cost: mse,
      needle: "dropout",
    },
    {
      name: "Muon",
      creature: forward,
      options: { iterations: 1, gradientOrthogonalisation: "muon" },
      cost: mse,
      needle: "Muon",
    },
    {
      name: "recurrent",
      creature: recurrent,
      options: { iterations: 1 },
      cost: mse,
      needle: "recurrent",
    },
    {
      name: "feedbackLoop",
      creature: forward,
      options: {
        iterations: 1,
        feedbackLoop: true,
        disableRandomSamples: true,
      },
      cost: mse,
      needle: "feedbackLoop",
    },
  ];

  for (const c of cases) {
    const uuid = CreatureUtil.makeUUID(c.creature);
    const setup = prepareTraining(
      c.creature,
      { ...c.options, disableRandomSamples: true },
      uuid.substring(Math.max(0, uuid.length - 8)),
    );
    const reason = rustTrainDirSkipReason(
      c.creature,
      c.options,
      c.cost,
      setup,
    );
    assert(reason !== undefined, `${c.name} should skip Rust`);
    assert(
      reason.includes(c.needle),
      `${c.name} skip reason should mention ${c.needle}, got ${reason}`,
    );
    assertEquals(
      canUseRustTrainDir(c.creature, c.options, c.cost, setup, true),
      false,
      `${c.name} must not call the Rust app`,
    );
  }
});

Deno.test("Rust trainDir: trainingSampleRate with disableRandomSamples is eligible", () => {
  const creature = new Creature(2, 1);
  const uuid = CreatureUtil.makeUUID(creature);
  const setup = prepareTraining(
    creature,
    { iterations: 1, disableRandomSamples: true, trainingSampleRate: 0.5 },
    uuid.substring(Math.max(0, uuid.length - 8)),
  );
  assertEquals(
    rustTrainDirSkipReason(
      creature,
      { iterations: 1, disableRandomSamples: true, trainingSampleRate: 0.5 },
      Costs.find("MSE"),
      setup,
    ),
    undefined,
  );
  if (
    findNativeBackpropLibrary() !== null || findRustTrainDirBinary() !== null
  ) {
    assertEquals(
      canUseRustTrainDir(
        creature,
        { iterations: 1, disableRandomSamples: true, trainingSampleRate: 0.5 },
        Costs.find("MSE"),
        setup,
        true,
      ),
      true,
    );
  }
});

Deno.test("Rust trainDir: random trainingSampleRate is eligible (Backpropagation#77)", () => {
  const creature = new Creature(2, 1);
  const uuid = CreatureUtil.makeUUID(creature);
  const setup = prepareTraining(
    creature,
    { iterations: 1, disableRandomSamples: false, trainingSampleRate: 0.5 },
    uuid.substring(Math.max(0, uuid.length - 8)),
  );
  assertEquals(
    rustTrainDirSkipReason(
      creature,
      { iterations: 1, disableRandomSamples: false, trainingSampleRate: 0.5 },
      Costs.find("MSE"),
      setup,
    ),
    undefined,
  );
  if (
    findNativeBackpropLibrary() !== null || findRustTrainDirBinary() !== null
  ) {
    assertEquals(
      canUseRustTrainDir(
        creature,
        { iterations: 1, disableRandomSamples: false, trainingSampleRate: 0.5 },
        Costs.find("MSE"),
        setup,
        true,
      ),
      true,
    );
  }
});

Deno.test({
  name: "Rust trainDir FFI: MSE forward-only trains when library is present",
  fn: () => {
    closeNativeBackpropLibrary();
    __closeNativeBackpropLibraryForTests();
    if (!isNativeBackpropAvailable()) {
      return;
    }
    const creature = new Creature(2, 1);
    const dataSet: DataRecordInterface[] = [
      { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
      { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
    ];
    const dataDir = makeDataDir(dataSet, dataSet.length, {
      input: creature.input,
      output: creature.output,
    });
    __setRustTrainDirEnabledForTests(true);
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
      __setRustTrainDirEnabledForTests(undefined);
      closeNativeBackpropLibrary();
      Deno.removeSync(dataDir, { recursive: true });
    }
  },
  sanitizeResources: false,
  sanitizeOps: false,
});

Deno.test("Rust trainDir: MSE forward-only still trains when Rust is unused", () => {
  const creature = new Creature(2, 1);
  const dataSet: DataRecordInterface[] = [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ];
  const dataDir = makeDataDir(dataSet, dataSet.length, {
    input: creature.input,
    output: creature.output,
  });
  __setRustTrainDirEnabledForTests(false);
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
    __setRustTrainDirEnabledForTests(undefined);
    Deno.removeSync(dataDir, { recursive: true });
  }
});
