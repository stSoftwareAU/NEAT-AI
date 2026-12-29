import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { recordDirectory } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import {
  adoptDiscoveryTeardownLatch,
  DiscoveryTeardownLatch,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { isRustGpuAvailable } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { buildDiscoverResponsePayload } from "@multithreading/workers/WorkerProcessor.ts";
import { chooseDiscoveryCompleteOutcome } from "@neat/DiscoveryOutcome.ts";
import type { Logger } from "@utils/Logger.ts";

/**
 * What a whole search for structural improvements says to its caller, from the
 * folder with training data to the outcome of the discovery event (GRQ #4609,
 * Issue #5914). The crate's own tests cover how the search goes.
 */

// The library may hold a handle that outlives a test.
const HOW = { sanitizeResources: false, sanitizeOps: false };

function makeCreature(): Creature {
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-1", weight: 0.5 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.5 },
    ],
  });
  CreatureUtil.makeUUID(creature);
  return creature;
}

interface Setting {
  creature: Creature;
  /** Holds the training data. */
  data: string;
  /** Has a folder for each search while it runs. */
  base: string;
  lines: string[];
  search: (options?: NeatOptions) => Promise<DiscoverResult>;
}

/** Gives `look` a folder with `files` files of `records` samples each. */
async function withData(
  { files, records }: { files: number; records: number },
  look: (setting: Setting) => Promise<void>,
): Promise<void> {
  const data = await Deno.makeTempDir({ prefix: "discovery-outcome-" });
  const base = await Deno.makeTempDir({ prefix: "discovery-outcome-" });
  const samples = Float32Array.from(
    { length: records * 2 },
    (_, at) => at % 2 === 0 ? at / 2 : at - 1,
  );
  const lines: string[] = [];
  const log = (...parts: unknown[]) => void lines.push(parts.join(" "));
  const logger: Logger = { debug: log, info: log, warn: log, error: log };
  const creature = makeCreature();
  try {
    await Promise.all(
      Array.from(
        { length: files },
        (_, at) =>
          Deno.writeFile(
            `${data}/sample-${at}.bin`,
            new Uint8Array(samples.buffer),
          ),
      ),
    );
    await look({
      creature,
      data,
      base,
      lines,
      search: (options) =>
        recordDirectory(
          creature,
          data,
          createNeatConfig({
            costName: "MSE",
            discoverySampleRate: 1,
            discoveryRecordTimeOutMinutes: 1,
            discoveryAnalysisTimeoutMinutes: 1,
            discoveryBaseDirectory: base,
            log: 1,
            logger,
            ...options,
          }),
        ),
    });
    const left = await Array.fromAsync(Deno.readDir(base));
    assertEquals(left.map(({ name }) => name), [], "nothing stays behind");
  } finally {
    await Deno.remove(data, { recursive: true });
    await Deno.remove(base, { recursive: true });
  }
}

/** The outcome that a caller of the worker is told. */
function toldOutcome(result: DiscoverResult): string {
  return chooseDiscoveryCompleteOutcome(buildDiscoverResponsePayload(result));
}

async function holdsSomething(folder: string): Promise<boolean> {
  for await (const _ of Deno.readDir(folder)) return true;
  return false;
}

Deno.test(
  "recordDirectory labels a pass that searched to the end as completed, or says that it had no GPU",
  HOW,
  () =>
    withData({ files: 2, records: 4 }, async ({ creature, lines, search }) => {
      const result = await search();
      assertEquals(result.ID, creature.uuid);
      // Only a GPU can look for new synapses and neurons.
      const gpu = await isRustGpuAvailable();
      assertEquals(
        result.analysisOutcome,
        gpu ? "completed" : "native-analysis-unavailable",
      );
      assertEquals(result.recordCoverage, undefined);
      assertEquals(
        toldOutcome(result),
        gpu ? "no_change" : "analysis_incomplete",
      );
      // The search says this when all is done, after the last regular look.
      assertStringIncludes(lines.join("\n"), "Discovery Performance Summary");
    }),
);

