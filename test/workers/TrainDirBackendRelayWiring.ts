/**
 * Issue #4146 — the production worker entry (`deno/worker.ts`) must install
 * the `trainDir` relay, so the `[training-backend]` line a pooled worker
 * writes before its native call reaches the PARENT's logger.
 *
 * `TrainDirBackendRelay.ts` proves the relay pieces work; this test proves the
 * real worker entry uses them. A child process spawns the real worker through
 * a real `WorkerHandler`, runs a real training task, and reports what its
 * parent-side logger received. Dropping the install from `worker.ts` turns
 * this red: the line would go to the worker isolate's own console instead.
 *
 * Issue #4241: `trainDir` runs only on the native trainer, so the child trains
 * against the C stand-in library from `_nativeProcessFixture.ts` (set on the
 * child, never on this process), which answers at once with a captured
 * response.
 */

import { assert, assertEquals, assertMatch } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { nativeProcessFixture } from "../architecture/training/_nativeProcessFixture.ts";

const ROOT = fromFileUrl(new URL("../../", import.meta.url));

Deno.test({
  name:
    "Issue #4146: the real pooled worker relays its training backend line to the parent logger",
  ignore: Deno.build.os === "windows", // POSIX C ABI fixture.
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "relay-wiring-" });
    try {
      const fixture = await nativeProcessFixture(dir);
      const child = await new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "-A",
          "--config",
          `${ROOT}deno.json`,
          "--preload",
          `${ROOT}test/_preload.ts`,
          `${ROOT}test/workers/fixtures/RelayWiringDriver.ts`,
        ],
        env: { ...fixture.env, NEAT_TEST_NO_WAIT: "1" },
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
      }).output();
      assertRelayed(child);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

function assertRelayed(child: Deno.CommandOutput): void {
  const stdout = new TextDecoder().decode(child.stdout);
  const stderr = new TextDecoder().decode(child.stderr);
  assert(child.success, `driver failed: ${stderr}`);

  const marker = stdout.split("\n").find((line) =>
    line.startsWith("PARENT_LOG_LINES=")
  );
  assert(marker !== undefined, `driver printed no log lines: ${stdout}`);
  const lines = JSON.parse(
    marker.slice("PARENT_LOG_LINES=".length),
  ) as string[];
  const backendLines = lines.filter((line) =>
    line.includes("[training-backend]")
  );

  assertEquals(
    backendLines.length,
    1,
    `the parent logger must receive exactly one worker [training-backend] line; got: ${
      JSON.stringify(lines)
    }`,
  );
  assertMatch(
    backendLines[0],
    /^\[training-backend\] task=\S+ backend=ffi deadlineSent=no capability=1$/,
  );
}
