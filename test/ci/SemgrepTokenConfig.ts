/**
 * Issue #4403 — `semgrep ci` refuses to run with explicit rules while logged
 * in. With `SEMGREP_APP_TOKEN` in scope and `--config` on the command line it
 * prints "Cannot run `semgrep ci` with --config while logged in". Semgrep
 * suppresses internal errors by default; without `--no-suppress-errors`,
 * that refusal exits 0 without scanning. The workflow disables suppression.
 *
 * This gate parses each workflow and flags any job where a `semgrep ci`
 * command with explicit rules has the token in scope. It works on the parsed
 * YAML, so comments never count. Each run command must also disable error
 * suppression, independently of the token/config check.
 */

import { assert, assertEquals, assertThrows } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const WORKFLOWS_DIR = join(REPO_ROOT, ".github/workflows");
const SEMGREP_YML = "semgrep.yml";
const TOKEN = "SEMGREP_APP_TOKEN";
const RULES_ENV = "SEMGREP_RULES";

/** `semgrep ci`, allowing flags between `semgrep` and `ci`. */
const SEMGREP_CI = /\bsemgrep(?:\s+-{1,2}\w[\w-]*)*\s+ci\b/g;
/** Explicit rules: `--config`, `-c` or `-f`, then whitespace or `=`. */
const RULES_FLAG = /(?:^|\s)(?:--config|-c|-f)(?:=|\s)/;

interface Analysis {
  /** Jobs with a `semgrep ci` command, explicit rules and the token in scope. */
  clashes: string[];
  /** Jobs with a direct CI invocation that suppresses scanner errors. */
  suppressedErrors: string[];
  /** Jobs that run `semgrep ci` at all. */
  semgrepJobs: string[];
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Every key and scalar string under `node`, in document order. */
function collectStrings(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string") {
    out.push(node);
  } else if (Array.isArray(node)) {
    for (const item of node) collectStrings(item, out);
  } else if (isMapping(node)) {
    for (const [key, value] of Object.entries(node)) {
      out.push(key);
      collectStrings(value, out);
    }
  }
  return out;
}

/** Joins backslash-newline continuations into a space. */
function joinContinuations(text: string): string {
  return text.replace(/\\\r?\n/g, " ");
}

function semgrepCiMatches(text: string): RegExpExecArray[] {
  return [...text.matchAll(SEMGREP_CI)];
}

/**
 * Whether explicit rules follow a `semgrep ci` command within the same shell
 * command. The text after `ci` stops at the first newline, `;`, `&` or `|`, so
 * a later command's flags (such as `rm -f`) do not count.
 */
function rulesAfterCi(text: string): boolean {
  return semgrepCiMatches(text).some((m) => {
    const rest = text.slice(m.index + m[0].length);
    const end = rest.search(/[\n;&|]/);
    const command = end === -1 ? rest : rest.slice(0, end);
    return RULES_FLAG.test(command);
  });
}

/** Tokenise shell words, retaining command boundaries and ignoring comments. */
function shellCommands(source: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = "";
  let started = false;
  let quote = "";
  const flushWord = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  const flushCommand = () => {
    flushWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const text = joinContinuations(source);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && quote !== "'") {
      if (++i === text.length) throw new Error("unfinished shell escape");
      word += text[i];
      started = true;
    } else if (quote) {
      if (ch === quote) quote = "";
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === "#" && !started) {
      while (i < text.length && text[i] !== "\n") i++;
      flushCommand();
    } else if ("\n;&|()".includes(ch)) {
      flushCommand();
    } else if (" \t\r".includes(ch)) {
      flushWord();
    } else {
      word += ch;
      started = true;
    }
  }
  if (quote) throw new Error("unfinished shell quote");
  flushCommand();
  return commands;
}

