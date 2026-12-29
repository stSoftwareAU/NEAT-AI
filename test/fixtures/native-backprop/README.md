# Native backpropagation fixtures (Issue #4119)

Captured from the real `libneat_ai_backpropagation` and
`neat_ai_backpropagation` binaries, never hand-written. They pin the C ABI
contract that `src/architecture/training/NativeBackpropLibrary.ts` parses (one
parser reads both the CLI `capabilities` output captured here and the library's
`neat_backprop_capabilities` symbol). Do not edit them by hand; regenerate from
the producers below if the contract moves.

| Binary        | Source                                             | Version  | Deadline capability                                                       |
| ------------- | -------------------------------------------------- | -------- | ------------------------------------------------------------------------- |
| NEW engine    | stSoftwareAU/NEAT-AI-Backpropagation git `947cbb5` | `0.1.50` | yes (`deadline` v1)                                                       |
| LEGACY engine | stSoftwareAU/NEAT-AI-Backpropagation git `f444bc4` | `0.1.49` | no (no `neat_backprop_capabilities` symbol, no `capabilities` subcommand) |
| COST engine   | stSoftwareAU/NEAT-AI-Backpropagation git `af89dfb` | `0.1.58` | yes (`deadline` v1 and `cost` v1)                                         |
| TARGET engine | stSoftwareAU/NEAT-AI-Backpropagation git `a848267` | `0.1.59` | yes (`deadline` v1, `cost` v1 and `targetError` v1)                       |

The CI NEW engine now builds `038b3a25625dfc0ef08e449fd8978603469f6820`
(v0.1.74). The earlier captures above remain for legacy contract coverage.
`capabilities-variational.json` is the unmodified JSON content captured from
that revision's CLI `capabilities` command (pretty-printed). It advertises
variational v1 with `ordinary`, `variational`, `jitter` and `pointEstimate`, as
well as deadline, cost, outputWeights and targetError. Unlike the historical
cost capture, its cost list contains MSE, MAE and RMSE.

## Files

- `capabilities-cost.json` — the stdout of the COST engine's CLI `capabilities`
  subcommand, pretty-printed the same way (Issue #4241). It adds the `cost` v1
  entry: `requestField` `cost`, `cliFlag` `--cost`, and the costs the trainer
  measures with, `MSE`, `MAE`, `RMSE` and `CostFX`.

- `capabilities-target-error.json` — the stdout of the TARGET engine's CLI
  `capabilities` subcommand, pretty-printed the same way (Issue #4241). It adds
  the `targetError` v1 entry: `requestField` `targetError` and `cliFlag`
  `--target-error`.

- `capabilities-new.json` — the stdout of the NEW CLI `capabilities` subcommand,
  pretty-printed (whitespace only; content unchanged):

  ```sh
  <new-engine-dir>/neat_ai_backpropagation capabilities
  ```

  The legacy CLI has no such subcommand; it exits 2 with
  `error: unrecognized subcommand 'capabilities'`, so no fixture is captured
  from it.

- `ffi-response-legacy.json` — the real `neat_backprop_train` response from the
  LEGACY library (`0.1.49`). No `timedOut`, `timeout`, `completedEpochs`,
  `baselineMeasure` or `bestMeasure` fields; `baselineMse` and `bestMse` are
  numbers.

- `ffi-response-new-completed.json` — the NEW library (`0.1.50`), a run with no
  deadline. `timedOut` is `false`, `timeout` is `null`, both measures are `full`
  with `records: 100`, and `baselineMse` / `bestMse` are numbers equal to their
  measure's `mse`.

- `ffi-response-new-timed-out-expired.json` — the NEW library with
  `deadlineEpochMs: 1` (already expired, so the run stops before any work).
  `timedOut` is `true`, `timeout` is
  `{"phase":"start","completedEpochs":0,"weightsChanged":false,"deadlineEpochMs":1}`,
  both measures are `unmeasured`, `baselineMse` / `bestMse` are `null`, and
  `bestCreatureJson` equals the input creature.

- No `ffi-response-new-timed-out-partial.json`. A `partial` measure needs the
  deadline to land inside the baseline measurement, which is a narrow and
  nondeterministic window (1–10 ms offsets gave `unmeasured`, 13 ms and above
  gave `full`, in a sweep on the tiny creature). It was skipped rather than
  invented.

- No CLI capture. `trainDir` has no CLI backend since Issue #4241, so the
  `cli-train-legacy/` replay was removed with it.

## How the FFI responses were produced

A throwaway Deno driver (not kept in the repository) loaded the library directly
over FFI and called `neat_backprop_train`, with:

```sh
deno run --no-config --no-lock --allow-ffi --allow-read --allow-write driver.ts <libPath> <outFile> [deadlineEpochMs]
```

- `<libPath>`: `<legacy-engine-dir>/libneat_ai_backpropagation.so` for the
  legacy file, `<new-engine-dir>/libneat_ai_backpropagation.so` for the new
  ones.
- The dataset is a temporary directory holding `0.bin`: 100 little-endian f32
  `(x, 2x)` pairs, with `x` cycling through `0.1 … 1.0`.
- The creature is the 1-input / 1-output identity chain `input-0 → h1 → h2 → o1`
  (all weights `1.0`, all biases `0.0`, `IDENTITY` squashes, `semanticVersion`
  `4.0.0`, `forwardOnly` true).
- Request: `creatureJson` (the creature above, stringified), `trainingData` (the
  dataset directory), `outputDir` (a temporary directory), `epochs: 1`,
  `seed: 1`, `disableRandomSamples: true`, `learningRate: 0.01`,
  `learningRateStrategy: "fixed"`, `learningRateDecay: 0.0`,
  `maximumBiasAdjustmentScale: 1`, `maximumWeightAdjustmentScale: 1`,
  `stepScale: 0.01`, `normaliseGradients: false`. No other fields.
- `deadlineEpochMs` is present only for the expired capture (value `1`). It is
  omitted entirely for the legacy and completed captures, because the legacy
  engine rejects unknown request fields.

## Normalisation

The temporary `outputDir` is machine-specific, so it was replaced with the
placeholder `<OUTPUT_DIR>` in `bestPath` and `journalPath`. Nothing else was
changed. The `bestCreatureJson` strings are verbatim engine output.

## Process lifetime fixture (Issue #4126)

`test/architecture/training/fixtures/WedgedNativeTrainer.c` is a deliberately
blocking ABI/CLI stand-in, compiled with `cc` by the macOS/Linux process tests.
It replays the response captures above; it does not implement gradient training.
The CLI reads `train <creature> <data> --output-dir ...` and writes
`result.json`, matching the deadline-capable bridge contract. Error cases return
non-zero and carry a cause string.

The cancellation tests hold training on a POSIX pipe, advance the existing
watchdog's injected clock past the recorded deadline plus grace, and check real
worker quarantine and natural process exit through `evolveDir`. A separate case
releases the native call after the worker has terminated, exercising late reads
of the request and writes to the output structure. The 30-second process
watchdog bounds a hang; it is not a performance assertion.
