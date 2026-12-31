# 🚪 Process Does Not Exit After a Run

This document covers a run that finishes its work but whose process never exits:
the call has returned, yet the terminal never comes back. See the index in
[`../TROUBLESHOOTING.md`](../TROUBLESHOOTING.md) for other categories.

## Which runs can do this

| Entry point | What does its work                                  | Can it keep the process alive?         |
| ----------- | --------------------------------------------------- | -------------------------------------- |
| `evolveDir` | Threads inside `libneat_ai` (Issue #4502)           | No                                     |
| `evolveRL`  | The same threads, and Deno workers for the episodes | Yes, while an episode never yields     |
| Your script | Whatever it left open                               | Yes: a timer, a server or a subprocess |

## `evolveDir`

Scoring, breeding, training and discovery run on threads of the library, and
such a thread never keeps the process alive. A training that is still running
when the run ends is left behind. It stops at its own deadline, or with the
process.

The end of a run waits a little for work that is still running, up to five
seconds, after the population is saved. When something is still running after
that, the log says so:

```text
[evolveDir] 1 native call(s) that nobody waits for still run; each ends by itself, or with this process at the latest
```

The run then returns all the same. See
[Timeouts](../TIMEOUTS.md#-the-end-of-a-run).

> [!NOTE]
> Before Issue #4502 this work ran in Deno workers, and one that was inside a
> native call could keep the process alive. The option
> `exitOnUnreclaimableWorkers` ended the process when that happened. It is still
> accepted, so that a script that sets it goes on working, but it no longer does
> anything.

## `evolveRL`

Episodes run your environment in Deno workers. `Worker.terminate()` cannot stop
a worker that is busy in synchronous JavaScript or WebAssembly, and Deno stays
alive as long as that worker does. So an environment with a loop that never ends
keeps the process alive after `evolveRL` has returned.

```mermaid
sequenceDiagram
    participant App as Your script
    participant Evolve as evolveRL
    participant W as Episode worker
    Evolve->>W: play an episode
    Note over W: a loop that never yields
    Evolve->>W: terminate()
    Evolve-->>App: result
    App->>App: save results and run the last statement
    Note over App,W: the process waits for the worker
```

## Fix

Give the environment a limit of its own, so that an episode always ends. If the
script must end in any case, finish your own work first and then exit
explicitly:

```ts
const creature = await network.evolveRL(environment, options);
await saveResults(creature); // your own cleanup, awaited
Deno.exit(0);
```

`Deno.exit()` ends the process immediately, so any work not yet flushed is lost.
Await everything you need before you call it.

## See also

- [Workers and parallel evaluation](../config/WORKERS.md): how many workers a
  run has, and what each does.
- [Timeouts](../TIMEOUTS.md): when a run gives up work that does not end.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
