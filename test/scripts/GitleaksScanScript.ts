/**
 * Exercise the quality workflow's CLI scanner and its download verification.
 * Scanner stubs keep these checks hermetic; the history-aware stub uses the
 * real git log semantics consumed by gitleaks.
 */

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const SCRIPT = join(REPO_ROOT, "scripts/gitleaks-scan.sh");

/** A stand-in for the gitleaks CLI: records its argv, then exits as told. */
const STUB_SOURCE = [
  "#!/usr/bin/env bash",
  'printf "%s\\n" "$@" >> "$STUB_ARGV_FILE"',
  'exit "${STUB_EXIT:-0}"',
  "",
].join("\n");

/**
 * A stand-in for the gitleaks CLI that reads its `--log-opts=` argument, then
 * exits 1 when the planted marker appears in that log. It mirrors gitleaks'
 * own `git log -p -U0 <log-opts>`, run in the working directory with the
 * log-opts word-split as gitleaks splits them. It fails loudly (exit 2) when
 * no log-opts were given or git cannot produce the log.
 */
const MERGE_AWARE_STUB_SOURCE = [
  "#!/usr/bin/env bash",
  "opts=''",
  'for arg in "$@"; do',
  '  case "$arg" in --log-opts=*) opts="${arg#--log-opts=}" ;; esac',
  "done",
  'if [ -z "$opts" ]; then echo "stub: no --log-opts given" >&2; exit 2; fi',
  "# Unquoted on purpose: gitleaks splits log-opts into separate words.",
  'log="$(git log -p -U0 $opts)" || { echo "stub: git log failed" >&2; exit 2; }',
  'case "$log" in *PLANTED-LEAK-MARKER*) exit 1 ;; esac',
  "exit 0",
  "",
].join("\n");

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  /** Arguments the stub scanner was invoked with; empty when it never ran. */
  argv: string[];
}

async function sh(args: string[], cwd: string): Promise<void> {
  const out = await new Deno.Command(args[0], {
    args: args.slice(1),
    cwd,
    stdout: "null",
    stderr: "piped",
  }).output();
  assertEquals(
    out.code,
    0,
    `${args.join(" ")} failed: ${new TextDecoder().decode(out.stderr)}`,
  );
}

/** A throwaway git repository with two commits. */
async function makeRepo(): Promise<
  { dir: string; base: string; head: string }
> {
  const dir = await Deno.makeTempDir({ prefix: "neat-gitleaks-" });
  await sh(["git", "init", "-q", "."], dir);
  await sh(["git", "config", "user.email", "test@example.com"], dir);
  await sh(["git", "config", "user.name", "Test"], dir);
  await Deno.writeTextFile(join(dir, "a.txt"), "first\n");
  await sh(["git", "add", "-A"], dir);
  await sh(["git", "commit", "-qm", "base"], dir);
  const base = await revParse(dir);
  await Deno.writeTextFile(join(dir, "b.txt"), "second\n");
  await sh(["git", "add", "-A"], dir);
  await sh(["git", "commit", "-qm", "head"], dir);
  const head = await revParse(dir);
  return { dir, base, head };
}

async function revParse(dir: string): Promise<string> {
  const out = await new Deno.Command("git", {
    args: ["rev-parse", "HEAD"],
    cwd: dir,
    stdout: "piped",
  }).output();
  return new TextDecoder().decode(out.stdout).trim();
}

async function writeStub(path: string, source = STUB_SOURCE): Promise<void> {
  await Deno.writeTextFile(path, source);
  await Deno.chmod(path, 0o755);
}

