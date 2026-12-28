import { assert, assertEquals } from "@std/assert";
import { parse as parseYaml } from "@std/yaml";

/**
 * Issue #4467 — the `neat-ai` crate carries the package's version, so a library
 * and the package that opens it can be matched by number. `deno.json` holds the
 * version; `update-package-version.yml` copies it to the crate.
 */

const WORKFLOW = ".github/workflows/update-package-version.yml";
const STEP = "Give the Rust crate the same version";
const FILES = ["deno.json", "neat-ai/Cargo.toml", "Cargo.lock"];

interface Workflow {
  jobs: Record<string, { steps?: { name?: string; run?: string }[] }>;
}

/** The version each file gives, in the order of {@link FILES}. */
async function versions(root: string): Promise<(string | undefined)[]> {
  const [deno, manifest, lock] = await Promise.all(
    FILES.map((file) => Deno.readTextFile(`${root}/${file}`)),
  );
  return [
    JSON.parse(deno).version,
    manifest.match(/^version = "(.*)"$/m)?.[1],
    lock.match(/^name = "neat-ai"\nversion = "(.*)"$/m)?.[1],
  ];
}

Deno.test("the neat-ai crate has the package's version", async () => {
  const [deno, manifest, lock] = await versions(".");
  assertEquals(manifest, deno, "neat-ai/Cargo.toml");
  assertEquals(lock, deno, "Cargo.lock");
});

Deno.test("the version job gives the crate a raised version and nothing else", async () => {
  const workflow = parseYaml(await Deno.readTextFile(WORKFLOW)) as Workflow;
  const run = Object.values(workflow.jobs).flatMap((job) => job.steps ?? [])
    .find((step) => step.name === STEP)?.run;
  assert(run, `${WORKFLOW} has no step named "${STEP}"`);

  const root = await Deno.makeTempDir({ prefix: "neat-crate-version-" });
  try {
    await Deno.mkdir(`${root}/neat-ai`);
    await Promise.all(
      FILES.map((file) => Deno.copyFile(file, `${root}/${file}`)),
    );
    const [current] = await versions(root);
    const text = await Deno.readTextFile(`${root}/deno.json`);
    await Deno.writeTextFile(
      `${root}/deno.json`,
      text.replace(`"version": "${current}"`, '"version": "987.65.43"'),
    );

    const { code, stderr } = await new Deno.Command("bash", {
      args: ["-c", run],
      cwd: root,
      stderr: "piped",
    }).output();
    assertEquals(code, 0, new TextDecoder().decode(stderr));
    assertEquals(await versions(root), ["987.65.43", "987.65.43", "987.65.43"]);

    await Promise.all(
      FILES.slice(1).map(async (file) => {
        const before = (await Deno.readTextFile(file)).split("\n");
        const after = (await Deno.readTextFile(`${root}/${file}`)).split("\n");
        assertEquals(after.length, before.length, file);
        const changed = after.filter((line, i) => line !== before[i]);
        assertEquals(changed, ['version = "987.65.43"'], file);
      }),
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
