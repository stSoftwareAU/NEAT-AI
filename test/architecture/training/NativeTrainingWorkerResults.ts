import { assertEquals, assertExists, assertStringIncludes } from "@std/assert";
import { dirname, fromFileUrl } from "@std/path";
import { findNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import { nativeProcessFixture, REPO_ROOT } from "./_nativeProcessFixture.ts";

for (const failure of [false, true]) {
  Deno.test({
    name: `native worker FFI reports ${
      failure ? "failure with its cause" : "the trained creature and metrics"
    }`,
    ignore: Deno.build.os === "windows", // POSIX C ABI fixture; fleet uses macOS/Linux.
    fn: async () => {
      const dir = await Deno.makeTempDir({ prefix: "native-worker-result-" });
      try {
        const fixture = await nativeProcessFixture(dir);
        const output = await new Deno.Command(Deno.execPath(), {
          args: [
            "run",
            "-A",
            "--no-lock",
            "--config",
            fromFileUrl(new URL("deno.json", REPO_ROOT)),
            fromFileUrl(
              new URL("fixtures/WorkerNativeTrain.ts", import.meta.url),
            ),
            ...(failure ? ["--error"] : []),
          ],
          env: {
            ...fixture.env,
            TMPDIR: dir,
            NEAT_TEST_NO_WAIT: "1",
            ...(failure ? { NEAT_TEST_ERROR: "1" } : {}),
          },
          stdin: "null",
          stdout: "piped",
          stderr: "piped",
          signal: AbortSignal.timeout(30_000),
        }).output();
        const text = new TextDecoder().decode(output.stdout) +
          new TextDecoder().decode(output.stderr);
        assertEquals(output.code, 0, text);
        assertStringIncludes(text, "WORKER_RESULT_VERIFIED");
        assertStringIncludes(
          text,
          "backend=ffi deadlineSent=yes capability=1",
        );
      } finally {
        await Deno.remove(dir, { recursive: true });
      }
    },
  });
}

Deno.test({
  name:
    "native worker omits unsupported deadlines and reports the legacy contract",
  ignore: Deno.build.os === "windows", // POSIX C ABI fixture.
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "native-worker-legacy-" });
    try {
      const fixture = await nativeProcessFixture(dir, true);
      const output = await new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "-A",
          "--no-lock",
          "--config",
          fromFileUrl(new URL("deno.json", REPO_ROOT)),
          fromFileUrl(
            new URL("fixtures/WorkerNativeTrain.ts", import.meta.url),
          ),
          "--legacy",
        ],
        env: {
          ...fixture.env,
          TMPDIR: dir,
          NEAT_TEST_NO_WAIT: "1",
          NEAT_TEST_RESPONSE: fromFileUrl(
            new URL(
              "test/fixtures/native-backprop/ffi-response-legacy.json",
              REPO_ROOT,
            ),
          ),
        },
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(30_000),
      }).output();
      const text = new TextDecoder().decode(output.stdout) +
        new TextDecoder().decode(output.stderr);
      assertEquals(output.code, 0, text);
      assertStringIncludes(text, "WORKER_RESULT_VERIFIED");
      assertStringIncludes(text, "backend=ffi deadlineSent=no capability=none");
      assertStringIncludes(
        text,
        "the per-task deadline is NOT enforced natively",
      );
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "native worker runs two training tasks sent to it one after the other (Issue #4126)",
  ignore: Deno.build.os === "windows", // POSIX C ABI fixture.
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "native-worker-serial-" });
    try {
      const fixture = await nativeProcessFixture(dir);
      const output = await new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "-A",
          "--no-lock",
          "--config",
          fromFileUrl(new URL("deno.json", REPO_ROOT)),
          fromFileUrl(
            new URL("fixtures/WorkerNativeTrainSerial.ts", import.meta.url),
          ),
        ],
        env: { ...fixture.env, TMPDIR: dir },
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(30_000),
      }).output();
      const stdout = new TextDecoder().decode(output.stdout);
      const text = stdout + new TextDecoder().decode(output.stderr);
      assertEquals(output.code, 0, text);
      assertStringIncludes(text, "SERIAL_TRAINING_DONE");
      const events = stdout.split("\n").flatMap((line) =>
        line.startsWith("NATIVE_TRAIN_ENTERED")
          ? ["entered"]
          : line.startsWith("NATIVE_TRAIN_FINISHED")
          ? ["finished"]
          : []
      );
      assertEquals(
        events,
        ["entered", "finished", "entered", "finished"],
        `the second task entered the native trainer before the first returned:\n${text}`,
      );
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

