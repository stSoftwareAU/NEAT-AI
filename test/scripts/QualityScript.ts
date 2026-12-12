import { assert, assertEquals } from "@std/assert";
import { exists } from "@std/fs";

/**
 * Tests for quality.sh flag parsing and behaviour.
 *
 * These tests invoke quality.sh with --dry-run to verify flag parsing
 * without actually running the quality steps.
 */

/**
 * Copy quality.sh into a fresh directory and return that directory.
 *
 * A full quality.sh run (no --dry-run, no --lint-only) reaches the
 * type-check step, which runs `rm -rf .trace .test .coverage`. Executed with
 * the repository as its working directory that deletes the shared scratch
 * trees other test files are writing to in parallel, so those files fail with
 * `NotFound: writefile '.trace/...'`. Spawning the script from its own
 * directory keeps the deletion inside the temporary tree.
 */
async function copyRustCleanupHelper(dir: string): Promise<void> {
  await Deno.mkdir(`${dir}/scripts`, { recursive: true });
  await Deno.copyFile(
    "./scripts/quality-rust-targets.sh",
    `${dir}/scripts/quality-rust-targets.sh`,
  );
  await Deno.copyFile(
    "./scripts/cargo-build-cleanup.sh",
    `${dir}/scripts/cargo-build-cleanup.sh`,
  );
}

async function isolatedQualityDir(prefix: string): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix });
  await Deno.copyFile("./quality.sh", `${dir}/quality.sh`);
  await copyRustCleanupHelper(dir);
  await Deno.chmod(`${dir}/quality.sh`, 0o755);
  return dir;
}

/**
 * Write an executable stand-in for `rust_scorer` (Issue #3871 made the binary a
 * hard requirement of the test run, so a shimmed `quality.sh` run has to
 * resolve one). It answers `--help` with exit 0, which is all the gate probes.
 *
 * @param dir - Directory to write the shim into.
 * @returns Absolute path to the shim, for `--rust-scorer-bin=`.
 */
async function writeFakeRustScorer(dir: string): Promise<string> {
  const path = `${dir}/rust_scorer`;
  await Deno.writeTextFile(path, "#!/usr/bin/env bash\nexit 0\n");
  await Deno.chmod(path, 0o755);
  return path;
}

/**
 * Write a stand-in for `libneat_ai_backpropagation`. Issue #4241 made the
 * library a hard requirement of every test run (trainDir runs only on it), so a
 * shimmed full `quality.sh` run has to resolve one. The gate only checks the
 * file exists; the load check runs through the `deno` shim.
 *
 * @param dir - Directory to write the stand-in into.
 * @returns Absolute path to it, for `NEAT_AI_BACKPROP_LIB_PATH`.
 */
async function writeFakeBackpropLib(dir: string): Promise<string> {
  const path = `${dir}/libneat_ai_backpropagation.so`;
  await Deno.writeTextFile(path, "");
  return path;
}

/** Helper to run quality.sh with given args and return stdout + exit code. */
async function runQuality(
  args: string[],
): Promise<{ stdout: string; stderr: string; code: number }> {
  const command = new Deno.Command("bash", {
    args: ["./quality.sh", ...args],
    stdout: "piped",
    stderr: "piped",
    cwd: Deno.cwd(),
  });
  const output = await command.output();
  return {
    stdout: new TextDecoder().decode(output.stdout),
    stderr: new TextDecoder().decode(output.stderr),
    code: output.code,
  };
}

Deno.test({
  name: "quality.sh permits Linux GPU mapping checks in tests and workers",
  ignore: Deno.build.os !== "linux",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    const home = await Deno.makeTempDir({ prefix: "neat-quality-proc-home-" });
    const workDir = await isolatedQualityDir("neat-quality-proc-work-");
    try {
      const binDir = `${home}/.deno/bin`;
      await Deno.mkdir(binDir, { recursive: true });
      // Only preparation commands are stubbed. The test lane executes real
      // Deno with every argument supplied by the live quality.sh.
      await Deno.writeTextFile(
        `${binDir}/deno`,
        '#!/usr/bin/env bash\nif [ "$1" = test ]; then exec "$QUALITY_TEST_DENO" "$@"; fi\nexit 0\n',
      );
      await Deno.chmod(`${binDir}/deno`, 0o755);
      await Deno.mkdir(`${workDir}/test`);
      await Deno.writeTextFile(`${workDir}/deno.json`, "{}\n");
      await Deno.writeTextFile(`${workDir}/test/_preload.ts`, "export {};\n");
      await Deno.writeTextFile(
        `${workDir}/test/maps_test.js`,
        `Deno.test("main reads process maps", () => {
  const maps = Deno.readTextFileSync("/proc/self/maps");
  if (!maps.includes("/")) throw new Error("missing mapped files");
});
Deno.test("worker reads process maps", async () => {
  const source = 'self.postMessage(Deno.readTextFileSync("/proc/self/maps"))';
  const worker = new Worker("data:application/javascript," + encodeURIComponent(source), {
    type: "module",
  });
  try {
    const maps = await new Promise((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) => {
        event.preventDefault();
        reject(new Error(event.message));
      };
    });
    if (!maps.includes("/")) throw new Error("missing worker mapped files");
  } finally {
    worker.terminate();
  }
});
`,
      );
      const output = await new Deno.Command("bash", {
        args: [
          "./quality.sh",
          `--rust-scorer-bin=${await writeFakeRustScorer(home)}`,
          "--skip-discovery",
          "--skip-wasm",
        ],
        cwd: workDir,
        stdout: "piped",
        stderr: "piped",
        env: {
          HOME: home,
          NEAT_AI_BACKPROP_LIB_PATH: await writeFakeBackpropLib(home),
          QUALITY_TEST_DENO: Deno.execPath(),
          DENO_JOBS: "1",
          NEAT_AI_TEST_HEAP_MB: "128",
          QUALITY_TRACE_LEAKS: "0",
        },
      }).output();
      const stdout = new TextDecoder().decode(output.stdout);
      const stderr = new TextDecoder().decode(output.stderr);
      assertEquals(output.code, 0, `${stdout}\n${stderr}`);
      assert(stdout.includes("2 passed"), "both real Deno probes must run");
    } finally {
      await Deno.remove(home, { recursive: true });
      await Deno.remove(workDir, { recursive: true });
    }
  },
});

