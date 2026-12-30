/** Issue #4502: what a run does when the system refuses it threads (GRQ #5815). */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path";

Deno.test("evolveDir fails when none of its threads start", async () => {
  const dir = await Deno.makeTempDir({ prefix: "thread-start-" });
  try {
    const output = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--no-lock",
        "--config",
        fromFileUrl(new URL("../../deno.json", import.meta.url)),
        fromFileUrl(
          new URL("fixtures/EvolveDirThreadStart.ts", import.meta.url),
        ),
      ],
      env: { TMPDIR: dir },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(60_000),
    }).output();
    const text = new TextDecoder().decode(output.stdout) +
      new TextDecoder().decode(output.stderr);
    assertEquals(output.code, 0, text);
    assertStringIncludes(text, "NONE_STARTED");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
