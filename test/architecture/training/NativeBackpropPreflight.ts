/**
 * Issue #4262 - the start-up check that `libneat_ai_backpropagation` loads
 * before a run that trains. A run that trains every generation must not start
 * when the library cannot be opened.
 *
 * Issue #4309 - the same start-up check refuses a run that trains with a cost
 * the Rust trainer does not take (reason `COST`), before the library is looked
 * for. A run that does not train needs neither the library nor a native cost.
 */

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join } from "@std/path";
import { assertBackpropReadyForRun } from "@architecture/training/BackpropPreflight.ts";
import {
  checkNativeBackpropLoadable,
  nativeBackpropLibFileName,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { RustTrainDirError } from "../../../src/errors/RustTrainDirError.ts";
import { nativeLibraryFileName } from "@utils/NativeLibraryFile.ts";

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
      () =>
        assertBackpropReadyForRun("evolveDir", 3, "MSE", missingOptions(root)),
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
      () =>
        assertBackpropReadyForRun("evolveDir", 3, "MSE", missingOptions(root)),
      RustTrainDirError,
    );
    assertEquals(error.reason, "LIBRARY_MISSING");
    assertStringIncludes(error.message, `failed to load from ${libPath}`);
    assertStringIncludes(error.message, cause);
  });
});

Deno.test("preflight: the real library loads (Issue #4262)", () => {
  assertBackpropReadyForRun("evolveDir", 3, "MSE");
  const check = checkNativeBackpropLoadable();
  assert(check.loadable, "the quality gate requires the library");
  assert(check.path.endsWith(nativeBackpropLibFileName()));
});

for (const cost of ["CROSS_ENTROPY", "MAPE", "MSLE", "HINGE"]) {
  Deno.test(`preflight: a run training with cost ${cost} stops before the first generation (Issue #4309)`, () => {
    const error = assertThrows(
      () => assertBackpropReadyForRun("evolveDir", 3, cost),
      RustTrainDirError,
    );
    assertEquals(error.reason, "COST");
    assertStringIncludes(error.message, "evolveDir: trainPerGen is 3");
    assertStringIncludes(error.message, `cost ${cost}`);
    assertStringIncludes(error.message, "MSE, MAE, RMSE");
    assertStringIncludes(error.message, "trainPerGen: 0");
  });
}

for (const cost of ["MSE", "MAE", "RMSE"]) {
  Deno.test(`preflight: a native cost ${cost} passes the cost check and reaches the library check (Issue #4309)`, () => {
    withTemp((root) => {
      const error = assertThrows(
        () =>
          assertBackpropReadyForRun(
            "evolveDir",
            3,
            cost,
            missingOptions(root),
          ),
        RustTrainDirError,
      );
      assertEquals(error.reason, "LIBRARY_MISSING");
    });
  });
}

Deno.test("preflight: a run that does not train needs no library, even with an unsupported cost (Issue #4309)", () => {
  withTemp((root) => {
    assertBackpropReadyForRun(
      "evolveDir",
      0,
      "CROSS_ENTROPY",
      missingOptions(root),
    );
  });
});

Deno.test("preflight: an unsupported cost is refused before the library is looked for (Issue #4309)", () => {
  withTemp((root) => {
    const error = assertThrows(
      () =>
        assertBackpropReadyForRun(
          "evolveDir",
          3,
          "CROSS_ENTROPY",
          missingOptions(root),
        ),
      RustTrainDirError,
    );
    assertEquals(error.reason, "COST");
  });
});

