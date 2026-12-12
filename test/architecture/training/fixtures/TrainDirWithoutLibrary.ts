/**
 * Child process for the Issue #4241 library-missing case in
 * `RustTrainDirBridge.ts`. The parent points `NEAT_AI_BACKPROP_LIB_PATH` at a
 * file that is not a library; `trainDir` must refuse with `LIBRARY_MISSING`
 * rather than train any other way. Prints `REASON=<reason>` and the message on
 * a refusal, or `TRAINED` if it trained.
 */
import { Creature } from "@creature";
import { Costs } from "@costs";
import { makeDataDir } from "@architecture/DataSet.ts";
import { trainDir } from "@architecture/Training.ts";
import { RustTrainDirError } from "@errors/RustTrainDirError.ts";
import { setLogger, SILENT_LOGGER } from "@utils/Logger.ts";

if (import.meta.main) {
  setLogger(SILENT_LOGGER);
  const creature = new Creature(2, 1);
  const dir = makeDataDir(
    [
      { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
      { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
    ],
    2,
    { input: 2, output: 1 },
  );
  try {
    trainDir(
      creature,
      dir,
      { iterations: 1, disableRandomSamples: true },
      Costs.find("MSE"),
    );
    console.log("TRAINED");
  } catch (error) {
    if (!(error instanceof RustTrainDirError)) throw error;
    console.log(`REASON=${error.reason}`);
    console.log(error.message);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
}
