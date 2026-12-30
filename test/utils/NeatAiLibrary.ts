import { assertEquals, assertThrows } from "@std/assert";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { nativeLibraryFileName } from "@utils/NativeLibraryFile.ts";
import {
  callNeatAi,
  closeNeatAiLibrary,
  findNeatAiLibrary,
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

Deno.test("the first place that has the library wins, a file or its folder", async () => {
  const folder = await Deno.makeTempDir();
  const file = `${folder}/${nativeLibraryFileName("neat_ai")}`;
  try {
    assertEquals(findNeatAiLibrary([folder]), undefined);
    await Deno.writeTextFile(file, "");
    assertEquals(findNeatAiLibrary([`${folder}/nowhere`, folder]), file);
    assertEquals(
      findNeatAiLibrary([import.meta.filename!, folder]),
      import.meta.filename,
    );
  } finally {
    await Deno.remove(folder, { recursive: true });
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

// The threads a worker used outlive the worker, and Rust runs clean-up code in
// each as it ends. Were the library gone by then, the process would crash.
Deno.test({
  name: "the library stays in memory after it is closed",
  ignore: Deno.build.os !== "linux",
  fn: async () => {
    const program = `
      import {
        closeNeatAiLibrary,
        weightExponent,
      } from ${JSON.stringify(import.meta.resolve("@utils/NeatAiLibrary.ts"))};
      weightExponent(1);
      closeNeatAiLibrary();
      const maps = Deno.readTextFileSync("/proc/self/maps");
      Deno.exit(maps.includes("libneat_ai.so") ? 0 : 1);
    `;
    const { code, stderr } = await new Deno.Command(Deno.execPath(), {
      args: ["eval", "--no-check", program],
    }).output();
    assertEquals(code, 0, new TextDecoder().decode(stderr));
  },
});