Deno.test(
  "recordDirectory labels a recording that failed as skipped-recording-failed",
  HOW,
  () =>
    withData({ files: 1, records: 4 }, async (setting) => {
      // The search keeps what is in the folder, and cannot use this.
      const folder = `${setting.base}/${setting.creature.uuid}`;
      await Deno.mkdir(folder);
      await Deno.writeTextFile(`${folder}/chunks`, "");
      const result = await setting.search({ discoverySkipRecordPhase: true });
      assertEquals(result.analysisOutcome, "skipped-recording-failed");
      assertEquals(toldOutcome(result), "analysis_incomplete");
      assertStringIncludes(setting.lines.join("\n"), "chunks");
    }),
);

Deno.test(
  "recordDirectory names the training data that it cannot read",
  HOW,
  () =>
    withData({ files: 1, records: 4 }, async ({ data, search }) => {
      await Deno.writeFile(`${data}/damaged.bin`, new Uint8Array(7));
      await assertRejects(search, DiscoveryError, "damaged.bin");
    }),
);

Deno.test(
  "recordDirectory labels a record timeout with too little coverage as skipped-record-coverage",
  HOW,
  () =>
    withData({ files: 3, records: 20_000 }, async ({ search }) => {
      const result = await search({
        discoveryRecordTimeOutMinutes: 1e-9,
        discoveryMinRecordCoverage: 0.5,
      });
      assertEquals(result.analysisOutcome, "skipped-record-coverage");
      const coverage = result.recordCoverage;
      assert(coverage);
      assertEquals([coverage.totalFiles, coverage.fileSetSize], [3, 3]);
      assert(coverage.recordsProcessed >= 1);
      assert(coverage.coverageFraction < 0.5);
      assertEquals(
        buildDiscoverResponsePayload(result).recordCoverage,
        coverage,
      );
      assertEquals(toldOutcome(result), "analysis_incomplete");
    }),
);

Deno.test(
  "recordDirectory looks first at the neurons that it was given, by UUID or by id",
  HOW,
  () =>
    withData({ files: 1, records: 4 }, async ({ creature, lines, search }) => {
      const output = creature.neurons.at(-1)!;
      await search({
        discoveryFocusNeuronUUIDs: ["hidden-1", output.id, "nobody"],
      });
      const all = lines.join("\n");
      assertStringIncludes(all, "focus neurons: hidden-1, output-0");
      assertStringIncludes(all, "Forced focus neuron 'nobody' did not resolve");
    }),
);

Deno.test(
  "recordDirectory refuses a creature whose UUID leads out of the folder (Issue #3670)",
  HOW,
  () =>
    withData({ files: 1, records: 4 }, async ({ creature, search }) => {
      creature.uuid = "../../escape";
      await assertRejects(search, TopologyError, "../../escape");
    }),
);

/** Runs `work` as a worker that can be told to end. */
async function inWorker(
  work: (latch: DiscoveryTeardownLatch) => Promise<void>,
): Promise<void> {
  const latch = new DiscoveryTeardownLatch();
  adoptDiscoveryTeardownLatch(latch.buffer);
  try {
    await work(latch);
  } finally {
    adoptDiscoveryTeardownLatch(new DiscoveryTeardownLatch().buffer);
  }
}

Deno.test(
  "recordDirectory stops once the worker is about to end",
  HOW,
  () =>
    inWorker((latch) =>
      withData({ files: 50, records: 200_000 }, async ({ base, search }) => {
        const begun = performance.now();
        const searching = assertRejects(
          () => search({ discoveryRustFlushRecords: 10_000 }),
          DiscoveryError,
          "worker teardown has begun",
        );
        // Until it has a folder it has not begun.
        // deno-lint-ignore no-await-in-loop
        while (!await holdsSomething(base)) {
          // deno-lint-ignore no-await-in-loop
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        latch.begin();
        await searching;
        assert(performance.now() - begun < 30_000);
      })
    ),
);

// The last one, because the process does not ask for the library again.
Deno.test(
  "recordDirectory labels an unavailable discovery library as skipped-discovery-unavailable",
  HOW,
  () =>
    inWorker((latch) =>
      withData({ files: 1, records: 4 }, async ({ lines, search }) => {
        latch.begin();
        const result = await search();
        assertEquals(result.analysisOutcome, "skipped-discovery-unavailable");
        assertStringIncludes(lines.join("\n"), "worker teardown has begun");
      })
    ),
);
