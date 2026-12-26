import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path";

/**
 * Runs the real `scripts/native_engine.sh` (Issue #4407) under bash, with stub
 * `rustc` and `cargo` first on PATH and a local bare repository standing in
 * for GitHub. The cache key, the pinned checkout, the commit-time mtimes, the
 * refusals and the build's library handling are all exercised with no network.
 */

const SCRIPT = fromFileUrl(
  new URL("../../scripts/native_engine.sh", import.meta.url),
);
const BACKPROP_URL =
  "https://github.com/stSoftwareAU/NEAT-AI-Backpropagation.git";
const DISCOVERY_URL = "https://github.com/stSoftwareAU/NEAT-AI-Discovery.git";
const LIBRARY = "libneat_ai_backpropagation.so";
const DISCOVERY_LIBRARY = "libneat_ai_discovery.so";
const PORTABLE_RUSTFLAGS = "-C target-cpu=x86-64-v2";
const PINNED_DATE = "2001-02-03T04:05:06Z";
const TIP_DATE = "2021-06-07T08:09:10Z";
const PINNED_MTIME = Date.UTC(2001, 1, 3, 4, 5, 6);

// rustc reports a version. cargo writes RUSTFLAGS into the library it
// "builds", so a test can prove the flags reached cargo.
const RUSTC_STUB = [
  "#!/usr/bin/env bash",
  'printf "rustc %s\\n" "$FAKE_RUSTC_VERSION"',
  "",
].join("\n");
const CARGO_STUB = [
  "#!/usr/bin/env bash",
  "set -eu",
  'case "$FAKE_CARGO_MODE" in',
  "  fail) echo 'cargo: failing on purpose' >&2; exit 7 ;;",
  "  nolib) exit 0 ;;",
  "esac",
  'mkdir -p "$CARGO_TARGET_DIR/release"',
  `printf '%s' "$RUSTFLAGS" > "$CARGO_TARGET_DIR/release/${LIBRARY}"`,
  `printf '%s' "$RUSTFLAGS" > "$CARGO_TARGET_DIR/release/${DISCOVERY_LIBRARY}"`,
  "",
].join("\n");

interface Origin {
  bare: string;
  pinned: string;
  tip: string;
}

