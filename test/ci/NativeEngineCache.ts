import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ACTION_PATH,
  type ActionFile,
  type Job,
  nativeEngineInputs,
  readYaml,
  SEED_WORKFLOW,
  type Step,
  type Workflow,
} from "./_nativeEngine.ts";

/**
 * Issue #4407 — the commit-pinned Rust engines are restored from the Actions
 * cache, or built on a miss, by the local composite action
 * `.github/actions/native-engine`. Only a push to Develop saves them: a pull
 * request can read only its own and Develop's caches, so
 * `.github/workflows/seed-native-engines.yml` saves every engine on a push to
 * Develop.
 *
 * Each checker returns one problem string per broken invariant. The break
 * tables break one invariant at a time and expect exactly that one problem, so
 * a checker that misses a rule, or reports a second rule for one edit, fails.
 */

const SHA = /^[0-9a-f]{40}$/;
const RESTORE_USES = "actions/cache/restore@";
const SAVE_USES = "actions/cache/save@";
const COMBINED_USES = "actions/cache@";
const PORTABLE_RUSTFLAGS = ["-C target-cpu=x86-64", "-C target-cpu=x86-64-v2"];
const PATH_EXPR = "${{ steps.prepare.outputs.cache-path }}";
const KEY_EXPR = "${{ steps.prepare.outputs.key }}";
const PRIMARY_KEY_EXPR = "${{ steps.cache.outputs.cache-primary-key }}";
// A pull request must read the full cache: a lookup-only hit there would skip
// the build with no files present.
const LOOKUP_ONLY_EXPR = "${{ github.event_name == 'push' }}";
const BUILD_IF = "steps.cache.outputs.cache-hit != 'true'";
const SAVE_IF =
  "github.event_name == 'push' && github.ref == 'refs/heads/Develop' && steps.cache.outputs.cache-hit != 'true'";
const CONSUMER_WORKFLOWS = [
  ".github/workflows/coverage.yaml",
  ".github/workflows/native-backprop.yml",
  ".github/workflows/discovery-gpu-off.yml",
];

/** Strip an optional `${{ }}` wrapper so an `if:` compares by expression. */
function expr(value: unknown): string {
  return String(value ?? "").replace(/^\$\{\{\s*|\s*\}\}$/g, "").trim();
}

