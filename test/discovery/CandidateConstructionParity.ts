import { assert, assertEquals } from "@std/assert";
import { dirname } from "@std/path/dirname";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { callNeatAi, closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import type { DiscoveryCandidateChange } from "../fixtures/discovery/Candidates.ts";

/**
 * How discovery makes its candidates, through the Rust library. The parity gate
 * runs these by name (Issue #4470).
 */

interface Answer {
  creature?: CreatureExport | null;
  candidates?: { creature: CreatureExport; change: DiscoveryCandidateChange }[];
  lines?: { level: string; text: string }[];
}
interface Recorded {
  name: string;
  call: string;
  request: { [field: string]: unknown };
  files?: { [path: string]: unknown };
  answer: Answer;
}
const recorded: Recorded[] = JSON.parse(
  Deno.readTextFileSync(
    "test/fixtures/discovery/candidate-construction/cases.json",
  ),
);

/** Makes the recorded call, with the recorded files in the success cache. */
function repeat({ call, request, files = {} }: Recorded): Answer {
  const folder = Deno.makeTempDirSync();
  try {
    for (const [path, entry] of Object.entries(files)) {
      Deno.mkdirSync(dirname(`${folder}/${path}`), { recursive: true });
      Deno.writeTextFileSync(`${folder}/${path}`, JSON.stringify(entry));
    }
    const answer = callNeatAi<Answer>(call, {
      ...request,
      successCacheDir: folder,
      cacheDir: folder,
    });
    // A creature comes back as the text of its file.
    for (const made of [answer, ...answer.candidates ?? []]) {
      const file: unknown = made.creature;
      if (typeof file === "string") made.creature = JSON.parse(file);
    }
    if (answer.lines) {
      answer.lines = answer.lines.filter(({ level }) => level !== "debug");
    }
    return answer;
  } finally {
    Deno.removeSync(folder, { recursive: true });
  }
}

Deno.test("candidate_construction_application_parity", () => {
  assert(recorded.length > 90);
  for (const given of recorded) {
    assertEquals(repeat(given), given.answer, given.name);
  }
  closeNeatAiLibrary();
});

Deno.test("candidate_build_then_filter_parity", () => {
  const builds = recorded.filter(({ call }) =>
    call === "discovery.buildCandidates"
  );
  assert(builds.length > 25);
  let left = 0;
  for (const given of builds) {
    // The numbers to draw are always the same ones, so the choice is too.
    const choose = ({ candidates = [] }: Answer) =>
      callNeatAi<{ selected: number[]; skipped: number[] }>(
        "discovery.selectCandidates",
        {
          threadCount: 2,
          minimums: {
            addNeurons: 1,
            addSynapses: 1,
            changeSquash: 1,
            removeLowImpact: 1,
          },
          retryFailures: false,
          failureCache: false,
          candidates: candidates.map(({ change }) => ({ change })),
          draws: candidates.map((_, at) => (at * 0.618) % 1),
        },
      );
    const choice = choose(repeat(given));
    assertEquals(choice, choose(given.answer), given.name);
    left += choice.skipped.length;
  }
  assert(left > 0);
  closeNeatAiLibrary();
});