interface Fixture {
  root: string;
  bin: string;
  runnerTemp: string;
  output: string;
  origin: Origin;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

type Overrides = Record<string, string | undefined>;

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

async function git(
  root: string,
  args: string[],
  extra: Record<string, string> = {},
): Promise<string> {
  const result = await new Deno.Command("git", {
    args: ["-c", "commit.gpgsign=false", ...args],
    clearEnv: true,
    env: {
      PATH: Deno.env.get("PATH") ?? "",
      HOME: root,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      ...extra,
    },
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${decode(result.stderr)}`);
  }
  return decode(result.stdout).trim();
}

/** Two commits: the pinned one is older and is not the branch tip. */
async function makeOrigin(root: string): Promise<Origin> {
  const work = `${root}/work`;
  await Deno.mkdir(`${work}/src`, { recursive: true });
  await git(root, ["init", "--quiet", work]);
  await Deno.writeTextFile(`${work}/marker.txt`, "pinned\n");
  await Deno.writeTextFile(`${work}/src/lib.rs`, "pub fn pinned() {}\n");
  await git(root, ["-C", work, "add", "."]);
  await git(root, ["-C", work, "commit", "--quiet", "-m", "pinned"], {
    GIT_AUTHOR_DATE: PINNED_DATE,
    GIT_COMMITTER_DATE: PINNED_DATE,
  });
  const pinned = await git(root, ["-C", work, "rev-parse", "HEAD"]);
  await Deno.writeTextFile(`${work}/marker.txt`, "tip\n");
  await git(root, ["-C", work, "commit", "--quiet", "-am", "tip"], {
    GIT_AUTHOR_DATE: TIP_DATE,
    GIT_COMMITTER_DATE: TIP_DATE,
  });
  const tip = await git(root, ["-C", work, "rev-parse", "HEAD"]);
  await Deno.mkdir(`${root}/origin`);
  const bare = `${root}/origin/NEAT-AI-Backpropagation.git`;
  await git(root, ["clone", "--quiet", "--bare", work, bare]);
  // The pinned commit is not a branch tip, so allow fetching it by SHA.
  await git(root, [
    "-C",
    bare,
    "config",
    "uploadpack.allowAnySHA1InWant",
    "true",
  ]);
  return { bare, pinned, tip };
}

async function writeExecutable(path: string, text: string): Promise<void> {
  await Deno.writeTextFile(path, text);
  await Deno.chmod(path, 0o755);
}

async function fixture(): Promise<Fixture> {
  const root = await Deno.makeTempDir({ prefix: "neat-native-engine-" });
  const bin = `${root}/bin`;
  const runnerTemp = `${root}/runner-temp`;
  await Deno.mkdir(bin);
  await Deno.mkdir(runnerTemp);
  await writeExecutable(`${bin}/rustc`, RUSTC_STUB);
  await writeExecutable(`${bin}/cargo`, CARGO_STUB);
  const origin = await makeOrigin(root);
  return { root, bin, runnerTemp, output: `${root}/github-output`, origin };
}

async function withFixture(run: (f: Fixture) => Promise<void>): Promise<void> {
  const f = await fixture();
  try {
    await run(f);
  } finally {
    await Deno.remove(f.root, { recursive: true });
  }
}

function envFor(f: Fixture, overrides: Overrides): Record<string, string> {
  const env: Record<string, string> = {
    PATH: `${f.bin}:${Deno.env.get("PATH") ?? ""}`,
    HOME: f.root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: `url.file://${f.origin.bare}.insteadOf`,
    GIT_CONFIG_VALUE_0: BACKPROP_URL,
    GIT_CONFIG_KEY_1: `url.file://${f.origin.bare}.insteadOf`,
    GIT_CONFIG_VALUE_1: DISCOVERY_URL,
    RUNNER_TEMP: f.runnerTemp,
    RUNNER_OS: "Linux",
    RUNNER_ARCH: "X64",
    ImageOS: "ubuntu24",
    RUSTFLAGS: PORTABLE_RUSTFLAGS,
    BACKPROP_NEW_REV: f.origin.pinned,
    BACKPROP_LEGACY_REV: f.origin.pinned,
    DISCOVERY_REV: f.origin.tip,
    GITHUB_OUTPUT: f.output,
    FAKE_RUSTC_VERSION: "1.90.0 (0000000aa 2026-01-01)",
    FAKE_CARGO_MODE: "library",
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

async function runScript(
  f: Fixture,
  args: string[],
  overrides: Overrides = {},
  script = SCRIPT,
): Promise<RunResult> {
  const result = await new Deno.Command("bash", {
    args: [script, ...args],
    clearEnv: true,
    env: envFor(f, overrides),
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  return {
    code: result.code,
    stdout: decode(result.stdout),
    stderr: decode(result.stderr),
  };
}

async function mustRun(
  f: Fixture,
  args: string[],
  overrides: Overrides = {},
): Promise<string> {
  const r = await runScript(f, args, overrides);
  assertEquals(r.code, 0, `${args.join(" ")} failed:\n${r.stderr}`);
  return r.stdout.trim();
}

async function outputFile(f: Fixture): Promise<string> {
  return await Deno.readTextFile(f.output).catch(() => "");
}

/** The value of one `key=value` line the script wrote to GITHUB_OUTPUT. */
function outputValue(text: string, key: string): string {
  const line = text.split("\n").find((l) => l.startsWith(`${key}=`));
  assert(line !== undefined, `GITHUB_OUTPUT must set ${key}`);
  return line.slice(key.length + 1);
}

Deno.test("native_engine.sh is executable, because the action runs it directly", async () => {
  const mode = (await Deno.stat(SCRIPT)).mode ?? 0;
  assert((mode & 0o111) !== 0, `${SCRIPT} must be executable`);
});

Deno.test("native_engine prepare: identical inputs give the same cache key in another RUNNER_TEMP", async () => {
  await withFixture(async (a) => {
    await withFixture(async (b) => {
      assertEquals(
        await mustRun(a, ["prepare", "backprop-new"]),
        await mustRun(b, ["prepare", "backprop-new"]),
      );
    });
  });
});

Deno.test("native_engine prepare: each cache-key input changes the key, and all keys differ", async () => {
  await withFixture(async (f) => {
    const copyDir = `${f.root}/script-copy`;
    await Deno.mkdir(copyDir);
    const copy = `${copyDir}/native_engine.sh`;
    await Deno.writeTextFile(
      copy,
      `${await Deno.readTextFile(SCRIPT)}\n# changes only the script content\n`,
    );
    const cases: [string, Overrides, string?, string?][] = [
      ["base", {}],
      ["engine at the same rev", {}, "backprop-legacy"],
      ["rev", { BACKPROP_NEW_REV: f.origin.tip }],
      ["RUNNER_OS", { RUNNER_OS: "macOS" }],
      ["ImageOS", { ImageOS: "ubuntu22" }],
      ["RUNNER_ARCH", { RUNNER_ARCH: "ARM64" }],
      ["compiler version", {
        FAKE_RUSTC_VERSION: "1.91.0 (1111111bb 2026-02-02)",
      }],
      ["RUSTFLAGS", { RUSTFLAGS: "-C target-cpu=x86-64" }],
      ["script content", {}, "backprop-new", copy],
    ];
    const keys = new Map<string, string>();
    for (
      const [label, overrides, engine = "backprop-new", script = SCRIPT]
        of cases
    ) {
      // Runs share one checkout, so they run in turn.
      // deno-lint-ignore no-await-in-loop
      const r = await runScript(f, ["prepare", engine], overrides, script);
      assertEquals(r.code, 0, `${label}: ${r.stderr}`);
      keys.set(label, r.stdout.trim());
    }
    assertEquals(
      new Set(keys.values()).size,
      cases.length,
      `every input must change the key: ${JSON.stringify([...keys])}`,
    );
  });
});

Deno.test("native_engine prepare: checks out exactly the pinned commit, with commit-time mtimes", async () => {
  await withFixture(async (f) => {
    const key = await mustRun(f, ["prepare", "backprop-new"]);
    const engineRoot = `${f.runnerTemp}/native-engines/backprop-new`;
    const source = `${engineRoot}/source`;
    assertEquals(await Deno.readTextFile(`${source}/marker.txt`), "pinned\n");
    const mtimes = await Promise.all(
      ["marker.txt", "src/lib.rs"].map(async (name) =>
        (await Deno.stat(`${source}/${name}`)).mtime?.getTime()
      ),
    );
    assertEquals(
      mtimes,
      [PINNED_MTIME, PINNED_MTIME],
      "every checked-out file must carry the pinned commit time",
    );
    const out = await outputFile(f);
    assertStringIncludes(out, `key=${key}\n`);
    assertStringIncludes(out, `source-dir=${source}\n`);
    assertStringIncludes(out, `target-dir=${engineRoot}/target\n`);
    assertStringIncludes(out, `library-dir=${engineRoot}/lib\n`);
    assertStringIncludes(out, `cache-path=${engineRoot}/lib\n`);
    assertStringIncludes(out, `rustflags=${PORTABLE_RUSTFLAGS}\n`);
  });
});

Deno.test("native_engine refuses bad input and writes no cache key", async () => {
  await withFixture(async (f) => {
    const cases: [string, Overrides, string[], number, string][] = [
      [
        "a branch name as the rev",
        { BACKPROP_NEW_REV: "main" },
        ["prepare", "backprop-new"],
        1,
        "BACKPROP_NEW_REV must be a full 40-hex commit",
      ],
      [
        "a 39-digit rev",
        { BACKPROP_NEW_REV: f.origin.pinned.slice(0, 39) },
        ["prepare", "backprop-new"],
        1,
        "BACKPROP_NEW_REV must be a full 40-hex commit",
      ],
      [
        "an unknown engine",
        {},
        ["prepare", "backprop-newer"],
        2,
        "unknown engine 'backprop-newer'",
      ],
      [
        "an unknown command",
        {},
        ["fetch", "backprop-new"],
        2,
        "unknown command 'fetch'",
      ],
      [
        "RUSTFLAGS unset",
        { RUSTFLAGS: undefined },
        ["prepare", "backprop-new"],
        1,
        "RUSTFLAGS must be set",
      ],
      [
        "ImageOS unset",
        { ImageOS: undefined },
        ["prepare", "backprop-new"],
        1,
        "ImageOS must be set",
      ],
    ];
    for (const [label, overrides, args, code, message] of cases) {
      // The refusals share one output file, so they run in turn.
      // deno-lint-ignore no-await-in-loop
      const r = await runScript(f, args, overrides);
      assertEquals(r.code, code, `${label}: ${r.stderr}`);
      assertStringIncludes(r.stderr, message, label);
      // deno-lint-ignore no-await-in-loop
      const written = await outputFile(f);
      assert(!written.includes("key="), `${label}: must not write a key`);
    }
  });
});

Deno.test("native_engine build: the library reaches library-dir with the RUSTFLAGS cargo was given", async () => {
  await withFixture(async (f) => {
    await mustRun(f, ["prepare", "backprop-new"]);
    await mustRun(f, ["build", "backprop-new"]);
    const lib = `${f.runnerTemp}/native-engines/backprop-new/lib/${LIBRARY}`;
    assertEquals(await Deno.readTextFile(lib), PORTABLE_RUSTFLAGS);
  });
});

Deno.test("native_engine build: refuses to run before prepare has fetched the source", async () => {
  await withFixture(async (f) => {
    const r = await runScript(f, ["build", "backprop-new"]);
    assert(r.code !== 0, "build without a source must fail");
    assertStringIncludes(r.stderr, "run prepare");
  });
});

Deno.test("native_engine build: a cargo that writes no library fails and names the missing path", async () => {
  await withFixture(async (f) => {
    await mustRun(f, ["prepare", "backprop-new"]);
    const r = await runScript(f, ["build", "backprop-new"], {
      FAKE_CARGO_MODE: "nolib",
    });
    const built =
      `${f.runnerTemp}/native-engines/backprop-new/target/release/${LIBRARY}`;
    assert(r.code !== 0, "a build with no library must fail");
    assertStringIncludes(r.stderr, built);
  });
});

Deno.test("native_engine discovery: the library reaches the reported library-dir, inside the reported cache-path", async () => {
  await withFixture(async (f) => {
    await mustRun(f, ["prepare", "discovery"]);
    await mustRun(f, ["build", "discovery"]);
    const out = await outputFile(f);
    const engineRoot = `${f.runnerTemp}/native-engines/discovery`;
    const cachePath = outputValue(out, "cache-path");
    const libraryDir = outputValue(out, "library-dir");
    assertEquals(cachePath, `${engineRoot}/target`);
    assert(
      libraryDir.startsWith(`${cachePath}/`),
      `library-dir ${libraryDir} must lie inside cache-path ${cachePath}`,
    );
    assertEquals(
      await Deno.readTextFile(`${libraryDir}/${DISCOVERY_LIBRARY}`),
      PORTABLE_RUSTFLAGS,
    );
  });
});

Deno.test("native_engine build: a discovery cargo that writes no library fails and names the missing path", async () => {
  await withFixture(async (f) => {
    await mustRun(f, ["prepare", "discovery"]);
    const r = await runScript(f, ["build", "discovery"], {
      FAKE_CARGO_MODE: "nolib",
    });
    const built =
      `${f.runnerTemp}/native-engines/discovery/target/release/${DISCOVERY_LIBRARY}`;
    assert(r.code !== 0, "a discovery build with no library must fail");
    assertStringIncludes(r.stderr, built);
  });
});

Deno.test("native_engine build: a failing cargo fails the step with cargo's status", async () => {
  await withFixture(async (f) => {
    await mustRun(f, ["prepare", "backprop-new"]);
    const r = await runScript(f, ["build", "backprop-new"], {
      FAKE_CARGO_MODE: "fail",
    });
    assertEquals(r.code, 7, r.stderr);
    assertStringIncludes(r.stderr, "failing on purpose");
  });
});
