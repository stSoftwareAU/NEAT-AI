import { assert, assertEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Neat } from "@neat/Neat.ts";
import { Genus } from "@neat/Genus.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import {
  createHeartbeatBeat,
  createOperationTracker,
  type EventLoopWatchdogPhase,
} from "@neat/EventLoopWatchdog.ts";
import {
  FindTunePopulation,
  fineTuneWork,
} from "@blackbox/FineTunePopulation.ts";
import { fineTuneBeside } from "@blackbox/FineTune.ts";
import { buildLargeCreatureJSON } from "../fixtures/LargeCreatureFixture.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";

/**
 * Fine-tune once held the main thread for minutes (Issues #4231 and #4316). Rust
 * makes its candidates off that thread now. What is left to hold here is that
 * timers run meanwhile, that a run which was abandoned or is out of time starts no
 * other pairing, and that each pairing is reported.
 */

/** A scored population of four clones of a large forward-only creature. */
function scoredNeat(): Neat {
  const seed = Creature.fromJSON(buildLargeCreatureJSON({
    inputs: 8,
    outputs: 4,
    hidden: 300,
    synapses: 2000,
    seed: 4231,
  }));
  const neat = new Neat(8, 4, {
    seed: 4231,
    populationSize: 4,
    elitism: 2,
    trainPerGen: 0,
    discoverySampleRate: 0,
    creativeThinkingConnectionCount: 0,
    mutationRate: 1,
    mutationAmount: 2,
  }, []);
  neat.population = Array.from({ length: 4 }, (_, i) => {
    const creature = seed.shallowClone();
    creature.synapses[0].weight += i * 0.01;
    delete creature.uuid;
    CreatureUtil.makeUUID(creature);
    creature.score = 0.9 - i * 0.1;
    addTag(creature, "error", "0.1");
    addTag(creature, "score", String(creature.score));
    return creature;
  });
  return neat;
}

Deno.test("evolve: a heartbeat tick during fine-tune reports a stall in fine-tune", async () => {
  const neat = scoredNeat();
  let current: EventLoopWatchdogPhase = "untracked";
  let scheduled = false;
  // A fixed clock: arming reads 0, every later tick reads 20_000, so the first
  // tick is 19 s late. No timers or wall clock are read by the test itself.
  let clockReads = 0;
  const warned: string[] = [];
  const beat = createHeartbeatBeat({
    now: () => (clockReads++ === 0 ? 0 : 20_000),
    heartbeatIntervalMS: 1_000,
    stallReportMS: 10_000,
    readGeneration: () => 0,
    readPhase: () => current,
    readOperations: createOperationTracker(() => 0).takeWindow,
    storeHeartbeat: () => {},
    warn: (line) => warned.push(line),
  });
  neat.setPhaseObserver((phase) => {
    current = phase;
    if (phase === "fine-tune" && !scheduled) {
      scheduled = true;
      setTimeout(beat, 0);
    }
  });

  await neat.evolve();

  assertEquals(scheduled, true, "the fixture must reach fine-tune");
  assertEquals(
    warned.length,
    1,
    `expected exactly one stall line, got ${JSON.stringify(warned)}`,
  );
  assert(
    warned[0].includes("phase now: fine-tune"),
    `the stall must be attributed to fine-tune: ${warned[0]}`,
  );
});

Deno.test("evolve: abandonment during fine-tune stops the generation before breeding", async () => {
  const neat = scoredNeat();
  const committed = neat.population;
  const before = committed.map((creature) => creature.exportJSON());
  const phases: EventLoopWatchdogPhase[] = [];
  let abandoned = false;
  neat.setPhaseObserver((phase) => {
    phases.push(phase);
    if (phase === "fine-tune" && !abandoned) {
      abandoned = true;
      neat.abandonWedgedFirstGeneration(36 * 60_000 + 1);
    }
  });

  const result = await neat.evolve();

  const fineTuneAt = phases.indexOf("fine-tune");
  assert(fineTuneAt >= 0, "the fixture must reach fine-tune");
  const afterFineTune = phases.slice(fineTuneAt + 1);
  for (const later of ["parent-selection", "breeding", "mutation"] as const) {
    assertEquals(
      afterFineTune.includes(later),
      false,
      `${later} ran after an abandon during fine-tune (phases: ${
        phases.join(", ")
      })`,
    );
  }
  assertEquals(result.constructionAbandoned, true);
  assertEquals(neat.generationsCompleted, 0);
  assert(
    neat.population === committed,
    "abandoned generation replaced the committed population",
  );
  assertEquals(
    neat.population.map((creature) => creature.exportJSON()),
    before,
  );
});