export function checkNativeEngineAction(action: ActionFile): string[] {
  const problems: string[] = [];
  const steps = action.runs?.steps ?? [];
  const env = steps.find((s) => s.id === "prepare")?.env ?? {};

  for (
    const name of ["BACKPROP_NEW_REV", "BACKPROP_LEGACY_REV", "DISCOVERY_REV"]
  ) {
    if (!SHA.test(env[name] ?? "")) {
      problems.push(
        `prepare env ${name} must be a 40-hex commit; got ${
          JSON.stringify(env[name])
        }`,
      );
    }
  }
  if (
    env.BACKPROP_NEW_REV !== undefined &&
    env.BACKPROP_NEW_REV === env.BACKPROP_LEGACY_REV
  ) {
    problems.push(
      "BACKPROP_NEW_REV and BACKPROP_LEGACY_REV must be distinct commits so the legacy path is exercised",
    );
  }
  if (!PORTABLE_RUSTFLAGS.includes(env.RUSTFLAGS ?? "")) {
    problems.push(
      `prepare env RUSTFLAGS must be a portable x86-64 target-cpu, never native; got ${
        JSON.stringify(env.RUSTFLAGS)
      }`,
    );
  }

  const restore = steps.find((s) => (s.uses ?? "").startsWith(RESTORE_USES));
  if (restore === undefined) {
    problems.push(
      "no actions/cache/restore step, so the engine cache is never read",
    );
  } else {
    const w = restore.with ?? {};
    if (w.key !== KEY_EXPR) {
      problems.push(
        `restore key must be ${KEY_EXPR}; got ${JSON.stringify(w.key)}`,
      );
    }
    if (w.path !== PATH_EXPR) {
      problems.push(
        `restore path must be ${PATH_EXPR}; got ${JSON.stringify(w.path)}`,
      );
    }
    if ("restore-keys" in w) {
      problems.push(
        "restore must not declare restore-keys: a near match would be a different engine",
      );
    }
    if (w["lookup-only"] !== LOOKUP_ONLY_EXPR) {
      problems.push(
        `restore lookup-only must be ${LOOKUP_ONLY_EXPR}; got ${
          JSON.stringify(w["lookup-only"])
        }`,
      );
    }
  }

  if (steps.some((s) => (s.uses ?? "").startsWith(COMBINED_USES))) {
    problems.push(
      "use actions/cache/restore and actions/cache/save, not the combined actions/cache step, which saves on every run",
    );
  }

  const build = steps.find((s) =>
    (s.run ?? "").includes("native_engine.sh build")
  );
  if (build === undefined) {
    problems.push("no step runs native_engine.sh build");
  } else if (expr(build.if) !== BUILD_IF) {
    problems.push(
      `build must run only on a cache miss: if must be ${BUILD_IF}; got ${
        JSON.stringify(build.if)
      }`,
    );
  }

  const save = steps.find((s) => (s.uses ?? "").startsWith(SAVE_USES));
  if (save === undefined) {
    problems.push(
      "no actions/cache/save step, so a push to Develop never seeds the cache",
    );
  } else {
    const w = save.with ?? {};
    if (expr(save.if) !== SAVE_IF) {
      problems.push(
        `save must run only on a push to refs/heads/Develop with a cache miss: if must be ${SAVE_IF}; got ${
          JSON.stringify(save.if)
        }`,
      );
    }
    if (w.key !== PRIMARY_KEY_EXPR) {
      problems.push(
        `save key must be the restored primary key ${PRIMARY_KEY_EXPR}; got ${
          JSON.stringify(w.key)
        }`,
      );
    }
    if (w.path !== PATH_EXPR) {
      problems.push(
        `save path must match the restore path ${PATH_EXPR}; got ${
          JSON.stringify(w.path)
        }`,
      );
    }
  }
  return problems;
}

export function checkSeedNativeEnginesWorkflow(
  wf: Workflow,
  consumerEngines: string[],
): string[] {
  const problems: string[] = [];
  const triggers = Object.keys(wf.on ?? {});
  if (triggers.length !== 1 || triggers[0] !== "push") {
    problems.push(
      `on must trigger on push only, so it runs on Develop pushes; got ${
        triggers.join(", ") || "none"
      }`,
    );
  }
  const push = wf.on?.push as { branches?: unknown } | null | undefined;
  if (push !== undefined && push !== null) {
    const branches = push.branches;
    if (
      !Array.isArray(branches) || branches.length !== 1 ||
      branches[0] !== "Develop"
    ) {
      problems.push(
        `on.push.branches must be exactly ["Develop"]; got ${
          JSON.stringify(branches)
        }`,
      );
    }
  }

  if (JSON.stringify(wf.permissions) !== JSON.stringify({ contents: "read" })) {
    problems.push(
      `top-level permissions must be exactly {contents: read}; got ${
        JSON.stringify(wf.permissions)
      }`,
    );
  }
  if (wf.concurrency?.["cancel-in-progress"] !== false) {
    problems.push(
      `concurrency.cancel-in-progress must be false, so a cancelled Discovery build never seeds; got ${
        JSON.stringify(wf.concurrency?.["cancel-in-progress"])
      }`,
    );
  }

  const job: Job | undefined = wf.jobs?.seed;
  if (job === undefined) {
    problems.push("job seed is missing, so no engine is seeded");
    return problems;
  }
  if (
    JSON.stringify(job.permissions) !== JSON.stringify({ contents: "read" })
  ) {
    problems.push(
      `job seed permissions must be exactly {contents: read}; got ${
        JSON.stringify(job.permissions)
      }`,
    );
  }
  const matrix = job.strategy?.matrix?.engine;
  const expected = [...consumerEngines].sort();
  if (
    !Array.isArray(matrix) ||
    JSON.stringify([...matrix].sort()) !== JSON.stringify(expected)
  ) {
    problems.push(
      `strategy.matrix.engine must equal the engines the consuming workflows pass to the native-engine action: expected ${
        JSON.stringify(expected)
      }; got ${JSON.stringify(matrix)}`,
    );
  }
  for (const step of job.steps ?? []) {
    if (
      (step.uses ?? "").startsWith("actions/checkout@") &&
      step.with?.["persist-credentials"] !== false
    ) {
      problems.push(
        `checkout step "${step.name}" must set persist-credentials: false`,
      );
    }
  }
  return problems;
}

