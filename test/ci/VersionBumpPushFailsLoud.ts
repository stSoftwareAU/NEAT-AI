/**
 * Issue #4375 — the "Push Version Update" step of `update-package-version.yml`
 * must fail when the push fails.
 *
 * The step used to end with `push origin || echo "Push failed ..."`, so a push
 * race, a revoked `ACTIONS_PUSH` token or a network error exited 0 and the
 * required `update-version` check stayed green with no bump pushed, letting the
 * PR merge at the base branch's version.
 *
 * These tests execute the committed run block under `bash` with stub `git` and
 * `base64` binaries on `PATH`, and assert on the exit code, the error output and
 * the arguments `git` actually received.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const WORKFLOW = ".github/workflows/update-package-version.yml";
const STEP_NAME = "Push Version Update";

interface Step {
  name?: string;
  run?: string;
}

interface Workflow {
  jobs?: Record<string, { steps?: Step[] }>;
}

/** The `run:` script of the push step, as committed. */
async function pushStepRunBlock(): Promise<string> {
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
      return step.run;
    }
  }
  throw new Error(`${WORKFLOW} has no step named "${STEP_NAME}"`);
}

interface PushResult {
  code: number;
  stderr: string;
  /** One line per argument `git` received. */
  gitArgs: string[];
}

async function runPushStep(gitExit: number): Promise<PushResult> {
  const run = await pushStepRunBlock();
  const dir = await Deno.makeTempDir({ prefix: "issue4375-" });
  try {
    const bin = join(dir, "bin");
    await Deno.mkdir(bin);
    const gitArgsPath = join(dir, "git_args");
    await Deno.writeTextFile(
      join(bin, "git"),
      "#!/usr/bin/env bash\n" +
        'printf \'%s\\n\' "$@" >> "$STUB_GIT_ARGS"\n' +
        'if [[ "$STUB_GIT_EXIT" != "0" ]]; then\n' +
        "  echo 'remote: Permission to stSoftwareAU/NEAT-AI.git denied to github-actions[bot].' >&2\n" +
        "  echo \"fatal: unable to access 'https://github.com/stSoftwareAU/NEAT-AI.git/': The requested URL returned error: 403\" >&2\n" +
        '  exit "$STUB_GIT_EXIT"\n' +
        "fi\n" +
        "exit 0\n",
    );
    // The step's `base64 -w0` is GNU-only; stubbing keeps the test portable.
    await Deno.writeTextFile(
      join(bin, "base64"),
      "#!/usr/bin/env bash\ncat > /dev/null\nprintf 'STUBB64'\n",
    );
    await Deno.chmod(join(bin, "git"), 0o755);
    await Deno.chmod(join(bin, "base64"), 0o755);
    await Deno.writeTextFile(gitArgsPath, "");

    const { code, stderr } = await new Deno.Command("bash", {
      args: ["-c", run],
      cwd: dir,
      clearEnv: true,
      env: {
        PATH: `${bin}:${Deno.env.get("PATH") ?? "/usr/bin:/bin"}`,
        HOME: dir,
        GH_PAT: "fake-pat",
        STUB_GIT_EXIT: String(gitExit),
        STUB_GIT_ARGS: gitArgsPath,
      },
      stdout: "null",
      stderr: "piped",
    }).output();

    const argsText = await Deno.readTextFile(gitArgsPath);
    return {
      code,
      stderr: new TextDecoder().decode(stderr),
      gitArgs: argsText === "" ? [] : argsText.replace(/\n$/, "").split("\n"),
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
  "update-package-version push step succeeds and pushes with the per-command auth header (Issue #4375)",
  async () => {
    const result = await runPushStep(0);
    assertEquals(result.code, 0, result.stderr);
    assert(
      !result.stderr.includes("::error::"),
      "a successful push must not report an error",
    );
    assertEquals(result.gitArgs, [
      "-c",
      "http.https://github.com/.extraheader=AUTHORIZATION: basic STUBB64",
      "push",
      "origin",
    ]);
  },
);
