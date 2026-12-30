import { assert, assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path/join";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import type { DiscoveryDirResult } from "@discovery/DiscoveryRunner.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { Costs } from "../../src/Costs.ts";
import { HOW, makeCreature, names, withData } from "./_withData.ts";

/**
 * A whole discovery cycle through the Rust library: the options that reach it,
 * the answer, and the files. `neat-ai/tests/cycle.rs` has the rules it goes by.
 */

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
  "discoveryDir tries the best failures again when nothing else is left to try",
  HOW,
  () =>
    withData(async ({ lines, discover }) => {
      // Every change that the search finds for this creature makes it worse.
      const weights = [1.2, 1.6, 1, 0.8, 1.9];
      const squashes = ["TANH", "IDENTITY", "TANH"];
      const { neurons, synapses, ...rest } = exportJSON(makeCreature());
      const stuck = Creature.fromJSON({
        ...rest,
        neurons: neurons.map((each, at) => ({ ...each, squash: squashes[at] })),
        synapses: synapses.map((each, at) => ({
          ...each,
          weight: weights[at],
        })),
      });
      const tried = async (options: NeatOptions) => {
        const { evaluations } = await discover(options, stuck);
        const [, ...changes] = evaluations ?? [];
        assert(changes.every(({ improved }) => !improved));
        return changes.length;
      };
      const retried = () =>
        lines.splice(0).some((line) => line.includes("failure-cache bypass"));

      assertEquals(await tried({}), 3);
      assertEquals(retried(), false);
      // All three are in the failure cache now. One is tried for each thread.
      assertEquals(await tried({ threads: 2 }), 2);
      assertEquals(retried(), true);
      const never = { discoveryFailureCacheBypassOnDrought: false };
      assertEquals(await tried(never), 0);
      assertEquals(retried(), false);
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

Deno.test(
  "discoveryDir analyses a recording that an earlier run left",
  HOW,
  () =>
    withData(async ({ creature, lines, discover }) => {
      const recorded = await discover({ discoveryDisableCleanup: true });
      assert(squashes(recorded, true).length > 0, lines.join("\n"));

      lines.length = 0;
      // No failure cache, so that nothing is held back.
      const again = await discover({
        discoverySkipRecordPhase: true,
        discoveryFailureCacheDir: undefined,
      });
      assertEquals(again.discovery.ID, creature.uuid);
      const said = lines.join("\n");
      assert(said.includes("skipping record phase"), said);
      assert(!said.includes("recorded time"), said);
      assert(/selected [1-9]\d* focus neurons/.test(said), said);
      const tried = ({ evaluations }: DiscoveryDirResult) =>
        evaluations?.map((each) => [each.description, each.error]);
      assertEquals(tried(again), tried(recorded));
    }),
);
