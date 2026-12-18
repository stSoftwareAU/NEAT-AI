import { assert, assertEquals, assertRejects } from "@std/assert";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import { DEFAULT_COST_OF_GROWTH } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type {
  DiscoveryRunnerWorker,
  DiscoveryRunnerWorkerFactoryArgs,
} from "@discovery/DiscoveryRunner.ts";
import { DiscoveryRunner } from "@discovery/DiscoveryRunner.ts";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import { makeBaseCreature } from "../fixtures/SimpleCreatures.ts";

const HANDSHAKE_MESSAGE = "[WasmWorkerInit] Worker init: no response after 60s";

const EMPTY_RESULT: DiscoverResult = {
  ID: "WORKER-INIT",
  addHelpfulSynapses: undefined,
  addHelpfulNeurons: undefined,
  coordinatedStructuralCandidates: undefined,
  removeHarmfulSynapse: undefined,
  removeHarmfulNeurons: undefined,
  removalCandidates: undefined,
  candidateSquashes: undefined,
};

class FakeWorker implements DiscoveryRunnerWorker {
  discoverCalls = 0;
  terminateCalls = 0;
  readonly healthy: boolean;

  constructor(healthy: boolean) {
    this.healthy = healthy;
  }

  waitUntilReady(): Promise<void> {
    return this.healthy
      ? Promise.resolve()
      : Promise.reject(new Error(HANDSHAKE_MESSAGE));
  }

  discover(): Promise<Awaited<ReturnType<DiscoveryRunnerWorker["discover"]>>> {
    this.discoverCalls++;
    return Promise.resolve({
      taskID: 1,
      duration: 10,
      discover: EMPTY_RESULT,
    });
  }

  evaluate(): Promise<
    Awaited<ReturnType<DiscoveryRunnerWorker["evaluate"]>>
  > {
    return Promise.resolve({
      taskID: 2,
      duration: 5,
      evaluate: { error: 1.0 },
    });
  }

  terminate(): void {
    this.terminateCalls++;
  }
}

function makeOptions(overrides: NeatOptions = {}): NeatOptions {
  return {
    discoveryRecordTimeOutMinutes: 0.05,
    discoveryAnalysisTimeoutMinutes: 0.05,
    threads: 1,
    costOfGrowth: DEFAULT_COST_OF_GROWTH,
    costName: "MSE",
    ...overrides,
  };
}

/**
 * Builds a runner whose factory refuses direct workers and decides, per
 * non-direct build request (0, 1, 2, ...), whether the handshake succeeds.
 */
function makeRunner(failRequests: (request: number) => boolean) {
  const built: FakeWorker[] = [];
  const args: DiscoveryRunnerWorkerFactoryArgs[] = [];
  let request = 0;
  const runner = new DiscoveryRunner({
    rustDiscoveryEnabled: () => true,
    workerFactory: (a) => {
      args.push(a);
      if (a.direct) throw new Error("direct discovery worker built");
      const worker = new FakeWorker(!failRequests(request++));
      built.push(worker);
      return worker;
    },
  });
  return { runner, built, args };
}

function run(runner: DiscoveryRunner, options: NeatOptions) {
  return runner.discoverDir({
    creature: makeBaseCreature(),
    dataDir: "/tmp/data",
    options,
  });
}

Deno.test("DiscoveryRunner retries a failed worker slot on a worker thread, never direct", async () => {
  const { runner, built } = makeRunner((r) => r === 0);

  await run(runner, makeOptions({ threads: 2 }));

  assertEquals(built[0].healthy, false);
  assertEquals(built[0].terminateCalls, 1);
  const ran = built.filter((w) => w.discoverCalls > 0);
  assertEquals(ran.length, 1);
  assert(ran[0].healthy);
});

Deno.test("DiscoveryRunner drops a slot whose retry also fails", async () => {
  const { runner, built } = makeRunner((r) => r <= 1);

  await run(runner, makeOptions({ threads: 2 }));

  assertEquals(built.length, 3);
  assertEquals(built[0].terminateCalls, 1);
  assertEquals(built[1].terminateCalls, 1);
  assert(built[2].discoverCalls > 0);
});

Deno.test("DiscoveryRunner throws WorkerInitFailedError when no worker starts", async () => {
  const { runner, built } = makeRunner(() => true);

  const err = await assertRejects(
    () => run(runner, makeOptions({ threads: 2 })),
    WorkerInitFailedError,
    "[DiscoveryRunner] no discovery worker could be initialised",
  );

  assertEquals(err.failedSlots, 2);
  assertEquals(err.threads, 2);
  assert(err.message.includes("no response after 60s"));
  assertEquals(built.length, 4);
  for (const worker of built) assertEquals(worker.terminateCalls, 1);
});

Deno.test("DiscoveryRunner with one thread builds a direct worker and rethrows the raw error", async () => {
  const args: DiscoveryRunnerWorkerFactoryArgs[] = [];
  const built: FakeWorker[] = [];
  const runner = new DiscoveryRunner({
    rustDiscoveryEnabled: () => true,
    workerFactory: (a) => {
      args.push(a);
      const worker = new FakeWorker(false);
      built.push(worker);
      return worker;
    },
  });

  const err = await assertRejects(
    () => run(runner, makeOptions({ threads: 1 })),
    Error,
    HANDSHAKE_MESSAGE,
  );

  assert(!(err instanceof WorkerInitFailedError));
  assertEquals(args.length, 1);
  assertEquals(args[0].direct, true);
  assertEquals(built[0].terminateCalls, 1);
});
