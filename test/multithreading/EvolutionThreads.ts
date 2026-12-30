import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import {
  EvolutionThreads,
  type ThreadJob,
} from "@multithreading/EvolutionThreads.ts";
import { callNeatAi, closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

/** Runs `work` on threads of its own, which have ended by the time this has. */
async function onThreads(
  limits: { threads: number; long: number },
  work: (threads: EvolutionThreads) => Promise<void>,
) {
  const threads = new EvolutionThreads(limits);
  try {
    await work(threads);
  } finally {
    const running = threads.stop(5_000);
    closeNeatAiLibrary();
    assertEquals(running, 0);
  }
}

/** A call whose answer tells which one it was. */
function cap(threads: EvolutionThreads, minutes: number, long = false) {
  return threads.submit("budget.cap", [{
    call: "budget.cap",
    cap: minutes,
  }], long);
}

async function answered({ answer }: ThreadJob): Promise<unknown> {
  return (await answer).next().value;
}

/**
 * A call that runs until `letGo`: what it reads comes from a pipe, and nobody has
 * written to that yet. It has begun by the time this gives it back.
 */
async function hold(threads: EvolutionThreads, long = false) {
  const cacheDir = await Deno.makeTempDir();
  await Deno.mkdir(`${cacheDir}/remove-synapse`);
  const candidate = {
    creature: {},
    change: {
      type: "remove-synapse",
      synapseDetails: { fromNeuronUuid: "from", toNeuronUuid: "to" },
    },
  };
  const { key } = callNeatAi<{ key: string }>("discovery.cacheKey", candidate);
  const pipe = `${cacheDir}/remove-synapse/${key}.json`;
  const made = await new Deno.Command("mkfifo", { args: [pipe] }).output();
  assertEquals(made.code, 0);
  const call = "discovery.isFailureCached";
  const job = threads.submit(call, [{ call, cacheDir, ...candidate }], long);
  // This waits for someone to read.
  const file = await Deno.open(pipe, { write: true });
  return {
    job,
    letGo: async () => {
      await file.write(new TextEncoder().encode('{"wireSchemaVersion":2}'));
      file.close();
    },
    [Symbol.asyncDispose]: () => Deno.remove(cacheDir, { recursive: true }),
  };
}

async function until(condition: () => boolean) {
  while (!condition()) {
    // deno-lint-ignore no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

Deno.test("each job gets its own answer, however many wait", async () => {
  await onThreads({ threads: 2, long: 1 }, async (threads) => {
    assertEquals(threads.threads, 2);
    assertEquals(threads.refused, []);
    const minutes = Array.from({ length: 50 }, (_, job) => job + 1);
    const answers = await Promise.all(
      minutes.map((minutes) =>
        answered(cap(threads, minutes, minutes % 3 === 0))
      ),
    );
    assertEquals(answers, minutes.map((minutes) => ({ minutes })));
  });
});

Deno.test("a job that fails has the error that the call gives anywhere", async () => {
  await onThreads({ threads: 1, long: 1 }, async (threads) => {
    const missing = threads.submit("nothing", [{ call: "nothing" }]);
    await assertRejects(() => missing.answer, TopologyError, "'nothing'");
    // The thread is still there for the next one.
    assertEquals(await answered(cap(threads, 7)), { minutes: 7 });
  });
});

Deno.test("short jobs go on beside a long one", async () => {
  await onThreads({ threads: 2, long: 1 }, async (threads) => {
    await using held = await hold(threads, true);
    const next = cap(threads, 2, true);
    assertEquals(await answered(cap(threads, 1)), { minutes: 1 });
    await held.letGo();
    assertEquals(await answered(held.job), { cached: true });
    assertEquals(await answered(next), { minutes: 2 });
  });
});

Deno.test("a job that was given up is stuck until its call ends", async () => {
  await onThreads({ threads: 2, long: 1 }, async (threads) => {
    await using held = await hold(threads);
    assertEquals(held.job.place(), "running");
    const refused = assertRejects(() => held.job.answer, Error, "too late");
    held.job.giveUp(new Error("too late"));
    held.job.giveUp(new Error("much too late"));
    await refused;
    assertEquals(held.job.place(), "running");
    // The other thread does the rest.
    assertEquals(await answered(cap(threads, 2)), { minutes: 2 });
    await held.letGo();
    await until(() => held.job.place() === "over");
  });
});

Deno.test("a job that has not begun can be given up", async () => {
  await onThreads({ threads: 1, long: 1 }, async (threads) => {
    await using held = await hold(threads);
    // Four of these wait in Rust, the others here.
    const waiting = Array.from({ length: 6 }, (_, job) => cap(threads, job));
    for (const job of waiting) {
      assertEquals(job.place(), "waiting");
      const refused = assertRejects(() => job.answer, Error, "never mind");
      job.giveUp(new Error("never mind"));
      // deno-lint-ignore no-await-in-loop
      await refused;
      assertEquals(job.place(), "over");
    }
    await held.letGo();
    assertEquals(await answered(held.job), { cached: true });
    held.job.giveUp(new Error("it has its answer"));
    assertEquals(held.job.place(), "over");
  });
});

Deno.test("work is refused while every thread is held by work that was given up", async () => {
  await onThreads({ threads: 1, long: 1 }, async (threads) => {
    await using held = await hold(threads);
    const refused = assertRejects(() => held.job.answer, Error, "too late");
    held.job.giveUp(new Error("too late"));
    await refused;
    await assertRejects(
      () => cap(threads, 1).answer,
      DiscoveryError,
      "every thread for it is held by work that was given up",
    );
    await held.letGo();
    await until(() => held.job.place() === "over");
    assertEquals(await answered(cap(threads, 1)), { minutes: 1 });
  });
});

Deno.test("nobody waits for an answer after the threads were stopped", async () => {
  const threads = new EvolutionThreads({ threads: 2, long: 1 });
  await using held = await hold(threads);
  const refused = assertRejects(
    () => held.job.answer,
    DiscoveryError,
    "the threads were stopped",
  );
  assertEquals(threads.stop(), 1);
  assertEquals(threads.stop(), 0);
  await refused;
  await assertRejects(
    () => cap(threads, 2).answer,
    DiscoveryError,
    "the threads were stopped",
  );
  await held.letGo();
  closeNeatAiLibrary();
});

Deno.test("there is no pool without a thread", () => {
  try {
    assertThrows(() => new EvolutionThreads({ threads: 0, long: 0 }));
  } finally {
    closeNeatAiLibrary();
  }
});
