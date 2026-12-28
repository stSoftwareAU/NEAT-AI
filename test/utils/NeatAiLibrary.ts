import { assertEquals, assertThrows } from "@std/assert";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import {
  callNeatAi,
  closeNeatAiLibrary,
  openNeatAiLibrary,
  weightExponent,
} from "@utils/NeatAiLibrary.ts";

Deno.test("a missing library is an error that says where it was looked for", async () => {
  const empty = await Deno.makeTempDir();
  try {
    const error = assertThrows(
      () => openNeatAiLibrary([empty, `${empty}/nowhere`]),
      DiscoveryError,
      `is in none of: ${empty}, ${empty}/nowhere`,
    );
    assertEquals(error.reason, "LIBRARY_NOT_FOUND");
  } finally {
    await Deno.remove(empty);
  }
});

Deno.test("a cache that is not a folder is an error that names it", async () => {
  const file = await Deno.makeTempFile();
  try {
    const error = assertThrows(
      () => callNeatAi("discovery.pruneObsolete", { cacheDir: file, ttlMs: 1 }),
      DiscoveryError,
      `'${file}'`,
    );
    assertEquals(error.reason, "CACHE_UNUSABLE");
  } finally {
    await Deno.remove(file);
    closeNeatAiLibrary();
  }
});

Deno.test("a request that makes no sense is an error", () => {
  try {
    assertThrows(() => callNeatAi("nothing", {}), TopologyError, "'nothing'");
    assertThrows(() => weightExponent(NaN), TopologyError, "NaN");
    assertThrows(() => weightExponent(-Infinity), TopologyError, "-Infinity");
  } finally {
    closeNeatAiLibrary();
  }
});
