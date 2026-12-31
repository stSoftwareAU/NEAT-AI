# ⏱️ Timeout semantics — the T+15 hard cap

How long can an evolution run take? This page says what the option
**`timeoutMinutes`** promises, for `evolveDir`, `evolveDataSet` and `evolveRL`.

> [!IMPORTANT]
> **The promise in one line:** a run with `timeoutMinutes = T` returns within
> **`T + min(15, T)` minutes**. It gives up the work under way and keeps the
> best creature that a complete generation had. A run with `T = 45` is back
> inside the hour, which leaves its caller time to save.

The first generation is the one exception. Without it a run has nothing to show,
so it may go on for longer, up to a bound of its own.

The run and its clock are in Rust (Issue #4506):
[`neat-ai/src/evolve/run.rs`](../neat-ai/src/evolve/run.rs) and
[`neat-ai/src/budget.rs`](../neat-ai/src/budget.rs). JavaScript that blocks its
own event loop does not hold up a run of `evolveDir`.

## 🧩 The deadlines

All of them count from the moment the method was called. `Deadlines::of` in
`budget.rs` works them out.

| Deadline             | After the start, in minutes   | What happens then                                                     |
| -------------------- | ----------------------------- | --------------------------------------------------------------------- |
| **End time**         | `max(1, T)`                   | No other generation starts. The run waits for trainings and searches. |
| **Hard cap**         | `T + min(15, max(1, T))`      | What still goes on is given up, and the run returns.                  |
| **First generation** | the hard cap `+ min(60, 4×T)` | The first generation is given up, and the run returns without one.    |

Without `timeoutMinutes`, or with 0, a run has none of these. It ends after
`iterations`, at `targetError`, or when it is told to.

## 🛑 What stops, and when

```mermaid
flowchart TD
    G["A generation is complete"] --> E{"Past the end time,<br/>or done otherwise?"}
    E -- no --> N["Next generation"]
    N --> H{"Past the hard cap<br/>meanwhile?"}
    H -- no --> G
    H -- yes --> D["Give the generation up<br/>hard-deadline"]
    E -- yes --> W["Wait for trainings and searches,<br/>up to the hard cap"]
    W -- "one of them made a creature" --> M["One more generation<br/>to take it in"]
    W -- "nothing to add" --> R["Save the population and return"]
    W -- "hard cap" --> D
    M --> R
    D --> R
```

- **A generation** looks at the clock between its creatures, while it scores,
  tunes, breeds and mutates. One that is given up leaves no trace: the
  population of the last complete generation is kept, and saved.
- **Fine tuning** makes no more candidates once the end time has come. It keeps
  those that it has. One that can't be made whole is dropped with a warning, and
  one line says how many were (`unrepairableDropped=<n>`). The warning names the
  creature that it came from and the cause. Any other fault is still an error.
- **A training** has one deadline, fixed when it is asked for: the earliest of
  now + [`trainingTaskTimeoutMinutes`](config/TRAINING.md), the end time and the
  hard cap. Waiting for its turn does not extend it. With less than a second to
  go, it is not started at all, and the log says so.
- **A search for a better structure** gets its minutes from
  `discoveryRecordTimeOutMinutes` and `discoveryAnalysisTimeoutMinutes`, and
  ends at the hard cap at the latest. When the environment says when the whole
  task has to be done (`GRQ_TASK_DEADLINE_EPOCH`, or `GRQ_TASK_MAX_SECONDS` from
  now on), it gets no more than that. The environment can shorten a search and
  never lengthen it.
- **A replay** of what earlier searches found ends at the hard cap too.
- **`SIGTERM`** lets the generation that goes on complete. The run then saves
  and returns.

`terminationReason` in the result says how a run was cut short:

| Reason                      | Meaning                                                                     |
| --------------------------- | --------------------------------------------------------------------------- |
| `"overrun"`                 | Its time was over while trainings or searches still went on.                |
| `"hard-deadline"`           | The hard cap came first, and work was given up.                             |
| `"first-generation-wedged"` | Not even the first generation was complete at its bound. `generation` is 0. |

It is absent when the run ended by itself.

## 🧟 A training that does not come back

The trainer stops by itself at its deadline. One that still has not answered 30
seconds later is given up:

```text
[Neat] Stuck-task watchdog abandoning 1 training request(s) still unanswered after deadline + grace: 6c800994
```

The run goes on without it. Its thread is left to end by itself, and never keeps
the process alive. Should an answer still come, it reaches no creature.

## 🧠 The native trainer and the per-task deadline (Issue #4119)

Every training runs in the trainer of
[NEAT-AI-Backpropagation](https://github.com/stSoftwareAU/NEAT-AI-Backpropagation),
which is part of the library (Issue #4620). This holds for the trainings of a
run and for `trainDir`, whose deadline comes from `trainingTimeOutMinutes`.

The trainer looks at the clock within an epoch too, after each batch. At its
deadline it stops and returns the best that it has, with `timedOut: true`. That
is the weights that it learnt so far, or the creature as it came when it learnt
nothing. A deadline that has passed already is no error either: the trainer
returns at once.

How good the weights are, it says in `bestMeasure`:

| `bestMeasure`  | Measured over          | The `error` in the result                                         |
| -------------- | ---------------------- | ----------------------------------------------------------------- |
| `"full"`       | all the records        | what the trainer measured                                         |
| `"partial"`    | only the first records | the error that the creature had before, as the two do not compare |
| `"unmeasured"` | nothing                | the same                                                          |

A creature without an error from before gets `NaN`, and a run treats that as a
training that failed.

A run gives each trained creature a place in the next generation, where it is
scored like any other. Only one with a full measure is tuned further first, or
counts towards the rule that leaves creatures out which training makes worse.

The library then finishes the trained creature
([`neat-ai/src/training/finish.rs`](../neat-ai/src/training/finish.rs)). On a
creature of 13,000 neurons one such step can take a minute, so none begins after
the deadline:

- **Nothing was learnt:** the creature is returned as it came. The log line ends
  with `returning the input creature`.
- **The deadline has passed:** the trained weights are returned without a
  smaller copy. The log says `reached its deadline before finalisation`.
- **It passes while the smaller copy is made:** the same, and the log says
  `deadline passed during finalisation`.

`timedOut` means that the trainer itself was stopped. It stays false when only
the finishing ran out of time.

## 🧹 The end of a run

Once a run is over, it saves the population to `creatureStore`. Then it waits up
to 5 seconds for its threads to end. When one is still inside a native call, the
log says so and the run returns all the same:

```text
[evolveDir] 1 native call(s) that nobody waits for still run; each ends by itself, or with this process at the latest
```

Results that came in too late are named in the log
(`Training … discarded at teardown`, `Discovery … abandoned at teardown`).

## 🐕 The watchdog

A run looks at the clock between the things that it does. One that is stuck in a
call it cannot get out of, to a graphics driver for example, never does. So a
thread of its own watches it
([`neat-ai/src/evolve/watchdog.rs`](../neat-ai/src/evolve/watchdog.rs)). When
the run still goes on **5 minutes** after its last deadline, that thread writes
one line and ends the process with `SIGKILL`. What was saved before is safe.

The last deadline is the first generation's bound until that one is complete.
After that it is the hard cap, or the moment when the first generation was
complete if that was later. `evolveRL` is watched until its caller has heard of
the end, because its episodes run in the caller's process.

| Exit | The line has                              | What happened                                                       |
| ---- | ----------------------------------------- | ------------------------------------------------------------------- |
| 137  | `First generation wedged after <s>s`      | The first generation never ended.                                   |
| 137  | `Run wedged after <s>s at generation <n>` | `<n>` generations were complete, and the run never ended.           |
| 137  | nothing of the kind                       | Something else killed the process: its caller, or a lack of memory. |

Both lines end with what the run was doing and for how long:
`phase=fitness for 1260s`.

### 🧱 A limit from outside

A run without `timeoutMinutes` has no watchdog. A caller that starts one process
for each run should therefore have a limit of its own. For `timeoutMinutes = T`,
end the process at:

```text
start + T + min(15, max(1, T)) + min(60, 4×T) + margin   (minutes)
```

Take a margin of more than 5 minutes, so that the watchdog comes first and its
line tells what happened. With `T = 6` the hard cap is at 12 minutes, the bound
of the first generation at 36, and the watchdog's kill at 41.

## ✅ Tests

| What                                                       | Where                                                 |
| ---------------------------------------------------------- | ----------------------------------------------------- |
| The deadlines, and how long a training may take            | `neat-ai/src/budget.rs`                               |
| How a run ends at each of them, and what it keeps          | `neat-ai/src/evolve/run/tests.rs`                     |
| Trainings that are stuck, and calls that never end         | `neat-ai/src/evolve/heavy/tests.rs`                   |
| The watchdog's two lines, and when it lets a run be        | `neat-ai/src/evolve/watchdog.rs`                      |
| The exit code, and a caller that blocks its own event loop | `test/creature/EvolveFirstGenerationBusyLoop_test.ts` |
| `evolveRL` at its deadline, and with a signal              | `test/creature/EvolveRun.ts`                          |

## 🔗 Related

- [CONFIGURATION_GUIDE.md](CONFIGURATION_GUIDE.md): every option,
  `timeoutMinutes` included.
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md): what to do when a run does not stop
  when you expect it to.