for (
  const symbol of [
    "check_gpu_available_in_lifecycle",
    "rank_focus_neurons",
    "read_discovery_records_ffi",
    "merge_discovery_parquet",
    "record_discovery",
  ]
) {
  Deno.test({
    name:
      `shared worker delivers in-window finalised training while native discovery ${symbol} is parked`,
    ignore: Deno.build.os === "windows", // POSIX threads ABI fixture.
    fn: async () => {
      const dir = await Deno.makeTempDir({
        prefix: "shared-discovery-training-",
      });
      try {
        const fixture = await nativeProcessFixture(dir);
        const realLibrary = findNeatAiLibrary();
        assertExists(realLibrary);
        const library = `${dir}/discovery.${
          Deno.build.os === "darwin" ? "dylib" : "so"
        }`;
        const compiled = await new Deno.Command("cc", {
          args: [
            Deno.build.os === "darwin" ? "-dynamiclib" : "-shared",
            "-fPIC",
            "-pthread", // cspell:ignore pthread
            "-o",
            library,
            fromFileUrl(
              new URL("fixtures/DiscoveryProbeBlocker.c", import.meta.url),
            ),
            // The calls that the fixture does not stand in for, such as those
            // that read the options, go on to the real library.
            Deno.build.os === "darwin"
              ? `-Wl,-rpath,${dirname(realLibrary)}`
              : "-Wl,--no-as-needed",
            realLibrary,
          ],
          stdin: "null",
          stderr: "piped",
          signal: AbortSignal.timeout(30_000),
        }).output();
        assertEquals(
          compiled.code,
          0,
          new TextDecoder().decode(compiled.stderr),
        );
        const child = new Deno.Command(Deno.execPath(), {
          args: [
            "run",
            "-A",
            "--no-lock",
            "--config",
            fromFileUrl(new URL("deno.json", REPO_ROOT)),
            fromFileUrl(
              new URL("fixtures/SharedDiscoveryTraining.ts", import.meta.url),
            ),
          ],
          env: {
            ...fixture.env,
            NEAT_TEST_NO_WAIT: "1",
            NEAT_AI_LIB_PATH: library,
            NEAT_TEST_DISCOVERY_SYMBOL: symbol,
          },
          stdin: "null",
          stdout: "piped",
          stderr: "piped",
        }).spawn();
        // SIGKILL also bounds an isolate stuck inside synchronous native code.
        const watchdog = setTimeout(() => child.kill("SIGKILL"), 30_000);
        try {
          const output = await child.output();
          const text = new TextDecoder().decode(output.stdout) +
            new TextDecoder().decode(output.stderr);
          assertEquals(output.code, 0, text);
          assertStringIncludes(
            text,
            "SHARED_TRAINING_DELIVERED",
          );
        } finally {
          clearTimeout(watchdog);
        }
      } finally {
        await Deno.remove(dir, { recursive: true });
      }
    },
  });
}

Deno.test({
  name: "direct worker watchdog receives the real training execution state",
  ignore: Deno.build.os === "windows", // POSIX native trainer fixture.
  fn: async () => {
    const dir = await Deno.makeTempDir({
      prefix: "direct-training-attribution-",
    });
    try {
      const fixture = await nativeProcessFixture(dir);
      const output = await new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "-A",
          "--no-lock",
          "--config",
          fromFileUrl(new URL("deno.json", REPO_ROOT)),
          fromFileUrl(
            new URL("fixtures/DirectTrainingAttribution.ts", import.meta.url),
          ),
        ],
        env: fixture.env,
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(30_000),
      }).output();
      const text = new TextDecoder().decode(output.stdout) +
        new TextDecoder().decode(output.stderr);
      assertEquals(output.code, 0, text);
      assertStringIncludes(text, "DIRECT_EXECUTION_ATTRIBUTED");
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});
