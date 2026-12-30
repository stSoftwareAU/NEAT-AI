import { assert, assertEquals } from "@std/assert";
import { existsSync } from "@std/fs";

/**
 * Tests bump-deps.sh flag parsing and behaviour.
 *
 * Issue #2435 — add bump-deps.sh: refresh deno deps + neatCore.rev with
 * audit gate. The Vibe Coder worker invokes this script before
 * quality.sh on every PR.
 *
 * These tests deliberately avoid the network paths (Develop HEAD
 * resolution, artifact download, registry lookups). They verify:
 *   - flag parsing / help / unknown-option handling
 *   - quarantine value validation
 *   - --dry-run is a true no-op (does not touch deno.json or call out)
 *   - the executable bit is set so the worker can run it directly
 */

async function runBump(
  args: string[],
  env: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
  const command = new Deno.Command("bash", {
    args: ["./bump-deps.sh", ...args],
    stdout: "piped",
    stderr: "piped",
    cwd: Deno.cwd(),
    env: { PATH: Deno.env.get("PATH") ?? "", ...env },
  });
  const output = await command.output();
  return {
    stdout: new TextDecoder().decode(output.stdout),
    stderr: new TextDecoder().decode(output.stderr),
    code: output.code,
  };
}

Deno.test({
  name:
    "bump-deps.sh --help prints usage with internal/external/quarantine sections",
  fn: async () => {
    const result = await runBump(["--help"]);
    assertEquals(result.code, 0, `Expected exit 0; stderr=${result.stderr}`);
    assert(result.stdout.includes("Usage:"), "expected 'Usage:' in help");
    assert(
      result.stdout.includes("--no-internal"),
      "expected --no-internal in help",
    );
    assert(
      result.stdout.includes("--no-external"),
      "expected --no-external in help",
    );
    assert(
      result.stdout.includes("--quarantine-hours") ||
        result.stdout.includes("VIBE_BUMP_QUARANTINE_HOURS"),
      "expected quarantine docs in help",
    );
  },
});

Deno.test({
  name: "bump-deps.sh -h prints usage and exits 0",
  fn: async () => {
    const result = await runBump(["-h"]);
    assertEquals(result.code, 0);
    assert(result.stdout.includes("Usage:"));
  },
});

Deno.test({
  name: "bump-deps.sh rejects unknown flags",
  fn: async () => {
    const result = await runBump(["--no-such-flag"]);
    assert(result.code !== 0, "expected non-zero exit for unknown flag");
    assert(
      result.stderr.includes("Unknown option") ||
        result.stderr.includes("--no-such-flag"),
      `expected Unknown option message; got: ${result.stderr}`,
    );
  },
});

Deno.test({
  name: "bump-deps.sh rejects non-numeric --quarantine-hours",
  fn: async () => {
    const result = await runBump(["--quarantine-hours", "abc"]);
    assert(result.code !== 0, "expected non-zero exit for non-numeric value");
    assert(
      result.stderr.toLowerCase().includes("quarantine"),
      `expected message to mention quarantine; got: ${result.stderr}`,
    );
  },
});

Deno.test({
  name: "bump-deps.sh requires a value for --quarantine-hours",
  fn: async () => {
    const result = await runBump(["--quarantine-hours"]);
    assert(result.code !== 0, "expected non-zero exit when value missing");
  },
});

Deno.test({
  name:
    "bump-deps.sh --dry-run --no-internal --no-external is a true no-op (no deno.json mutation)",
  fn: async () => {
    const before = await Deno.readTextFile("deno.json");
    const result = await runBump([
      "--dry-run",
      "--no-internal",
      "--no-external",
    ]);
    assertEquals(
      result.code,
      0,
      `expected exit 0 for full no-op; stderr=${result.stderr}`,
    );
    assert(
      result.stdout.includes("no bumps") ||
        result.stdout.includes("dry-run") ||
        result.stdout.includes("dry run"),
      `expected dry-run / no-bumps summary; stdout=${result.stdout}`,
    );
    const after = await Deno.readTextFile("deno.json");
    assertEquals(before, after, "dry-run must not mutate deno.json");
  },
});

Deno.test({
  name: "bump-deps.sh accepts VIBE_BUMP_QUARANTINE_HOURS env override",
  fn: async () => {
    const before = await Deno.readTextFile("deno.json");
    // Pass an absurdly large quarantine via env to prove the script reads
    // the env var without erroring; combine with --no-internal/--no-external
    // to keep the run hermetic.
    const result = await runBump([
      "--dry-run",
      "--no-internal",
      "--no-external",
    ], {
      VIBE_BUMP_QUARANTINE_HOURS: "168",
    });
    assertEquals(result.code, 0, `stderr=${result.stderr}`);
    const after = await Deno.readTextFile("deno.json");
    assertEquals(before, after, "must not mutate deno.json under --dry-run");
  },
});

