import { assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path";

const ROOT = new URL("../../", import.meta.url);

/** Expected stdout marker per mode, printed by the fixture on success. */
const MARKERS: Record<string, string> = {
  "native": "NATIVE_INIT_REFUSED",
  "wasm-direct": "WASM_RUN_COMPLETE",
  "wasm-fallback": "WASM_RUN_COMPLETE",
  // GRQ #5815: one of two native slots heartbeats and never answers init; the
  // run must complete on the other slot instead of rejecting.
  "native-silent-slot": "SILENT_SLOT_RUN_COMPLETE",
};

for (const mode of Object.keys(MARKERS)) {
  Deno.test(`evolveDir worker init: ${mode}`, async () => {
    const dir = await Deno.makeTempDir({ prefix: "native-init-" });
    try {
      const output = await new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "-A",
          "--no-lock",
          "--config",
          fromFileUrl(new URL("deno.json", ROOT)),
          fromFileUrl(
            new URL("fixtures/EvolveDirWorkerInitFailure.ts", import.meta.url),
          ),
          ...(mode === "native" ? ["--native"] : []),
          ...(mode === "wasm-fallback" ? ["--parallel"] : []),
          ...(mode === "native-silent-slot"
            ? ["--native", "--parallel", "--silent-slot"]
            : []),
        ],
        env: {
          TMPDIR: dir,
          NEAT_AI_BACKPROP_ENABLED: mode.startsWith("native") ? "1" : "0",
          // The silent slot is retired after the init timeout, but the healthy
          // slot shares that timeout and must finish its real init inside it,
          // which takes over 1 s on a loaded CI runner. Keep it well clear of
          // that while still avoiding the 60 s default.
          ...(mode === "native-silent-slot"
            ? { NEAT_AI_WORKER_INIT_TIMEOUT_MS: "10000" }
            : {}),
        },
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(60_000),
      }).output();
      const text = new TextDecoder().decode(output.stdout) +
        new TextDecoder().decode(output.stderr);
      assertEquals(output.code, 0, text);
      assertStringIncludes(text, MARKERS[mode]);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  });
}