// The library is opened once per process, so a missing one is driven in a child
// whose `NEAT_AI_LIB_PATH` names a file that will not open.
Deno.test("preflight: a libneat_ai that cannot be opened stops a training run (Issue #4489)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat-4489-" });
  try {
    const libPath = join(dir, nativeLibraryFileName("neat_ai"));
    await Deno.writeFile(libPath, new Uint8Array());
    const program = `
      import { assertBackpropReadyForRun } from ${
      JSON.stringify(
        import.meta.resolve("@architecture/training/BackpropPreflight.ts"),
      )
    };
      assertBackpropReadyForRun("evolveDir", 3, "MSE");
    `;
    const { code, stderr } = await new Deno.Command(Deno.execPath(), {
      args: ["eval", "--no-check", program],
      env: { NEAT_AI_LIB_PATH: dir },
      stdin: "null",
    }).output();
    assertEquals(code, 1);
    assertStringIncludes(new TextDecoder().decode(stderr), libPath);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/**
 * A child that runs the start-up check. With `oldLibrary`, `Deno.dlopen` is
 * replaced for that file only: it opens as a libneat_ai of interface version 1
 * with no training calls. Its double answers every call the way the real
 * library answers a name it does not know (`neat-ai/src/calls.rs`, status 1 in
 * `neat-ai/src/ffi.rs`).
 */
function preflightChild(preflightUrl: string, oldLibrary?: string): string {
  const replacement = oldLibrary === undefined ? "" : `
    const libPath = ${JSON.stringify(oldLibrary)};
    const realDlopen = Deno.dlopen;
    const pinned = [];
    const double = {
      symbols: {
        neat_ai_abi_version: () => 1,
        neat_ai_call: (request, len, out) => {
          const call = JSON.parse(new TextDecoder().decode(request.subarray(0, Number(len)))).call;
          const answer = new TextEncoder().encode(JSON.stringify({
            kind: "invalid",
            message: "there is no call named '" + call + "'",
          }));
          pinned.push(answer);
          const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
          view.setBigUint64(0, Deno.UnsafePointer.value(Deno.UnsafePointer.of(answer)), true);
          view.setBigUint64(8, BigInt(answer.byteLength), true);
          view.setBigUint64(16, BigInt(answer.byteLength), true);
          return 1;
        },
        neat_ai_buffer_free: () => {},
      },
      close: () => {},
    };
    Object.defineProperty(Deno, "dlopen", {
      value: (path, symbols) => path === libPath ? double : realDlopen(path, symbols),
    });
  `;
  return `${replacement}
    const { assertBackpropReadyForRun } = await import(${
    JSON.stringify(preflightUrl)
  });
    assertBackpropReadyForRun("evolveDir", 3, "MSE");
  `;
}

function runPreflightChild(
  program: string,
  env: Record<string, string> = {},
): Promise<Deno.CommandOutput> {
  return new Deno.Command(Deno.execPath(), {
    args: [
      "eval",
      "--allow-ffi",
      "--allow-read",
      "--allow-env",
      "--no-check",
      program,
    ],
    env,
    stdin: "null",
  }).output();
}

// An older libneat_ai opens, but has none of the training calls. The check's one
// real call has to refuse it at start-up, not every training task later.
Deno.test("preflight: a libneat_ai with no training calls stops a training run (Issue #4489)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat-4489-old-" });
  try {
    const libPath = join(dir, nativeLibraryFileName("neat_ai"));
    await Deno.writeFile(libPath, new Uint8Array());
    const url = import.meta.resolve(
      "@architecture/training/BackpropPreflight.ts",
    );
    const { code, stderr } = await runPreflightChild(
      preflightChild(url, libPath),
      { NEAT_AI_LIB_PATH: libPath },
    );
    const text = new TextDecoder().decode(stderr);
    assertEquals(code, 1, text);
    assertStringIncludes(text, "RustTrainDirError");
    assertStringIncludes(text, "there is no call named");
    assertStringIncludes(text, "./scripts/runlib.sh");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// The positive control: the same check, without the replacement, passes with the
// real libraries that the environment names.
Deno.test("preflight: the start-up check passes with the real libneat_ai (Issue #4489)", async () => {
  const url = import.meta.resolve(
    "@architecture/training/BackpropPreflight.ts",
  );
  const { code, stderr } = await runPreflightChild(preflightChild(url));
  assertEquals(code, 0, new TextDecoder().decode(stderr));
});
