/**
 * Issue #3910 — how much smaller is a UUID-keyed exchange patch than shipping
 * the whole creature JSON on an island exchange, and how does it compare with
 * git's own delta?
 *
 * Reads the creature exports in a directory, pairs each file with the next one
 * in file-name order (oldest first), and reports per pair the full target size,
 * the patch size, the gzip sizes of both, and — with `--git-delta` (the
 * default) — the bytes git would send a receiver that already holds the base.
 * Every pair is also rebuilt from its patch and checked against the target.
 *
 * ```bash
 * deno task exchange-patch-study --dir=/path/to/exports --json=/tmp/exchange-patch.json
 * # or
 * deno run --allow-read --allow-write --allow-env --allow-run=git \
 *   scripts/exchange_patch_study.ts --dir=/path/to/exports --git-delta=false
 * ```
 *
 * The export files are read, never written. The JSON output names the
 * directory by its basename only, so an absolute path never leaves the machine.
 *
 * A measurement harness, not a production code path: nothing under `src/`
 * imports it.
 */

import { basename } from "@std/path";
import { stringArg } from "./lib/cliArgs.ts";
import { dirtyTree, gitCommit } from "./lib/gitProvenance.ts";
import {
  type PairReport,
  studyDirectory,
  type StudyResult,
} from "./lib/exchangePatchStudy.ts";

/** `--git-delta` is on by default; `--git-delta=true|false` overrides it. */
function gitDeltaFlag(args: readonly string[]): boolean {
  const raw = stringArg(args, "git-delta");
  if (raw === undefined || raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`--git-delta must be true or false, got '${raw}'`);
}

function bytesOrNa(value: number | null): string {
  return value === null ? "n/a" : String(value);
}

function printPairs(pairs: readonly PairReport[]): void {
  console.info(
    "\n| base → target | full bytes | full gzip | patch bytes | patch gzip | git fetch | ratio gzip | neurons −/+ | synapses −/+ | top changed | exact |",
  );
  console.info("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const p of pairs) {
    console.info(
      `| ${p.base} → ${p.target} | ${p.fullBytes} | ${p.fullGzipBytes} | ${p.patchBytes} | ${p.patchGzipBytes} | ${
        bytesOrNa(p.gitFetchBytes)
      } | ${
        (p.fullGzipBytes / p.patchGzipBytes).toFixed(2)
      } | ${p.neuronsRemoved}/${p.neuronsPlaced} | ${p.synapsesRemoved}/${p.synapsesPlaced} | ${p.topChanged} | ${p.reconstructsExactly} |`,
    );
  }
}

function printSummary(study: StudyResult): void {
  const s = study.summary;
  console.info("");
  console.info(
    `Pairs: ${s.pairCount}; every pair reconstructs exactly: ${s.reconstructedAll}`,
  );
  console.info(
    `Medians: full ${s.medianFullBytes} B, full gzip ${s.medianFullGzipBytes} B, patch ${s.medianPatchBytes} B, patch gzip ${s.medianPatchGzipBytes} B, git fetch ${
      s.medianGitFetchBytes === null ? "n/a" : `${s.medianGitFetchBytes} B`
    }`,
  );
  console.info(
    `Ratio of full gzip to patch gzip: min ${
      s.minRatioGzip.toFixed(2)
    }, median ${s.medianRatioGzip.toFixed(2)}, max ${
      s.maxRatioGzip.toFixed(2)
    }`,
  );
}

if (import.meta.main) {
  try {
    const args = [...Deno.args];
    const dir = stringArg(args, "dir");
    if (dir === undefined) {
      console.error(
        "--dir=<path> is required: the directory of creature exports to study",
      );
      Deno.exit(2);
    }
    const gitDelta = gitDeltaFlag(args);
    const commit = await gitCommit();
    const dirty = await dirtyTree();
    if (dirty && !args.includes("--allow-dirty")) {
      console.error(
        "scripts/ or src/ has uncommitted changes, so the recorded commit would " +
          "not name the code that runs. Commit first, or pass --allow-dirty to " +
          "record `dirty: true`.",
      );
      Deno.exit(2);
    }

    console.info(
      `Exchange patch study — Issue #3910, commit ${commit}${
        dirty ? " (dirty)" : ""
      }, directory ${basename(dir)}, git fetch ${gitDelta ? "on" : "off"}`,
    );

    const study = await studyDirectory(dir, { gitDelta });
    printPairs(study.pairs);
    printSummary(study);

    const jsonPath = stringArg(args, "json");
    if (jsonPath !== undefined) {
      await Deno.writeTextFile(
        jsonPath,
        `${
          JSON.stringify(
            {
              issue: 3910,
              commit,
              dirty,
              generatedAt: Temporal.Now.instant().toString(),
              dir: basename(dir),
              result: study,
            },
            null,
            2,
          )
        }\n`,
      );
      console.info(`Wrote ${jsonPath}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exit(1);
  }
}
