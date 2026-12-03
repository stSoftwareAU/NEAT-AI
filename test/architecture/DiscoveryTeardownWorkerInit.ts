/**
 * The teardown latch reaches a real worker through the production init path
 * (Issue #4200, the GRQ #4126 / #4489 path).
 *
 * `test/architecture/DiscoveryTeardownLatch.ts` drives a hand-written worker
 * that adopts the latch itself. This file drives the real one instead: a
 * non-direct `WorkerHandler` spawns the production worker, whose init request
 * carries the parent's latch and whose `WorkerProcessor` adopts it. Once the
 * parent calls `beginTeardown()`, a discovery request sent to that worker must
 * be refused for teardown — the worker may not even load the Discovery library
 * — and the worker must say so.
 *
 * A worker's console is not the parent's, so each case runs in a child process
 * and the parent reads the child's combined output. The child script is an
 * inline string, as in `test/architecture/DiscoveryGpuOffProcess.ts`.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path/from-file-url";

const CONFIG_PATH = fromFileUrl(new URL("../../deno.json", import.meta.url));

/** Prefix of the child's final report line. */
const REPORT_MARK = "DISCOVERY_TEARDOWN_REPORT ";

/** What the child reports about its discovery request. */
interface ChildReport {
  /** Whether the discover request resolved (rather than rejected). */
  resolved: boolean;
  /** Whether the response carried no structural proposals. */
  noProposals: boolean;
  /** The rejection message when the request rejected. */
  error?: string;
}

/** The child's report and everything it, and its worker, wrote. */
interface ChildRun {
  report: ChildReport;
  output: string;
}

/**
 * Runs one discovery request through a real (non-direct) `WorkerHandler` in a
 * child process, after `beginTeardown()` when `teardown` is true.
 */
async function runDiscoverThroughRealWorker(
  teardown: boolean,
): Promise<ChildRun> {
  const workDir = await Deno.makeTempDir({ prefix: "teardown-worker-init-" });
  try {
    const code = `
const { WorkerHandler } = await import("@multithreading/workers/WorkerHandler.ts");
const { createNeatConfig } = await import("@config/NeatConfig.ts");
const { Creature } = await import("@creature");
const dataDir = await Deno.makeTempDir({ dir: ${JSON.stringify(workDir)} });
const handler = new WorkerHandler(dataDir, "MSE", false);
let report;
try {
  await handler.waitUntilReady();
  if (${JSON.stringify(teardown)}) handler.beginTeardown();
  const config = createNeatConfig({
    log: 1,
    discoveryBaseDirectory: ${JSON.stringify(`${workDir}/.discovery`)},
  });
  const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
  try {
    const response = await handler.discover(creature, config);
    const d = response.discover ?? {};
    report = {
      resolved: true,
      noProposals: d.addHelpfulSynapses === undefined &&
        d.addHelpfulNeurons === undefined &&
        d.coordinatedStructuralCandidates === undefined &&
        d.removeHarmfulNeurons === undefined &&
        d.removalCandidates === undefined &&
        d.candidateSquashes === undefined,
    };
  } catch (error) {
    report = { resolved: false, noProposals: true, error: String(error) };
  }
} finally {
  handler.terminate();
}
console.log(${JSON.stringify(REPORT_MARK)} + JSON.stringify(report));
Deno.exit(0);
`;
    const env: Record<string, string> = {
      // Keep the control case off the GPU too: neither case may probe a driver.
      NEAT_AI_DISCOVERY_GPU: "off",
      NEAT_SCORER_GPU: "off",
    };
    for (
      const key of ["PATH", "HOME", "DENO_DIR", "NEAT_AI_DISCOVERY_LIB_PATH"]
    ) {
      const value = Deno.env.get(key);
      if (value !== undefined) env[key] = value;
    }
    const { code: status, stdout, stderr } = await new Deno.Command(
      Deno.execPath(),
      {
        args: ["eval", "--config", CONFIG_PATH, "-A", code],
        cwd: workDir,
        env,
        clearEnv: true,
        stdout: "piped",
        stderr: "piped",
      },
    ).output();
    const decoder = new TextDecoder();
    const output = decoder.decode(stdout) + decoder.decode(stderr);
    assertEquals(status, 0, `child failed (status ${status}): ${output}`);
    const line = output.split("\n").find((l) => l.startsWith(REPORT_MARK));
    assert(line !== undefined, `the child reported back: ${output}`);
    return {
      report: JSON.parse(line.slice(REPORT_MARK.length)) as ChildReport,
      output,
    };
  } finally {
    await Deno.remove(workDir, { recursive: true });
  }
}

const afterTeardown = await runDiscoverThroughRealWorker(true);
const beforeTeardown = await runDiscoverThroughRealWorker(false);

Deno.test("Teardown: a real worker refuses discovery naming teardown once its handler begins teardown", () => {
  const { report, output } = afterTeardown;
  assert(report.resolved, `the request still resolves: ${report.error}`);
  assert(report.noProposals, "a refused discovery proposes nothing");
  assertStringIncludes(
    output,
    "Discovery skipped: worker teardown has begun",
    "the worker adopted the latch its handler sent at init",
  );
});

Deno.test("Teardown: a real worker whose handler has not begun teardown is not refused for teardown", () => {
  const { report, output } = beforeTeardown;
  // The worker reached discovery: with no library it skips naming the missing
  // library; with one it runs and rejects the empty dataset.
  assert(
    output.includes(
      "Discovery skipped: Rust discovery library not available",
    ) ||
      output.includes("No binary files found"),
    `the worker reached discovery: ${JSON.stringify(report)} ${output}`,
  );
  assert(
    !output.includes("teardown has begun"),
    `no teardown refusal before teardown: ${output}`,
  );
});
