/**
 * NEAT-AI-core#1105: this repository's bot jobs commit and push through core's
 * `bot-push` action, and not through steps of their own.
 *
 * Core's `tests/scripts/bot_push_action.bats` runs that action against real
 * repositories: a refused push or an unreachable GitHub fails the job (Issue
 * #4375), and the token is in no argument, output or git file (Issues #4400 and
 * #4401). What is left to hold here is how the two workflows call it.
 */

import { assertEquals, assertMatch } from "@std/assert";
import { dirname, fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const WORKFLOWS_DIR = fromFileUrl(
  new URL("../../.github/workflows/", import.meta.url),
);
const ACTION = "stSoftwareAU/NEAT-AI-core/.github/actions/bot-push@";
const CLIENT_ID = "${{ secrets.ACTIONS_PUSH_APP_CLIENT_ID }}";
const PRIVATE_KEY = "${{ secrets.ACTIONS_PUSH_APP_PRIVATE_KEY }}";

interface Step {
  if?: string;
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}

interface Workflow {
  on?: Record<string, unknown>;
  jobs?: Record<string, { steps?: Step[] }>;
}

function readWorkflow(file: string): Workflow {
  return parse(Deno.readTextFileSync(join(WORKFLOWS_DIR, file))) as Workflow;
}

function stepsOf(workflow: Workflow, job: string): Step[] {
  return workflow.jobs?.[job]?.steps ?? [];
}

/** The inputs of the one step in `job` that calls core's push. */
function botPush(file: string, job: string): Record<string, string> {
  const calls = stepsOf(readWorkflow(file), job).filter((step) =>
    step.uses?.startsWith(ACTION)
  );
  assertEquals(calls.length, 1, `${file} ${job} must push once`);
  assertMatch(calls[0].uses ?? "", /@[0-9a-f]{40}$/);
  return calls[0].with as Record<string, string>;
}

function words(text: string): string[] {
  return text.trim().split(/\s+/);
}

Deno.test("no workflow commits or pushes with git itself (NEAT-AI-core#1105)", () => {
  const offenders: string[] = [];
  for (const entry of Deno.readDirSync(WORKFLOWS_DIR)) {
    if (!/\.ya?ml$/.test(entry.name)) continue;
    for (const job of Object.values(readWorkflow(entry.name).jobs ?? {})) {
      for (const step of job.steps ?? []) {
        const script = (step.run ?? "").replaceAll(/^\s*#.*$/gm, "");
        if (/\bgit\b[^\n]*\bcommit\b|\bpush\s+origin\b/.test(script)) {
          offenders.push(`${entry.name}: ${step.name}`);
        }
      }
    }
  }
  assertEquals(offenders, []);
});

// GitHub gives no Actions secret to a run that Dependabot starts, and checkout
// fails on an empty `token`. Core's push leaves the change out of such a run.
Deno.test("no pull request checkout needs a stored secret, so Dependabot's runs pass", () => {
  const offenders: string[] = [];
  for (const entry of Deno.readDirSync(WORKFLOWS_DIR)) {
    if (!/\.ya?ml$/.test(entry.name)) continue;
    const workflow = readWorkflow(entry.name);
    if (!("pull_request" in (workflow.on ?? {}))) continue;
    for (const job of Object.values(workflow.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (
          step.uses?.startsWith("actions/checkout@") &&
          /secrets\./.test(String(step.with?.token ?? ""))
        ) {
          offenders.push(`${entry.name}: ${step.name}`);
        }
      }
    }
  }
  assertEquals(offenders, []);
});

Deno.test("the version bump commits each file that it writes (NEAT-AI-core#1105)", () => {
  const file = "update-package-version.yml";
  const push = botPush(file, "update-version");
  assertEquals(push["app-client-id"], CLIENT_ID);
  assertEquals(push["app-private-key"], PRIVATE_KEY);
  assertEquals(push["push-pat"], undefined);
  assertEquals(push["allow-github-token"], "false");
  assertEquals(push["branch"], "${{ github.head_ref }}");
  assertEquals(
    words(push["add-paths"]).toSorted(),
    ["Cargo.lock", "deno.json", "neat-ai/Cargo.toml"],
  );
  // A bump that is only pushed on a condition could be left out in silence.
  const steps = stepsOf(readWorkflow(file), "update-version");
  const at = steps.findIndex((step) => step.uses?.startsWith(ACTION));
  assertEquals(steps[at].if, undefined, "the push must always run");
  // Only the report of a failed push may follow it.
  const after = steps.slice(at + 1);
  assertEquals(after.length, 1, "the push must be the last step that works");
  assertMatch(after[0].if ?? "", /^failure\(\)[^|]*$/);
  assertMatch(after[0].run ?? "", /ACTIONS_PUSH_APP_CLIENT_ID/);
  assertMatch(after[0].run ?? "", /ACTIONS_PUSH_APP_PRIVATE_KEY/);
});

Deno.test("the fmt and lint fixes reach the push as the patch it looks for (NEAT-AI-core#1105)", () => {
  const push = botPush("quality.yml", "push-fixes");
  assertEquals(push["app-client-id"], CLIENT_ID);
  assertEquals(push["app-private-key"], PRIVATE_KEY);
  assertEquals(push["push-pat"], undefined);
  assertEquals(push["allow-github-token"], "false");
  assertEquals(
    push["branch"],
    "${{ steps.branch_setup.outputs.branch_name }}",
  );

  const upload = stepsOf(readWorkflow("quality.yml"), "quality").find((step) =>
    step.uses?.startsWith("actions/upload-artifact@")
  );
  assertEquals(upload?.with?.name, push["patch-artifact"]);
  assertMatch(String(upload?.with?.path), /\/change\.patch$/);
});

Deno.test("the fmt and lint fixes of every kind of file are kept (NEAT-AI-core#1105)", async () => {
  const patterns = words(botPush("quality.yml", "push-fixes")["add-paths"]);
  const files = [
    "mod.ts",
    "src/deep/er/file.ts",
    "docs/assets/site.js",
    "deno.json",
    "docs/README.md",
    ".github/workflows/quality.yml",
    ".github/workflows/coverage.yaml",
    "docs/index.html",
    "scripts/run.sh",
  ];
  const dir = await Deno.makeTempDir({ prefix: "bot-push-paths-" });
  const git = async (...args: string[]): Promise<string> => {
    const { code, stdout, stderr } = await new Deno.Command("git", {
      args: ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"]
        .concat(args),
      cwd: dir,
    }).output();
    assertEquals(code, 0, new TextDecoder().decode(stderr));
    return new TextDecoder().decode(stdout);
  };
  const write = async (text: string) => {
    const all = [...files, "wasm_activation/pkg/bundle.wasm"];
    await Promise.all(all.map(async (file) => {
      const path = join(dir, file);
      await Deno.mkdir(dirname(path), { recursive: true });
      await Deno.writeTextFile(path, text);
    }));
    await git("add", "--all");
  };
  try {
    await git("init", "--quiet");
    await write("before\n");
    await git("commit", "--quiet", "--message", "before");
    await write("after\n");
    const patch = join(dir, ".git", "change.patch");
    await git("diff", "--cached", "--binary", `--output=${patch}`);
    await git("reset", "--quiet", "--hard");

    // As core's action applies it.
    const include = patterns.map((pattern) => `--include=${pattern}`);
    await git("apply", "--index", ...include, patch);

    const applied = (await git("diff", "--cached", "--name-only")).trim();
    assertEquals(applied.split("\n").toSorted(), files.toSorted());
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
