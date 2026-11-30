/**
 * Father copies must be released as breeding proceeds (GRQ#5397).
 *
 * Every father is a freshly materialised `Creature` copy. Selecting the whole
 * batch up front kept one copy per pair alive until the batch finished, which
 * on a production-scale population exhausted memory. The behaviour that
 * matters is therefore how many of the fathers already handed to breeding are
 * still alive, not how they were built.
 *
 * Each case runs `breedBatch` in a child process with `--expose-gc`
 * (`fixtures/FatherLivenessDriver.ts`). A mock worker pool holds only a
 * `WeakRef` to each father it receives and counts the earlier ones that survive
 * a garbage collection on a later task. The main-thread fallback has no such
 * boundary, so its heap is read after a collection once the batch has started.
 */
import { assert } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

interface Report {
  /** Fathers handed to the mock worker pool (workers mode). */
  handedOver: number;
  /** Most earlier fathers still alive when a later one arrived (workers). */
  maxAliveBefore: number;
  /** Heap held when the batch started, in father-sized copies (fallback). */
  fatherCopies?: number;
  offspring: number;
  controlAlive: boolean;
}

const WORKER_COUNT = 3;

async function runDriver(
  mode: "workers" | "fallback",
  selection: "plain" | "species",
): Promise<Report> {
  const root = fromFileUrl(new URL("../../", import.meta.url));
  const command = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--v8-flags=--expose-gc",
      "--config",
      join(root, "deno.json"),
      "--preload",
      join(root, "test/_preload.ts"),
      join(root, "test/breed/fixtures/FatherLivenessDriver.ts"),
      mode,
      selection,
    ],
    cwd: root,
    stdout: "piped",
    stderr: "piped",
  });
  const { success, stdout, stderr } = await command.output();
  assert(success, new TextDecoder().decode(stderr));
  return JSON.parse(
    new TextDecoder().decode(stdout).trim().split("\n").at(-1)!,
  );
}

/** The batch ran long enough to show release, and produced offspring. */
function assertRan(report: Report) {
  assert(report.offspring > 0, "Breeding should produce offspring");
  assert(report.controlAlive, "The liveness probe's own control must hold");
}

function assertWorkersRelease(report: Report) {
  assertRan(report);
  assert(
    report.handedOver > WORKER_COUNT * 3,
    `Batch too small to show release: ${report.handedOver} fathers`,
  );
  // Eager selection kept every earlier father alive (about 28 of 30).
  assert(
    report.maxAliveBefore <= WORKER_COUNT,
    `At most one father per worker may be alive; saw ` +
      `${report.maxAliveBefore} earlier fathers alive of ${report.handedOver}`,
  );
}

function assertFallbackReleases(report: Report) {
  assertRan(report);
  assert(report.fatherCopies !== undefined, "Fallback must report heap");
  // Eager selection held about 28 father copies when breeding began; lazy
  // selection holds one, plus the ranking built for the batch.
  assert(
    report.fatherCopies <= 5,
    `Breeding began holding ${report.fatherCopies.toFixed(1)} father-sized ` +
      `copies; the batch must not hold one copy per pair`,
  );
}

Deno.test("father copies are released as the worker pool breeds", async () => {
  assertWorkersRelease(await runDriver("workers", "plain"));
});

Deno.test("father copies are released as the main-thread fallback breeds", async () => {
  assertFallbackReleases(await runDriver("fallback", "plain"));
});

Deno.test("father copies are released on the species-quota path with workers", async () => {
  assertWorkersRelease(await runDriver("workers", "species"));
});

Deno.test("father copies are released on the species-quota path without workers", async () => {
  assertFallbackReleases(await runDriver("fallback", "species"));
});