/** Run the script in `cwd` with `env`, and collect what the stub scanner saw. */
async function runScript(
  cwd: string,
  env: Record<string, string>,
  command?: string,
): Promise<Run> {
  const argvFile = await Deno.makeTempFile({ prefix: "neat-gitleaks-argv-" });
  const out = await new Deno.Command("bash", {
    args: command === undefined ? [SCRIPT, "."] : ["-c", command],
    cwd,
    env: { ...env, STUB_ARGV_FILE: argvFile },
    clearEnv: false,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const recorded = (await Deno.readTextFile(argvFile)).trim();
  await Deno.remove(argvFile);
  return {
    code: out.code,
    stdout: new TextDecoder().decode(out.stdout),
    stderr: new TextDecoder().decode(out.stderr),
    argv: recorded === "" ? [] : recorded.split("\n"),
  };
}

const PERMS = { run: true, read: true, write: true, env: true } as const;

Deno.test({
  name:
    "gitleaks-scan.sh scans the pull-request commit range when it is reachable",
  permissions: PERMS,
  fn: async () => {
    const { dir, base, head } = await makeRepo();
    const stub = join(dir, "stub-gitleaks");
    await writeStub(stub);

    const run = await runScript(dir, {
      GITLEAKS_BIN: stub,
      BASE_SHA: base,
      HEAD_SHA: head,
    });

    assertEquals(run.code, 0, run.stderr);
    assertEquals(run.argv[0], "git");
    assert(
      run.argv.includes(
        `--log-opts=--diff-merges=first-parent ${base}..${head}`,
      ),
      `expected the PR range to be scanned, got: ${run.argv.join(" ")}`,
    );
    assert(
      run.argv.includes("--exit-code") && run.argv.includes("1"),
      `expected a leak to fail the scan, got: ${run.argv.join(" ")}`,
    );
    await Deno.remove(dir, { recursive: true });
  },
});

Deno.test({
  name:
    "gitleaks-scan.sh scans the whole tree when the base commit is unreachable",
  permissions: PERMS,
  fn: async () => {
    const { dir, head } = await makeRepo();
    const stub = join(dir, "stub-gitleaks");
    await writeStub(stub);

    // `gitleaks git --log-opts` exits 0 on a range git cannot resolve, so an
    // unreachable base must widen the scan rather than quietly scan nothing.
    const run = await runScript(dir, {
      GITLEAKS_BIN: stub,
      BASE_SHA: "0".repeat(40),
      HEAD_SHA: head,
    });

    assertEquals(run.code, 0, run.stderr);
    assertEquals(run.argv[0], "dir");
    assert(
      !run.argv.some((a) => a.startsWith("--log-opts=")),
      `expected no commit range, got: ${run.argv.join(" ")}`,
    );
    await Deno.remove(dir, { recursive: true });
  },
});

Deno.test({
  name:
    "gitleaks-scan.sh scans the whole tree when no commit range is supplied",
  permissions: PERMS,
  fn: async () => {
    // The workflow_dispatch path: no pull request, so no base/head shas.
    const { dir } = await makeRepo();
    const stub = join(dir, "stub-gitleaks");
    await writeStub(stub);

    const run = await runScript(dir, { GITLEAKS_BIN: stub });

    assertEquals(run.code, 0, run.stderr);
    assertEquals(run.argv[0], "dir");
    await Deno.remove(dir, { recursive: true });
  },
});

Deno.test({
  name: "gitleaks-scan.sh fails loud when the scanner reports a leak",
  permissions: PERMS,
  fn: async () => {
    const { dir, base, head } = await makeRepo();
    const stub = join(dir, "stub-gitleaks");
    await writeStub(stub);

    const run = await runScript(dir, {
      GITLEAKS_BIN: stub,
      BASE_SHA: base,
      HEAD_SHA: head,
      STUB_EXIT: "1",
    });

    assertEquals(run.code, 1, "a reported leak must fail the step");
    await Deno.remove(dir, { recursive: true });
  },
});

/**
 * A repository whose PR branch is merged into the mainline head. The merge
 * commit may carry a secret that exists only in the merge's own diff.
 */
async function makeMergeRepo(plant: boolean): Promise<
  { dir: string; mainline: string; merge: string }
> {
  const { dir, base, head: mainline } = await makeRepo();
  await sh(["git", "checkout", "-q", "-b", "pr", base], dir);
  await Deno.writeTextFile(join(dir, "c.txt"), "pr work\n");
  await sh(["git", "add", "-A"], dir);
  await sh(["git", "commit", "-qm", "pr"], dir);
  await sh(["git", "merge", "-q", "--no-ff", "--no-commit", mainline], dir);
  if (plant) {
    await Deno.writeTextFile(
      join(dir, "resolved.txt"),
      "PLANTED-LEAK-MARKER\n",
    );
  }
  await sh(["git", "add", "-A"], dir);
  await sh(["git", "commit", "-qm", "merge"], dir);
  return { dir, mainline, merge: await revParse(dir) };
}

Deno.test({
  name: "gitleaks-scan.sh finds a leak added in a merge commit (Issue #4402)",
  permissions: PERMS,
  fn: async () => {
    const stubDir = await Deno.makeTempDir({ prefix: "neat-gitleaks-stub-" });
    const stub = join(stubDir, "stub-gitleaks");
    await writeStub(stub, MERGE_AWARE_STUB_SOURCE);

    const planted = await makeMergeRepo(true);
    const clean = await makeMergeRepo(false);

    const leaked = await runScript(planted.dir, {
      GITLEAKS_BIN: stub,
      BASE_SHA: planted.mainline,
      HEAD_SHA: planted.merge,
    });
    const spotless = await runScript(clean.dir, {
      GITLEAKS_BIN: stub,
      BASE_SHA: clean.mainline,
      HEAD_SHA: clean.merge,
    });

    assertEquals(
      leaked.code,
      1,
      `a secret added in a merge must fail the scan: ${leaked.stderr}`,
    );
    assertEquals(spotless.code, 0, spotless.stderr);

    await Deno.remove(planted.dir, { recursive: true });
    await Deno.remove(clean.dir, { recursive: true });
    await Deno.remove(stubDir, { recursive: true });
  },
});

Deno.test({
  name: "gitleaks-scan.sh refuses an installed binary that is not executable",
  permissions: PERMS,
  fn: async () => {
    const { dir } = await makeRepo();
    const notABinary = join(dir, "not-executable");
    await Deno.writeTextFile(notABinary, "#!/usr/bin/env bash\n");

    const run = await runScript(dir, { GITLEAKS_BIN: notABinary });

    assert(run.code !== 0, "a non-executable scanner must fail the step");
    assertStringIncludes(run.stderr, "not executable");
    assertEquals(run.argv, []);
    await Deno.remove(dir, { recursive: true });
  },
});

/**
 * Publish a tarball holding the stub scanner at
 * `<served>/v<version>/<asset>`, and return its real SHA-256.
 */
async function publishStubRelease(
  version: string,
  asset: string,
): Promise<{ served: string; sha256: string }> {
  const served = await Deno.makeTempDir({ prefix: "neat-gitleaks-release-" });
  const stage = join(served, "stage");
  await Deno.mkdir(stage);
  await writeStub(join(stage, "gitleaks"));
  const releaseDir = join(served, `v${version}`);
  await Deno.mkdir(releaseDir);
  await sh(["tar", "-czf", join(releaseDir, asset), "gitleaks"], stage);

  const bytes = await Deno.readFile(join(releaseDir, asset));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return { served, sha256 };
}

Deno.test({
  name: "gitleaks-scan.sh downloads and runs a release whose checksum matches",
  permissions: PERMS,
  fn: async () => {
    const version = "9.9.9";
    const asset = "gitleaks_9.9.9_test.tar.gz";
    const { served, sha256 } = await publishStubRelease(version, asset);
    const { dir } = await makeRepo();

    const run = await runScript(dir, {
      GITLEAKS_VERSION: version,
      GITLEAKS_ASSET: asset,
      GITLEAKS_SHA256: sha256,
      GITLEAKS_BASE_URL: `file://${served}`,
    });

    assertEquals(run.code, 0, run.stderr);
    assertEquals(run.argv[0], "dir");
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(served, { recursive: true });
  },
});

Deno.test({
  name:
    "gitleaks-scan.sh refuses to run a release whose checksum does not match",
  permissions: PERMS,
  fn: async () => {
    const version = "9.9.9";
    const asset = "gitleaks_9.9.9_test.tar.gz";
    const { served } = await publishStubRelease(version, asset);
    const { dir } = await makeRepo();

    const run = await runScript(dir, {
      GITLEAKS_VERSION: version,
      GITLEAKS_ASSET: asset,
      GITLEAKS_SHA256: "f".repeat(64),
      GITLEAKS_BASE_URL: `file://${served}`,
    });

    assert(run.code !== 0, "a tampered download must fail the step");
    assertStringIncludes(run.stderr, "checksum mismatch");
    assertEquals(run.argv, [], "the unverified binary must never be executed");
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(served, { recursive: true });
  },
});

for (const plant of [false, true]) {
  Deno.test({
    name: `workflow CLI command scans 32 PR commits (${
      plant ? "removed leak" : "clean control"
    })`,
    permissions: PERMS,
    fn: async () => {
      const workflow = parse(
        await Deno.readTextFile(
          join(REPO_ROOT, ".github/workflows/quality.yml"),
        ),
      ) as {
        jobs: { quality: { steps: { run?: string }[] } };
      };
      const command = workflow.jobs.quality.steps.find((step) =>
        step.run?.includes("gitleaks-scan.sh")
      )?.run;
      assert(command !== undefined, "workflow must invoke the CLI scanner");
      const { dir, base } = await makeRepo();
      try {
        for (let commit = 2; commit <= 32; commit++) {
          // deno-lint-ignore no-await-in-loop -- Commits must be created in order.
          await Deno.writeTextFile(
            join(dir, "progress.txt"),
            `commit ${commit}\n`,
          );
          if (commit === 31 && plant) {
            // deno-lint-ignore no-await-in-loop -- Commits must be created in order.
            await Deno.writeTextFile(
              join(dir, "secret.txt"),
              "PLANTED-LEAK-MARKER\n",
            );
          }
          if (commit === 32 && plant) {
            // deno-lint-ignore no-await-in-loop -- Commits must be created in order.
            await Deno.remove(join(dir, "secret.txt"));
          }
          // deno-lint-ignore no-await-in-loop -- Commits must be created in order.
          await sh(["git", "add", "-A"], dir);
          // deno-lint-ignore no-await-in-loop -- Commits must be created in order.
          await sh(["git", "commit", "-qm", `PR commit ${commit}`], dir);
        }
        const head = await revParse(dir);
        await Deno.mkdir(join(dir, "scripts"));
        await Deno.copyFile(SCRIPT, join(dir, "scripts/gitleaks-scan.sh"));
        const stub = join(dir, "scanner");
        await writeStub(stub, MERGE_AWARE_STUB_SOURCE);
        const result = await runScript(dir, {
          GITLEAKS_BIN: stub,
          BASE_SHA: base,
          HEAD_SHA: head,
        }, command);
        assertEquals(result.code, plant ? 1 : 0, result.stderr);
        assertStringIncludes(result.stdout, `scanning ${base}..${head}`);
        assertEquals(
          await Deno.readTextFile(join(dir, "progress.txt")),
          "commit 32\n",
        );
        await assertRejects(
          () => Deno.stat(join(dir, "secret.txt")),
          Deno.errors.NotFound,
        );
      } finally {
        await Deno.remove(dir, { recursive: true });
      }
    },
  });
}

Deno.test({
  name: "gitleaks-scan.sh propagates scanner errors",
  permissions: PERMS,
  fn: async () => {
    const { dir, base, head } = await makeRepo();
    try {
      const stub = join(dir, "scanner");
      await writeStub(stub);
      const result = await runScript(dir, {
        GITLEAKS_BIN: stub,
        BASE_SHA: base,
        HEAD_SHA: head,
        STUB_EXIT: "2",
      });
      assertEquals(result.code, 2);
      assertEquals(result.argv[0], "git");
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});
