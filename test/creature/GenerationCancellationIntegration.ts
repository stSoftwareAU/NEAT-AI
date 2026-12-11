import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";

for (
  const mode of [
    "breeding-yield",
    "breeding",
    "mutation",
    "deduplication",
    "normal",
  ]
) {
  Deno.test(`generation cancellation: ${mode} completes teardown and exits`, async () => {
    const child = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--config",
        fromFileUrl(new URL("../../deno.json", import.meta.url)),
        fromFileUrl(
          new URL(
            "./fixtures/GenerationCancellationFixture.ts",
            import.meta.url,
          ),
        ),
        mode,
      ],
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    let guardFired = false;
    const guard = setTimeout(() => {
      guardFired = true;
      child.kill("SIGKILL");
    }, 60_000);
    try {
      const output = await child.output();
      const stdout = new TextDecoder().decode(output.stdout);
      const stderr = new TextDecoder().decode(output.stderr);
      assertEquals(guardFired, false, `child did not exit: ${stderr}`);
      assertEquals(output.code, 0, `${stdout}\n${stderr}`);
      assertEquals(output.signal, null);
      if (mode === "breeding-yield") {
        assert(
          stdout.includes("breeding-yield-result timers-serviced"),
          stdout,
        );
        return;
      }
      const line = stdout.split("\n").find((line) =>
        line.startsWith("generation-cancellation-result ")
      );
      assert(line, stdout);
      assertEquals(
        JSON.parse(line.slice("generation-cancellation-result ".length)),
        {
          mode,
          generation: mode === "normal" ? 1 : 0,
          cancelled: mode !== "normal",
          lateOperations: 0,
        },
      );
    } finally {
      clearTimeout(guard);
    }
  });
}
