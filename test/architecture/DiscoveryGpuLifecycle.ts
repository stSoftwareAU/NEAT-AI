/**
 * The process that has the GPU, as a search uses it: closing it ends what runs in
 * it and refuses what comes after, and too little memory cancels an analysis.
 *
 * The library is the real one. A shell script stands in for the process, so none of
 * this needs a GPU.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { makeDataDir } from "@architecture/DataSet.ts";
import { openDiscoveryGpuLifecycle } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import { usualConfig } from "@config/NeatConfig.ts";
import {
  callNeatAi,
  callNeatAiAsync,
  findNeatAiLibrary,
} from "@utils/NeatAiLibrary.ts";

const REQUIRE_LIB = Deno.env.get("NEAT_AI_DISCOVERY_REQUIRE_LIB") === "1";

const CREATURE = {
  neurons: [{ uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 }],
  synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 0.4 }],
  input: 1,
  output: 1,
};

/** Why an analysis with the GPU process `gpuLifecycle` failed. */
async function analysisFailure(gpuLifecycle: number): Promise<string> {
  try {
    await callNeatAiAsync("discovery.analyseNeurons", {
      recording: "/nonexistent/issue_2588.parquet",
      creature: CREATURE,
      neurons: ["output-0"],
      costName: "MSE",
      gpuLifecycle,
    });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

/** A GPU process that is the shell script `script`. */
class ScriptedProcess implements AsyncDisposable {
  private closed = false;
  private constructor(
    private readonly library: ReturnType<typeof open>,
    readonly dir: string,
    readonly path: string,
    readonly id: bigint,
  ) {}

  static async start(script: string): Promise<ScriptedProcess> {
    const path = findNeatAiLibrary();
    assert(path, "the required-library lane supplies the real library");
    const dir = await Deno.makeTempDir({ prefix: "discovery-gpu-process-" });
    const program = `${dir}/process`;
    await Deno.writeTextFile(program, script, { mode: 0o700 });
    const library = open(path);
    const id = library.symbols.open_gpu_process_lifecycle(
      Deno.UnsafePointer.of(new TextEncoder().encode(program + "\0")),
    );
    assert(id > 0n);
    return new ScriptedProcess(library, dir, program, id);
  }

  /** Lets nothing more in. 2 says that something still runs in it. */
  closeAdmission(): number {
    return this.library.symbols.close_gpu_lifecycle(this.id);
  }

  /** Ends the process, and says whether nothing of it is left. */
  async drain(): Promise<boolean> {
    this.closed = true;
    const { symbols } = this.library;
    const pointer = await symbols.teardown_gpu_lifecycle(this.id, 5000);
    assert(pointer, "the library reports what became of it");
    try {
      const { success, drained } = JSON.parse(
        new Deno.UnsafePointerView(pointer).getCString(),
      );
      return success === true && drained === true;
    } finally {
      symbols.free_discovery_result(pointer);
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (!this.closed) {
      this.closeAdmission();
      assert(await this.drain(), "nothing of the process is left");
    }
    this.library.close();
    await Deno.remove(this.dir, { recursive: true });
  }
}

function open(path: string) {
  return Deno.dlopen(
    path,
    {
      open_gpu_process_lifecycle: { parameters: ["pointer"], result: "u64" },
      close_gpu_lifecycle: { parameters: ["u64"], result: "u8" },
      teardown_gpu_lifecycle: {
        parameters: ["u64", "u32"],
        result: "pointer",
        nonblocking: true,
      },
      free_discovery_result: { parameters: ["pointer"], result: "void" },
    } as const,
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

Deno.test({
  name: "a GPU process that was closed takes no analysis (Issue #4200)",
  ignore: !REQUIRE_LIB,
  fn: async () => {
    const own = openDiscoveryGpuLifecycle();
    assert(own, "the library starts the process that has the GPU");
    let ended = false;
    try {
      ended = await own.closeAdmission();
      assertEquals(ended, true);
      assertStringIncludes(await analysisFailure(own.id), "is torn down");
    } finally {
      own.release(ended);
    }
  },
});

Deno.test({
  name: "closing a GPU process ends the analysis that runs in it (Issue #4200)",
  ignore: !REQUIRE_LIB || Deno.build.os !== "linux",
  fn: async () => {
    // It reads the head of the request and then waits. Were it only cut off, and not
    // killed, it would go on and write its second file.
    await using gpu = await ScriptedProcess.start(
      '#!/bin/sh\ndd bs=8 count=1 of=/dev/null 2>/dev/null || exit 1\n: > "$0.waits"\nIFS= read -r unused\n: > "$0.late"\n',
    );
    const failure = analysisFailure(Number(gpu.id));
    const until = performance.now() + 10_000;
    // deno-lint-ignore no-await-in-loop
    while (!await exists(`${gpu.path}.waits`)) {
      assert(performance.now() < until, "the analysis reached the process");
      // deno-lint-ignore no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assertEquals(gpu.closeAdmission(), 2);
    assert(await gpu.drain(), "nothing of the process is left");
    assertStringIncludes(await failure, "is torn down");
    assertEquals(await exists(`${gpu.path}.late`), false);
  },
});

Deno.test({
  name: "too little memory cancels an analysis in the GPU process",
  ignore: !REQUIRE_LIB || Deno.build.os !== "linux",
  fn: async () => {
    // It says how much memory it holds, and then waits.
    await using gpu = await ScriptedProcess.start(
      "#!/bin/sh\ndd bs=8 count=1 of=/dev/null 2>/dev/null || exit 1\nprintf 'DISCOVERY_GPU_MEMORY 0 734003200\\n' >&2\nIFS= read -r unused\n",
    );
    const samples = Array.from({ length: 20 }, (_, i) => ({
      input: new Float32Array([i / 20]),
      output: new Float32Array([i / 10]),
    }));
    const data = makeDataDir(samples, samples.length);
    const run = crypto.randomUUID();
    const mb = 1024 * 1024;
    try {
      const found = await callNeatAiAsync<Record<string, unknown>>(
        "discovery.discover",
        {
          run,
          id: "child-memory",
          creature: CREATURE,
          data,
          folder: `${gpu.dir}/runs`,
          keepFiles: false,
          reuseRecording: false,
          sampleRate: 1,
          batchSize: 10,
          recordsPerChunk: 100,
          bytesPerChunk: 100_000,
          minimumCoverage: 0,
          recordingTime: 60_000,
          // Were it not cancelled, it would end then, and say so.
          analysisTime: 15_000,
          neurons: 1,
          neuronsAtATime: 1,
          timePerAnalysis: 15_000,
          neuronsFirst: [],
          costOfGrowth: 1e-7,
          costName: "MSE",
          memory: { ...usualConfig().memory, nativeBudgetBytes: 1000 * mb },
          usage: {
            rss: 400 * mb,
            heapUsed: 10 * mb,
            heapTotal: 100 * mb,
            external: 0,
            heapLimit: 1000 * mb,
            machine: 0,
          },
          gpuLifecycle: Number(gpu.id),
          verbose: true,
          seed: 1,
        },
      );
      const { lines } = callNeatAi<{ lines: { text: string }[] }>(
        "discovery.look",
        { run, end: true },
      );
      const log = lines.map(({ text }) => text).join("\n");
      assertStringIncludes(log, "cancelled in-flight discovery analysis");
      assertStringIncludes(log, "analysis cancelled by memory pressure");
      assertEquals(found.analysisOutcome, "native-analysis-unavailable");
      assertEquals(found.addHelpfulSynapses, undefined);
      assertEquals(found.addHelpfulNeurons, undefined);
    } finally {
      await Deno.remove(data, { recursive: true });
    }
  },
});