Deno.test(
  {
    name: "quality.sh --help prints usage and exits 0",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--help"]);
      assertEquals(result.code, 0, "Expected exit code 0 for --help");
      assert(
        result.stdout.includes("Usage:"),
        "Expected help output to contain 'Usage:'",
      );
      assert(
        result.stdout.includes("--help"),
        "Expected help output to mention --help flag",
      );
      assert(
        result.stdout.includes("--skip-tests"),
        "Expected help output to mention --skip-tests flag",
      );
      assert(
        result.stdout.includes("--skip-discovery"),
        "Expected help output to mention --skip-discovery flag",
      );
      assert(
        result.stdout.includes("--lint-only"),
        "Expected help output to mention --lint-only flag",
      );
      assert(
        result.stdout.includes("--native-core-backprop"),
        "Expected help output to mention --native-core-backprop flag",
      );
      assert(
        result.stdout.includes("--check-only"),
        "Expected help output to mention --check-only flag",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh -h prints usage and exits 0",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["-h"]);
      assertEquals(result.code, 0, "Expected exit code 0 for -h");
      assert(
        result.stdout.includes("Usage:"),
        "Expected help output to contain 'Usage:'",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --dry-run shows steps without executing them",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--dry-run"]);
      assertEquals(result.code, 0, "Expected exit code 0 for --dry-run");
      assert(
        result.stdout.includes("[1/"),
        "Expected step numbering in output",
      );
      assert(
        result.stdout.includes("DRY RUN"),
        "Expected dry run indicator in output",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --dry-run --skip-tests omits test step",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--dry-run", "--skip-tests"]);
      assertEquals(result.code, 0);
      assert(
        !result.stdout.includes("Running tests"),
        "Expected test step to be skipped",
      );
      assert(
        result.stdout.includes("Formatting"),
        "Expected format step to be present",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --dry-run --skip-discovery omits discovery steps",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--dry-run", "--skip-discovery"]);
      assertEquals(result.code, 0);
      assert(
        !result.stdout.includes("Building discovery"),
        "Expected discovery build step to be skipped",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --dry-run --lint-only only shows fmt and lint steps",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--dry-run", "--lint-only"]);
      assertEquals(result.code, 0);
      assert(
        result.stdout.includes("Formatting"),
        "Expected format step",
      );
      assert(
        result.stdout.includes("Linting"),
        "Expected lint step",
      );
      assert(
        !result.stdout.includes("Type-checking"),
        "Expected type-check to be excluded in lint-only mode",
      );
      assert(
        !result.stdout.includes("Running tests"),
        "Expected tests to be excluded in lint-only mode",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --dry-run --check-only only shows type-check step",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--dry-run", "--check-only"]);
      assertEquals(result.code, 0);
      assert(
        result.stdout.includes("Type-checking"),
        "Expected type-check step",
      );
      assert(
        !result.stdout.includes("Formatting"),
        "Expected format to be excluded in check-only mode",
      );
      assert(
        !result.stdout.includes("Running tests"),
        "Expected tests to be excluded in check-only mode",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh names the retired WASM scoring lanes (Issue #3871)",
    permissions: { run: true, read: true },
    fn: async () => {
      for (const flag of ["--wasm-scorer", "--test-both-scorers"]) {
        // Sequential by design: each run asserts on its own stderr.
        // deno-lint-ignore no-await-in-loop
        const result = await runQuality([flag]);
        assert(result.code !== 0, `${flag} must not be accepted`);
        assert(
          result.stderr.includes("#3871"),
          `${flag} must name the removal; got: ${result.stderr}`,
        );
      }
    },
  },
);

Deno.test(
  {
    name: "quality.sh rejects unknown flags",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--unknown-flag"]);
      assert(result.code !== 0, "Expected non-zero exit code for unknown flag");
      assert(
        result.stderr.includes("Unknown option"),
        "Expected error message about unknown option",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --dry-run --skip-tests --skip-discovery combines skips",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality([
        "--dry-run",
        "--skip-tests",
        "--skip-discovery",
      ]);
      assertEquals(result.code, 0);
      assert(
        !result.stdout.includes("Running tests"),
        "Expected tests to be skipped",
      );
      assert(
        !result.stdout.includes("Building discovery"),
        "Expected discovery to be skipped",
      );
      assert(
        result.stdout.includes("Formatting"),
        "Expected format step to remain",
      );
      assert(
        result.stdout.includes("Type-checking"),
        "Expected type-check step to remain",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --help output documents exit codes",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--help"]);
      assert(
        result.stdout.includes("Exit codes"),
        "Expected help to document exit codes",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --help documents DENO_JOBS RAM sizing",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--help"]);
      assertEquals(result.code, 0);
      assert(
        result.stdout.includes("DENO_JOBS"),
        "Expected help to document DENO_JOBS",
      );
      assert(
        result.stdout.includes("NEAT_AI_TEST_HEAP_MB"),
        "Expected help to document NEAT_AI_TEST_HEAP_MB",
      );
      assert(
        result.stdout.includes("QUALITY_TRACE_LEAKS"),
        "Expected help to document QUALITY_TRACE_LEAKS",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --dry-run prints the V8 heap and DENO_JOBS product",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--dry-run"]);
      assertEquals(result.code, 0);
      assert(
        /V8 heap \d+ MB × DENO_JOBS=\d+/.test(result.stdout),
        `Expected dry-run to print heap × jobs; stdout=${result.stdout}`,
      );
      assert(
        /leak tracing: (on|off)/.test(result.stdout),
        "Expected dry-run to print leak-tracing state",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --dry-run shows progress numbering",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--dry-run"]);
      assertEquals(result.code, 0);
      const stepPattern = /\[\d+\/\d+\]/;
      assert(
        stepPattern.test(result.stdout),
        "Expected [N/M] step numbering format in output",
      );
    },
  },
);