for (
  const { hours, expected } of [
    // deno.json holds the 24h window and exempts @stsoftware/*; the flag would
    // drop that exemption, so only another window is passed on the command line.
    { hours: "24", expected: "deno outdated --update --latest" },
    {
      hours: "168",
      expected:
        "deno outdated --update --latest --minimum-dependency-age=10080",
    },
  ]
) {
  Deno.test({
    name:
      `bump-deps.sh external command with a ${hours}h quarantine (NEAT-AI-Backpropagation#261)`,
    fn: async () => {
      const result = await runBump(["--dry-run", "--no-internal"], {
        VIBE_BUMP_QUARANTINE_HOURS: hours,
      });
      assertEquals(result.code, 0, `stderr=${result.stderr}`);
      const line = result.stdout.split("\n").find((l) =>
        l.includes("deno outdated")
      );
      assertEquals(line, `[dry-run] would run: ${expected}`);
    },
  });
}

Deno.test({
  name: "bump-deps.sh --help documents the WASM smoke audit gate (Issue #2465)",
  fn: async () => {
    const result = await runBump(["--help"]);
    assertEquals(result.code, 0, `stderr=${result.stderr}`);
    assert(
      /smoke/i.test(result.stdout),
      `expected --help to mention the smoke gate; got: ${result.stdout}`,
    );
    assert(
      /wasm/i.test(result.stdout),
      `expected --help to mention WASM in the smoke gate; got: ${result.stdout}`,
    );
    assert(
      result.stdout.includes("--skip-smoke"),
      `expected --help to document --skip-smoke; got: ${result.stdout}`,
    );
  },
});

Deno.test({
  name: "bump-deps.sh accepts --skip-smoke under --dry-run (Issue #2465)",
  fn: async () => {
    const before = await Deno.readTextFile("deno.json");
    const result = await runBump([
      "--dry-run",
      "--no-internal",
      "--no-external",
      "--skip-smoke",
    ]);
    assertEquals(result.code, 0, `stderr=${result.stderr}`);
    const after = await Deno.readTextFile("deno.json");
    assertEquals(before, after, "dry-run must not mutate deno.json");
  },
});

Deno.test({
  name: "bump-deps.sh --dry-run announces the smoke audit gate (Issue #2465)",
  fn: async () => {
    const result = await runBump([
      "--dry-run",
      "--no-internal",
      "--no-external",
    ]);
    assertEquals(result.code, 0, `stderr=${result.stderr}`);
    assert(
      /smoke/i.test(result.stdout),
      `expected --dry-run output to mention smoke gate; got: ${result.stdout}`,
    );
    const specs = result.stdout.match(/test\/\S+\.ts/g) ?? [];
    assert(specs.length > 0, "expected the smoke specs by name");
    const missing = specs.filter((spec) => !existsSync(spec));
    assertEquals(missing, [], "every smoke spec is a file");
  },
});

Deno.test({
  name:
    "bump-deps.sh resolves deno from ~/.deno/bin fallback when PATH lacks it (Issue #3417)",
  fn: async () => {
    // Simulate the unattended launchd/cron PATH: deno installed at
    // ~/.deno/bin but that directory absent from PATH. The script must probe
    // the fallback location and proceed, not fail loud.
    const home = await Deno.makeTempDir();
    try {
      const binDir = `${home}/.deno/bin`;
      await Deno.mkdir(binDir, { recursive: true });
      const stub = `${binDir}/deno`;
      // Stub deno tolerates any invocation (read_neat_core_rev calls
      // `deno eval` even under --dry-run) and exits 0.
      await Deno.writeTextFile(stub, "#!/bin/sh\nexit 0\n");
      await Deno.chmod(stub, 0o755);

      const result = await runBump(
        ["--dry-run", "--no-internal", "--no-external"],
        { PATH: "/usr/bin:/bin", HOME: home },
      );
      assertEquals(
        result.code,
        0,
        `expected exit 0 via fallback deno; stderr=${result.stderr}`,
      );
      assert(
        !result.stderr.includes("deno is required"),
        `must not fail loud when a fallback deno exists; stderr=${result.stderr}`,
      );
    } finally {
      await Deno.remove(home, { recursive: true });
    }
  },
});