/** Check each invocation independently; prose and other commands cannot supply flags. */
function suppressesErrors(run: string): boolean {
  return shellCommands(run).some((words) => {
    let start = 0;
    while (
      start < words.length &&
      (["if", "then", "elif", "else", "do", "!", "env", "command"].includes(
        words[start],
      ) ||
        words[start].includes("="))
    ) start++;
    if (["bash", "sh"].includes(words[start]) && words[start + 1] === "-c") {
      return suppressesErrors(words[start + 2] ?? "");
    }
    if (words[start] !== "semgrep") return false;
    let ci = start + 1;
    while (words[ci]?.startsWith("-")) ci++;
    if (words[ci] !== "ci") return false;
    let suppressed = true;
    const args = words.slice(ci + 1);
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (["--config", "-c", "-f"].includes(arg)) {
        i++;
        continue;
      }
      if (arg === "--no-suppress-errors") suppressed = false;
      if (arg === "--suppress-errors") suppressed = true;
    }
    return suppressed;
  });
}

function analyse(source: string): Analysis {
  const doc = parse(source);
  if (!isMapping(doc)) throw new Error("workflow document is not a mapping");
  const jobs = doc.jobs;
  if (!isMapping(jobs)) throw new Error("workflow has no jobs mapping");

  const workflowStrings = collectStrings(doc.env);
  const clashes: string[] = [];
  const semgrepJobs: string[] = [];
  const suppressedErrors: string[] = [];
  for (const [id, job] of Object.entries(jobs)) {
    if (!isMapping(job)) throw new Error(`job '${id}' is not a mapping`);
    if (job.steps !== undefined && !Array.isArray(job.steps)) {
      throw new Error(`job '${id}' steps is not an array`);
    }
    for (const step of job.steps ?? []) {
      if (!isMapping(step)) {
        throw new Error(`job '${id}' step is not a mapping`);
      }
      if (step.run === undefined) continue;
      if (typeof step.run !== "string") {
        throw new Error(`job '${id}' run is not a string`);
      }
      if (suppressesErrors(step.run)) suppressedErrors.push(id);
    }
    const texts = collectStrings(job).map(joinContinuations);
    const scope = [...texts, ...workflowStrings];
    if (texts.some((t) => semgrepCiMatches(t).length > 0)) semgrepJobs.push(id);

    const tokenInScope = scope.some((t) => t.includes(TOKEN));
    const rulesEnv = scope.includes(RULES_ENV);
    const explicitRules = texts.some((t) =>
      semgrepCiMatches(t).length > 0 && (rulesEnv || rulesAfterCi(t))
    );
    if (tokenInScope && explicitRules) clashes.push(id);
  }
  return { clashes, semgrepJobs, suppressedErrors };
}

/**
 * Ids of jobs where `semgrep ci` runs with explicit rules while
 * `SEMGREP_APP_TOKEN` is in scope.
 */
export function tokenConfigClashes(source: string): string[] {
  return analyse(source).clashes;
}

/** Joins YAML lines into a document with a trailing newline. */
function doc(...lines: string[]): string {
  return lines.join("\n") + "\n";
}

interface Case {
  name: string;
  source: string;
  expected: string[];
}