interface BreakCase<T> {
  label: string;
  breakIt: (doc: T) => void;
  mention: string;
}

function expectOneProblemEach<T>(
  real: T,
  check: (doc: T) => string[],
  cases: BreakCase<T>[],
): void {
  for (const { label, breakIt, mention } of cases) {
    const broken = structuredClone(real);
    breakIt(broken);
    const problems = check(broken);
    assertEquals(
      problems.length,
      1,
      `${label}: expected exactly one problem, got ${JSON.stringify(problems)}`,
    );
    assertStringIncludes(problems[0], mention, label);
  }
}

function stepsOf(action: ActionFile): Step[] {
  const steps = action.runs?.steps;
  assert(steps, "fixture action must define runs.steps");
  return steps;
}

function prepareEnv(action: ActionFile): Record<string, string> {
  const env = stepsOf(action).find((s) => s.id === "prepare")?.env;
  assert(env, "fixture must define the prepare step env");
  return env;
}

function stepUsing(action: ActionFile, prefix: string): Step {
  const step = stepsOf(action).find((s) => (s.uses ?? "").startsWith(prefix));
  assert(step, `fixture must define a step using ${prefix}`);
  return step;
}

function buildStep(action: ActionFile): Step {
  const step = stepsOf(action).find((s) =>
    (s.run ?? "").includes("native_engine.sh build")
  );
  assert(step, "fixture must define the build step");
  return step;
}

async function loadAction(): Promise<ActionFile> {
  return await readYaml<ActionFile>(ACTION_PATH);
}

async function loadSeed(): Promise<Workflow> {
  return await readYaml<Workflow>(SEED_WORKFLOW);
}

async function consumerEngines(): Promise<string[]> {
  const engines = new Set<string>();
  for (const file of CONSUMER_WORKFLOWS) {
    for (const engine of nativeEngineInputs(await readYaml<Workflow>(file))) {
      engines.add(engine);
    }
  }
  return [...engines].sort();
}

Deno.test("native-engine action: the real action satisfies every invariant", async () => {
  assertEquals(checkNativeEngineAction(await loadAction()), []);
});

Deno.test("native-engine action: each pin is a full 40-hex commit", async () => {
  expectOneProblemEach(await loadAction(), checkNativeEngineAction, [
    {
      label: "BACKPROP_NEW_REV set to a branch name",
      breakIt: (a) => {
        prepareEnv(a).BACKPROP_NEW_REV = "main";
      },
      mention: "BACKPROP_NEW_REV",
    },
    {
      label: "BACKPROP_LEGACY_REV shortened to 39 hex digits",
      breakIt: (a) => {
        prepareEnv(a).BACKPROP_LEGACY_REV =
          "0123456789abcdef0123456789abcdef0123456";
      },
      mention: "BACKPROP_LEGACY_REV",
    },
    {
      label: "DISCOVERY_REV removed",
      breakIt: (a) => {
        delete prepareEnv(a).DISCOVERY_REV;
      },
      mention: "DISCOVERY_REV",
    },
  ]);
});

Deno.test("native-engine action: the two backprop pins are distinct", async () => {
  expectOneProblemEach(await loadAction(), checkNativeEngineAction, [
    {
      label: "LEGACY pin equal to the NEW pin",
      breakIt: (a) => {
        const env = prepareEnv(a);
        env.BACKPROP_LEGACY_REV = env.BACKPROP_NEW_REV;
      },
      mention: "distinct",
    },
  ]);
});

