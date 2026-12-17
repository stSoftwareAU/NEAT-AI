/**
 * Deno migration phase 0 ("freeze") — every CI job installs the same exact
 * Deno, read from the repository-root `.deno-version` file.
 *
 * `deno-version: v2.x` let each run pick up whatever Deno 2 release was newest,
 * so two runs of the same commit could build with different toolchains. The
 * pin now lives in one file that hosts read too, so moving to a new Deno is a
 * one-line change.
 *
 * These are "what" tests: they parse the committed YAML of every workflow and
 * every local composite action, find each `denoland/setup-deno` step, and
 * assert on its inputs.
 */

import { assert, assertEquals, assertMatch } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const WORKFLOWS_DIR = join(REPO_ROOT, ".github/workflows");
const ACTIONS_DIR = join(REPO_ROOT, ".github/actions");
const VERSION_FILE = ".deno-version";

interface Step {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
}

interface SetupDenoStep {
  file: string;
  /** Job id for a workflow step; undefined inside a composite action. */
  job?: string;
  index: number;
  steps: Step[];
}

function isSetupDeno(step: Step): boolean {
  return typeof step.uses === "string" &&
    step.uses.startsWith("denoland/setup-deno@");
}

function isCheckout(step: Step): boolean {
  return typeof step.uses === "string" &&
    step.uses.startsWith("actions/checkout@");
}

async function yamlFiles(): Promise<string[]> {
  const candidates: string[] = [];
  for await (const entry of Deno.readDir(WORKFLOWS_DIR)) {
    if (entry.isFile && /\.ya?ml$/.test(entry.name)) {
      candidates.push(join(WORKFLOWS_DIR, entry.name));
    }
  }
  for await (const entry of Deno.readDir(ACTIONS_DIR)) {
    if (!entry.isDirectory) continue;
    candidates.push(
      join(ACTIONS_DIR, entry.name, "action.yml"),
      join(ACTIONS_DIR, entry.name, "action.yaml"),
    );
  }
  const isFile = await Promise.all(
    candidates.map((path) =>
      Deno.stat(path).then((s) => s.isFile, () => false)
    ),
  );
  return candidates.filter((_, i) => isFile[i]).sort();
}

async function setupDenoSteps(): Promise<SetupDenoStep[]> {
  const files = await yamlFiles();
  const sources = await Promise.all(files.map((p) => Deno.readTextFile(p)));
  const found: SetupDenoStep[] = [];
  files.forEach((path, i) => {
    const file = path.slice(REPO_ROOT.length);
    const doc = parse(sources[i]) as {
      jobs?: Record<string, { steps?: Step[] }>;
      runs?: { steps?: Step[] };
    };
    const groups: { job?: string; steps: Step[] }[] = [];
    if (doc?.runs?.steps) groups.push({ steps: doc.runs.steps });
    for (const [job, body] of Object.entries(doc?.jobs ?? {})) {
      if (body?.steps) groups.push({ job, steps: body.steps });
    }
    for (const { job, steps } of groups) {
      steps.forEach((step, index) => {
        if (isSetupDeno(step)) found.push({ file, job, index, steps });
      });
    }
  });
  return found;
}

function label({ file, job }: SetupDenoStep): string {
  return job === undefined ? file : `${file} job "${job}"`;
}

Deno.test(".deno-version pins one exact Deno 2.9.x release", async () => {
  const text = await Deno.readTextFile(join(REPO_ROOT, VERSION_FILE));
  assertMatch(
    text,
    /^2\.9\.\d+\n$/,
    `${VERSION_FILE} must hold one exact 2.9.x version and a newline`,
  );
});

Deno.test("every setup-deno step reads the version from .deno-version", async () => {
  const steps = await setupDenoSteps();
  assert(steps.length > 0, "expected at least one denoland/setup-deno step");
  for (const found of steps) {
    const inputs = found.steps[found.index].with ?? {};
    assertEquals(
      inputs["deno-version-file"],
      VERSION_FILE,
      `${
        label(found)
      }: setup-deno must use \`deno-version-file: ${VERSION_FILE}\``,
    );
    assert(
      !("deno-version" in inputs),
      `${
        label(found)
      }: setup-deno must not set \`deno-version:\` — the pin lives in ${VERSION_FILE}`,
    );
  }
});

Deno.test("every workflow job checks out before setup-deno reads .deno-version", async () => {
  // Composite actions are exempt: a local `uses: ./…` action is loaded from
  // the workspace, so its caller has necessarily checked out already.
  for (const found of await setupDenoSteps()) {
    if (found.job === undefined) continue;
    const checkoutAt = found.steps.findIndex(isCheckout);
    assert(
      checkoutAt >= 0 && checkoutAt < found.index,
      `${
        label(found)
      }: actions/checkout must run before setup-deno, or ${VERSION_FILE} is missing`,
    );
  }
});
