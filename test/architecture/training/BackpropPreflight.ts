/**
 * What a run that trains does on a machine whose `libneat_ai` cannot train
 * (Issues #4262, #4489, #4620). Each case runs in a child, because a process
 * opens the library once.
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path/from-file-url";
import { join } from "@std/path";
import { nativeLibraryFileName } from "@utils/NativeLibraryFile.ts";

/** The ways to start a run that trains. */
const ENTRIES = ["trainDir", "trainDirAsync", "evolveDir"];

/** Starts a run whose library is no library, or an old one, and gives what it wrote. */
async function startWith(entry: string, old: boolean): Promise<string> {
  const folder = await Deno.makeTempDir({ prefix: "neat-4620-" });
  try {
    const library = join(folder, nativeLibraryFileName("neat_ai"));
    await Deno.writeTextFile(library, "not a library");
    const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--no-check",
        "--no-lock",
        "--config",
        fromFileUrl(new URL("../../../deno.json", import.meta.url)),
        fromFileUrl(
          new URL("fixtures/TrainWithoutLibrary.ts", import.meta.url),
        ),
        entry,
        ...(old ? ["old"] : []),
      ],
      env: { NEAT_AI_LIB_PATH: library, TMPDIR: folder },
      stdin: "null",
    }).output();
    const text = new TextDecoder().decode(stdout) +
      new TextDecoder().decode(stderr);
    assertEquals(code, 0, text);
    return text;
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
}

for (const entry of ENTRIES) {
  // An older library opens, but has none of the training calls.
  Deno.test(`${entry} with a libneat_ai too old to train stops with the fix (Issue #4489)`, async () => {
    const text = await startWith(entry, true);
    if (entry !== "evolveDir") {
      assertStringIncludes(text, "RustTrainDirError LIBRARY_MISSING");
    }
    assertStringIncludes(text, "older than this package");
    assertStringIncludes(text, "./scripts/runlib.sh");
    assertStringIncludes(text, "NEAT_AI_LIB_PATH");
  });

  Deno.test(`${entry} with a libneat_ai that cannot be opened stops (Issue #4262)`, async () => {
    const text = await startWith(entry, false);
    assertStringIncludes(text, "Could not open library");
  });
}