Deno.test("native-engine action: RUSTFLAGS is a portable x86-64 baseline, never native", async () => {
  expectOneProblemEach(await loadAction(), checkNativeEngineAction, [
    {
      label: "RUSTFLAGS set to target-cpu=native",
      breakIt: (a) => {
        prepareEnv(a).RUSTFLAGS = "-C target-cpu=native";
      },
      mention: "RUSTFLAGS",
    },
    {
      label: "RUSTFLAGS removed",
      breakIt: (a) => {
        delete prepareEnv(a).RUSTFLAGS;
      },
      mention: "RUSTFLAGS",
    },
  ]);
});

Deno.test("native-engine action: restore reads the prepare key and path, with no restore-keys", async () => {
  expectOneProblemEach(await loadAction(), checkNativeEngineAction, [
    {
      label: "restore key not from prepare",
      breakIt: (a) => {
        stepUsing(a, RESTORE_USES).with = {
          ...stepUsing(a, RESTORE_USES).with,
          key: "fixed-key",
        };
      },
      mention: "restore key",
    },
    {
      label: "restore path not from prepare",
      breakIt: (a) => {
        stepUsing(a, RESTORE_USES).with = {
          ...stepUsing(a, RESTORE_USES).with,
          path: "/tmp/elsewhere",
        };
      },
      mention: "restore path",
    },
    {
      label: "restore-keys added",
      breakIt: (a) => {
        stepUsing(a, RESTORE_USES).with = {
          ...stepUsing(a, RESTORE_USES).with,
          "restore-keys": "native-",
        };
      },
      mention: "restore-keys",
    },
    {
      label: "restore lookup-only true on every event",
      breakIt: (a) => {
        stepUsing(a, RESTORE_USES).with = {
          ...stepUsing(a, RESTORE_USES).with,
          "lookup-only": true,
        };
      },
      mention: "lookup-only",
    },
    {
      label: "restore step removed",
      breakIt: (a) => {
        a.runs!.steps = stepsOf(a).filter((s) =>
          !(s.uses ?? "").startsWith(RESTORE_USES)
        );
      },
      mention: "actions/cache/restore",
    },
  ]);
});

Deno.test("native-engine action: no combined actions/cache step", async () => {
  expectOneProblemEach(await loadAction(), checkNativeEngineAction, [
    {
      label: "combined actions/cache step added",
      breakIt: (a) => {
        stepsOf(a).push({
          name: "Combined cache",
          uses: "actions/cache@0000000000000000000000000000000000000000",
          with: { path: "x", key: "y" },
        });
      },
      mention: "combined",
    },
  ]);
});

Deno.test("native-engine action: the build runs only on a cache miss", async () => {
  expectOneProblemEach(await loadAction(), checkNativeEngineAction, [
    {
      label: "build if removed",
      breakIt: (a) => {
        delete buildStep(a).if;
      },
      mention: "cache-hit",
    },
    {
      label: "build if always",
      breakIt: (a) => {
        buildStep(a).if = "always()";
      },
      mention: "cache-hit",
    },
  ]);
});

Deno.test("native-engine action: the save runs only on a Develop push miss, under the restored key and path", async () => {
  expectOneProblemEach(await loadAction(), checkNativeEngineAction, [
    {
      label: "save without the Develop ref check",
      breakIt: (a) => {
        stepUsing(a, SAVE_USES).if =
          "github.event_name == 'push' && steps.cache.outputs.cache-hit != 'true'";
      },
      mention: "refs/heads/Develop",
    },
    {
      label: "save on pull requests too",
      breakIt: (a) => {
        stepUsing(a, SAVE_USES).if = "always()";
      },
      mention: "refs/heads/Develop",
    },
    {
      label: "save key not the restored primary key",
      breakIt: (a) => {
        stepUsing(a, SAVE_USES).with = {
          ...stepUsing(a, SAVE_USES).with,
          key: KEY_EXPR,
        };
      },
      mention: "save key",
    },
    {
      label: "save path differs from the restore path",
      breakIt: (a) => {
        stepUsing(a, SAVE_USES).with = {
          ...stepUsing(a, SAVE_USES).with,
          path: "/tmp/elsewhere",
        };
      },
      mention: "save path",
    },
    {
      label: "save step removed",
      breakIt: (a) => {
        a.runs!.steps = stepsOf(a).filter((s) =>
          !(s.uses ?? "").startsWith(SAVE_USES)
        );
      },
      mention: "actions/cache/save",
    },
  ]);
});

