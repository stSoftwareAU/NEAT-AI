import { assert, assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path/join";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import type { DiscoveryDirResult } from "@discovery/DiscoveryRunner.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import type { Logger } from "@utils/Logger.ts";
import { closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import { Costs } from "../../src/Costs.ts";

/**
 * A whole discovery cycle through the Rust library: the options that reach it,
 * the answer, and the files. `neat-ai/tests/cycle.rs` has the rules it goes by.
 *
 * The search finds other activation functions without a GPU. Of those that it
 * proposes for this creature, one helps and one makes things worse.
 */

// The library may hold a handle that outlives a test.
const HOW = { sanitizeResources: false, sanitizeOps: false };

const FILE = "samples.bin";

function makeCreature(): Creature {
  return Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-1", squash: "SINUSOID", bias: 0.1 },
      { type: "hidden", uuid: "hidden-2", squash: "SINUSOID", bias: -0.1 },
      { type: "output", uuid: "output-0", squash: "TANH", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-1", weight: 3 },
      { fromUUID: "input-1", toUUID: "hidden-2", weight: -2 },
      { fromUUID: "hidden-1", toUUID: "hidden-2", weight: 0.3 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 1 },
      { fromUUID: "hidden-2", toUUID: "output-0", weight: 0.5 },
    ],
  });
}

/** How far apart the two inputs are, for a grid of them. */
function samples(): Uint8Array<ArrayBuffer> {
  const side = [0, 1, 2, 3, 4, 5, 6, 7].map((at) => at / 8);
  const records = side.flatMap((a) => side.map((b) => [a, b, Math.abs(a - b)]));
  return new Uint8Array(Float32Array.from(records.flat()).buffer);
}

interface Setting {
  creature: Creature;
  data: string;
  successes: string;
  failures: string;
  lines: string[];
  discover: (options?: NeatOptions) => Promise<DiscoveryDirResult>;
}

/** Gives `look` a folder with training data and two empty caches. */
async function withData(
  look: (setting: Setting) => Promise<void>,
): Promise<void> {
  const folder = await Deno.makeTempDir({ prefix: "discovery-runner-" });
  const data = join(folder, "data");
  const searches = join(folder, "searches");
  const successes = join(folder, "successes");
  const failures = join(folder, "failures");
  const lines: string[] = [];
  const log = (...parts: unknown[]) => void lines.push(parts.join(" "));
  const logger: Logger = { debug: log, info: log, warn: log, error: log };
  const creature = makeCreature();
  const archives: string[] = [];
  try {
    await Deno.mkdir(data);
    await Deno.mkdir(searches);
    await Deno.writeFile(join(data, FILE), samples());
    await look({
      creature,
      data,
      successes,
      failures,
      lines,
      discover: async (options) => {
        const result = await creature.discoveryDir(data, {
          costName: "MSE",
          threads: 2,
          discoverySampleRate: 1,
          discoveryRecordTimeOutMinutes: 1,
          discoveryAnalysisTimeoutMinutes: 1,
          discoveryBaseDirectory: searches,
          discoverySuccessCacheDir: successes,
          discoveryFailureCacheDir: failures,
          log: 1,
          logger,
          ...options,
        });
        if (result.candidateArchiveDir) {
          archives.push(result.candidateArchiveDir);
        }
        return result;
      },
    });
    assertEquals(await names(searches), [], "no search stays behind");
    assertEquals(await names(data), [FILE]);
  } finally {
    await Promise.all(
      [folder, ...archives].map((path) =>
        Deno.remove(path, { recursive: true })
      ),
    );
    closeNeatAiLibrary();
  }
}

async function names(folder: string): Promise<string[]> {
  const entries = await Array.fromAsync(Deno.readDir(folder));
  return entries.map(({ name }) => name);
}

/** The changes of activation function that were tried and turned out `improved`. */
function squashes({ evaluations }: DiscoveryDirResult, improved: boolean) {
  return evaluations?.filter((each) =>
    each.changeType === "change-squash" && each.improved === improved
  ) ?? [];
}

