/**
 * Issue #4096: the "breeding" watchdog marker used to cover parent selection,
 * result processing and offspring handling, so a breach line reading
 * `inFlightPhase=breeding` could not say which one blocked. One real evolve()
 * generation must now announce each piece under its own name, in order.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "../../src/Creature.ts";
import type { NeatOptions } from "../../src/config/NeatOptions.ts";
import { Neat } from "../../src/NEAT/Neat.ts";
import { evolve } from "../../src/NEAT/NeatEvolution.ts";
import { getLogger, setLogger } from "../../src/utils/Logger.ts";
import { WorkerHandler } from "../../src/multithreading/workers/WorkerHandler.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "../../src/architecture/DataSet.ts";

function createTestDataDir(): string {
  const records: DataRecordInterface[] = [];
  for (let i = 0; i < 20; i++) {
    records.push({
      input: new Float32Array([Math.random(), Math.random()]),
      output: new Float32Array([Math.random()]),
    });
  }
  return makeDataDir(records, 2000);
}

Deno.test(
  "evolve: breeding is announced as parent-selection, result-processing, breeding, then mutation (Issue #4096)",
  async () => {
    const workers = [new WorkerHandler(createTestDataDir(), "MSE", true)];
    try {
      const seedCreature = new Creature(2, 1, { layers: [{ count: 3 }] });
      const neat = new Neat(2, 1, {
        creatures: [seedCreature.exportJSON()],
        populationSize: 10,
        elitism: 2,
      } as NeatOptions, workers);
      await neat.populatePopulation(seedCreature);

      const received: string[] = [];
      neat.setPhaseObserver((phase) => received.push(phase));

      await evolve(neat);

      const order = [
        "parent-selection",
        "result-processing",
        "breeding",
        "mutation",
      ].map((name) => {
        const index = received.indexOf(name);
        assert(index >= 0, `phase ${name} was never announced: ${received}`);
        return index;
      });
      for (let i = 1; i < order.length; i++) {
        assert(
          order[i] > order[i - 1],
          `phases out of order: ${received.join(",")}`,
        );
      }
      assertEquals(
        received[received.indexOf("result-processing") + 1],
        "breeding",
        "breeding must follow result-processing directly",
      );
    } finally {
      await Promise.all(workers.map((w) => w.waitUntilReady().catch(() => {})));
      for (const w of workers) w.terminate();
    }
  },
);

Deno.test(
  "evolve: the fine-tune population is announced as fine-tune, after write-scores and before parent-selection (Issue #4096)",
  async () => {
    const workers = [new WorkerHandler(createTestDataDir(), "MSE", true)];
    try {
      const seedCreature = new Creature(2, 1, { layers: [{ count: 3 }] });
      const neat = new Neat(2, 1, {
        creatures: [seedCreature.exportJSON()],
        populationSize: 10,
        elitism: 2,
      } as NeatOptions, workers);
      await neat.populatePopulation(seedCreature);

      const received: string[] = [];
      neat.setPhaseObserver((phase) => received.push(phase));

      await evolve(neat);

      // Positive control: both neighbours must be announced, otherwise the
      // ordering checks below could pass against an empty or truncated run.
      assert(
        received.includes("write-scores"),
        `write-scores was never announced: ${received}`,
      );
      assert(
        received.includes("parent-selection"),
        `parent-selection was never announced: ${received}`,
      );

      const fineTuneIndex = received.indexOf("fine-tune");
      assert(
        fineTuneIndex >= 0,
        `phase fine-tune was never announced: ${received}`,
      );

      const precedingWriteScores = received.lastIndexOf(
        "write-scores",
        fineTuneIndex,
      );
      assert(
        precedingWriteScores >= 0 && precedingWriteScores < fineTuneIndex,
        `fine-tune must follow write-scores: ${received}`,
      );

      const parentSelectionIndex = received.indexOf("parent-selection");
      assert(
        fineTuneIndex < parentSelectionIndex,
        `fine-tune must precede parent-selection: ${received}`,
      );

      // fine-tune re-announces itself with operation detail before each candidate batch (Issue #4231).
      let closingIndex = fineTuneIndex + 1;
      while (
        closingIndex < received.length && received[closingIndex] === "fine-tune"
      ) {
        closingIndex++;
      }
      assertEquals(
        received[closingIndex],
        "untracked",
        "the phase after fine-tune must be untracked",
      );
    } finally {
      await Promise.all(workers.map((w) => w.waitUntilReady().catch(() => {})));
      for (const w of workers) w.terminate();
    }
  },
);

Deno.test(
  "evolve: the verbose [Timing] line itemises fineTune= between writeScores= and mutation= (Issue #4096)",
  async () => {
    const lines: string[] = [];
    const record = (...args: unknown[]) => {
      lines.push(args.map((a) => String(a)).join(" "));
    };
    const logger = { debug: record, info: record, warn: record, error: record };
    const priorLogger = getLogger();
    const workers = [new WorkerHandler(createTestDataDir(), "MSE", true)];
    try {
      const seedCreature = new Creature(2, 1, { layers: [{ count: 3 }] });
      const neat = new Neat(2, 1, {
        creatures: [seedCreature.exportJSON()],
        populationSize: 10,
        elitism: 2,
        verbose: true,
        logger,
      } as NeatOptions, workers);
      await neat.populatePopulation(seedCreature);

      await evolve(neat);

      // Positive control: exactly one [Timing] line must be logged for one
      // generation, otherwise the format check below could pass vacuously.
      const timingLines = lines.filter((line) => line.startsWith("[Timing]"));
      assertEquals(
        timingLines.length,
        1,
        `expected exactly one [Timing] line: ${lines.join("\n")}`,
      );
      assert(
        / writeScores=\d+ms fineTune=\d+ms mutation=\d+ms /.test(
          timingLines[0],
        ),
        `fineTune must sit between writeScores and mutation: ${timingLines[0]}`,
      );
    } finally {
      setLogger(priorLogger);
      await Promise.all(workers.map((w) => w.waitUntilReady().catch(() => {})));
      for (const w of workers) w.terminate();
    }
  },
);

Deno.test(
  "evolve: the wait for breeding results is published as await-breeding under breeding (Issue #4281)",
  async () => {
    const workers = [new WorkerHandler(createTestDataDir(), "MSE", true)];
    try {
      const seedCreature = new Creature(2, 1, { layers: [{ count: 3 }] });
      const neat = new Neat(2, 1, {
        creatures: [seedCreature.exportJSON()],
        populationSize: 10,
        elitism: 2,
      } as NeatOptions, workers);
      await neat.populatePopulation(seedCreature);

      const received: { phase: string; operation?: string }[] = [];
      neat.setPhaseObserver((phase, operation) =>
        received.push({ phase, operation })
      );

      await evolve(neat);

      const waitIndex = received.findIndex((r) =>
        r.phase === "breeding" &&
        (r.operation ?? "").startsWith("operation=await-breeding ") &&
        (r.operation ?? "").includes("generation=")
      );
      assert(
        waitIndex >= 0,
        `await-breeding was never published: ${JSON.stringify(received)}`,
      );
      const breedingMark = received.findIndex((r) => r.phase === "breeding");
      const mutation = received.findIndex((r) => r.phase === "mutation");
      assert(mutation >= 0, "mutation was never announced");
      assert(
        waitIndex > breedingMark,
        "the wait must follow the breeding mark",
      );
      assert(waitIndex < mutation, "the wait must precede mutation");
    } finally {
      await Promise.all(workers.map((w) => w.waitUntilReady().catch(() => {})));
      for (const w of workers) w.terminate();
    }
  },
);
