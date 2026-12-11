import { assertEquals } from "@std/assert";
import { stripAnsiCode } from "@std/fmt/colors";
import { stub } from "@std/testing/mock";
import { Creature } from "@creature";
import { Costs } from "@costs";
import { runSingleEpoch } from "@architecture/training/TrainingEpoch.ts";
import { createEpochState } from "@architecture/training/TrainingOutcome.ts";
import { prepareTraining } from "@architecture/training/TrainingSetup.ts";
import { getLogger, setLogger, SILENT_LOGGER } from "@utils/Logger.ts";

for (const budgetMs of [0, -500, 999, 1000]) {
  Deno.test(`TrainingEpoch - timeout reports a budget of ${budgetMs}ms`, () => {
    const dir = Deno.makeTempDirSync({ prefix: "training-epoch-" });
    const previousLogger = getLogger();
    try {
      const path = `${dir}/sample.bin`;
      Deno.writeFileSync(path, new Uint8Array(new Float32Array([0, 1]).buffer));
      const creature = Creature.fromJSON({
        input: 1,
        output: 1,
        neurons: [{
          type: "output",
          uuid: "output-0",
          squash: "IDENTITY",
          bias: 0,
        }],
        synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 1 }],
      });
      const options = { disableRandomSamples: true, sparseRatio: 1 };
      const startTS = 10_000;
      const setup = prepareTraining(creature, {
        ...options,
        hardDeadlineTS: startTS + budgetMs,
      }, "4b3d25ee");
      const state = createEpochState(setup);
      const warnings: string[] = [];
      const infos: string[] = [];
      setLogger({
        ...SILENT_LOGGER,
        warn: (...args) => warnings.push(stripAnsiCode(args.join(" "))),
        info: (...args) => infos.push(stripAnsiCode(args.join(" "))),
      });

      // The epoch starts at 10,000ms and checks its deadline at 12,000ms.
      let firstClockRead = true;
      using _clock = stub(Date, "now", () => {
        if (firstClockRead) {
          firstClockRead = false;
          return startTS;
        }
        return startTS + 2_000;
      });
      const result = runSingleEpoch(
        creature,
        [path],
        options,
        Costs.find("MSE"),
        setup,
        state,
      );

      assertEquals(result.counter, 1);
      assertEquals(result.trainingStopped, true);
      assertEquals(state.timedOut, true);
      assertEquals(
        warnings,
        budgetMs < 1000
          ? [
            `Training 4b3d25ee had an implausibly small budget of ${budgetMs}ms (< 1000ms) — likely a queue delay or misconfiguration; no useful training performed.`,
          ]
          : [],
      );
      assertEquals(
        infos,
        budgetMs < 1000 ? [] : ["Training 4b3d25ee timed out after 2s"],
      );
    } finally {
      setLogger(previousLogger);
      Deno.removeSync(dir, { recursive: true });
    }
  });
}
