/**
 * Clearing away the folders of searches that never ended (Issue #1702).
 *
 * Which folders a search still uses is the library's to know, and its own tests
 * cover that: `neat-ai/src/discovery/search/folder.rs`.
 */

import { assertEquals, assertThrows } from "@std/assert";
import {
  cleanOrphanedDiscoveryDirs,
  forceCleanAllDiscoveryDirs,
} from "@discovery/DiscoveryCleanup.ts";

const HOUR = 60 * 60 * 1000;

/** A base folder with a file, and one folder of each age in hours. */
async function withBase(
  ages: Record<string, number>,
  test: (base: string, left: () => string[]) => void,
): Promise<void> {
  const base = await Deno.makeTempDir({ prefix: "discovery-cleanup-test-" });
  try {
    await Deno.writeTextFile(`${base}/some-file.txt`, "hello");
    await Promise.all(
      Object.entries(ages).map(async ([name, hours]) => {
        const folder = `${base}/${name}`;
        await Deno.mkdir(folder);
        await Deno.writeTextFile(`${folder}/dummy.txt`, "test");
        const then = new Date(Date.now() - hours * HOUR);
        await Deno.utime(folder, then, then);
      }),
    );
    test(base, () => [...Deno.readDirSync(base)].map((e) => e.name).sort());
  } finally {
    await Deno.remove(base, { recursive: true });
  }
}

Deno.test("cleanOrphanedDiscoveryDirs removes what is older than a day", () =>
  withBase({ old: 48, recent: 1 }, (base, left) => {
    assertEquals(cleanOrphanedDiscoveryDirs(base), ["old"]);
    assertEquals(left(), ["recent", "some-file.txt"]);
  }));

Deno.test("cleanOrphanedDiscoveryDirs goes by the age that it is given", () =>
  withBase({ "two-hours-old": 2 }, (base) => {
    const most = (hours: number) =>
      cleanOrphanedDiscoveryDirs(base, { maxAgeMs: hours * HOUR });
    assertEquals(most(3), []);
    assertEquals(most(1), ["two-hours-old"]);
  }));

Deno.test("forceCleanAllDiscoveryDirs removes every folder", () =>
  withBase({ a: 0, b: 1, c: 48 }, (base, left) => {
    assertEquals(forceCleanAllDiscoveryDirs(base).sort(), ["a", "b", "c"]);
    assertEquals(left(), ["some-file.txt"]);
  }));

Deno.test("a base folder that does not exist has nothing to remove", () => {
  assertEquals(cleanOrphanedDiscoveryDirs("/tmp/does-not-exist-test"), []);
  assertEquals(forceCleanAllDiscoveryDirs("/tmp/does-not-exist-test"), []);
});

Deno.test("forceCleanAllDiscoveryDirs refuses an empty path", () => {
  assertThrows(
    () => forceCleanAllDiscoveryDirs(""),
    Error,
    "must not be empty",
  );
  assertThrows(() => forceCleanAllDiscoveryDirs("  "), Error, "must not be");
});
