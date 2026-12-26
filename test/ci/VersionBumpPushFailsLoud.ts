/**
 * Issue #4375 — the "Push Version Update" step of `update-package-version.yml`
 * must fail when the push fails.
 *
 * The step used to end with `push origin || echo "Push failed ..."`, so a push
 * race, a revoked `ACTIONS_PUSH` token or a network error exited 0 and the
 * required `update-version` check stayed green with no bump pushed, letting the
 * PR merge at the base branch's version.
 *
 * Issue #4401 — the PAT reaches git only through the credential helper: never
 * in git's arguments, the step's output or git config, raw or base64-encoded.
 *
 * These tests execute the committed run block under `bash` with stub `git` and
 * `gh` binaries on `PATH`, and assert on the exit code, the output, the
 * arguments `git` actually received and the credential git would have sent.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const WORKFLOW = ".github/workflows/update-package-version.yml";
const STEP_NAME = "Push Version Update";

const PAT = "fake-pat";
const BASIC = btoa(`x-access-token:${PAT}`);

interface Step {
  name?: string;
  run?: string;
  env?: Record<string, string>;
}

interface Workflow {
  jobs?: Record<string, { steps?: Step[] }>;
}

/** The `run:` script and `env:` map of the push step, as committed. */
async function pushStep(): Promise<
  { run: string; env: Record<string, string> }
> {
  const wf = parse(
    await Deno.readTextFile(join(REPO_ROOT, WORKFLOW)),
  ) as Workflow;
  for (const job of Object.values(wf.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      if (step.name !== STEP_NAME) continue;
      assert(
        typeof step.run === "string",
        `${WORKFLOW} step "${STEP_NAME}" has no run: block`,
      );
      return { run: step.run, env: step.env ?? {} };
    }
  }
  throw new Error(`${WORKFLOW} has no step named "${STEP_NAME}"`);
}

/**
 * Records the arguments of a push and asks the real git which credential it
 * would send, to github.com and to another host, with the options given before
 * `push`. Anything other than a push
 * is handed to the real git. Stripping the first `PATH` entry skips this stub
 * but keeps the `gh` stub.
 */
const GIT_STUB = [
  "#!/usr/bin/env bash",
  "set -uo pipefail",
  "options=()",
  "is_push=0",
  'for arg in "$@"; do',
  '  if [[ "$arg" == "push" ]]; then',
  "    is_push=1",
  "    break",
  "  fi",
  '  options+=("$arg")',
  "done",
  'if [[ "$is_push" == "0" ]]; then',
  '  PATH="${PATH#*:}" exec git "$@"',
  "fi",
  'printf \'%s\\n\' "$@" >> "$STUB_GIT_ARGS"',
  "printf 'protocol=https\\nhost=github.com\\n\\n' |",
  '  PATH="${PATH#*:}" git ${options[@]+"${options[@]}"} credential fill \\',
  '  > "$STUB_CREDENTIAL" 2>/dev/null || true',
  "printf 'protocol=https\\nhost=example.com\\n\\n' |",
  '  PATH="${PATH#*:}" git ${options[@]+"${options[@]}"} credential fill \\',
  '  > "$STUB_OTHER_CREDENTIAL" 2>/dev/null || true',
  'if [[ "$STUB_GIT_EXIT" != "0" ]]; then',
  "  echo 'remote: Permission to stSoftwareAU/NEAT-AI.git denied to github-actions[bot].' >&2",
  "  echo \"fatal: unable to access 'https://github.com/stSoftwareAU/NEAT-AI.git/': The requested URL returned error: 403\" >&2",
  '  exit "$STUB_GIT_EXIT"',
  "fi",
  "exit 0",
  "",
].join("\n");

/**
 * Mirrors the contract of `gh auth git-credential` as observed on gh 2.108.0:
 * https://github.com/cli/cli/blob/v2.108.0/pkg/cmd/auth/gitcredential/helper.go
 */
const GH_STUB = [
  "#!/usr/bin/env bash",
  "set -uo pipefail",
  'case "$*" in',
  '  "auth git-credential get")',
  '    [[ -n "${GH_TOKEN:-}" ]] || exit 1',
  "    cat > /dev/null",
  "    printf 'protocol=https\\nhost=github.com\\nusername=x-access-token\\npassword=%s\\n' \"$GH_TOKEN\"",
  "    ;;",
  '  "auth git-credential store" | "auth git-credential erase")',
  "    cat > /dev/null",
  "    ;;",
  "  *)",
  '    echo "gh stub: unexpected arguments: $*" >&2',
  "    exit 2",
  "    ;;",
  "esac",
  "",
].join("\n");

interface PushResult {
  code: number;
  stdout: string;
  stderr: string;
  /** One line per argument `git push` received. */
  gitArgs: string[];
  /** What `git credential fill` answered for the push, or "". */
  credential: string;
  /** What it answered for a host other than github.com, or "". */
  otherHostCredential: string;
  /** Each place the PAT appears, raw or base64-encoded. */
  leaks: string[];
}