Deno.test(
  {
    name:
      "quality.sh --help documents fail-loud native scorer and backprop gates",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--help"]);
      assertEquals(result.code, 0);
      assert(
        result.stdout.includes("Native gates"),
        "Expected help to document native gates",
      );
      assert(
        result.stdout.includes("no silent WASM fallback"),
        `Expected fail-loud wording in help; got: ${result.stdout}`,
      );
      assert(
        result.stdout.includes("rust_scorer is required"),
        "Expected help to say rust_scorer is required by default",
      );
      assert(
        result.stdout.includes("NEAT_SCORER_GPU=off"),
        "Expected help to document GPU-off for rust_scorer test runs",
      );
      assert(
        result.stdout.includes("NEAT_AI_TEST_HEAP_MB"),
        "Expected help to document the V8 heap override",
      );
      assert(
        result.stdout.includes("DENO_JOBS"),
        "Expected help to document host-sized DENO_JOBS",
      );
      assert(
        result.stdout.includes("8192"),
        "Expected help to document the 8192 MB heap the suite needs",
      );
      assert(
        result.stdout.includes("NEAT_AI_IN_FLIGHT_DIR"),
        "Expected help to document in-flight test name files",
      );
      assert(
        result.stdout.includes(".quality-in-flight"),
        "Expected help to name the default in-flight directory",
      );
      assert(
        result.stdout.includes("--native-core-backprop"),
        "Expected help to document the libneat_core CLI opt-in",
      );
      assert(
        result.stdout.includes(
          "libneat_ai_backpropagation (Deno FFI) is required for every test run",
        ),
        "Expected help to say the trainDir library is required (Issue #4241)",
      );
      assert(
        !result.stdout.includes("--next"),
        "Expected help to no longer offer --next (Issue #4241)",
      );
    },
  },
);

Deno.test(
  {
    name: "quality.sh --dry-run plans the rust_scorer lane only",
    permissions: { run: true, read: true },
    fn: async () => {
      const result = await runQuality(["--dry-run"]);
      assertEquals(result.code, 0);
      assert(
        result.stdout.includes("Rust scorer mode"),
        "Expected the rust_scorer test step",
      );
      // Issue #3871 deleted the comparison lane; only one test step is planned.
      assert(
        !result.stdout.includes("WASM scorer mode"),
        `no WASM scoring lane may be planned; got: ${result.stdout}`,
      );
    },
  },
);

Deno.test(
  {
    name:
      "quality.sh fails loud when rust_scorer is missing (no WASM fallback)",
    permissions: { run: true, read: true, write: true, env: true },
    fn: async () => {
      const tmp = await Deno.makeTempDir({ prefix: "neat-quality-scorer-" });
      try {
        await Deno.copyFile("./quality.sh", `${tmp}/quality.sh`);
        await copyRustCleanupHelper(tmp);
        await Deno.chmod(`${tmp}/quality.sh`, 0o755);
        const command = new Deno.Command("bash", {
          args: ["./quality.sh"],
          stdout: "piped",
          stderr: "piped",
          cwd: tmp,
          env: {
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
            HOME: tmp,
            NEAT_AI_RUST_SCORER_BINARY_PATH: "/nonexistent/rust_scorer",
          },
        });
        const output = await command.output();
        assert(
          output.code !== 0,
          "quality.sh must fail when rust_scorer cannot be resolved",
        );
        const stderr = new TextDecoder().decode(output.stderr);
        assert(
          stderr.includes("rust_scorer is required") &&
            stderr.includes("will not silently fall back"),
          `Expected fail-loud rust_scorer error; got: ${stderr}`,
        );
      } finally {
        await Deno.remove(tmp, { recursive: true });
      }
    },
  },
);

Deno.test(
  {
    name:
      "quality.sh fails loud when libneat_ai_backpropagation is missing (Issue #4241, no CLI/WASM fallback)",
    permissions: { run: true, read: true, write: true, env: true },
    fn: async () => {
      const tmp = await Deno.makeTempDir({ prefix: "neat-quality-backprop-" });
      try {
        await Deno.copyFile("./quality.sh", `${tmp}/quality.sh`);
        await copyRustCleanupHelper(tmp);
        await Deno.chmod(`${tmp}/quality.sh`, 0o755);
        const command = new Deno.Command("bash", {
          args: [
            "./quality.sh",
            `--rust-scorer-bin=${await writeFakeRustScorer(tmp)}`,
          ],
          stdout: "piped",
          stderr: "piped",
          cwd: tmp,
          env: {
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
            HOME: tmp,
            NEAT_AI_BACKPROP_LIB_PATH:
              "/nonexistent/libneat_ai_backpropagation.so",
          },
        });
        const output = await command.output();
        assert(
          output.code !== 0,
          "quality.sh must fail when libneat_ai_backpropagation cannot be resolved",
        );
        const stderr = new TextDecoder().decode(output.stderr);
        assert(
          stderr.includes("libneat_ai_backpropagation is required") &&
            stderr.includes("no CLI/WASM fallback"),
          `Expected fail-loud FFI trainDir error; got: ${stderr}`,
        );
      } finally {
        await Deno.remove(tmp, { recursive: true });
      }
    },
  },
);

