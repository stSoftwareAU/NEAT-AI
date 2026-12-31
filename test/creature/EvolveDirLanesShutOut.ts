/** What `evolveDir` does when its lanes are shut out (GRQ #4489). */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Creature } from "@creature";
import { evolveDir } from "@creature/CreatureTraining.ts";
import type { Neat } from "@neat/Neat.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { distantCreature, distantData } from "../_endlessTraining.ts";

/** Evolves until the end, and calls `after` when a generation is done. */
async function evolve(
  options: NeatOptions,
  after: (generation: number, neat: Neat) => void,
) {
  const dir = distantData();
  const creatureStore = await Deno.makeTempDir({ prefix: "lanes-shut-out-" });
  const creature = distantCreature();
  const before = getLogger();
  const warnings: string[] = [];
  let neat: Neat | undefined;
  try {
    const result = await evolveDir(creature, dir, {
      populationSize: 6,
      trainPerGen: 0,
      ...options,
      creatureStore,
      logger: {
        ...before,
        warn: (...args: unknown[]) => warnings.push(args.join(" ")),
      },
      onTrainingEvent: (event) => {
        if (event.kind === "generation_complete") {
          after(event.generation, neat!);
        }
      },
    }, { onNeatReady: (made) => neat = made });
    const stored: Creature[] = [];
    for await (const { name } of Deno.readDir(creatureStore)) {
      if (!name.endsWith(".json")) continue;
      const json = await Deno.readTextFile(`${creatureStore}/${name}`);
      stored.push(Creature.fromJSON(JSON.parse(json)));
    }
    return { creature, result, stored, warnings };
  } finally {
    setLogger(before);
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(creatureStore, { recursive: true });
  }
}

Deno.test("a run that loses its last lane keeps what it evolved", async () => {
  const { creature, result, stored, warnings } = await evolve(
    { threads: 2, iterations: 50 },
    (generation, { workers }) => {
      if (generation === 1) workers[0].quarantine("a task of it never ended");
      if (generation === 3) workers[1].quarantine("a task of it never ended");
    },
  );

  assertEquals(result.generation, 3);
  assertEquals(result.terminationReason, "no-lanes");
  assertEquals(Number.isFinite(result.score), true);
  assertEquals(
    stored.map(CreatureUtil.makeUUID).includes(CreatureUtil.makeUUID(creature)),
    true,
    "the population is on the disk, and the caller has the best of it",
  );
  assertEquals(
    warnings.filter((text) => text.includes("breeding failed")),
    [],
    "a lane that is shut out is asked for no children",
  );
  assertStringIncludes(
    warnings.join("\n"),
    "none of the 2 lanes can take work: ending the run with the 3 " +
      "generation(s) already evolved",
  );
});

Deno.test("the lanes that train score as well when no other is left", async () => {
  const { result } = await evolve(
    { threads: 2, heavyTaskWorkerCount: 1, iterations: 3 },
    (_, { fastWorkerHandlers, heavyWorkerPool }) => {
      fastWorkerHandlers[0].quarantine("a task of it never ended");
      // Busy, as with a training that goes on.
      heavyWorkerPool.selectableWorkers()[0].isBusy = () => true;
    },
  );

  assertEquals(result.generation, 3);
  assertEquals(result.terminationReason, undefined);
});
