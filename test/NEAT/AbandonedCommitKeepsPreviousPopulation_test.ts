import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { evolveDir } from "../../src/creature/CreatureTraining.ts";
import type { EvolveDirDeps } from "../../src/creature/CreatureTraining.ts";
import type { Neat } from "@neat/Neat.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { DeDuplicator } from "@architecture/DeDuplicator.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { computeHardDeadlineTS } from "@neat/HardDeadline.ts";
import { evolve } from "../../src/NEAT/NeatEvolution.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../_initWasm.ts";

// Cancellation during dedup must keep the previous population in the checkpoint.
// After teardown, the abandoned continuation must also leave the restored caller intact.

/** Minimal 2-in / 1-out dataset; the model never needs to converge here. */
function tinyDataSet(): DataRecordInterface[] {
  return [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([0, 1]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 0]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([0]) },
  ];
}

Deno.test({
  name:
    "NEAT-AI: cancellation during dedup preserves the committed checkpoint and restored caller",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    await initWasmForTests();

    const dataSetDir = makeDataDir(tinyDataSet(), 2000);
    const creatureStore = await Deno.makeTempDir({ prefix: "neat-4061-mid-" });
    const creature = new Creature(2, 1, { layers: [{ count: 3 }] });

    // Far-future start: only the injected clock drives the hard deadline.
    const start = Date.UTC(3000, 0, 1);
    const hardDeadline = computeHardDeadlineTS(start, 1)!;
    // Stays inside the hard cap until generation 2 is abandoned, then jumps past it.
    const breachMS = hardDeadline + 1_000;
    let clock = start;
    const now = () => clock;

    const background: { generationTwo?: Promise<unknown> } = {};
    let liveNeat: Neat | undefined;
    let abandonOnDedup = false;
    let hookFired = false;
    // Generation 2's dedup promise, so the check can wait for its continuation.
    let heldDedup: Promise<void> | undefined;
    // Generation 1's population, snapshotted at the start of generation 2.
    let previousPopulation: Creature[] = [];
    // Ensure the proposal would actually drop some previous members.
    let captured: Creature[] = [];
    let expectedGenomes: ReturnType<Creature["exportJSON"]>[] = [];
    // Issue #4239: whether the caller was a committed member when generation 2 started.
    let callerCommitted = false;

    // Generation 2 is parked inside its dedup await, after the abandon, and is
    // released only once evolveDir has returned and restored the caller.
    let releaseHeld: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      releaseHeld = resolve;
    });

    const originalPerform = DeDuplicator.prototype.perform;
    DeDuplicator.prototype.perform = function (
      this: DeDuplicator,
      creatures: Creature[],
    ) {
      if (abandonOnDedup && liveNeat) {
        abandonOnDedup = false;
        hookFired = true;
        callerCommitted = previousPopulation.includes(creature);
        // Dedup now precedes publication; `creatures` is the private proposal.
        expectedGenomes = previousPopulation.map((member) =>
          member.exportJSON()
        );
        const committed = new Set(creatures);
        captured = previousPopulation.filter((member) =>
          !committed.has(member)
        );
        clock = breachMS;
        liveNeat.abandonInFlightPastHardDeadline(hardDeadline, breachMS);
        // Released only after teardown has disposed this population, so the
        // real dedup must not run on it; resolve without touching the members.
        heldDedup = held.then(() => undefined);
        return heldDedup;
      }
      return originalPerform.call(this, creatures);
    };

    const deps: EvolveDirDeps = {
      startTimeMS: start,
      now,
      teardownBudgetMS: 1_000,
      onNeatReady: (neat) => {
        liveNeat = neat;
        // Issue #4239: rank the caller strictly second so it stays a committed
        // elite but is not the champion — the case the checkpoint used to lose.
        // Ties are broken explicitly: members that share the top score (for
        // example identical genomes) would otherwise push the caller to third,
        // outside generation 1's two elitists.
        const fitness = neat.fitness;
        const realCalculate = fitness.calculate.bind(fitness);
        fitness.calculate =
          (async (...args: Parameters<typeof realCalculate>) => {
            await realCalculate(...args);
            const members = args[0];
            if (!members.includes(creature)) return;
            const others = members.filter((member) => member !== creature);
            const top = others.reduce((best, member) =>
              member.score! > best.score! ? member : best
            );
            const gap = Math.max(1, Math.abs(top.score!) * 1e-3);
            creature.score = top.score! - gap;
            for (const member of others) {
              if (member !== top && member.score! >= creature.score) {
                member.score = creature.score - gap;
              }
            }
          }) as typeof fitness.calculate;
        const realEvolve = (previousFittest?: Creature) =>
          evolve(neat, previousFittest);
        let calls = 0;
        (neat as { evolve: Neat["evolve"] }).evolve = (
          previousFittest?: Creature,
        ) => {
          calls++;
          if (calls !== 2) return realEvolve(previousFittest);
          previousPopulation = [...neat.population];
          abandonOnDedup = true;
          const generationTwo = realEvolve(previousFittest);
          background.generationTwo = generationTwo;
          return generationTwo;
        };
      },
    };

    // Several iterations so generation 1 does not complete the run and generation 2 is reached.
    // Capture the loud deadline outcome as well as the persisted population.
    const lines: string[] = [];
    const record = (...args: unknown[]) => {
      lines.push(args.map((a) => String(a)).join(" "));
    };
    const logger = { debug: record, info: record, warn: record, error: record };
    const priorLogger = getLogger();

    const options: NeatOptions = {
      populationSize: 10,
      iterations: 5,
      timeoutMinutes: 1,
      threads: 1,
      creatureStore,
      logger,
    };

    try {
      // The finally always releases the held generation and restores the
      // prototype, so a failing evolveDir cannot leave generation 2 parked.
      const result = await evolveDir(creature, dataSetDir, options, deps)
        .finally(() => {
          releaseHeld();
          DeDuplicator.prototype.perform = originalPerform;
        });

      assert(
        hookFired,
        "the abandon hook must fire during generation 2's dedup",
      );
      assert(
        callerCommitted,
        "the caller must be a committed member so the checkpoint can lose it",
      );
      assert(background.generationTwo, "generation 2 must have started");
      // Generation 2 resumes only now, after the caller has been restored.
      await background.generationTwo;
      // Generation 2 resumes its dedup only after release; wait for that
      // continuation before checking the saved population and restored caller.
      await heldDedup;

      assert(
        captured.length > 0,
        "the uncommitted proposal must omit previous-population members",
      );
      const savedPaths: string[] = [];
      for await (const entry of Deno.readDir(creatureStore)) {
        if (entry.name.endsWith(".json")) {
          savedPaths.push(`${creatureStore}/${entry.name}`);
        }
      }
      const saved = await Promise.all(
        savedPaths.map(async (path) =>
          JSON.parse(await Deno.readTextFile(path))
        ),
      );
      const genomes = (members: typeof expectedGenomes) =>
        members.map((member) =>
          JSON.stringify([
            member.neurons,
            member.synapses,
            member.semanticVersion,
          ])
        ).sort();
      assertEquals(
        genomes(saved),
        genomes(expectedGenomes),
        "the checkpoint must contain the last committed genomes",
      );
      assert(
        creature.neurons.length >= creature.input + creature.output,
        "the abandoned continuation must keep the restored caller whole",
      );
      creature.validate();
      assertEquals(result.generation, 1);

      assertEquals(
        result.terminationReason,
        "hard-deadline",
        "the hard cap, not an overrun, must end the run",
      );
      assert(
        lines.some((line) =>
          line.includes("Hard deadline (timeoutMinutes + grace) exceeded")
        ),
        "the run must report its deadline abandonment",
      );
    } finally {
      setLogger(priorLogger);
      await Deno.remove(dataSetDir, { recursive: true });
      await Deno.remove(creatureStore, { recursive: true });
    }
  },
});
