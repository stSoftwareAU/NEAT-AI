import { assertEquals, assertExists, assertStringIncludes } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import { findNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

const fixture = (name: string): string =>
  fromFileUrl(new URL(`fixtures/${name}`, import.meta.url));

/**
 * Builds a library that holds the discovery calls until it is told to go on,
 * and passes every other call to the real one.
 */
async function discoveryBlocker(dir: string): Promise<string> {
  const realLibrary = findNeatAiLibrary();
  assertExists(realLibrary);
  const darwin = Deno.build.os === "darwin";
  const library = join(dir, `discovery.${darwin ? "dylib" : "so"}`);
  const compiled = await new Deno.Command("cc", {
    args: [
      darwin ? "-dynamiclib" : "-shared",
      "-fPIC",
      "-pthread", // cspell:ignore pthread
      "-o",
      library,
      fixture("DiscoveryProbeBlocker.c"),
      darwin ? `-Wl,-rpath,${dirname(realLibrary)}` : "-Wl,--no-as-needed",
      realLibrary,
    ],
    stdin: "null",
    stderr: "piped",
    signal: AbortSignal.timeout(30_000),
  }).output();
  assertEquals(compiled.code, 0, new TextDecoder().decode(compiled.stderr));
  return library;
}

for (
  const symbol of [
    "check_gpu_available_in_lifecycle",
    "read_discovery_records_ffi",
  ]
) {
  Deno.test({
    name:
      `a shared worker delivers its training while native discovery ${symbol} is parked`,
    ignore: Deno.build.os === "windows", // POSIX threads ABI fixture.
    fn: async () => {
      const dir = await Deno.makeTempDir({
        prefix: "shared-discovery-training-",
      });
      try {
        const child = new Deno.Command(Deno.execPath(), {
          args: [
            "run",
            "-A",
            "--no-lock",
            "--config",
            fromFileUrl(new URL("../../../deno.json", import.meta.url)),
            fixture("SharedDiscoveryTraining.ts"),
          ],
          env: {
            TMPDIR: dir,
            NEAT_AI_LIB_PATH: await discoveryBlocker(dir),
            NEAT_TEST_DISCOVERY_SYMBOL: symbol,
          },
          stdin: "null",
          stdout: "piped",
          stderr: "piped",
        }).spawn();
        // SIGKILL also bounds an isolate stuck inside synchronous native code.
        const watchdog = setTimeout(() => child.kill("SIGKILL"), 30_000);
        const output = await child.output().finally(() =>
          clearTimeout(watchdog)
        );
        const text = new TextDecoder().decode(output.stdout) +
          new TextDecoder().decode(output.stderr);
        assertEquals(output.code, 0, text);
        assertStringIncludes(text, "SHARED_TRAINING_DELIVERED");
      } finally {
        await Deno.remove(dir, { recursive: true });
      }
    },
  });
}