/**
 * True for a phase mark that starts a fine-tune pairing or a retry, the
 * admissions this file counts.
 */
function isFineTuneOperation(
  phase: EventLoopWatchdogPhase,
  operation: string | undefined,
): boolean {
  return phase === "fine-tune" && operation !== undefined &&
    /^operation=(fineTuneImprovement|retry) /.test(operation);
}

Deno.test("evolve: an abandon once a fine-tune pairing has started admits no further pairing", async () => {
  const neat = scoredNeat();
  const operations: string[] = [];
  const phases: EventLoopWatchdogPhase[] = [];
  neat.setPhaseObserver((phase, operation) => {
    phases.push(phase);
    if (!isFineTuneOperation(phase, operation)) return;
    operations.push(operation!);
    if (operations.length === 1) {
      neat.abandonWedgedFirstGeneration(36 * 60_000 + 1);
    }
  });

  const result = await neat.evolve();

  assert(
    operations.length > 0,
    `evolve must hand fine-tune its admission, which reports each pairing (phases: ${
      phases.join(", ")
    })`,
  );
  assertEquals(
    operations.length,
    1,
    `fine-tune admitted pairings after the abandon: ${
      JSON.stringify(operations)
    }`,
  );
  assertEquals(result.constructionAbandoned, true);
  assertEquals(neat.generationsCompleted, 0);
});

Deno.test("evolve: a generation past the run's end time admits no fine-tune pairing and still completes", async () => {
  const neat = scoredNeat();
  // The run's end time is in the past, so fine-tune's admission is closed for
  // the whole generation. The hard deadline is untouched, so the generation is
  // not abandoned and must still breed and complete.
  (neat as unknown as { endTimeTS: number }).endTimeTS = 1;
  const operations: string[] = [];
  const phases: EventLoopWatchdogPhase[] = [];
  neat.setPhaseObserver((phase, operation) => {
    phases.push(phase);
    if (isFineTuneOperation(phase, operation)) operations.push(operation!);
  });
  const previousLogger = getLogger();
  const infos: string[] = [];
  setLogger({
    debug: (...args) => previousLogger.debug(...args),
    info: (...args) => infos.push(args.map(String).join(" ")),
    warn: (...args) => previousLogger.warn(...args),
    error: (...args) => previousLogger.error(...args),
  });

  let result;
  try {
    result = await neat.evolve();
  } finally {
    setLogger(previousLogger);
  }

  assert(phases.includes("fine-tune"), "the fixture must reach fine-tune");
  assertEquals(
    operations,
    [],
    "fine-tune admitted a pairing after the run's end time",
  );
  const endTimeLines = infos.filter((line) =>
    line.includes("fine-tune reached the run's end time")
  );
  assertEquals(
    endTimeLines.length,
    1,
    `expected one end-time line, got ${JSON.stringify(endTimeLines)}`,
  );
  assert(
    endTimeLines[0].includes("kept 0 candidate(s)"),
    `fine-tune kept candidates past the run's end time: ${endTimeLines[0]}`,
  );
  assertEquals(result.constructionAbandoned ?? false, false);
  assert(
    phases.includes("breeding"),
    `the generation must still breed (phases: ${phases.join(", ")})`,
  );
  assertEquals(neat.generationsCompleted, 1);
});

/** Scores a creature the way the fitness pass does: field plus `score` tag. */
function score(creature: Creature, value: number): Creature {
  creature.score = value;
  addTag(creature, "score", value.toString());
  CreatureUtil.makeUUID(creature);
  return creature;
}

function makeCreature(weight: number): Creature {
  return Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      {
        type: "output" as const,
        uuid: "output-0",
        bias: 0.1,
        squash: "BIPOLAR_SIGMOID",
      },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight },
      { fromUUID: "input-1", toUUID: "output-0", weight: 0.8 },
    ],
  }, true);
}

