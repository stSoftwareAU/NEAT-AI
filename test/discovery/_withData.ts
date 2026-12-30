import { assertEquals } from "@std/assert";
import { join } from "@std/path/join";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Creature } from "@creature";
import type { DiscoveryDirResult } from "@discovery/DiscoveryRunner.ts";
import type { Logger } from "@utils/Logger.ts";
import { closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

/**
 * A creature and training data for whole discovery cycles through the Rust
 * library.
 *
 * The search finds other activation functions without a GPU. Of those that it
 * proposes for this creature, one helps and one makes things worse.
 */

// The library may hold a handle that outlives a test.
export const HOW = { sanitizeResources: false, sanitizeOps: false };

const FILE = "samples.bin";

export function makeCreature(): Creature {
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

export interface Setting {
  creature: Creature;
  data: string;
  successes: string;
  failures: string;
  lines: string[];
  /** Searches for changes to `from`, which is `creature` unless given. */
  discover: (
    options?: NeatOptions,
    from?: Creature,
  ) => Promise<DiscoveryDirResult>;
}

/** Gives `look` a folder with training data and two empty caches. */
export async function withData(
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
      discover: async (options, from = creature) => {
        const result = await from.discoveryDir(data, {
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

export async function names(folder: string): Promise<string[]> {
  const entries = await Array.fromAsync(Deno.readDir(folder));
  return entries.map(({ name }) => name);
}
