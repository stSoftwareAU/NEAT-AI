import { assert, assertEquals, assertRejects } from "@std/assert";
import { dirname } from "@std/path/dirname";
import { join } from "@std/path/join";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import {
  type DiscoveryReplayDirInput,
  type DiscoveryReplayDirResult,
  DiscoveryReplayRunner,
} from "@discovery/DiscoveryReplayRunner.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { Costs } from "../../src/Costs.ts";
import { HOW, names, type Setting, withData } from "./_withData.ts";

/**
 * Whole replays through the Rust library: the options that reach it, the
 * answer, and the files. `neat-ai/tests/replay.rs` has the rules it goes by.
 */

type Replay = (
  given?: Partial<DiscoveryReplayDirInput>,
) => Promise<DiscoveryReplayDirResult>;

/** Gives `look` a success cache with what one discovery cycle put into it. */
function withSuccesses(
  look: (setting: Setting & { replay: Replay }) => Promise<void>,
): Promise<void> {
  return withData(async (setting) => {
    const { creature, data, successes, lines, discover } = setting;
    const { improvement } = await discover();
    assert(improvement, lines.join("\n"));
    const replay: Replay = ({ options, ...given } = {}) =>
      new DiscoveryReplayRunner().replayDir({
        creature,
        dataDir: data,
        options: {
          costName: "MSE",
          threads: 2,
          discoverySuccessCacheDir: successes,
          ...options,
        },
        ...given,
      });
    await look({ ...setting, replay });
  });
}

Deno.test(
  "discoveryReplayDir helps a creature again with what helped before",
  HOW,
  () =>
    withSuccesses(async ({ creature, data, successes, replay }) => {
      const before = exportJSON(creature);
      const cached = await names(join(successes, "change-squash"));
      const { original, improvement, ...result } = await replay();
      assertEquals(
        exportJSON(creature),
        before,
        "the creature stays as it was",
      );
      assertEquals(result.evaluatedSingles, cached.length);
      assertEquals([result.pruned, result.timedOut], [0, undefined]);

      // The better creature is better by the scoring that evolution uses, too.
      assert(improvement);
      assertEquals(improvement.scoreDelta, improvement.score - original.score);
      const better = Creature.fromJSON(
        improvement.creature as CreatureExport,
      );
      better.validate();
      const cost = Costs.find("MSE");
      const [now, then] = await Promise.all(
        [better, creature].map((each) => each.evaluateDir(data, cost, false)),
      );
      assert(now.error < then.error, `${now.error} ${then.error}`);
      assertEquals(await names(join(successes, "change-squash")), cached);
    }),
);

Deno.test(
  "discoveryReplayDir leaves out a change that the creature has",
  HOW,
  () =>
    withSuccesses(async ({ replay }) => {
      const { improvement } = await replay();
      assert(improvement);
      const better = Creature.fromJSON(
        improvement.creature as CreatureExport,
      );
      const again = await replay({ creature: better });
      assert(again.skippedAlreadyApplied > 0);
    }),
);

Deno.test(
  "discoveryReplayDir files away a change that no longer helps",
  HOW,
  () =>
    withSuccesses(async ({ data, successes, replay }) => {
      // The creature makes no error any more with these targets.
      const file = join(data, "samples.bin");
      const records = new Float32Array((await Deno.readFile(file)).buffer);
      records.fill(0);
      const still = Creature.fromJSON({
        input: 2,
        output: 1,
        neurons: [
          { type: "hidden", uuid: "hidden-1", squash: "SINUSOID", bias: 0 },
          { type: "hidden", uuid: "hidden-2", squash: "SINUSOID", bias: 0 },
          { type: "output", uuid: "output-0", squash: "TANH", bias: 0 },
        ],
        synapses: [
          { fromUUID: "input-0", toUUID: "hidden-1", weight: 1 },
          { fromUUID: "input-1", toUUID: "hidden-2", weight: 1 },
          { fromUUID: "hidden-1", toUUID: "output-0", weight: 1 },
          { fromUUID: "hidden-2", toUUID: "output-0", weight: 1 },
        ],
      });
      await Deno.writeFile(file, new Uint8Array(records.buffer));

      const result = await replay({ creature: still });
      assertEquals(result.improvement, undefined);
      assert(result.pruned > 0);
      const [left, archived] = await Promise.all(
        [successes, join(dirname(successes), "obsolete")].map((folder) =>
          names(join(folder, "change-squash"))
        ),
      );
      assertEquals([left.length, archived.length], [0, result.pruned]);
    }),
);

Deno.test(
  "discoveryReplayDir tries nothing when its time is up or it is told to stop",
  HOW,
  () =>
    withSuccesses(async ({ successes, replay }) => {
      const cached = await names(join(successes, "change-squash"));
      const stopped = await Promise.all([
        replay({ signal: AbortSignal.abort() }),
        replay({ deadlineTS: Date.now() - 1 }),
        replay({ deadlineTS: Date.now() - 1, timeoutMinutes: 5 }),
        replay({ deadlineTS: Date.now() + 300_000, timeoutMinutes: 1e-9 }),
      ]);
      for (const { timedOut, improvement, evaluatedSingles } of stopped) {
        assertEquals([timedOut, improvement, evaluatedSingles], [
          true,
          undefined,
          0,
        ]);
      }
      assertEquals(await names(join(successes, "change-squash")), cached);
      const { timedOut, improvement } = await replay({
        deadlineTS: Date.now() + 300_000,
        timeoutMinutes: 5,
      });
      assert(!timedOut && improvement);
    }),
);

Deno.test(
  "discoveryReplayDir tells how the creature's own score has changed",
  HOW,
  () =>
    withSuccesses(async ({ successes, replay }) => {
      const verified = { discoveryReplayVerifyScores: true };
      const { original, verifiedImprovement, baselineRescore } = await replay({
        options: { ...verified, discoverySuccessCacheDir: successes },
      });
      assertEquals(baselineRescore?.actualScore, original.score);
      assert(verifiedImprovement?.improved);
      assert(verifiedImprovement.score > original.score);
    }),
);

Deno.test(
  "discoveryReplayDir stops at a cache file that it cannot read, and names it",
  HOW,
  () =>
    withSuccesses(async ({ successes, replay }) => {
      const path = join(successes, "change-squash", "damaged.json");
      await Deno.writeTextFile(path, "{ cut sh");
      const error = await assertRejects(() => replay(), DiscoveryError, path);
      assertEquals(error.reason, "CACHE_UNUSABLE");
    }),
);