const CLASHES: Case[] = [
  {
    name: "token in step env beside --config",
    source: doc(
      "jobs:",
      "  scan:",
      "    steps:",
      "      - run: semgrep ci --config p/default",
      "        env:",
      "          SEMGREP_APP_TOKEN: ${{ secrets.SEMGREP_APP_TOKEN }}",
    ),
    expected: ["scan"],
  },
  {
    name: "token in job env",
    source: doc(
      "jobs:",
      "  scan:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: semgrep ci --config p/default",
    ),
    expected: ["scan"],
  },
  {
    name: "token in workflow env",
    source: doc(
      "env:",
      "  SEMGREP_APP_TOKEN: x",
      "jobs:",
      "  scan:",
      "    steps:",
      "      - run: semgrep ci --config p/default",
    ),
    expected: ["scan"],
  },
  {
    name: "token in container env",
    source: doc(
      "jobs:",
      "  scan:",
      "    container:",
      "      image: semgrep/semgrep:1.163.0@sha256:abc",
      "      env:",
      "        SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: semgrep ci --config p/default",
    ),
    expected: ["scan"],
  },
  {
    name: "run block with the command and a backslash-continued --config",
    source: doc(
      "jobs:",
      "  scan:",
      "    steps:",
      "      - env:",
      "          SEMGREP_APP_TOKEN: x",
      "        run: |",
      "          semgrep ci \\",
      "            --config p/default",
    ),
    expected: ["scan"],
  },
  {
    name: "--config=value form",
    source: doc(
      "jobs:",
      "  scan:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: semgrep ci --config=p/default",
    ),
    expected: ["scan"],
  },
  {
    name: "-c short flag",
    source: doc(
      "jobs:",
      "  scan:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: semgrep ci -c p/default",
    ),
    expected: ["scan"],
  },
  {
    name: "token exported through GITHUB_ENV in an earlier step",
    source: doc(
      "jobs:",
      "  scan:",
      "    steps:",
      "      - name: export token",
      "        env:",
      "          T: ${{ secrets.SCAN_KEY }}",
      '        run: echo "SEMGREP_APP_TOKEN=$T" >> "$GITHUB_ENV"',
      "      - run: semgrep ci --config p/default",
    ),
    expected: ["scan"],
  },
  {
    name: "SEMGREP_RULES env instead of --config",
    source: doc(
      "jobs:",
      "  scan:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "      SEMGREP_RULES: p/default",
      "    steps:",
      "      - run: semgrep ci",
    ),
    expected: ["scan"],
  },
  {
    name: "a later command does not hide the clash",
    source: doc(
      "jobs:",
      "  scan:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: |",
      "          semgrep ci --config p/default",
      "          rm -f report.json",
    ),
    expected: ["scan"],
  },
];

const NO_CLASH: Case[] = [
  {
    name: "plain scan with no token",
    source: doc(
      "jobs:",
      "  scan:",
      "    steps:",
      "      - run: semgrep ci --config p/default",
    ),
    expected: [],
  },
  {
    name: "logged-in scan with the token and no rules",
    source: doc(
      "jobs:",
      "  scan:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: semgrep ci",
    ),
    expected: [],
  },
  {
    name: "token named only in a YAML comment",
    source: doc(
      "jobs:",
      "  scan:",
      "    # SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: semgrep ci --config p/default",
    ),
    expected: [],
  },
  {
    name: "semgrep scan (not ci) with the token",
    source: doc(
      "jobs:",
      "  scan:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: semgrep scan --config p/default",
    ),
    expected: [],
  },
  {
    name: "token in a different job",
    source: doc(
      "jobs:",
      "  scan:",
      "    steps:",
      "      - run: semgrep ci --config p/default",
      "  other:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: echo hi",
    ),
    expected: [],
  },
  {
    name: "semgrep ci only inside a bash -c argument",
    source: doc(
      "jobs:",
      "  scan:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "    steps:",
      '      - run: bash -c "semgrep ci"',
    ),
    expected: [],
  },
  {
    name: "another command's -f flag after a logged-in semgrep ci",
    source: doc(
      "jobs:",
      "  scan:",
      "    env:",
      "      SEMGREP_APP_TOKEN: x",
      "    steps:",
      "      - run: |",
      "          semgrep ci",
      "          rm -f report.json",
    ),
    expected: [],
  },
];

for (const c of [...CLASHES, ...NO_CLASH]) {
  Deno.test(`tokenConfigClashes: ${c.name} (Issue #4403)`, () => {
    assertEquals(tokenConfigClashes(c.source), c.expected);
  });
}

Deno.test("tokenConfigClashes throws when the workflow has no jobs mapping", () => {
  assertThrows(
    () => tokenConfigClashes("name: scan\n"),
    Error,
    "workflow has no jobs mapping",
  );
});

