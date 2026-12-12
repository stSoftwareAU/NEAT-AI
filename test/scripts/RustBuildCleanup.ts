import { assert, assertEquals } from "@std/assert";
import { exists } from "@std/fs";

/** Host environment minus Cargo target overrides and native library paths, so a host-set CARGO_TARGET_DIR cannot turn an owned-target case into a preserved one and a host-set NEAT_AI_BACKPROP_LIB_PATH (CI sets it, Issue #4241) cannot point the fixture at a real library instead of the one its stub cargo builds; cases that probe overrides pass them explicitly. */
function isolatedEnv(extra: Record<string, string>): Record<string, string> {
  const env = Deno.env.toObject();
  delete env.CARGO_TARGET_DIR;
  delete env.CARGO_BUILD_TARGET_DIR;
  delete env.NEAT_AI_BACKPROP_LIB_PATH;
  delete env.NEAT_AI_CORE_LIB_PATH;
  return { ...env, ...extra };
}

/** Exercise the normal nested build path without compiling the sibling crates. */
async function fixture() {
  const root = await Deno.makeTempDir({ prefix: "neat-rust-cleanup-" });
  const repo = `${root}/NEAT-AI`;
  const bin = `${root}/bin`;
  await Deno.mkdir(repo);
  await Deno.mkdir(bin);
  await Deno.copyFile("quality.sh", `${repo}/quality.sh`);
  // Include runtime helpers, while keeping all build output in this fixture.
  await Deno.mkdir(`${repo}/scripts`);
  for await (const entry of Deno.readDir("scripts")) {
    if (entry.isFile && entry.name.endsWith(".sh")) {
      await Deno.copyFile(
        `scripts/${entry.name}`,
        `${repo}/scripts/${entry.name}`,
      );
    }
  }
  await Promise.all(
    ["scorer", "core", "Backpropagation"].map(async (sibling) => {
      await Deno.mkdir(`${root}/NEAT-AI-${sibling}/target/release`, {
        recursive: true,
      });
      await Deno.writeTextFile(
        `${root}/NEAT-AI-${sibling}/target/keep`,
        "operator output",
      );
    }),
  );
  await Deno.writeTextFile(
    `${bin}/cargo`,
    `#!/usr/bin/env bash
set -eu
if [ "$1" = metadata ]; then printf '{"target_directory":"%s"}\\n' "\${CARGO_TARGET_DIR:-$PWD/target}"; exit; fi
target="\${CARGO_TARGET_DIR:-$PWD/target}"
while [ "$#" -gt 0 ]; do
  if [ "$1" = --target-dir ]; then target="$2"; shift; fi
  shift
done
mkdir -p "$target/release"
printf '%s\\n' "$target" >> "$FIXTURE_ROOT/targets"
printf '#!/usr/bin/env bash\\nexit 0\\n' > "$target/release/rust_scorer"
chmod +x "$target/release/rust_scorer"
printf data > "$target/release/libneat_core.so"
printf data > "$target/release/libneat_ai_backpropagation.so"
printf data > "$target/release/libneat_core.dylib"
printf data > "$target/release/libneat_ai_backpropagation.dylib"
exit "\${CARGO_EXIT:-0}"
`,
  );
  await Deno.writeTextFile(
    `${bin}/deno`,
    `#!/usr/bin/env bash
set -eu
if [ "$1" = eval ]; then exec "$DENO_REAL" "$@"; fi
if [ "$1" = run ]; then
  case "$*" in
    *check_native_backprop.ts*) test -f "$NEAT_AI_CORE_LIB_PATH/libneat_core.so" ;;
    *check_native_backprop_train.ts*) test -f "$NEAT_AI_BACKPROP_LIB_PATH/libneat_ai_backpropagation.so" ;;
  esac
fi
if [ "$1" = test ]; then
  test -f "$NEAT_AI_CORE_LIB_PATH/libneat_core.so"
  test -f "$NEAT_AI_BACKPROP_LIB_PATH/libneat_ai_backpropagation.so"
  while IFS= read -r target; do test -f "$target/release/rust_scorer"; done < "$FIXTURE_ROOT/targets"
  test -x "$NEAT_AI_RUST_SCORER_BINARY_PATH"
  printf checked > "$FIXTURE_ROOT/used"
  exit "\${TEST_EXIT:-0}"
fi
`,
  );
  await Promise.all(
    ["cargo", "deno"].map((name) => Deno.chmod(`${bin}/${name}`, 0o755)),
  );
  return { root, repo, bin };
}