Deno.test("seed workflow: the real file satisfies every invariant", async () => {
  assertEquals(
    checkSeedNativeEnginesWorkflow(await loadSeed(), await consumerEngines()),
    [],
  );
});

Deno.test("seed workflow: it triggers only on a push to Develop", async () => {
  const engines = await consumerEngines();
  expectOneProblemEach(
    await loadSeed(),
    (wf) => checkSeedNativeEnginesWorkflow(wf, engines),
    [
      {
        label: "pull_request trigger added",
        breakIt: (wf) => {
          wf.on!.pull_request = { branches: ["Develop"] };
        },
        mention: "pull_request",
      },
      {
        label: "extra branch added",
        breakIt: (wf) => {
          (wf.on!.push as { branches: string[] }).branches = [
            "Develop",
            "main",
          ];
        },
        mention: "branches",
      },
      {
        label: "push trigger removed",
        breakIt: (wf) => {
          delete wf.on!.push;
        },
        mention: "push",
      },
    ],
  );
});

Deno.test("seed workflow: permissions are read-only at both levels", async () => {
  const engines = await consumerEngines();
  expectOneProblemEach(
    await loadSeed(),
    (wf) => checkSeedNativeEnginesWorkflow(wf, engines),
    [
      {
        label: "top-level contents write",
        breakIt: (wf) => {
          wf.permissions = { contents: "write" };
        },
        mention: "top-level permissions",
      },
      {
        label: "job-level contents write",
        breakIt: (wf) => {
          wf.jobs!.seed.permissions = { contents: "write" };
        },
        mention: "job seed permissions",
      },
    ],
  );
});

Deno.test("seed workflow: never cancels an in-flight engine build", async () => {
  const engines = await consumerEngines();
  expectOneProblemEach(
    await loadSeed(),
    (wf) => checkSeedNativeEnginesWorkflow(wf, engines),
    [
      {
        label: "cancel-in-progress true",
        breakIt: (wf) => {
          wf.concurrency!["cancel-in-progress"] = true;
        },
        mention: "cancel-in-progress",
      },
    ],
  );
});

Deno.test("seed workflow: the matrix covers exactly the engines the consumers pass", async () => {
  const engines = await consumerEngines();
  assertEquals(engines, ["backprop-legacy", "backprop-new", "discovery"]);
  expectOneProblemEach(
    await loadSeed(),
    (wf) => checkSeedNativeEnginesWorkflow(wf, engines),
    [
      {
        label: "discovery dropped from the matrix",
        breakIt: (wf) => {
          wf.jobs!.seed.strategy!.matrix!.engine = [
            "backprop-new",
            "backprop-legacy",
          ];
        },
        mention: "matrix.engine",
      },
      {
        label: "an unknown engine added to the matrix",
        breakIt: (wf) => {
          wf.jobs!.seed.strategy!.matrix!.engine = [
            "backprop-new",
            "backprop-legacy",
            "discovery",
            "backprop-other",
          ];
        },
        mention: "matrix.engine",
      },
    ],
  );
});

Deno.test("seed workflow: every checkout keeps no persisted credentials", async () => {
  const engines = await consumerEngines();
  expectOneProblemEach(
    await loadSeed(),
    (wf) => checkSeedNativeEnginesWorkflow(wf, engines),
    [
      {
        label: "checkout persists credentials",
        breakIt: (wf) => {
          const checkout = wf.jobs!.seed.steps!.find((s) =>
            (s.uses ?? "").startsWith("actions/checkout@")
          );
          assert(checkout?.with, "fixture must define a checkout with");
          checkout.with["persist-credentials"] = true;
        },
        mention: "persist-credentials",
      },
    ],
  );
});

Deno.test("seed workflow: a removed seed job is reported", async () => {
  const engines = await consumerEngines();
  expectOneProblemEach(
    await loadSeed(),
    (wf) => checkSeedNativeEnginesWorkflow(wf, engines),
    [
      {
        label: "seed job removed",
        breakIt: (wf) => {
          delete wf.jobs!.seed;
        },
        mention: "job seed",
      },
    ],
  );
});