Deno.test("tokenConfigClashes throws when the workflow is not a mapping", () => {
  assertThrows(
    () => tokenConfigClashes("- a\n- b\n"),
    Error,
    "workflow document is not a mapping",
  );
});

async function listWorkflowFiles(): Promise<string[]> {
  const names: string[] = [];
  for await (const entry of Deno.readDir(WORKFLOWS_DIR)) {
    if (!entry.isFile) continue;
    if (!/\.ya?ml$/.test(entry.name)) continue;
    names.push(entry.name);
  }
  names.sort();
  return names;
}

Deno.test(
  "no workflow runs semgrep ci with explicit rules while SEMGREP_APP_TOKEN is in scope (Issue #4403)",
  async () => {
    const names = await listWorkflowFiles();
    const sources = await Promise.all(
      names.map((name) => Deno.readTextFile(join(WORKFLOWS_DIR, name))),
    );
    const withSemgrepCi: string[] = [];
    const problems: string[] = [];
    for (const [i, name] of names.entries()) {
      const { clashes, semgrepJobs } = analyse(sources[i]);
      if (semgrepJobs.length > 0) withSemgrepCi.push(name);
      for (const job of clashes) {
        problems.push(
          `${name}: job '${job}' runs 'semgrep ci' with explicit rules while SEMGREP_APP_TOKEN is in scope. Semgrep refuses that pair without scanning, so remove SEMGREP_APP_TOKEN from this job.`,
        );
      }
    }
    assert(
      withSemgrepCi.includes(SEMGREP_YML),
      `expected ${SEMGREP_YML} to run 'semgrep ci'; found only ${
        withSemgrepCi.join(", ") || "none"
      }`,
    );
    assertEquals(problems, [], "workflow token clash (Issue #4403)");
  },
);

Deno.test(
  "semgrep.yml names SEMGREP_APP_TOKEN nowhere in its parsed document (Issue #4403)",
  async () => {
    const source = await Deno.readTextFile(join(WORKFLOWS_DIR, SEMGREP_YML));
    const mentions = collectStrings(parse(source)).filter((s) =>
      s.includes(TOKEN)
    );
    assertEquals(
      mentions,
      [],
      `${SEMGREP_YML} must not put ${TOKEN} in scope: semgrep ci refuses it beside --config (Issue #4403)`,
    );
  },
);