Deno.test({
  name:
    "quality.sh --next is rejected with the reason it was removed (Issue #4241)",
  permissions: { run: true, read: true },
  fn: async () => {
    const result = await runQuality(["--dry-run", "--next"]);
    assert(result.code !== 0, "--next must not be accepted any more");
    assert(
      result.stderr.includes("--next was removed in Issue #4241"),
      `Expected the removal to be named; got: ${result.stderr}`,
    );
  },
});

Deno.test({
  name: "quality.sh rust-scorer tests set NEAT_SCORER_GPU=off (no Metal OOM)",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    const home = await Deno.makeTempDir({ prefix: "neat-quality-gpu-off-" });
    const workDir = await isolatedQualityDir("neat-quality-gpu-off-work-");
    try {
      const binDir = `${home}/.deno/bin`;
      await Deno.mkdir(binDir, { recursive: true });
      const callLog = `${home}/deno-calls.log`;
      await Deno.writeTextFile(
        `${binDir}/deno`,
        `#!/usr/bin/env bash\nprintf 'NEAT_SCORER_GPU=%s argv:%s\\n' "\${NEAT_SCORER_GPU-<unset>}" "$*" >> "${callLog}"\nexit 0\n`,
      );
      await Deno.chmod(`${binDir}/deno`, 0o755);

      const fakeScorer = `${home}/rust_scorer`;
      await Deno.writeTextFile(
        fakeScorer,
        "#!/usr/bin/env bash\nexit 0\n",
      );
      await Deno.chmod(fakeScorer, 0o755);

      const command = new Deno.Command("bash", {
        args: [
          "./quality.sh",
          `--rust-scorer-bin=${fakeScorer}`,
          "--skip-discovery",
          "--skip-wasm",
        ],
        stdout: "piped",
        stderr: "piped",
        cwd: workDir,
        env: {
          PATH: Deno.env.get("PATH") ?? "",
          HOME: home,
          NEAT_AI_BACKPROP_LIB_PATH: await writeFakeBackpropLib(home),
        },
      });
      const output = await command.output();
      assertEquals(
        output.code,
        0,
        `quality.sh must succeed with the shim; stderr=${
          new TextDecoder().decode(output.stderr)
        }`,
      );

      const calls = (await Deno.readTextFile(callLog))
        .split("\n")
        .filter((l) => l.trim().length > 0);
      const testCall = calls.find((l) => l.includes("argv:test "));
      assert(
        testCall !== undefined,
        `expected a 'deno test' invocation; got: ${JSON.stringify(calls)}`,
      );
      assert(
        testCall.startsWith("NEAT_SCORER_GPU=off"),
        `rust_scorer test runs must force GPU off; got: ${testCall}`,
      );
    } finally {
      await Deno.remove(home, { recursive: true });
      await Deno.remove(workDir, { recursive: true });
    }
  },
});

/**
 * Issue #3869 — the opt-in GPU scorer lane.
 *
 * Writes a `deno` shim on PATH that logs the GPU-relevant env of every call
 * and lets each test choose the pre-flight's exit code, so the lane's three
 * outcomes (proceed / clean skip / fail loud) are exercised on a host with no
 * GPU at all.
 *
 * @param probeExit - exit code the shim returns for
 *   `deno run … scripts/check_gpu_scorer.ts`
 */
async function runGpuScorerLane(
  probeExit: number,
  extraArgs: string[] = [],
): Promise<{ code: number; stdout: string; stderr: string; calls: string[] }> {
  const home = await Deno.makeTempDir({ prefix: "neat-quality-gpu-lane-" });
  const workDir = await isolatedQualityDir("neat-quality-gpu-lane-work-");
  try {
    const binDir = `${home}/.deno/bin`;
    await Deno.mkdir(binDir, { recursive: true });
    const callLog = `${home}/deno-calls.log`;
    await Deno.writeTextFile(
      `${binDir}/deno`,
      `#!/usr/bin/env bash
printf 'NEAT_SCORER_GPU=%s DENO_JOBS=%s argv:%s\\n' \\
  "\${NEAT_SCORER_GPU-<unset>}" "\${DENO_JOBS-<unset>}" "$*" >> "${callLog}"
case "$*" in
  *check_gpu_scorer.ts*) exit ${probeExit} ;;
esac
exit 0
`,
    );
    await Deno.chmod(`${binDir}/deno`, 0o755);

    const fakeScorer = `${home}/rust_scorer`;
    await Deno.writeTextFile(fakeScorer, "#!/usr/bin/env bash\nexit 0\n");
    await Deno.chmod(fakeScorer, 0o755);

    const command = new Deno.Command("bash", {
      args: [
        "./quality.sh",
        "--gpu-scorer",
        `--rust-scorer-bin=${fakeScorer}`,
        "--skip-discovery",
        "--skip-wasm",
        ...extraArgs,
      ],
      stdout: "piped",
      stderr: "piped",
      cwd: workDir,
      env: {
        PATH: Deno.env.get("PATH") ?? "",
        HOME: home,
        NEAT_AI_BACKPROP_LIB_PATH: await writeFakeBackpropLib(home),
      },
    });
    const output = await command.output();
    let calls: string[] = [];
    try {
      calls = (await Deno.readTextFile(callLog))
        .split("\n")
        .filter((l) => l.trim().length > 0);
    } catch {
      // No shim call at all — the assertions report that.
    }
    return {
      code: output.code,
      stdout: new TextDecoder().decode(output.stdout),
      stderr: new TextDecoder().decode(output.stderr),
      calls,
    };
  } finally {
    await Deno.remove(home, { recursive: true });
    await Deno.remove(workDir, { recursive: true });
  }
}

