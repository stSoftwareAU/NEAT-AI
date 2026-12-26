/** Execute quality.yml's authentication boundary with synthetic credentials. */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { parse } from "@std/yaml";

const token = "synthetic-quality-push-credential";
const encoded = btoa(`x-access-token:${token}`);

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

    // Ubuntu's -w0 means unwrapped output; BSD base64 has no -w option.
    await Deno.writeTextFile(
      join(bin, "base64"),
      "#!/bin/sh\n/usr/bin/base64 | tr -d '\\r\\n'\n",
      { mode: 0o755 },
    );
    // Inspect the header with real Git, then push to an isolated local remote.
    await Deno.writeTextFile(
      join(bin, "git"),
      `#!/usr/bin/env bash
set -euo pipefail
options=()
for arg in "$@"; do
  if [[ "$arg" == push ]]; then break; fi
  options+=("$arg")
done
header=$("$REAL_GIT" "${"${options[@]}"}" config --get http.https://github.com/.extraheader)
if [[ "$header" != "$EXPECTED_HEADER" ]]; then
  echo 'authentication rejected' >&2
  exit 42
fi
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
        EXPECTED_HEADER: `AUTHORIZATION: basic ${encoded}`,
        GITHUB_OUTPUT: join(dir, "output"),
        GITHUB_ENV: join(dir, "environment"),
      },
      stdin: "null",
    }).output();
    const output = decoder.decode(result.stdout) +
      decoder.decode(result.stderr);
    const leaks: string[] = [];
    const sensitive = [token, encoded, btoa(token)];
    if (sensitive.some((value) => output.includes(value))) leaks.push("output");
    const persisted = await Promise.all([
      join(repo, ".git/config"),
      join(dir, ".gitconfig"),
      join(dir, "output"),
      join(dir, "environment"),
    ].map(async (path) => {
      try {
        return await Deno.readTextFile(path);
      } catch (error) {
        if (!(error instanceof Deno.errors.NotFound)) throw error;
        return "";
      }
    }));
    for (const content of persisted) {
      if (sensitive.some((value) => content.includes(value))) {
        leaks.push("persisted credential");
      }
    }
    // The workflow uploads a git diff patch from the unprivileged job.
    const patch = await git(["diff", "--binary"], repo);
    if (sensitive.some((value) => patch.includes(value))) leaks.push("patch");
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
});

for (
  const [name, suffix, expected] of [
    ["patch artefact", 'printf "%s" "$GH_PAT" >> fixture.txt', "patch"],
    ["encoded output", 'printf "%s" "$AUTH_HEADER"', "output"],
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