/** The fittest creature, and others that it can be tuned beside. */
function tuningScenario(others = 1): {
  ftp: FindTunePopulation;
  fittest: Creature;
  genus: Genus;
  neat: Neat;
} {
  const neat = new Neat(2, 1, { populationSize: 20, seed: 4231 }, []);
  const fittest = score(makeCreature(0.9), 0.75);
  neat.population = [
    fittest,
    ...Array.from(
      { length: others },
      (_, i) => score(makeCreature(0.1 + i / 10), 0.25 - i / 100),
    ),
  ];
  const genus = new Genus();
  for (const creature of neat.population) genus.addCreature(creature);
  return { ftp: new FindTunePopulation(neat), fittest, genus, neat };
}

/** Work that ends once it has reported `pairings` of them, and what it reported. */
function workFor(pairings: number): EvolutionWork & { reported: string[] } {
  const reported: string[] = [];
  return {
    reported,
    abandoned: () => reported.length >= pairings,
    yield: () => Promise.resolve(),
    report: (operation) => {
      if (operation !== "fine-tune-start") reported.push(operation);
    },
  };
}

Deno.test("FindTunePopulation.make starts no other pairing once its work is abandoned, and keeps what it has", async () => {
  const all = tuningScenario(5);
  const whole = workFor(Infinity);
  const made = await all.ftp.make(all.fittest, undefined, all.genus, whole);
  assert(whole.reported.length > 1, `only ${whole.reported}`);

  const { ftp, fittest, genus } = tuningScenario(5);
  const work = workFor(1);
  const stopped = await ftp.make(fittest, undefined, genus, work);
  assertEquals(work.reported.length, 1);
  assert(stopped.length > 0, "the first pairing's candidates are finished");
  assert(stopped.length < made.length);
  for (const creature of stopped) assert(genus.population.includes(creature));
});

Deno.test("FindTunePopulation.make does nothing for work that is abandoned already", async () => {
  const { ftp, fittest, genus } = tuningScenario();
  const work = workFor(0);
  assertEquals(await ftp.make(fittest, undefined, genus, work), []);
  assertEquals(work.reported, []);
});

Deno.test("fine-tune: timers run while Rust makes a candidate", async () => {
  const large = buildLargeCreatureJSON({
    inputs: 8,
    outputs: 4,
    hidden: 300,
    synapses: 4000,
    seed: 4231,
  });
  const fittest = score(Creature.fromJSON(large), 0.75);
  const other = Creature.fromJSON(large);
  for (const synapse of other.synapses) synapse.weight += 0.25;
  score(other, 0.25);

  let turns = 0;
  const timer = setInterval(() => turns++, 0);
  try {
    // It never gives the thread away itself, so only waiting for Rust can.
    const { found: [found] } = await fineTuneBeside(
      fittest,
      other,
      [{ count: 1 }],
      { feedbackLoop: false },
      workFor(Infinity),
    );
    assertEquals(found.length, 1);
  } finally {
    clearInterval(timer);
  }
  assert(turns > 0, "no timer ran while the candidate was made");
});

Deno.test("fineTuneWork: abandons once the run's end time passes", () => {
  const neat = new Neat(2, 1, { timeoutMinutes: 1 }, []);
  const epoch = neat.abandonEpoch;
  assertEquals(
    fineTuneWork(neat, epoch, () => neat.endTimeTS).abandoned(),
    true,
  );
  assertEquals(
    fineTuneWork(neat, epoch, () => neat.endTimeTS - 1).abandoned(),
    false,
  );
});

Deno.test("fineTuneWork: a run without an end time is not abandoned by the clock", () => {
  const neat = new Neat(2, 1, { populationSize: 10 }, []);
  assertEquals(neat.endTimeTS, 0);
  assertEquals(
    fineTuneWork(neat, neat.abandonEpoch, () => Number.MAX_SAFE_INTEGER)
      .abandoned(),
    false,
  );
});

Deno.test("fineTuneWork: an epoch captured before an abandon is abandoned even before the end time", () => {
  const neat = new Neat(2, 1, { populationSize: 10 }, []);
  const epoch = neat.abandonEpoch;
  neat.abandonWedgedFirstGeneration(36 * 60_000 + 1);
  assertEquals(fineTuneWork(neat, epoch, () => 0).abandoned(), true);
});