Deno.test({
  name: "quality.sh --help documents the opt-in GPU scorer lane (Issue #3869)",
  permissions: { run: true, read: true },
  fn: async () => {
    const result = await runQuality(["--help"]);
    assertEquals(result.code, 0);
    assert(
      result.stdout.includes("--gpu-scorer"),
      "Expected help to document the --gpu-scorer flag",
    );
    assert(
      result.stdout.includes("NOT exercised by default"),
      `Expected help to say GPU is not exercised by default; got: ${result.stdout}`,
    );
    assert(
      result.stdout.includes("test/score/"),
      "Expected help to name the subset the GPU lane runs",
    );
    assert(
      result.stdout.includes("DENO_JOBS=1"),
      "Expected help to state the GPU lane's serialisation",
    );
  },
});

Deno.test({
  name: "quality.sh --dry-run without --gpu-scorer plans no GPU lane",
  permissions: { run: true, read: true },
  fn: async () => {
    const result = await runQuality(["--dry-run"]);
    assertEquals(result.code, 0);
    assert(
      !result.stdout.includes("GPU scorer"),
      `Default run must not plan a GPU lane; got: ${result.stdout}`,
    );
  },
});

Deno.test({
  name: "quality.sh --dry-run --gpu-scorer plans the probe and the smoke lane",
  permissions: { run: true, read: true },
  fn: async () => {
    const result = await runQuality(["--dry-run", "--gpu-scorer"]);
    assertEquals(result.code, 0, result.stderr);
    assert(
      result.stdout.includes("Probing rust_scorer GPU backend"),
      `Expected the backend pre-flight step; got: ${result.stdout}`,
    );
    assert(
      result.stdout.includes("GPU scorer smoke lane"),
      `Expected the GPU smoke lane step; got: ${result.stdout}`,
    );
    assert(
      result.stdout.includes("Running tests (Rust scorer mode)"),
      "The GPU lane is added alongside the default lane, not in place of it",
    );
  },
});

Deno.test({
  name:
    "quality.sh --gpu-scorer runs test/score/ serially with NEAT_SCORER_GPU=auto",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    const result = await runGpuScorerLane(0);
    assertEquals(
      result.code,
      0,
      `quality.sh --gpu-scorer must succeed with the shim; stderr=${result.stderr}`,
    );

    const testCalls = result.calls.filter((l) => l.includes("argv:test "));
    assertEquals(
      testCalls.length,
      2,
      `expected the default lane plus the GPU lane; got: ${
        JSON.stringify(result.calls)
      }`,
    );
    const [defaultLane, gpuLane] = testCalls;
    assert(
      defaultLane.startsWith("NEAT_SCORER_GPU=off"),
      `the default lane must stay GPU-off; got: ${defaultLane}`,
    );
    assert(
      gpuLane.startsWith("NEAT_SCORER_GPU=auto"),
      `the GPU lane must hand the scorer its default auto mode; got: ${gpuLane}`,
    );
    assert(
      gpuLane.includes("DENO_JOBS=1"),
      `the GPU lane must serialise workers; got: ${gpuLane}`,
    );
    assert(
      gpuLane.trimEnd().endsWith("test/score/"),
      `the GPU lane must run only the scorer subset; got: ${gpuLane}`,
    );
    assert(
      !defaultLane.includes("test/score/"),
      `the default lane must still run the whole suite; got: ${defaultLane}`,
    );
  },
});

Deno.test({
  name: "quality.sh --gpu-scorer skips cleanly when the host has no usable GPU",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    const result = await runGpuScorerLane(2);
    assertEquals(
      result.code,
      0,
      `a contributor without a GPU must not fail the gate; stderr=${result.stderr}`,
    );
    assert(
      result.stdout.includes("Skipping GPU scorer smoke lane"),
      `Expected a clear skip message; got: ${result.stdout}`,
    );
    const testCalls = result.calls.filter((l) => l.includes("argv:test "));
    assertEquals(
      testCalls.length,
      1,
      `only the default lane may run when the probe skips; got: ${
        JSON.stringify(result.calls)
      }`,
    );
  },
});

Deno.test({
  name:
    "quality.sh --gpu-scorer fails loud when the backend pre-flight rejects the host",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    // Exit 1 from the probe is the silent-CPU regression (`--gpu on` reported
    // cpu-fallback) or an unreadable probe. Neither may be reconciled to green.
    const result = await runGpuScorerLane(1);
    assert(
      result.code !== 0,
      `quality.sh must fail when the GPU pre-flight fails; stdout=${result.stdout}`,
    );
    assert(
      result.stderr.includes("GPU scorer pre-flight failed") &&
        result.stderr.includes("score on the CPU"),
      `Expected a fail-loud pre-flight message; got: ${result.stderr}`,
    );
    const testCalls = result.calls.filter((l) => l.includes("argv:test "));
    assertEquals(
      testCalls.length,
      1,
      `the GPU lane must not run after a failed pre-flight; got: ${
        JSON.stringify(result.calls)
      }`,
    );
  },
});

