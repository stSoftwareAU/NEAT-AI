/**
 * Issue #4262 - the start-up check that `libneat_ai_backpropagation` loads
 * before a run that trains. A run that trains every generation must not start
 * when the library cannot be opened.
 */

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join } from "@std/path";
import { assertBackpropLibraryForRun } from "@architecture/training/BackpropPreflight.ts";
import {
  checkNativeBackpropLoadable,
  nativeBackpropLibFileName,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { RustTrainDirError } from "../../../src/errors/RustTrainDirError.ts";

function withTemp(fn: (root: string) => void): void {
  const root = Deno.makeTempDirSync({ prefix: "neat-4262-" });
  try {
    fn(root);
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
}

function missingOptions(root: string) {
  return {
    overridePath: join(root, "override"),
    homeDir: join(root, "home"),
    cwd: join(root, "cwd"),
    siblingDir: join(root, "sibling"),
  };
}

Deno.test("preflight: a missing library stops a training run, naming every path searched (Issue #4262)", () => {
  withTemp((root) => {
    const error = assertThrows(
      () => assertBackpropLibraryForRun("evolveDir", 3, missingOptions(root)),
      RustTrainDirError,
    );
    assertEquals(error.reason, "LIBRARY_MISSING");
    assertStringIncludes(error.message, "evolveDir: trainPerGen is 3");
    assertStringIncludes(error.message, "was not found");
    assertStringIncludes(error.message, "NEAT_AI_BACKPROP_LIB_PATH");
    for (
      const searched of [
        join(root, "override"),
        join(root, "home", ".cargo", "lib"),
        join(root, "cwd", "target", "release"),
        join(root, "sibling"),
        join(root, "cwd", "..", "NEAT-AI-Backpropagation", "target", "release"),
      ]
    ) {
      assertStringIncludes(error.message, searched);
    }
  });
});

Deno.test("preflight: a library that cannot be opened stops a training run (Issue #4262)", () => {
  withTemp((root) => {
    const dir = join(root, "home", ".cargo", "lib");
    Deno.mkdirSync(dir, { recursive: true });
    const libPath = join(dir, nativeBackpropLibFileName());
    Deno.writeFileSync(libPath, new Uint8Array());

    const dlopenError = assertThrows(() => Deno.dlopen(libPath, {}));
    const cause = (dlopenError as Error).message;

    const error = assertThrows(
      () => assertBackpropLibraryForRun("evolveDir", 3, missingOptions(root)),
      RustTrainDirError,
    );
    assertEquals(error.reason, "LIBRARY_MISSING");
    assertStringIncludes(error.message, `failed to load from ${libPath}`);
    assertStringIncludes(error.message, cause);
  });
});

Deno.test("preflight: trainPerGen 0 needs no library (Issue #4262)", () => {
  withTemp((root) => {
    assertBackpropLibraryForRun("evolveDir", 0, missingOptions(root));
  });
});

Deno.test("preflight: the real library loads (Issue #4262)", () => {
  assertBackpropLibraryForRun("evolveDir", 3);
  const check = checkNativeBackpropLoadable();
  assert(check.loadable, "the quality gate requires the library");
  assert(check.path.endsWith(nativeBackpropLibFileName()));
});