Deno.test(
  "discoveryDir answers with a better creature and how each one did",
  HOW,
  () =>
    withData(async (setting) => {
      const { creature, data, successes, failures, lines, discover } = setting;
      const before = exportJSON(creature);
      const result = await discover();

      assertEquals(result.discovery.ID, creature.uuid);
      assertEquals(
        exportJSON(creature),
        before,
        "the creature stays as it was",
      );

      // The better creature is better by the scoring that evolution uses, too.
      const { improvement, original } = result;
      assert(improvement, lines.join("\n"));
      assertEquals(improvement.scoreDelta, improvement.score - original.score);
      const better = Creature.fromJSON(improvement.creature);
      better.validate();
      const cost = Costs.find("MSE");
      const [now, then] = await Promise.all(
        [better, creature].map((each) => each.evaluateDir(data, cost, false)),
      );
      assert(now.error < then.error, `${now.error} ${then.error}`);

      const [first, ...others] = result.evaluations ?? [];
      assertEquals(first.kind, "original");
      assertEquals(first.error, original.error);
      assert(others.every(({ kind }) => kind === "candidate"));
      const [helped, harmed] = [
        squashes(result, true),
        squashes(result, false),
      ];
      assert(helped.length > 0 && harmed.length > 0, lines.join("\n"));

      // What was scored is filed, and both caches know how it went.
      assert(result.candidateArchiveDir);
      assert((await Deno.stat(result.candidateArchiveDir)).isDirectory);
      const [good, bad] = await Promise.all(
        [successes, failures].map((cache) =>
          names(join(cache, "change-squash"))
        ),
      );
      assertEquals([good.length, bad.length], [helped.length, harmed.length]);
    }),
);

Deno.test(
  "discoveryDir doesn't try a change again that made things worse",
  HOW,
  () =>
    withData(async ({ discover }) => {
      const first = await discover();
      assert(squashes(first, false).length > 0);
      const second = await discover();
      assertEquals(second.original, first.original);
      assertEquals(squashes(second, false), []);
      assert(squashes(second, true).length > 0);
    }),
);

Deno.test(
  "discoveryDir comes out the same again with the same seed",
  HOW,
  () =>
    withData(async ({ discover }) => {
      const options: NeatOptions = {
        seed: 7,
        discoverySuccessCacheDir: undefined,
        discoveryFailureCacheDir: undefined,
      };
      const first = await discover(options);
      const second = await discover(options);
      assert(first.improvement);
      assertEquals(second.improvement, first.improvement);
      assertEquals(second.additionalImprovements, first.additionalImprovements);
    }),
);

Deno.test(
  "discoveryDir stops at a cache file that it cannot read, and names it",
  HOW,
  () =>
    withData(async ({ successes, discover }) => {
      const path = join(successes, "remove-low-impact", "damaged.json");
      await Deno.mkdir(join(successes, "remove-low-impact"), {
        recursive: true,
      });
      await Deno.writeTextFile(path, "{ cut sh");
      const error = await assertRejects(() => discover(), DiscoveryError, path);
      assertEquals(error.reason, "CACHE_UNUSABLE");
    }),
);

Deno.test(
  "discoveryDir tells how each creature did unless it is told not to",
  HOW,
  () =>
    withData(async ({ lines, discover }) => {
      const summary = (line: string) => line.includes("evaluation summary");
      await discover();
      assert(lines.splice(0).some(summary));
      await discover({ discoveryDisableEvaluationSummaryLogging: true });
      assertEquals(lines.filter(summary), []);
    }),
);

Deno.test(
  "discoveryDir refuses options that leave it nothing to do",
  HOW,
  () =>
    withData(async ({ discover }) => {
      await assertRejects(
        () => discover({ discoverySampleRate: 0 }),
        ConfigurationError,
        "discoverySampleRate",
      );
      await assertRejects(
        () => discover({ discoveryRecordTimeOutMinutes: 0 }),
        ConfigurationError,
        "discoveryRecordTimeOutMinutes",
      );
    }),
);

Deno.test(
  "discoveryDir says when the search looked at nothing",
  HOW,
  () =>
    withData(async ({ discover }) => {
      const { discovery } = await discover({ discoveryMaxNeurons: 0 });
      assertEquals(discovery.analysisOutcome, "skipped-max-neurons");
    }),
);

Deno.test(
  "discoveryDir names the cost that it cannot score with",
  HOW,
  () =>
    withData(async ({ discover }) => {
      await assertRejects(
        // @ts-expect-error: JavaScript can give any name.
        () => discover({ costName: "NO-SUCH-COST" }),
        TopologyError,
        "NO-SUCH-COST",
      );
    }),
);

Deno.test(
  "discoveryDir stops when the disk is almost full",
  HOW,
  () =>
    withData(async ({ discover }) => {
      const error = await assertRejects(
        () =>
          discover({
            discoveryDiskSpace: {
              enabled: true,
              minFreeDiskMB: Number.MAX_SAFE_INTEGER,
              criticalFreeDiskMB: Number.MAX_SAFE_INTEGER,
            },
          }),
        DiscoveryError,
        "critically low disk space",
      );
      assertEquals(error.reason, "DISK_SPACE_CRITICAL");
    }),
);