/** The file's text, or "" when it does not exist. */
async function readIfPresent(path: string): Promise<string> {
  try {
    return await Deno.readTextFile(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return "";
    throw error;
  }
}

async function runPushStep(
  gitExit: number,
  suffix = "",
): Promise<PushResult> {
  const step = await pushStep();
  const stepEnv: Record<string, string> = {};
  for (const [name, value] of Object.entries(step.env)) {
    if (value !== "${{ secrets.ACTIONS_PUSH }}") {
      throw new Error(`unexpected env entry on the push step: ${name}`);
    }
    stepEnv[name] = PAT;
  }

  const dir = await Deno.makeTempDir({ prefix: "issue4375-" });
  try {
    const gitBin = join(dir, "git-bin");
    const ghBin = join(dir, "gh-bin");
    await Deno.mkdir(gitBin);
    await Deno.mkdir(ghBin);
    await Deno.writeTextFile(join(gitBin, "git"), GIT_STUB);
    await Deno.writeTextFile(join(ghBin, "gh"), GH_STUB);
    await Deno.chmod(join(gitBin, "git"), 0o755);
    await Deno.chmod(join(ghBin, "gh"), 0o755);
    const gitArgsPath = join(dir, "git_args");
    const credentialPath = join(dir, "credential");
    const otherCredentialPath = join(dir, "other_credential");
    await Deno.writeTextFile(gitArgsPath, "");

    const path = Deno.env.get("PATH") ?? "/usr/bin:/bin";
    const baseEnv = { HOME: dir, GIT_CONFIG_NOSYSTEM: "1" };
    const init = await new Deno.Command("git", {
      args: ["init", "-q", "repo"],
      cwd: dir,
      clearEnv: true,
      env: { ...baseEnv, PATH: path },
      stdout: "null",
      stderr: "piped",
    }).output();
    assertEquals(init.code, 0, new TextDecoder().decode(init.stderr));
    const repo = join(dir, "repo");

    const output = await new Deno.Command("bash", {
      args: ["-c", `${step.run}\n${suffix}`],
      cwd: repo,
      clearEnv: true,
      env: {
        ...stepEnv,
        ...baseEnv,
        PATH: `${gitBin}:${ghBin}:${path}`,
        GIT_TERMINAL_PROMPT: "0",
        STUB_GIT_EXIT: String(gitExit),
        STUB_GIT_ARGS: gitArgsPath,
        STUB_CREDENTIAL: credentialPath,
        STUB_OTHER_CREDENTIAL: otherCredentialPath,
      },
      stdout: "piped",
      stderr: "piped",
    }).output();

    const stdout = new TextDecoder().decode(output.stdout);
    const stderr = new TextDecoder().decode(output.stderr);
    const argsText = await Deno.readTextFile(gitArgsPath);
    const gitConfig = await Deno.readTextFile(join(repo, ".git", "config")) +
      await readIfPresent(join(dir, ".gitconfig"));

    const places: [string, string][] = [
      ["git arguments", argsText],
      ["step output", `${stdout}\n${stderr}`],
      ["git config", gitConfig],
    ];
    const secrets = [PAT, BASIC, btoa(PAT)];
    return {
      code: output.code,
      stdout,
      stderr,
      gitArgs: argsText === "" ? [] : argsText.replace(/\n$/, "").split("\n"),
      credential: await readIfPresent(credentialPath),
      otherHostCredential: await readIfPresent(otherCredentialPath),
      leaks: places
        .filter(([, text]) => secrets.some((secret) => text.includes(secret)))
        .map(([place]) => place),
    };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test(
  "update-package-version push step fails when the push fails (Issue #4375)",
  async () => {
    const result = await runPushStep(1);
    assert(result.code !== 0, "a failed push must fail the step");
    assertStringIncludes(result.stderr, "::error::");
    assertStringIncludes(
      result.stderr,
      "The requested URL returned error: 403",
    );
    // Positive control: the push was actually reached.
    assert(result.gitArgs.includes("push"), result.gitArgs.join(" "));
    assert(result.gitArgs.includes("origin"), result.gitArgs.join(" "));
  },
);

Deno.test(
  "update-package-version push step succeeds and pushes to origin (Issue #4375)",
  async () => {
    const result = await runPushStep(0);
    assertEquals(result.code, 0, result.stderr);
    assert(
      !result.stderr.includes("::error::"),
      "a successful push must not report an error",
    );
    assertEquals(result.gitArgs.slice(-2), ["push", "origin"]);
  },
);

Deno.test(
  "update-package-version push step gives git the PAT only through the credential helper (Issue #4401)",
  async () => {
    const result = await runPushStep(0);
    assertEquals(result.code, 0, result.stderr);
    assertEquals(result.leaks, []);
    const lines = result.credential.split("\n");
    assert(lines.includes("username=x-access-token"), result.credential);
    assert(lines.includes("password=fake-pat"), result.credential);
    assertEquals(result.otherHostCredential, "");

    const failed = await runPushStep(1);
    // Positive control: the failing push was reached.
    assertEquals(failed.gitArgs.slice(-2), ["push", "origin"]);
    assertEquals(failed.leaks, []);
  },
);

/** Controls: each deliberate leak appended to the step must be detected. */
const LEAK_CONTROLS = [
  {
    name: "encoded output",
    suffix: `printf 'x-access-token:%s' "$GH_PAT" | base64`,
    leak: "step output",
  },
  {
    name: "auth header argument",
    suffix:
      `git -c http.https://github.com/.extraheader="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GH_PAT" | base64)" push origin`,
    leak: "git arguments",
  },
  {
    name: "persisted config",
    suffix: `git config credential.token "$GH_PAT"`,
    leak: "git config",
  },
];

for (const control of LEAK_CONTROLS) {
  Deno.test(
    `update-package-version push step harness detects a leak by ${control.name} (Issue #4401)`,
    async () => {
      const result = await runPushStep(0, control.suffix);
      assertEquals(result.code, 0, result.stderr);
      assertEquals(result.leaks, [control.leak]);
    },
  );
}