for (
  const [name, env, expected] of [
    ["success", {}, 0],
    ["test failure", { TEST_EXIT: "23" }, 23],
    ["build failure", { CARGO_EXIT: "31" }, 31],
  ] as const
) {
  Deno.test(`Rust outputs: quality cleans owned nested targets after ${name}`, async () => {
    const f = await fixture();
    try {
      const result = await new Deno.Command("bash", {
        args: [
          "quality.sh",
          "--skip-discovery",
          "--skip-wasm",
          "--native-core-backprop",
        ],
        cwd: f.repo,
        clearEnv: true,
        env: isolatedEnv({
          PATH: `${f.bin}:${Deno.env.get("PATH")}`,
          FIXTURE_ROOT: f.root,
          DENO_REAL: Deno.execPath(),
          DENO_JOBS: "1",
          ...env,
        }),
        stdout: "piped",
        stderr: "piped",
      }).output();
      const log = new TextDecoder().decode(result.stdout) +
        new TextDecoder().decode(result.stderr);
      assertEquals(result.code, expected, log);
      const targets = (await Deno.readTextFile(`${f.root}/targets`)).trim()
        .split("\n");
      assert(targets.length > 0);
      await Promise.all(targets.map(async (target) => {
        assert(
          !await exists(target),
          `owned build output remains: ${target}\n${log}`,
        );
      }));
      await Promise.all(
        ["scorer", "core", "Backpropagation"].map(async (sibling) => {
          assertEquals(
            await Deno.readTextFile(`${f.root}/NEAT-AI-${sibling}/target/keep`),
            "operator output",
          );
        }),
      );
      if (name !== "build failure") {
        assert(
          await exists(`${f.root}/used`),
          "built binaries must remain available through tests",
        );
      }
      assert(/reclaim|clean/i.test(log) && /bytes/i.test(log), log);
    } finally {
      await Deno.remove(f.root, { recursive: true });
    }
  });
}

async function helperRun(
  root: string,
  body: string,
  env: Record<string, string> = {},
) {
  return await new Deno.Command("bash", {
    args: [
      "-c",
      `set -euo pipefail
source "$HELPER"
quality_rust_targets_init "$FIXTURE_ROOT"
quality_rust_target "$FIXTURE_ROOT/sibling"
${body}`,
    ],
    clearEnv: true,
    env: isolatedEnv({
      HELPER: `${Deno.cwd()}/scripts/quality-rust-targets.sh`,
      FIXTURE_ROOT: root,
      PATH: `${root}/bin:${Deno.env.get("PATH")}`,
      ...env,
    }),
    stdout: "piped",
    stderr: "piped",
  }).output();
}

async function helperFixture() {
  const root = await Deno.makeTempDir({ prefix: "neat-target-owner-" });
  await Deno.mkdir(`${root}/sibling`);
  await Deno.mkdir(`${root}/bin`);
  await Deno.writeTextFile(
    `${root}/bin/cargo`,
    `#!/usr/bin/env bash
printf '{"target_directory":"%s"}\\n' "$PWD/target"
`,
  );
  await Deno.chmod(`${root}/bin/cargo`, 0o755);
  await Deno.symlink(Deno.execPath(), `${root}/bin/deno`);
  return root;
}

const writeOutput = `mkdir -p "$QUALITY_RUST_TARGET"
printf '%s' "$QUALITY_RUST_TARGET" > "$FIXTURE_ROOT/last-target"
printf 'compiled output' > "$QUALITY_RUST_TARGET/object"`;

