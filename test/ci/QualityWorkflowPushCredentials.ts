/** Execute quality.yml's authentication boundary with synthetic credentials. */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { parse } from "@std/yaml";

const token = "synthetic-quality-push-credential";

async function pushRun(): Promise<string> {
  const workflow = parse(
    await Deno.readTextFile(
      new URL("../../.github/workflows/quality.yml", import.meta.url),
    ),
  ) as {
    jobs: { "push-fixes": { steps: { name: string; run?: string }[] } };
  };
  const step = workflow.jobs["push-fixes"].steps.find((step) =>
    step.name === "Push Changes"
  );
  assert(step?.run, "Push Changes must have an executable run block");
  return step.run;
}

/** Every form of `credential` that must not be emitted or persisted. */
function sensitiveForms(credential: string): string[] {
  return [
    credential,
    btoa(`x-access-token:${credential}`),
    btoa(credential),
  ];
}

async function exercisePush(run: string, credential = token) {
  const dir = await Deno.makeTempDir({ prefix: "quality-push-" });
  const decoder = new TextDecoder();
  try {
    const bin = join(dir, "bin");
    const repo = join(dir, "repo");
    const remote = join(dir, "remote.git");
    await Deno.mkdir(bin);
    const env = {
      PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    };
    const gitPath = await new Deno.Command("which", {
      args: ["git"],
      clearEnv: true,
      env,
      stdin: "null",
    }).output();
    assertEquals(gitPath.code, 0);
    const realGit = decoder.decode(gitPath.stdout).trim();
    const git = async (args: string[], cwd = dir) => {
      const result = await new Deno.Command(realGit, {
        args,
        cwd,
        clearEnv: true,
        env,
        stdin: "null",
      }).output();
      assertEquals(result.code, 0, decoder.decode(result.stderr));
      return decoder.decode(result.stdout).trim();
    };
    await git(["init", "--bare", remote]);
    await git(["init", "-b", "test-push", repo]);
    await Deno.writeTextFile(join(repo, "fixture.txt"), "public fixture\n");
    await git(["add", "fixture.txt"], repo);
    await git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "fixture",
    ], repo);
    await git(["remote", "add", "origin", remote], repo);
    const expectedRef = await git(["rev-parse", "HEAD"], repo);

    // A store helper persists whatever git approves unless the step drops it.
    await Deno.writeTextFile(
      join(dir, ".gitconfig"),
      "[credential]\n\thelper = store\n",
    );
    // For a push, real git says which credential it would send to github.com,
    // then approves it as it does after a successful HTTPS authentication.
    // The push itself goes to the isolated local remote.
    await Deno.writeTextFile(
      join(bin, "git"),
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$@" >> "$GIT_ARGUMENTS"
options=()
is_push=0
for arg in "$@"; do
  if [[ "$arg" == push ]]; then is_push=1; break; fi
  options+=("$arg")
done
if (( ! is_push )); then exec "$REAL_GIT" "$@"; fi
fill() {
  printf 'protocol=https\\nhost=%s\\n\\n' "$1" |
    "$REAL_GIT" "${"${options[@]}"}" credential fill
}
other=$(fill example.invalid 2>/dev/null || true)
if [[ "$other" == *"$GH_PAT"* ]]; then
  echo 'credential offered to another host' >&2
  exit 43
fi
filled=$(fill github.com)
if ! grep -qx 'username=x-access-token' <<<"$filled" ||
  ! grep -qxF "password=$EXPECTED_PASSWORD" <<<"$filled"; then
  echo 'authentication rejected' >&2
  exit 42
fi
"$REAL_GIT" "${"${options[@]}"}" credential approve <<<"$filled"
"$REAL_GIT" "$@"
`,
      { mode: 0o755 },
    );
    const result = await new Deno.Command("bash", {
      args: ["-c", run],
      cwd: repo,
      clearEnv: true,
      env: {
        ...env,
        PATH: `${bin}:${env.PATH}`,
        REAL_GIT: realGit,
        GH_PAT: credential,
        BRANCH_NAME: "test-push",
        EXPECTED_PASSWORD: token,
        GIT_ARGUMENTS: join(dir, "arguments"),
        GITHUB_OUTPUT: join(dir, "output"),
        GITHUB_ENV: join(dir, "environment"),
      },
      stdin: "null",
    }).output();
    const output = decoder.decode(result.stdout) +
      decoder.decode(result.stderr);
    const leaks: string[] = [];
    const sensitive = sensitiveForms(credential);
    const leaked = (text: string) =>
      sensitive.some((value) => text.includes(value));
    if (leaked(output)) leaks.push("output");
    const read = async (name: string) => {
      try {
        return await Deno.readTextFile(join(dir, name));
      } catch (error) {
        if (!(error instanceof Deno.errors.NotFound)) throw error;
        return "";
      }
    };
    if (leaked(await read("arguments"))) leaks.push("git arguments");
    const persisted = await Promise.all([
      "repo/.git/config",
      ".gitconfig",
      ".git-credentials",
      "output",
      "environment",
    ].map(read));
    if (persisted.some(leaked)) leaks.push("persisted credential");
    // The workflow uploads a git diff patch from the unprivileged job.
    const patch = await git(["diff", "--binary"], repo);
    if (leaked(patch)) leaks.push("patch");
    const refs = await git([
      "--git-dir",
      remote,
      "for-each-ref",
      // cspell:ignore objectname
      "--format=%(objectname) %(refname)",
    ]);
    return { code: result.code, output, leaks, refs, expectedRef };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("quality push authenticates without emitting or persisting credentials", async () => {
  const result = await exercisePush(await pushRun());
  assertEquals(result.code, 0);
  assertEquals(result.leaks, []);
  assertEquals(result.refs, `${result.expectedRef} refs/heads/test-push`);
});

Deno.test("quality push rejects an incorrect credential", async () => {
  const result = await exercisePush(await pushRun(), "incorrect-credential");
  assertEquals(result.code, 42);
  assert(result.output.includes("authentication rejected"));
  assertEquals(result.leaks, []);
  assertEquals(result.refs, "");
});

Deno.test("credential validator detects a leak from a failed push", async () => {
  const result = await exercisePush(
    `trap 'printf "%s" "$GH_PAT"' EXIT\n${await pushRun()}`,
    "incorrect-credential",
  );
  assertEquals(result.code, 42);
  assertEquals(result.leaks, ["output"]);
});

/** The committed run block with `target` replaced, which must be present. */
async function weakenedRun(target: string, replacement: string) {
  const run = await pushRun();
  assert(run.includes(target), `run block no longer contains ${target}`);
  return run.replace(target, replacement);
}

Deno.test("credential validator detects a helper offered to any host", async () => {
  const result = await exercisePush(
    await weakenedRun(
      "credential.https://github.com/.helper=",
      "credential.helper=",
    ),
  );
  assertEquals(result.code, 43);
});

Deno.test("credential validator detects a configured helper storing the credential", async () => {
  const result = await exercisePush(
    await weakenedRun("-c credential.helper= ", ""),
  );
  assertEquals(result.leaks, ["persisted credential"]);
});

for (
  const [name, suffix, expected] of [
    ["patch artefact", 'printf "%s" "$GH_PAT" >> fixture.txt', "patch"],
    [
      "encoded output",
      `printf 'x-access-token:%s' "$GH_PAT" | base64 | tr -d '\\n'`,
      "output",
    ],
    [
      "git arguments",
      'git -c test.credential="$GH_PAT" version',
      "git arguments",
    ],
    [
      "local configuration",
      '"$REAL_GIT" config --local test.credential "$GH_PAT"',
      "persisted credential",
    ],
    [
      "Actions output",
      'printf "%s" "$GH_PAT" >> "$GITHUB_OUTPUT"',
      "persisted credential",
    ],
    [
      "Actions environment",
      'printf "%s" "$GH_PAT" >> "$GITHUB_ENV"',
      "persisted credential",
    ],
  ]
) {
  Deno.test(`credential validator detects leaks through ${name}`, async () => {
    const result = await exercisePush(`${await pushRun()}\n${suffix}`);
    assertEquals(result.code, 0);
    assertEquals(result.leaks, [expected]);
  });
}