Deno.test({
  name:
    "quality.sh --dry-run plans the trainDir library and ignores leftover native-core env",
  permissions: { run: true, read: true, env: true },
  fn: async () => {
    const command = new Deno.Command("bash", {
      args: ["./quality.sh", "--dry-run"],
      stdout: "piped",
      stderr: "piped",
      cwd: Deno.cwd(),
      env: {
        ...Deno.env.toObject(),
        NEAT_AI_NATIVE_CORE_BACKPROP: "1",
      },
    });
    const output = await command.output();
    const stdout = new TextDecoder().decode(output.stdout);
    assertEquals(
      output.code,
      0,
      `stderr=${new TextDecoder().decode(output.stderr)}`,
    );
    assert(
      stdout.includes("Rust scorer mode"),
      "Expected the rust_scorer test step",
    );
    assert(
      !stdout.includes("Building native neat-core") &&
        !stdout.includes("Verifying native neat-core"),
      `a plain run must not load leftover native-core backprop; got: ${stdout}`,
    );
    // Issue #4241: trainDir runs only on libneat_ai_backpropagation, so every
    // test run builds or verifies it.
    assert(
      stdout.includes("Building native neat_ai_backpropagation") ||
        stdout.includes("Verifying native libneat_ai_backpropagation"),
      `a test run must plan the trainDir library; got: ${stdout}`,
    );
  },
});

Deno.test({
  name:
    "quality.sh forces native-core backprop off and honours NEAT_AI_TEST_HEAP_MB",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    const home = await Deno.makeTempDir({ prefix: "neat-quality-wasm-heap-" });
    const workDir = await isolatedQualityDir("neat-quality-wasm-heap-work-");
    try {
      const binDir = `${home}/.deno/bin`;
      await Deno.mkdir(binDir, { recursive: true });
      const callLog = `${home}/deno-calls.log`;
      await Deno.writeTextFile(
        `${binDir}/deno`,
        `#!/usr/bin/env bash
printf 'NEAT_AI_NATIVE_CORE_BACKPROP=%s argv:%s\\n' \\
  "\${NEAT_AI_NATIVE_CORE_BACKPROP-<unset>}" \\
  "$*" >> "${callLog}"
exit 0
`,
      );
      await Deno.chmod(`${binDir}/deno`, 0o755);

      const command = new Deno.Command("bash", {
        args: [
          "./quality.sh",
          `--rust-scorer-bin=${await writeFakeRustScorer(home)}`,
          "--skip-discovery",
          "--skip-wasm",
        ],
        stdout: "piped",
        stderr: "piped",
        cwd: workDir,
        env: {
          PATH: Deno.env.get("PATH") ?? "",
          HOME: home,
          DENO_JOBS: "2",
          NEAT_AI_TEST_HEAP_MB: "2048",
          NEAT_AI_NATIVE_CORE_BACKPROP: "1",
          NEAT_AI_BACKPROP_LIB_PATH: await writeFakeBackpropLib(home),
        },
      });
      const output = await command.output();
      assertEquals(
        output.code,
        0,
        `quality.sh must succeed with the shim; stderr=${
          new TextDecoder().decode(output.stderr)
        }`,
      );

      const calls = (await Deno.readTextFile(callLog))
        .split("\n")
        .filter((l) => l.trim().length > 0);
      const testCall = calls.find((l) => l.includes("argv:test "));
      assert(
        testCall !== undefined,
        `expected a 'deno test' invocation; got: ${JSON.stringify(calls)}`,
      );
      assert(
        testCall.includes("NEAT_AI_NATIVE_CORE_BACKPROP=0"),
        `a plain run must force native backprop off; got: ${testCall}`,
      );
      assert(
        testCall.includes("--max-old-space-size=2048"),
        `NEAT_AI_TEST_HEAP_MB must reach deno test; got: ${testCall}`,
      );
    } finally {
      await Deno.remove(home, { recursive: true });
      await Deno.remove(workDir, { recursive: true });
    }
  },
});

