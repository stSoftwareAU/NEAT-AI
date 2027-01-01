/**
 * Protects `scripts/runlib.sh` against a long release build dying because a
 * crate's source was deleted under `$CARGO_HOME` while it compiled. Cargo then
 * reports "could not parse/generate dep info", and the script builds once more
 * in the same target directory (Issue #4674). No other failure is retried.
 */
import { assert, assertEquals } from "@std/assert";
import { exists } from "@std/fs";

const DEP_INFO_ERROR = "error: could not parse/generate dep info at:";
// The trailing "in" keeps the E0658 retry message out of the count.
const RETRY = "retrying the build once in";

/** A crate with fake `cargo`, `rustc` and `rustup`, all under one temp dir. */
async function fixture() {
  const root = await Deno.realPath(
    await Deno.makeTempDir({ prefix: "neat-runlib-dep-info-" }),
  );
  const repo = `${root}/repo`;
  const bin = `${root}/bin`;
  const cargoHome = `${root}/cargo`;
  await Promise.all(
    [`${repo}/src`, `${repo}/scripts`, bin, cargoHome, `${root}/tmp`].map(
      (dir) => Deno.mkdir(dir, { recursive: true }),
    ),
  );
  await Deno.writeTextFile(
    `${repo}/Cargo.toml`,
    `[package]
name = "demo_app"
version = "1.2.3"
edition = "2024"
`,
  );
  await Deno.writeTextFile(`${repo}/src/main.rs`, "fn main() {}\n");
  await Promise.all(
    ["runlib.sh", "cargo-build-cleanup.sh"].map((script) =>
      Deno.copyFile(`scripts/${script}`, `${repo}/scripts/${script}`)
    ),
  );
  await Deno.writeTextFile(
    `${bin}/cargo`,
    `#!/usr/bin/env bash
set -eu
if [ "$1" = metadata ]; then
  printf '{"packages":[{"name":"demo_app","version":"1.2.3","manifest_path":"%s/Cargo.toml","rust_version":null,"targets":[{"kind":["bin"],"name":"demo_app"}]}],"target_directory":"%s/target"}\\n' "$FIXTURE_REPO" "$FIXTURE_REPO"
  exit 0
fi
printf '%s\\n' "$CARGO_TARGET_DIR" >> "$FIXTURE_ROOT/builds"
call=$(wc -l < "$FIXTURE_ROOT/builds")
release="$CARGO_TARGET_DIR/release"
mkdir -p "$release/deps"
read -r -a outcomes <<< "$SEQUENCE"
outcome="\${outcomes[call - 1]:-}"
case "$outcome" in
other)
  echo 'error: could not compile \`demo_app\` (bin "demo_app") due to 1 previous error' >&2
  exit 101
  ;;
e0658)
  echo 'error[E0658]: use of unstable library feature \`atomic_try_update\`' >&2
  exit 101
  ;;
dep-info)
  # The issue asks for the .d file itself to go; the script reacts only to
  # cargo's message, so which path vanished does not matter here.
  dep_info="$release/deps/arrow_cast-65540dfc9b67531e.d"
  : > "$release/deps/finished.rlib"
  : > "$dep_info"
  rm "$dep_info"
  printf '${DEP_INFO_ERROR} %s\\n\\nCaused by:\\n  No such file or directory (os error 2)\\n' "$dep_info" >&2
  exit 101
  ;;
ok) ;;
*)
  echo "fake cargo: no outcome for build call $call in SEQUENCE" >&2
  exit 99
  ;;
esac
if [ -f "$release/deps/finished.rlib" ]; then
  : > "$FIXTURE_ROOT/reused"
fi
printf '#!/usr/bin/env bash\\nexit 0\\n' > "$release/demo_app"
chmod +x "$release/demo_app"
`,
  );
  await Deno.writeTextFile(
    `${bin}/rustc`,
    `#!/usr/bin/env bash
echo 'rustc 1.99.0 (0000000 2026-01-01)'
if [ "\${1:-}" = -vV ]; then
  echo 'host: x86_64-unknown-linux-gnu'
  echo 'release: 1.99.0'
fi
`,
  );
  await Deno.writeTextFile(
    `${bin}/rustup`,
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FIXTURE_ROOT/rustup"
`,
  );
  await Promise.all(
    ["cargo", "rustc", "rustup"].map((name) =>
      Deno.chmod(`${bin}/${name}`, 0o755)
    ),
  );
  return { root, repo, bin, cargoHome };
}

/** Run the fixture's copy of `runlib.sh` and collect what it left behind. */
async function runlib(
  f: Awaited<ReturnType<typeof fixture>>,
  extra: Record<string, string>,
) {
  // Host Cargo and toolchain overrides must not reach the fixture.
  const env = Deno.env.toObject();
  delete env.CARGO_TARGET_DIR;
  delete env.CARGO_BUILD_TARGET_DIR;
  delete env.NEAT_CARGO_CLEANUP_ROOT;
  delete env.RUSTUP_TOOLCHAIN;
  const result = await new Deno.Command("bash", {
    args: ["scripts/runlib.sh"],
    cwd: f.repo,
    clearEnv: true,
    env: {
      ...env,
      PATH: `${f.bin}:${Deno.env.get("PATH")}`,
      HOME: f.root,
      CARGO_HOME: f.cargoHome,
      TMPDIR: `${f.root}/tmp`,
      RUNLIB_FAMILY_MIN_RUST: "1.0",
      FIXTURE_ROOT: f.root,
      FIXTURE_REPO: f.repo,
      ...extra,
    },
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const stderr = new TextDecoder().decode(result.stderr);
  const lines = stderr.split("\n");
  return {
    code: result.code,
    stdout: new TextDecoder().decode(result.stdout),
    stderr,
    count: (text: string) => lines.filter((l) => l.includes(text)).length,
    /** The target directory of each `cargo build`, in order. */
    builds: (await Deno.readTextFile(`${f.root}/builds`)).trim().split("\n"),
  };
}

Deno.test("runlib retries once when cargo loses a crate's dep info, and installs", async () => {
  const f = await fixture();
  try {
    const run = await runlib(f, { SEQUENCE: "dep-info ok ok" });
    assertEquals(run.code, 0, run.stderr);
    assertEquals(run.builds.length, 2, run.stderr);
    assertEquals(run.builds[1], run.builds[0]);
    assert(
      await exists(`${f.root}/reused`),
      "the retry must find the crates that had finished",
    );
    assertEquals(run.count(RETRY), 1, run.stderr);
    const installed = `${f.cargoHome}/bin/demo_app`;
    assertEquals(run.stdout.trim(), installed);
    assert(await exists(installed));
    assertEquals(
      (await Deno.readTextFile(`${f.cargoHome}/bin/.demo_app.version`)).trim(),
      "1.2.3",
    );
  } finally {
    await Deno.remove(f.root, { recursive: true });
  }
});

Deno.test("runlib gives up when the dep info is lost twice, reporting both failures", async () => {
  const f = await fixture();
  try {
    const run = await runlib(f, { SEQUENCE: "dep-info dep-info ok" });
    assertEquals(run.code, 101, run.stderr);
    assertEquals(run.builds.length, 2, run.stderr);
    assertEquals(run.count(DEP_INFO_ERROR), 2, run.stderr);
    assertEquals(
      run.count("the retried build failed the same way"),
      1,
      run.stderr,
    );
    assert(!await exists(`${f.cargoHome}/bin/demo_app`));
  } finally {
    await Deno.remove(f.root, { recursive: true });
  }
});

Deno.test("runlib does not retry any other build failure", async () => {
  const f = await fixture();
  try {
    const run = await runlib(f, { SEQUENCE: "other ok" });
    assertEquals(run.code, 101, run.stderr);
    assertEquals(run.builds.length, 1, run.stderr);
    assertEquals(run.count(RETRY), 0, run.stderr);
    assert(!await exists(`${f.cargoHome}/bin/demo_app`));
  } finally {
    await Deno.remove(f.root, { recursive: true });
  }
});

Deno.test("runlib retries lost dep info during the rebuild after a toolchain update", async () => {
  const f = await fixture();
  try {
    const run = await runlib(f, { SEQUENCE: "e0658 dep-info ok ok" });
    assertEquals(run.code, 0, run.stderr);
    assertEquals(run.builds.length, 3, run.stderr);
    assertEquals(run.count(RETRY), 1, run.stderr);
    assert(await exists(`${f.cargoHome}/bin/demo_app`));
  } finally {
    await Deno.remove(f.root, { recursive: true });
  }
});

Deno.test("runlib spends its dep-info retry once per run", async () => {
  const f = await fixture();
  try {
    const run = await runlib(f, { SEQUENCE: "dep-info e0658 dep-info ok" });
    assertEquals(run.code, 101, run.stderr);
    assertEquals(run.builds.length, 3, run.stderr);
    assertEquals(run.count(RETRY), 1, run.stderr);
    assert(!await exists(`${f.cargoHome}/bin/demo_app`));
  } finally {
    await Deno.remove(f.root, { recursive: true });
  }
});
