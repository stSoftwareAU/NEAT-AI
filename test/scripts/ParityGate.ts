import {
  assert,
  assertEquals,
  AssertionError,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";

/**
 * Tests for scripts/parity-gate.sh.
 *
 * Issue #2345 — parity gate that verifies pinned NEAT-AI-core WASM
 * artifacts and TS parity tests remain aligned.
 * The tests below exercise the CLI surface (help, dry-run, unknown
 * option handling, skip flags) and assert that the expected steps are
 * listed when the script is asked to describe its plan.
 */

const SCRIPT = "scripts/parity-gate.sh";
const DOC = "docs/PARITY_GATE.md";

async function runScript(args: string[] = []): Promise<{
  code: number;
  stdout: string;
  stderr: string;
}> {
  const cmd = new Deno.Command("bash", {
    args: [SCRIPT, ...args],
    stdout: "piped",
    stderr: "piped",
  });
  const { code, stdout, stderr } = await cmd.output();
  return {
    code,
    stdout: new TextDecoder().decode(stdout),
    stderr: new TextDecoder().decode(stderr),
  };
}

Deno.test("parity-gate.sh exists and is executable", async () => {
  const info = await Deno.stat(SCRIPT);
  assert(info.isFile, `${SCRIPT} should be a file`);
  // The build env strips mode bits in some checkouts, so just confirm
  // bash can execute it via the invocations below.
});

Deno.test("parity-gate.sh --help prints usage and exits 0", async () => {
  const { code, stdout } = await runScript(["--help"]);
  assertEquals(code, 0, "help must exit cleanly");
  assertStringIncludes(stdout, "Usage: scripts/parity-gate.sh");
  assertStringIncludes(stdout, "--skip-sync");
  assertStringIncludes(stdout, "--skip-deno");
  assertStringIncludes(stdout, "--dry-run");
});

Deno.test("parity-gate.sh --dry-run lists the four gate steps", async () => {
  const { code, stdout } = await runScript(["--dry-run"]);
  assertEquals(code, 0, "dry-run must exit cleanly");
  // Each step label is authoritative — tests break if a step is
  // silently dropped from the gate.
  assertStringIncludes(stdout, "Core dependency policy");
  assertStringIncludes(stdout, "WASM package sync");
  assertStringIncludes(stdout, "Rust library build and tests");
  assertStringIncludes(stdout, "Deno parity tests");
  assertStringIncludes(stdout, "Total: 4 step");
});

const TRAINING_TEST = "test/architecture/training/TrainingLifecycleParity.ts";

/**
 * The files a parity gate script gives to `deno test` in its last step. The
 * commands it runs are replaced by ones that only write down their arguments.
 */
async function parityTestsRun(script: string): Promise<string[]> {
  const calls = await commandsRun(script);
  const last = calls.at(-1)!;
  return last.split(" ").filter((word) => word.startsWith("test/"));
}

/** Every command that a parity gate script gives to `deno` and `cargo`. */
async function commandsRun(script: string): Promise<string[]> {
  const dir = await Deno.makeTempDir({ prefix: "parity-gate-" });
  try {
    await Promise.all(
      ["scripts", "bin", "home"].map((name) => Deno.mkdir(`${dir}/${name}`)),
    );
    await Deno.writeTextFile(`${dir}/scripts/parity-gate.sh`, script);
    const calls = `${dir}/calls`;
    const executable = { mode: 0o755 };
    const writeDown = '#!/bin/sh\necho "$(basename "$0") $*" >> "$CALLS"\n';
    await Promise.all(
      ["deno", "cargo"].map((name) =>
        Deno.writeTextFile(`${dir}/bin/${name}`, writeDown, executable)
      ),
    );
    await Deno.writeTextFile(`${dir}/build.sh`, "#!/bin/sh\n", executable);
    const { success, stderr } = await new Deno.Command("bash", {
      args: [`${dir}/scripts/parity-gate.sh`],
      env: {
        CALLS: calls,
        HOME: `${dir}/home`,
        PATH: `${dir}/bin:${Deno.env.get("PATH")}`,
      },
      stdout: "null",
      stderr: "piped",
    }).output();
    assert(success, new TextDecoder().decode(stderr));
    return (await Deno.readTextFile(calls)).trim().split("\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** Fails unless the gate runs the training test, and its plan says so. */
async function assertRunsTraining(script: string): Promise<string[]> {
  const files = await parityTestsRun(script);
  assert(
    files.includes(TRAINING_TEST),
    `the gate does not run ${TRAINING_TEST}`,
  );
  return files;
}

Deno.test("parity-gate.sh opens the released library, and builds the Rust tests without fat LTO", async () => {
  const cargo = (await commandsRun(await Deno.readTextFile(SCRIPT)))
    .filter((command) => command.startsWith("cargo "));
  assertEquals(cargo.length, 2);
  assertStringIncludes(cargo[0], "cargo build --release ");
  assertStringIncludes(cargo[1], "cargo test --profile release-test ");
});

Deno.test("parity-gate.sh runs the training fixtures (Issue #4585)", async () => {
  const files = await assertRunsTraining(await Deno.readTextFile(SCRIPT));

  const { stdout } = await runScript(["--dry-run"]);
  assertEquals(
    stdout.split("\n").map((line) => line.trim())
      .filter((line) => line.startsWith("test/")),
    files,
    "--dry-run must name the files that the gate runs",
  );
});

Deno.test("a gate without the training fixtures is refused (Issue #4585)", async () => {
  const script = await Deno.readTextFile(SCRIPT);
  const without = script.split("\n")
    .filter((line) => !line.includes(TRAINING_TEST)).join("\n");
  assert(without !== script);
  await assertRejects(
    () => assertRunsTraining(without),
    AssertionError,
    `the gate does not run ${TRAINING_TEST}`,
  );
});

Deno.test(
  "parity-gate.sh --dry-run --skip-sync hides the sync step",
  async () => {
    const { code, stdout } = await runScript(["--dry-run", "--skip-sync"]);
    assertEquals(code, 0);
    assertEquals(
      stdout.includes("WASM package sync"),
      false,
      "sync step must be suppressed when --skip-sync is passed",
    );
    assertStringIncludes(stdout, "Core dependency policy");
    assertStringIncludes(stdout, "Deno parity tests");
    assertStringIncludes(stdout, "Total: 3 step");
  },
);

Deno.test(
  "parity-gate.sh --dry-run --skip-deno drops Deno-hosted steps",
  async () => {
    const { code, stdout } = await runScript(["--dry-run", "--skip-deno"]);
    assertEquals(code, 0);
    // --skip-deno also hides the policy step since it is a Deno test.
    assertEquals(
      stdout.includes("Deno parity tests"),
      false,
      "deno step must be suppressed when --skip-deno is passed",
    );
    assertEquals(
      stdout.includes("Core dependency policy"),
      false,
      "policy step must be suppressed when --skip-deno is passed",
    );
    assertEquals(
      stdout.includes("Rust library"),
      false,
      "the library is only built for the Deno tests",
    );
    assertStringIncludes(stdout, "WASM package sync");
    assertStringIncludes(stdout, "Total: 1 step");
  },
);

Deno.test("parity-gate.sh rejects unknown options with exit 1", async () => {
  const { code, stderr } = await runScript(["--nope"]);
  assertEquals(code, 1, "unknown option must exit non-zero");
  assertStringIncludes(stderr, "Unknown option: --nope");
});

Deno.test("docs/PARITY_GATE.md exists", async () => {
  const info = await Deno.stat(DOC);
  assert(info.isFile, `${DOC} must exist`);
});