Deno.test({
  name: "quality.sh scratch cleanup cannot escape its working directory",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    // PR #3833 — the type-check step runs `rm -rf .trace .test .coverage`.
    // Spawned with the repository as its cwd it deleted the scratch trees
    // that other test files write to in parallel, so those files failed with
    // `NotFound: writefile '.trace/...'`. The deletion must stay inside the
    // directory the script runs from.
    const home = await Deno.makeTempDir({ prefix: "neat-quality-scratch-" });
    const workDir = await isolatedQualityDir("neat-quality-scratch-work-");
    const neighbour = await Deno.makeTempDir({
      prefix: "neat-quality-scratch-neighbour-",
    });
    try {
      const binDir = `${home}/.deno/bin`;
      await Deno.mkdir(binDir, { recursive: true });
      await Deno.writeTextFile(
        `${binDir}/deno`,
        "#!/usr/bin/env bash\nexit 0\n",
      );
      await Deno.chmod(`${binDir}/deno`, 0o755);

      await Deno.mkdir(`${workDir}/.trace`, { recursive: true });
      await Deno.writeTextFile(`${workDir}/.trace/sentinel.json`, "{}");
      await Deno.mkdir(`${neighbour}/.trace`, { recursive: true });
      await Deno.writeTextFile(`${neighbour}/.trace/sentinel.json`, "{}");

      const command = new Deno.Command("bash", {
        args: ["./quality.sh", "--check-only"],
        stdout: "piped",
        stderr: "piped",
        cwd: workDir,
        env: { PATH: Deno.env.get("PATH") ?? "", HOME: home },
      });
      const output = await command.output();
      assertEquals(
        output.code,
        0,
        `quality.sh --check-only must succeed with the shim; stderr=${
          new TextDecoder().decode(output.stderr)
        }`,
      );

      assertEquals(
        await exists(`${workDir}/.trace/sentinel.json`),
        false,
        "the type-check step must clear its own scratch directory",
      );
      assertEquals(
        await exists(`${neighbour}/.trace/sentinel.json`),
        true,
        "scratch cleanup must not reach outside the script's working directory",
      );
    } finally {
      await Deno.remove(home, { recursive: true });
      await Deno.remove(workDir, { recursive: true });
      await Deno.remove(neighbour, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "quality.sh --dry-run --native-core-backprop plans the libneat_core gate",
  permissions: { run: true, read: true },
  fn: async () => {
    const result = await runQuality(["--dry-run", "--native-core-backprop"]);
    assertEquals(result.code, 0, result.stderr);
    assert(
      result.stdout.includes("Building native neat-core") ||
        result.stdout.includes("Verifying native neat-core"),
      `Expected native neat-core step; got: ${result.stdout}`,
    );
  },
});

Deno.test({
  name:
    "quality.sh --native-core-backprop fails loud when libneat_core is missing",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    const tmp = await Deno.makeTempDir({ prefix: "neat-quality-core-ffi-" });
    try {
      await Deno.copyFile("./quality.sh", `${tmp}/quality.sh`);
      await copyRustCleanupHelper(tmp);
      await Deno.chmod(`${tmp}/quality.sh`, 0o755);
      const command = new Deno.Command("bash", {
        args: [
          "./quality.sh",
          "--native-core-backprop",
          `--rust-scorer-bin=${await writeFakeRustScorer(tmp)}`,
        ],
        stdout: "piped",
        stderr: "piped",
        cwd: tmp,
        env: {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          HOME: tmp,
          NEAT_AI_CORE_LIB_PATH: "/nonexistent/libneat_core.dylib",
        },
      });
      const output = await command.output();
      assert(
        output.code !== 0,
        "quality.sh --native-core-backprop must fail when libneat_core cannot be resolved",
      );
      const stderr = new TextDecoder().decode(output.stderr);
      assert(
        stderr.includes("libneat_core backprop was requested") &&
          stderr.includes("--native-core-backprop") &&
          stderr.includes("will not silently fall back"),
        `Expected fail-loud native-core-backprop error; got: ${stderr}`,
      );
    } finally {
      await Deno.remove(tmp, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "quality.sh --native-core-backprop passes NEAT_AI_NATIVE_CORE_BACKPROP=1 to deno test",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    const home = await Deno.makeTempDir({ prefix: "neat-quality-core-env-" });
    try {
      const binDir = `${home}/.deno/bin`;
      await Deno.mkdir(binDir, { recursive: true });
      const callLog = `${home}/deno-calls.log`;
      await Deno.writeTextFile(
        `${binDir}/deno`,
        `#!/usr/bin/env bash
printf 'NEAT_AI_NATIVE_CORE_BACKPROP=%s argv:%s\\n' \\
  "\${NEAT_AI_NATIVE_CORE_BACKPROP-<unset>}" \\
  "$*" >> "${callLog}"
exit 0
`,
      );
      await Deno.chmod(`${binDir}/deno`, 0o755);

      const fakeLib = `${home}/libneat_core.dylib`;
      await Deno.writeTextFile(fakeLib, "");

      await Deno.copyFile("./quality.sh", `${home}/quality.sh`);
      await copyRustCleanupHelper(home);
      await Deno.chmod(`${home}/quality.sh`, 0o755);

      const command = new Deno.Command("bash", {
        args: [
          "./quality.sh",
          "--native-core-backprop",
          `--rust-scorer-bin=${await writeFakeRustScorer(home)}`,
          "--skip-discovery",
          "--skip-wasm",
        ],
        stdout: "piped",
        stderr: "piped",
        cwd: home,
        env: {
          PATH: Deno.env.get("PATH") ?? "",
          HOME: home,
          NEAT_AI_CORE_LIB_PATH: fakeLib,
          NEAT_AI_BACKPROP_LIB_PATH: await writeFakeBackpropLib(home),
        },
      });
      const output = await command.output();
      assertEquals(
        output.code,
        0,
        `quality.sh must succeed with the shim; stderr=${
          new TextDecoder().decode(output.stderr)
        }`,
      );

      const calls = (await Deno.readTextFile(callLog))
        .split("\n")
        .filter((l) => l.trim().length > 0);
      const testCall = calls.find((l) => l.includes("argv:test "));
      assert(
        testCall !== undefined,
        `expected a 'deno test' invocation; got: ${JSON.stringify(calls)}`,
      );
      assert(
        testCall.includes("NEAT_AI_NATIVE_CORE_BACKPROP=1"),
        `--native-core-backprop must enable the FFI loop for tests; got: ${testCall}`,
      );
    } finally {
      await Deno.remove(home, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "quality.sh points deno test at the trainDir library and passes no retired switch (Issue #4241)",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    const home = await Deno.makeTempDir({
      prefix: "neat-quality-backprop-env-",
    });
    try {
      const binDir = `${home}/.deno/bin`;
      await Deno.mkdir(binDir, { recursive: true });
      const callLog = `${home}/deno-calls.log`;
      await Deno.writeTextFile(
        `${binDir}/deno`,
        `#!/usr/bin/env bash
printf 'LIB=%s ENABLED=%s REQUIRE_FFI=%s argv:%s\\n' \\
  "\${NEAT_AI_BACKPROP_LIB_PATH-<unset>}" \\
  "\${NEAT_AI_BACKPROP_ENABLED-<unset>}" \\
  "\${NEAT_AI_BACKPROP_REQUIRE_FFI-<unset>}" \\
  "$*" >> "${callLog}"
exit 0
`,
      );
      await Deno.chmod(`${binDir}/deno`, 0o755);

      await Deno.copyFile("./quality.sh", `${home}/quality.sh`);
      await copyRustCleanupHelper(home);
      await Deno.chmod(`${home}/quality.sh`, 0o755);
      const fakeLib = await writeFakeBackpropLib(home);

      const env = Deno.env.toObject();
      delete env.NEAT_AI_BACKPROP_ENABLED;
      delete env.NEAT_AI_BACKPROP_REQUIRE_FFI;
      const command = new Deno.Command("bash", {
        args: [
          "./quality.sh",
          `--rust-scorer-bin=${await writeFakeRustScorer(home)}`,
          "--skip-discovery",
          "--skip-wasm",
        ],
        stdout: "piped",
        stderr: "piped",
        cwd: home,
        clearEnv: true,
        env: {
          ...env,
          PATH: Deno.env.get("PATH") ?? "",
          HOME: home,
          NEAT_AI_BACKPROP_LIB_PATH: fakeLib,
        },
      });
      const output = await command.output();
      assertEquals(
        output.code,
        0,
        `quality.sh must succeed with the shim; stderr=${
          new TextDecoder().decode(output.stderr)
        }`,
      );

      const calls = (await Deno.readTextFile(callLog))
        .split("\n")
        .filter((l) => l.trim().length > 0);
      const check = calls.find((l) =>
        l.includes("check_native_backprop_train.ts")
      );
      assert(
        check !== undefined,
        `the library must be load-checked before the tests; got: ${
          JSON.stringify(calls)
        }`,
      );
      const testCall = calls.find((l) => l.includes("argv:test "));
      assert(
        testCall !== undefined,
        `expected a 'deno test' invocation; got: ${JSON.stringify(calls)}`,
      );
      assert(
        testCall.startsWith(
          `LIB=${fakeLib} ENABLED=<unset> REQUIRE_FFI=<unset>`,
        ),
        `deno test must see the library and no retired switch; got: ${testCall}`,
      );
    } finally {
      await Deno.remove(home, { recursive: true });
    }
  },
});

/**
 * Issue #2742 — quality.sh must enforce the same supply-chain quarantine
 * window as bump-deps.sh / docs/CORE_DEPENDENCY_POLICY.md. Without
 * `--minimum-dependency-age`, any developer running `./quality.sh` with the
 * deps step enabled silently bypasses the VIBE_BUMP_QUARANTINE_HOURS gate
 * and may pull in a too-recent (potentially malicious) registry version.
 *
 * Issue #2997 — this was previously a source-text grep over quality.sh (a
 * HOW-test that passed if the string appeared anywhere, even in a comment).
 * It is now a WHAT-test: a fake `deno` is placed on PATH that records its
 * argv, quality.sh runs its deps step (via --lint-only, which keeps RUN_DEPS
 * on), and we assert on the command line actually emitted to `deno outdated`,
 * including the hours → minutes conversion.
 */
Deno.test({
  name:
    "quality.sh dep update invokes `deno outdated` with --minimum-dependency-age (Issue #2742 quarantine)",
  permissions: { run: true, read: true, write: true, env: true },
  fn: async () => {
    // quality.sh prepends "$HOME/.deno/bin" to PATH, so the shim must live
    // there. Point HOME at a temp dir whose .deno/bin holds the fake `deno`.
    const home = await Deno.makeTempDir({ prefix: "neat-quality-home-" });
    try {
      const binDir = `${home}/.deno/bin`;
      await Deno.mkdir(binDir, { recursive: true });
      const callLog = `${home}/deno-calls.log`;
      const shim = `${binDir}/deno`;
      // Records each invocation's argv (one line) and always succeeds, so
      // fmt/lint/the deps update all "pass" without touching the real toolchain.
      await Deno.writeTextFile(
        shim,
        `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${callLog}"\nexit 0\n`,
      );
      await Deno.chmod(shim, 0o755);

      const command = new Deno.Command("bash", {
        args: ["./quality.sh", "--lint-only"],
        stdout: "piped",
        stderr: "piped",
        cwd: Deno.cwd(),
        env: {
          PATH: Deno.env.get("PATH") ?? "",
          HOME: home,
          VIBE_BUMP_QUARANTINE_HOURS: "3",
        },
      });
      const output = await command.output();
      assertEquals(
        output.code,
        0,
        `quality.sh --lint-only must succeed with the shim; stderr=${
          new TextDecoder().decode(output.stderr)
        }`,
      );

      const calls = (await Deno.readTextFile(callLog))
        .split("\n")
        .filter((l) => l.trim().length > 0);
      const outdated = calls.find((l) => l.startsWith("outdated"));
      assert(
        outdated !== undefined,
        `expected a 'deno outdated' invocation; got calls: ${
          JSON.stringify(calls)
        }`,
      );
      assert(
        outdated.includes("--update") && outdated.includes("--latest"),
        `deno outdated must update to latest; got: ${outdated}`,
      );
      // 3 hours → 180 minutes proves the conversion, not just the literal flag.
      assert(
        outdated.includes("--minimum-dependency-age=180"),
        `deno outdated must carry the quarantine window in minutes; got: ${outdated}`,
      );
    } finally {
      await Deno.remove(home, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "quality.sh rejects non-integer VIBE_BUMP_QUARANTINE_HOURS (Issue #2742)",
  permissions: { run: true, read: true, env: true },
  fn: async () => {
    const command = new Deno.Command("bash", {
      args: ["./quality.sh", "--lint-only"],
      stdout: "piped",
      stderr: "piped",
      cwd: Deno.cwd(),
      env: {
        PATH: Deno.env.get("PATH") ?? "",
        VIBE_BUMP_QUARANTINE_HOURS: "not-a-number",
      },
    });
    const output = await command.output();
    // --lint-only sets RUN_DEPS=true (only RUN_TYPE_CHECK/RUN_DISCOVERY/
    // RUN_WASM/RUN_TESTS are cleared), so the validation guard must fire.
    assert(
      output.code !== 0,
      "quality.sh must reject non-integer VIBE_BUMP_QUARANTINE_HOURS",
    );
    const stderr = new TextDecoder().decode(output.stderr);
    assert(
      stderr.includes("VIBE_BUMP_QUARANTINE_HOURS") &&
        stderr.includes("non-negative integer"),
      `Expected validation error in stderr; got: ${stderr}`,
    );
  },
});