for (const [signal, code] of [["INT", 130], ["TERM", 143]] as const) {
  Deno.test(`Rust outputs: ${signal} cleans the owned target and preserves status`, async () => {
    const root = await helperFixture();
    try {
      const result = await helperRun(
        root,
        `${writeOutput}\nkill -${signal} $$`,
      );
      assertEquals(result.code, code, new TextDecoder().decode(result.stderr));
      assert(!await exists(await Deno.readTextFile(`${root}/last-target`)));
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  });
}

Deno.test("Rust outputs: a later run reclaims abandoned owned output", async () => {
  const root = await helperFixture();
  try {
    const abandoned = await helperRun(root, `${writeOutput}\nkill -KILL $$`);
    assert(!abandoned.success);
    const target = await Deno.readTextFile(`${root}/last-target`);
    assert(await exists(target));
    const later = await helperRun(root, ":");
    assertEquals(later.code, 0, new TextDecoder().decode(later.stderr));
    assert(
      !await exists(target),
      "a later safe run must reclaim the abandoned output",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

for (const relative of [false, true]) {
  Deno.test(`Rust outputs: preserves ${relative ? "relative" : "absolute"} operator target`, async () => {
    const root = await helperFixture();
    const target = relative ? `${root}/sibling/shared` : `${root}/shared`;
    try {
      await Deno.mkdir(target);
      await Deno.writeTextFile(`${target}/keep`, "shared data");
      const result = await helperRun(root, writeOutput, {
        CARGO_TARGET_DIR: relative ? "shared" : target,
      });
      assertEquals(result.code, 0, new TextDecoder().decode(result.stderr));
      assertEquals(await Deno.readTextFile(`${root}/last-target`), target);
      assertEquals(await Deno.readTextFile(`${target}/keep`), "shared data");
      assert(await exists(`${target}/object`));
      assert(/skip|preserving/i.test(new TextDecoder().decode(result.stderr)));
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  });
}

Deno.test("Rust outputs: a concurrent run preserves active build output", async () => {
  const root = await helperFixture();
  const process = new Deno.Command("bash", {
    args: [
      "-c",
      `set -euo pipefail
source "$HELPER"
quality_rust_targets_init "$FIXTURE_ROOT"
quality_rust_target "$FIXTURE_ROOT/sibling"
${writeOutput}
printf 'ready\\n'
read -r release`,
    ],
    clearEnv: true,
    env: isolatedEnv({
      HELPER: `${Deno.cwd()}/scripts/quality-rust-targets.sh`,
      FIXTURE_ROOT: root,
      PATH: `${root}/bin:${Deno.env.get("PATH")}`,
    }),
    stdin: "piped",
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const reader = process.stdout.getReader();
  const writer = process.stdin.getWriter();
  try {
    const ready = await reader.read();
    assert(!ready.done);
    const target = await Deno.readTextFile(`${root}/last-target`);
    const concurrent = await helperRun(root, ":");
    assertEquals(
      concurrent.code,
      0,
      new TextDecoder().decode(concurrent.stderr),
    );
    assert(
      await exists(`${target}/object`),
      "concurrent sweep must preserve active output",
    );
    await writer.write(new TextEncoder().encode("release\n"));
    await writer.close();
    assertEquals((await process.status).code, 0);
    assert(!await exists(target), "owner cleans after its build finishes");
  } finally {
    reader.releaseLock();
    await process.stdout.cancel();
    writer.releaseLock();
    try {
      process.kill("SIGKILL");
    } catch { /* already exited */ }
    await process.status;
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Rust outputs: leaves unowned and symlinked entries untouched", async () => {
  const root = await helperFixture();
  try {
    await Deno.mkdir(`${root}/.rust-build-targets/run-unowned`, {
      recursive: true,
    });
    await Deno.writeTextFile(
      `${root}/.rust-build-targets/run-unowned/keep`,
      "training data",
    );
    await Deno.mkdir(`${root}/external`);
    await Deno.writeTextFile(`${root}/external/keep`, "checkpoint");
    await Deno.symlink(
      `${root}/external`,
      `${root}/.rust-build-targets/run-link`,
    );
    const result = await helperRun(root, ":");
    assertEquals(result.code, 0, new TextDecoder().decode(result.stderr));
    assertEquals(
      await Deno.readTextFile(`${root}/.rust-build-targets/run-unowned/keep`),
      "training data",
    );
    assertEquals(
      await Deno.readTextFile(`${root}/external/keep`),
      "checkpoint",
    );
    assert(
      (await Deno.lstat(`${root}/.rust-build-targets/run-link`)).isSymlink,
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Rust outputs: preserves a Cargo-configured shared target", async () => {
  const root = await helperFixture();
  try {
    const shared = `${root}/configured`;
    await Deno.writeTextFile(
      `${root}/bin/cargo`,
      `#!/usr/bin/env bash
printf '{"target_directory":"%s"}\\n' "$FIXTURE_ROOT/configured"
`,
    );
    const result = await helperRun(root, writeOutput);
    assertEquals(result.code, 0, new TextDecoder().decode(result.stderr));
    assertEquals(await Deno.readTextFile(`${root}/last-target`), shared);
    assert(await exists(`${shared}/object`));
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Rust outputs: a surviving build retains ownership after parent SIGKILL", async () => {
  const root = await helperFixture();
  let released = false;
  try {
    const abandoned = await helperRun(
      root,
      `${writeOutput}
mkfifo "$FIXTURE_ROOT/ready" "$FIXTURE_ROOT/release"
(
  trap - EXIT INT TERM HUP
  printf 'ready\\n' > "$FIXTURE_ROOT/ready"
  read -r release < "$FIXTURE_ROOT/release"
) </dev/null >/dev/null 2>&1 &
read -r ready < "$FIXTURE_ROOT/ready"
kill -KILL $$`,
    );
    assert(!abandoned.success);
    const target = await Deno.readTextFile(`${root}/last-target`);
    const next = await helperRun(root, ":");
    assertEquals(next.code, 0, new TextDecoder().decode(next.stderr));
    assert(
      await exists(`${target}/object`),
      "surviving child must keep the target protected",
    );
    const release = await new Deno.Command("bash", {
      args: ["-c", 'printf "release\\n" > "$1/release"', "--", root],
    }).output();
    assertEquals(release.code, 0);
    released = true;
  } finally {
    if (!released && await exists(`${root}/release`)) {
      await new Deno.Command("bash", {
        args: ["-c", 'printf "release\\n" > "$1/release"', "--", root],
      }).output();
    }
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("Rust outputs: abandoned reclamation is bounded and progresses on later runs", async () => {
  const root = await helperFixture();
  try {
    const killed = await helperRun(root, `${writeOutput}\nkill -KILL $$`);
    assert(!killed.success);
    const target = await Deno.readTextFile(`${root}/last-target`);
    const run = target.slice(0, target.lastIndexOf("/"));
    const scratch = `${root}/.rust-build-targets`;
    // Reproduce an accumulated fleet backlog using the marker a real run wrote.
    const owner = await Deno.readTextFile(`${run}/owner`);
    await Deno.remove(run, { recursive: true });
    await Promise.all(Array.from({ length: 40 }, async (_, i) => {
      const dir = `${scratch}/run-fixture-${String(i).padStart(2, "0")}`;
      await Deno.mkdir(dir);
      await Deno.writeTextFile(`${dir}/owner`, owner);
      await Deno.writeTextFile(`${dir}/lock`, "");
      await Deno.writeTextFile(`${dir}/object`, "compiled output");
    }));
    const first = await helperRun(root, ":");
    assertEquals(first.code, 0, new TextDecoder().decode(first.stderr));
    const remaining = Array.fromAsync(Deno.readDir(scratch));
    const count = (await remaining).filter((e) =>
      e.name.startsWith("run-fixture-")
    ).length;
    assert(
      count > 0 && count < 40,
      "one run reclaims a bounded portion of the backlog",
    );
    const next = await helperRun(root, ":");
    assertEquals(next.code, 0, new TextDecoder().decode(next.stderr));
    assertEquals(
      (await Array.fromAsync(Deno.readDir(scratch))).filter((e) =>
        e.name.startsWith("run-fixture-")
      ).length,
      0,
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