const ERROR_PROPAGATION_CASES: [string, string, string[]][] = [
  ["inline", "semgrep ci --no-suppress-errors", []],
  ["flag on earlier command", "echo --no-suppress-errors; semgrep ci", [
    "scan",
  ]],
  ["missing flag", "semgrep ci --config p/default", ["scan"]],
  ["multiline", "set -euo pipefail\nsemgrep ci --no-suppress-errors", []],
  ["continued", "semgrep \\\nci \\\n--no-suppress-errors", []],
  ["continued missing flag", "semgrep \\\nci --config p/default", ["scan"]],
  ["shell comment flag", "semgrep ci # --no-suppress-errors", ["scan"]],
  ["comment command", "# semgrep ci\necho ok", []],
  ["multiline comments", "# scan\n# --no-suppress-errors\nsemgrep ci", [
    "scan",
  ]],
  ["quoted prose", 'echo "semgrep ci"', []],
  ["unquoted prose", "echo semgrep ci", []],
  ["shell wrapper", 'bash -c "semgrep ci"', ["scan"]],
  ["guarded shell wrapper", 'sh -c "semgrep ci --no-suppress-errors"', []],
  ["config value is not a flag", "semgrep ci --config '--no-suppress-errors'", [
    "scan",
  ]],
  ["quoted flag", "semgrep ci '--no-suppress-errors'", []],
  ["different subcommand", "semgrep scan", []],
  ["global flag", "semgrep --verbose ci --no-suppress-errors", []],
  ["global flag missing guard", "semgrep --verbose ci", ["scan"]],
  ["conditional", "if true; then semgrep ci; fi", ["scan"]],
  ["later override", "semgrep ci --no-suppress-errors --suppress-errors", [
    "scan",
  ]],
  [
    "later disabling flag",
    "semgrep ci --suppress-errors --no-suppress-errors",
    [],
  ],
  ["flag suffix", "semgrep ci --no-suppress-errors-extra", ["scan"]],
  ["flag as config value", "semgrep ci --config=--no-suppress-errors", [
    "scan",
  ]],
  [
    "second invocation missing guard",
    "semgrep ci --no-suppress-errors; semgrep ci",
    ["scan"],
  ],
];
for (const separator of ["\n", ";", "&&", "||", "|"]) {
  ERROR_PROPAGATION_CASES.push([
    `flag belongs to next command (${JSON.stringify(separator)})`,
    `semgrep ci${separator}echo --no-suppress-errors`,
    ["scan"],
  ]);
}
for (const [name, run, expected] of ERROR_PROPAGATION_CASES) {
  Deno.test(`Semgrep error propagation: ${name}`, () => {
    const source = doc(
      "jobs:",
      "  scan:",
      "    steps:",
      `      - run: ${JSON.stringify(run)}`,
    );
    assertEquals(analyse(source).suppressedErrors, expected);
  });
}
Deno.test("Semgrep error propagation ignores YAML comments and step names", () => {
  assertEquals(
    analyse(doc(
      "jobs:",
      "  scan:",
      "    steps:",
      "      # semgrep ci --no-suppress-errors",
      "      # a second comment",
      "      - name: semgrep ci --no-suppress-errors",
      "        run: semgrep ci",
    )).suppressedErrors,
    ["scan"],
  );
});
Deno.test("Semgrep error propagation rejects unreadable run scripts", () => {
  for (
    const [run, message] of [
      [42, "run is not a string"],
      ["semgrep ci '", "unfinished shell quote"],
      ["semgrep ci \\", "unfinished shell escape"],
    ] as const
  ) {
    assertThrows(
      () =>
        analyse(
          doc(
            "jobs:",
            "  scan:",
            "    steps:",
            `      - run: ${JSON.stringify(run)}`,
          ),
        ),
      Error,
      message,
    );
  }
});
Deno.test("every workflow semgrep ci invocation propagates scanner errors", async () => {
  const problems: string[] = [];
  const names = await listWorkflowFiles();
  const sources = await Promise.all(
    names.map((name) => Deno.readTextFile(join(WORKFLOWS_DIR, name))),
  );
  for (const [i, name] of names.entries()) {
    for (const job of analyse(sources[i]).suppressedErrors) {
      problems.push(
        `${name}: job '${job}' must run semgrep ci with --no-suppress-errors`,
      );
    }
  }
  assertEquals(problems, [], "Semgrep must fail when the scanner fails");
});

Deno.test("Semgrep error propagation reads YAML literal and folded blocks", () => {
  for (const style of ["|", ">"]) {
    for (const flag of ["", " --no-suppress-errors"]) {
      assertEquals(
        analyse(doc(
          "jobs:",
          "  scan:",
          "    steps:",
          "      # comment above the named step",
          "      # --no-suppress-errors",
          "      - name: scan",
          `        run: ${style}`,
          `          semgrep ci${style === "|" ? " \\" : ""}`,
          `          --config p/default${flag}`,
        )).suppressedErrors,
        flag ? [] : ["scan"],
      );
    }
  }
});

Deno.test("Semgrep error propagation refuses malformed workflow structure", () => {
  for (
    const [source, message] of [
      ["jobs: {scan: 42}", "job 'scan' is not a mapping"],
      ["jobs: {scan: {steps: 42}}", "job 'scan' steps is not an array"],
      ["jobs: {scan: {steps: [42]}}", "job 'scan' step is not a mapping"],
    ]
  ) {
    assertThrows(() => analyse(source), Error, message);
  }
  assertEquals(
    analyse("jobs: {scan: {steps: [{run: semgrep ci --no-suppress-errors}]}}")
      .suppressedErrors,
    [],
  );
});