Deno.test({
  name:
    "bump-deps.sh fails loud when deno is absent and no fallback exists (Issue #3417)",
  fn: async () => {
    // PATH without deno and a fallback list pointing only at non-existent
    // binaries must reproduce the original fail-loud behaviour.
    const home = await Deno.makeTempDir();
    try {
      const result = await runBump(
        ["--dry-run", "--no-internal", "--no-external"],
        {
          PATH: "/usr/bin:/bin",
          HOME: home,
          BUMP_DEPS_DENO_FALLBACKS: `${home}/none-a/deno:${home}/none-b/deno`,
        },
      );
      assert(
        result.code !== 0,
        `expected non-zero exit when no deno is resolvable; stderr=${result.stderr}`,
      );
      assert(
        result.stderr.includes("deno is required"),
        `expected fail-loud 'deno is required'; stderr=${result.stderr}`,
      );
    } finally {
      await Deno.remove(home, { recursive: true });
    }
  },
});

/**
 * Create a temp HOME with a stub `deno` (every invocation succeeds, silently)
 * plus a stub build script that exits with `buildExit`.
 *
 * Issue #3990 — the internal bump shells out to the build script. Driving it
 * through the BUMP_DEPS_BUILD_CMD seam exercises the real bump-deps.sh
 * branching without a network round-trip.
 */
async function runWithStubBuild(
  buildExit: number,
  { marker = false }: { marker?: boolean } = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
  const home = await Deno.makeTempDir();
  try {
    const binDir = `${home}/bin`;
    await Deno.mkdir(binDir, { recursive: true });
    await Deno.writeTextFile(`${binDir}/deno`, "#!/bin/sh\nexit 0\n");
    await Deno.chmod(`${binDir}/deno`, 0o755);
    const buildStub = `${home}/build-stub.sh`;
    const markerLine = marker
      ? 'echo "BUILD_STATUS=upstream-unresolved" >&2\n'
      : "";
    await Deno.writeTextFile(
      buildStub,
      `#!/bin/sh\necho "stub build script" >&2\n${markerLine}exit ${buildExit}\n`,
    );
    await Deno.chmod(buildStub, 0o755);
    return await runBump(["--no-external", "--skip-smoke"], {
      PATH: `${binDir}:/usr/bin:/bin`,
      HOME: home,
      BUMP_DEPS_BUILD_CMD: buildStub,
    });
  } finally {
    await Deno.remove(home, { recursive: true });
  }
}

Deno.test({
  name:
    "bump-deps.sh treats an unresolvable upstream revision as a skipped internal bump (Issue #3990)",
  fn: async () => {
    // Exit 3 from the build script means "upstream could not be looked up":
    // nothing was written, so there is nothing for the worker to revert and
    // the external bumps must still be allowed to land.
    const before = await Deno.readTextFile("deno.json");
    const result = await runWithStubBuild(3, { marker: true });
    assertEquals(
      result.code,
      0,
      `an unreachable upstream must not fail the run; stderr=${result.stderr}`,
    );
    assert(
      /internal bump skipped/i.test(result.stdout),
      `expected the summary to name the skip; stdout=${result.stdout}`,
    );
    assert(
      /WARNING/.test(result.stderr),
      `the skip must be loud on stderr; stderr=${result.stderr}`,
    );
    assertEquals(
      await Deno.readTextFile("deno.json"),
      before,
      "a skipped internal bump must leave deno.json untouched",
    );
  },
});

Deno.test({
  name:
    "bump-deps.sh does not degrade a bare exit 3 without the upstream marker (Issue #3990)",
  fn: async () => {
    // A status of 3 could have come from any command the build script ran.
    // Absence of the explicit marker is not a verdict of "nothing to bump".
    const result = await runWithStubBuild(3, { marker: false });
    assert(
      result.code !== 0,
      `an unmarked exit 3 must still fail the run; stdout=${result.stdout}`,
    );
    assert(
      /internal bump aborted/i.test(result.stderr),
      `expected the fail-loud message; stderr=${result.stderr}`,
    );
  },
});

Deno.test({
  name:
    "bump-deps.sh still fails loud when the build script fails for any other reason (Issue #3990)",
  fn: async () => {
    const result = await runWithStubBuild(1);
    assert(
      result.code !== 0,
      `a genuine build failure must still fail the run; stdout=${result.stdout}`,
    );
    assert(
      /internal bump aborted/i.test(result.stderr),
      `expected the fail-loud message; stderr=${result.stderr}`,
    );
  },
});

Deno.test({
  name: "bump-deps.sh exists and is executable",
  fn: async () => {
    const stat = await Deno.stat("bump-deps.sh");
    assert(stat.isFile, "bump-deps.sh must be a regular file");
    // mode is null on some platforms; only assert when present.
    if (stat.mode !== null) {
      const ownerExec = (stat.mode & 0o100) !== 0;
      assert(ownerExec, "bump-deps.sh must be executable by the owner");
    }
  },
});
