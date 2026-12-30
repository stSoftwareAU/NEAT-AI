import { assert, assertEquals, assertThrows } from "@std/assert";
import { dirname } from "@std/path/dirname";
import { join } from "@std/path/join";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { callNeatAi, closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

/**
 * The success cache and the subnetwork index through the Rust library. The
 * parity gate runs these by name (Issue #4468). `neat-ai/tests/success_cache.rs`
 * checks the parts that need a fixed clock.
 */

interface Input {
  name: string;
  change: { type: string };
  creature: unknown;
  base: { neurons: { uuid: string; type: string }[] } | null;
  metadata: { timestamp?: string };
  rustRequest: unknown;
}

interface Entry {
  key: string;
  scoreDelta: number;
}

/** Every entry in the cache. */
function listSuccesses(cacheDir: string): Entry[] {
  return callNeatAi<{ entries: Entry[] }>("discovery.listSuccesses", {
    cacheDir,
  }).entries;
}

interface Recorded {
  entries: { name: string; path: string; indexed: number; entry: string }[];
  collisions: {
    name: string;
    existing: unknown;
    metadata: unknown;
    replaced: boolean;
  }[];
  folder: [string, string][];
  listed: string[];
  removals: { neuronUuid: string }[];
  obsolete: [string, string][];
  moved: string[];
  archived: [string, string][];
}

function read<T>(cache: string): T {
  const path = `test/fixtures/discovery/${cache}/cases.json`;
  return JSON.parse(Deno.readTextFileSync(path));
}
const recorded = read<Recorded>("success-cache");
const inputs = new Map(
  read<{ entries: Input[] }>("failure-cache").entries.map((input) => [
    input.name,
    input,
  ]),
);

/** Records the candidate called `name` as a success. */
function recordSuccess(cacheDir: string, name: string, metadata?: unknown) {
  const input = inputs.get(name);
  assert(input, name);
  return callNeatAi<{ key: string | null }>("discovery.recordSuccess", {
    cacheDir,
    change: input.change,
    creature: input.creature,
    base: input.base,
    metadata: metadata ?? input.metadata,
    rustRequest: input.rustRequest,
    indexSize: 100,
  }).key;
}

/** The entry without the time it was written at. */
function timeless(entry: string): string {
  return entry.replace(/"timestamp": "\d[^"]+"/, '"timestamp": ""');
}

function put(folder: string, path: string, contents: string): void {
  Deno.mkdirSync(dirname(join(folder, path)), { recursive: true });
  Deno.writeTextFileSync(join(folder, path), contents);
}

function withFolder(test: (folder: string) => void): void {
  const folder = Deno.makeTempDirSync();
  try {
    test(folder);
  } finally {
    Deno.removeSync(folder, { recursive: true });
    closeNeatAiLibrary();
  }
}

Deno.test("success_cache_index_compatibility", () =>
  withFolder((folder) => {
    // Rust writes what TypeScript would have written, and files it.
    const cacheDir = join(folder, "rust");
    let count = 0;
    for (
      const [index, { name, path, indexed, entry }] of recorded.entries
        .entries()
    ) {
      const own = join(folder, `rust-${index}`);
      const key = recordSuccess(own, name);
      const written = Deno.readTextFileSync(join(own, path));
      assertEquals(
        timeless(written),
        timeless(entry),
        name,
      );
      count += indexed;
      const { count: held } = callNeatAi<{ count: number }>(
        "discovery.indexCount",
        {},
      );
      assertEquals(held, count, name);

      const base = inputs.get(name)?.base;
      if (!indexed || !base) continue;
      const { keys } = callNeatAi<{ keys: string[] }>("discovery.indexedKeys", {
        creature: base,
      });
      // Only a neuron that can change is looked up.
      const isConstant = name === "add-neurons-into-constant";
      assertEquals(key !== null && keys.includes(key), !isConstant, name);
    }
    callNeatAi("discovery.clearIndex", {});
    assertEquals(callNeatAi("discovery.indexCount", {}), { count: 0 });

    // The better of two is kept.
    for (const [index, sample] of recorded.collisions.entries()) {
      const { name, existing, metadata, replaced } = sample;
      const own = join(folder, `collision-${index}`);
      const { path } = recorded.entries.find((entry) =>
        entry.name === "change-squash"
      )!;
      put(own, path, JSON.stringify(existing));
      const key = recordSuccess(own, "change-squash", metadata);
      assertEquals(key !== null, replaced, name);
    }

    // Rust reads what TypeScript wrote.
    for (const { path, entry } of recorded.entries) put(cacheDir, path, entry);
    for (const [path, entry] of recorded.folder) put(cacheDir, path, entry);
    for (const [path, old] of recorded.obsolete) {
      put(join(folder, "obsolete"), path, old);
    }
    const listed = listSuccesses(cacheDir);
    assertEquals(listed.map(({ key }) => key).sort(), recorded.listed.sort());
    const contents = new Map(
      [
        ...recorded.entries.map(({ entry }) => entry),
        ...recorded.folder.map(
          ([, entry]) => entry,
        ),
      ].filter((entry) => entry.startsWith("{")).map((entry) => {
        const fields: Entry = JSON.parse(entry);
        return [fields.key, fields];
      }),
    );
    for (const entry of listed) {
      if (recorded.listed.filter((key) => key === entry.key).length > 1) {
        continue;
      }
      assertEquals(entry, contents.get(entry.key));
    }
    const { removals } = callNeatAi<{ removals: { neuronUuid: string }[] }>(
      "discovery.successfulRemovals",
      { cacheDir },
    );
    const byUuid = (a: { neuronUuid: string }, b: { neuronUuid: string }) =>
      a.neuronUuid < b.neuronUuid ? -1 : 1;
    assertEquals(removals.sort(byUuid), recorded.removals.sort(byUuid));

    // Rust archives where TypeScript did.
    for (const key of recorded.moved) {
      callNeatAi("discovery.archiveSuccess", {
        cacheDir,
        changeType: "remove-low-impact",
        key,
      });
    }
    for (const [path, entry] of recorded.archived) {
      const archived = join(folder, "obsolete", path);
      assertEquals(Deno.readTextFileSync(archived), entry);
    }
    assertEquals(
      listSuccesses(cacheDir).length,
      recorded.listed.length - recorded.archived.length,
    );
  }));

/** `call` must stop, naming `path` and saying `cause`. */
function assertStops(call: () => unknown, path: string, cause: string): void {
  const error = assertThrows(call, DiscoveryError, path);
  assertEquals(error.reason, "CACHE_UNUSABLE");
  assert(error.message.includes(cause), error.message);
}

Deno.test("success_cache_atomic_replacement_errors", () =>
  withFolder((folder) => {
    const cacheDir = join(folder, "success");
    const name = "remove-neuron";
    const { path } = recorded.entries.find((entry) => entry.name === name)!;
    const file = join(cacheDir, path);
    const kind = dirname(file);
    const better = { scoreDelta: 9, candidateScore: 9 };
    const record = () => recordSuccess(cacheDir, name, better);
    const list = () => listSuccesses(cacheDir);

    // Nothing there yet is an ordinary miss.
    assertEquals(list(), []);
    recordSuccess(cacheDir, name);
    const first = Deno.readTextFileSync(file);

    // A replacement leaves the one file, whole.
    assert(record());
    assertEquals([...Deno.readDirSync(kind)].length, 1);
    assertEquals(list().map(({ scoreDelta }) => scoreDelta), [9]);

    // One that was interrupted leaves the old entry in place. These are the
    // files that Rust and TypeScript wrote to first.
    Deno.writeTextFileSync(file, first);
    put(kind, ".a1b2c3.tmp", first.slice(0, 40));
    put(kind, "v2_a.tmp-1766900000000.json", first.slice(0, 40));
    assertEquals(list().length, 1);
    assert(record());

    // A damaged file is neither skipped nor written over.
    const damaged = first.slice(0, 40);
    Deno.writeTextFileSync(file, damaged);
    assertStops(record, file, "not JSON");
    assertStops(list, file, "not JSON");
    assertEquals(Deno.readTextFileSync(file), damaged);
    Deno.writeTextFileSync(file, '{"wireSchemaVersion": 1}');
    assertStops(record, file, "expected 2, found 1");

    // A folder where the file should be: it can be neither read nor replaced.
    Deno.removeSync(file);
    Deno.mkdirSync(file);
    assertStops(record, file, "cannot read the cache entry");

    // A file where a folder should be.
    const blocked = join(folder, "blocked");
    Deno.writeTextFileSync(blocked, "");
    assertStops(
      () => recordSuccess(blocked, name),
      blocked,
      "cannot read the cache entry",
    );
    assertStops(
      () => listSuccesses(blocked),
      blocked,
      "cannot read the discovery cache",
    );
    Deno.writeTextFileSync(join(folder, "obsolete"), "");
    assertStops(
      () =>
        callNeatAi("discovery.archiveSuccess", {
          cacheDir,
          changeType: "remove-neuron",
          key: "v2_a.tmp-1766900000000",
        }),
      join(kind, "v2_a.tmp-1766900000000.json"),
      "cannot archive the cache entry",
    );
  }));
