import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";

const script =
  new URL("../../scripts/ci-docs-only.sh", import.meta.url).pathname;
const decoder = new TextDecoder();

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await new Deno.Command("git", {
    cwd,
    args,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(result.code, 0, decoder.decode(result.stderr));
  return decoder.decode(result.stdout).trim();
}

async function commit(cwd: string): Promise<string> {
  await git(cwd, "add", "--all");
  await git(
    cwd,
    "-c",
    "commit.gpgsign=false",
    "-c",
    "user.name=Detector test",
    "-c",
    "user.email=detector@example.invalid",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "fixture",
  );
  return await git(cwd, "rev-parse", "HEAD");
}

async function detect(
  cwd: string,
  base: string,
  head: string,
  event = "pull_request",
) {
  const output = join(cwd, "output");
  await Deno.writeTextFile(output, "");
  const result = await new Deno.Command("bash", {
    cwd,
    args: [script],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    env: {
      CI_EVENT_NAME: event,
      PR_BASE_SHA: base,
      PR_HEAD_SHA: head,
      GITHUB_OUTPUT: output,
      TMPDIR: cwd,
    },
  }).output();
  assertEquals(result.code, 0, decoder.decode(result.stderr));
  return {
    output: await Deno.readTextFile(output),
    stderr: decoder.decode(result.stderr),
  };
}

const cases = [
  { name: "Markdown addition", from: "new.md", expected: true },
  { name: "mixed changes", from: "new.md", extra: "code.ts", expected: false },
  { name: "deleted Markdown", from: "old.md", remove: true, expected: true },
  { name: "deleted code", from: "old.ts", remove: true, expected: false },
  { name: "Markdown rename", from: "old.md", to: "new.md", expected: true },
  {
    name: "code renamed to Markdown",
    from: "old.ts",
    to: "new.md",
    expected: false,
  },
  {
    name: "Markdown renamed to code",
    from: "old.md",
    to: "new.ts",
    expected: false,
  },
  {
    name: "unusual Markdown name",
    from: 'space \tline\nquote".md',
    expected: true,
  },
  {
    name: "newline hides code suffix",
    from: "fake.md\ncode.ts",
    expected: false,
  },
  { name: "uppercase extension", from: "new.MD", expected: false },
];

for (const c of cases) {
  Deno.test(`docs-only detector: ${c.name}`, async () => {
    const dir = await Deno.makeTempDir();
    try {
      await git(dir, "init", "--quiet");
      await Deno.writeTextFile(join(dir, "seed.md"), "seed");
      if (c.remove || c.to) {
        await Deno.writeTextFile(join(dir, c.from), "original");
      }
      const base = await commit(dir);
      if (c.remove) await Deno.remove(join(dir, c.from));
      else if (c.to) await git(dir, "mv", "--", c.from, c.to);
      else await Deno.writeTextFile(join(dir, c.from), "new");
      if (c.extra) await Deno.writeTextFile(join(dir, c.extra), "code");
      const head = await commit(dir);
      assertEquals(
        (await detect(dir, base, head)).output,
        `docs_only=${c.expected}\n`,
      );
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  });
}

Deno.test("docs-only detector: divergence compares PR changes from the merge base", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await git(dir, "init", "--quiet");
    const ancestor = await commit(dir);
    await Deno.writeTextFile(join(dir, "base-only.ts"), "base");
    const base = await commit(dir);
    await git(dir, "checkout", "--quiet", "--detach", ancestor);
    await Deno.writeTextFile(join(dir, "PR.md"), "docs");
    const head = await commit(dir);
    assertEquals((await detect(dir, base, head)).output, "docs_only=true\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("docs-only detector: manual, missing, invalid and empty comparisons run heavy steps", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await git(dir, "init", "--quiet");
    const base = await commit(dir);
    await Deno.writeTextFile(join(dir, "PR.md"), "docs");
    const head = await commit(dir);
    for (
      const [b, h, event, warning] of [
        [base, head, "workflow_dispatch", false],
        ["", head, "pull_request", true],
        [base, "bad-ref", "pull_request", true],
        [base, "0".repeat(40), "pull_request", true],
        [base, base, "pull_request", false],
      ] as const
    ) {
      // Each run shares the output file, so comparisons must finish in order.
      // deno-lint-ignore no-await-in-loop
      const result = await detect(dir, b, h, event);
      assertEquals(result.output, "docs_only=false\n");
      if (warning) assertStringIncludes(result.stderr, "::warning::");
    }
    await git(dir, "checkout", "--quiet", "--orphan", "unrelated");
    const unrelated = await commit(dir);
    const failed = await detect(dir, base, unrelated);
    assertEquals(failed.output, "docs_only=false\n");
    assertStringIncludes(failed.stderr, "merge base");
    assertStringIncludes(failed.stderr, "::warning::");
    assertEquals((await detect(dir, base, head)).output, "docs_only=true\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("docs-only detector: shallow history and a failed git diff stay conservative", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const source = join(dir, "source");
    await Deno.mkdir(source);
    await git(source, "init", "--quiet");
    const base = await commit(source);
    await Deno.writeTextFile(join(source, "docs.md"), "docs");
    const head = await commit(source);
    const shallow = join(dir, "shallow");
    await git(
      dir,
      "clone",
      "--quiet",
      "--depth=1",
      new URL(`file://${source}`).href,
      shallow,
    );
    const incomplete = await detect(shallow, head, head);
    assertEquals(incomplete.output, "docs_only=false\n");
    assertStringIncludes(incomplete.stderr, "checkout history is incomplete");
    assertStringIncludes(incomplete.stderr, "::warning::");
    // Removing a tree from this disposable repository makes the real git diff fail.
    const tree = await git(source, "rev-parse", `${head}^{tree}`);
    await Deno.remove(
      join(source, ".git", "objects", tree.slice(0, 2), tree.slice(2)),
    );
    const failed = await detect(source, base, head);
    assertEquals(failed.output, "docs_only=false\n");
    assertStringIncludes(failed.stderr, "git diff failed");
    assertStringIncludes(failed.stderr, "::warning::");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
