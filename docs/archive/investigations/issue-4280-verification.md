# Issue #4280: discovery verification record

Part of [#4280](https://github.com/stSoftwareAU/NEAT-AI/issues/4280). The
tracing, analysis-deadline and estimator changes are merged, and a follow-up
change bounds awaited cleanup (success and error paths), focus selection, the
fallback analysis, and the native-path squash and combined analysis, each raced
against the analysis deadline plus grace in JS. The follow-up bounds (#4370) are
in the [v9.1.57](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.57)
GitHub tag but not in the JSR 9.1.57 package, which was built from the commit
before #4370. JSR 9.1.58, published on 22 December from `00b2987d`, is the first
JSR release that contains them. A race abandons the work but does not cancel
native work already running, so pending record reads and stuck native calls no
longer hold the response. The closing GRQ-7 log is recorded in
[Closing production evidence](#closing-production-evidence-grq-7-on-9142-20-december-2026).
The fault and its cause have been reproduced in a container (see
[Controlled reproduction](#controlled-reproduction-23-december-2026)), and a
published production log from a different, GPU-enabled host shows three
discoveries completing on 9.1.42 (see
[Production run on 9.1.42](#production-run-on-9142-19-december-2026)). Here,
[Discovery](../../GLOSSARY.md#-themed--house-terms) means the library's
error-guided structural search. GPU means graphics processing unit.

## Revalidation against Develop

Reviewed `Develop@2120fc1943cf6aa9637c433a33aee0d375aba2c0` on 21 December 2026.
Classification: **partially superseded**. These merged changes are preserved;
the earlier evidence-only update of this record (before the follow-up below)
changed no production code or tests.

| Delivered requirement                                                                                                           | Merged change                                              | Source commit                              |
| ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------ |
| Per-neuron entry/exit tracing; fallback race bounded by the analysis deadline, including when the per-chunk cap is zero         | [#4286](https://github.com/stSoftwareAU/NEAT-AI/pull/4286) | `2118181bbe02a08d19e3cfac7298ffe1f308aa85` |
| Deadline checks during synchronous squash/harmful-neuron work; real worker settlement and termination regression                | [#4289](https://github.com/stSoftwareAU/NEAT-AI/pull/4289) | `b98b87b17c682adad1cfafb659a4188fa4fb9186` |
| Deadline checks inside a candidate squash's scoring pass                                                                        | [#4291](https://github.com/stSoftwareAU/NEAT-AI/pull/4291) | `17f1288b184cf8855c49e8d80ff680d996061d12` |
| Linear error-share pass, defined recurrent-edge treatment, checks around the impact estimate, deep-network candidate regression | [#4336](https://github.com/stSoftwareAU/NEAT-AI/pull/4336) | `c9d8195661f157e1a80feba2a0266abf241b3535` |

GitHub commit-history queries used the fully qualified paths below, with
`since=2026-12-15T03:06:16Z` and the reviewed head as `sha`:

- `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`:
  #4286.
- `src/architecture/ErrorGuidedStructuralEvolution/DiscoverStructureAnalysis.ts`:
  #4286 and #4289.
- `src/architecture/ErrorGuidedStructuralEvolution/DiscoverSquashAnalysis.ts`:
  #4286, #4289, #4291, #4336 and
  [#4297](https://github.com/stSoftwareAU/NEAT-AI/pull/4297)
  (`9b70bc9cdb1ac0d16e80e9f86d9ed2637d77b302`). #4297 moves scalar activation
  maths to WebAssembly and retains the deadline checks; that migration is
  preserved too.
- `src/discovery/NeuronErrorImpactEstimator.ts`: #4336.
- `INTENT.md`: no commits returned; the contents endpoint returned HTTP 404.

The corresponding commit details and pull requests were read through `gh`. This
completes the source-path lookup omitted by the worker's initial revalidation.

## Local regression evidence

On the reviewed head, Deno 2.9.9 on Linux aarch64 returned
`ok | 75 passed | 0 failed` for:

```sh
timeout 240 deno test --no-prompt \
  --allow-read --allow-write --allow-env --allow-ffi --allow-run --allow-net \
  test/discovery/NeuronErrorImpactEstimator.ts \
  test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts \
  test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts \
  test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts \
  test/docs/LiveDocsNoPrivateGrqReference.ts \
  test/docs/ArchiveDocsNoPrivateRepoSlugs.ts \
  test/scripts/FormatConsistency.ts \
  test/creature/NeuronUuidStability.ts \
  test/creature/SemanticVersionStability.ts \
  < /dev/null
```

| Existing test file                                                       | Passed | Behaviour exercised                                                                                                                                                                          |
| ------------------------------------------------------------------------ | -----: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/discovery/NeuronErrorImpactEstimator.ts`                           |      8 | Literal small-network shares, multiple outputs, shared upstream paths, 20 hidden layers, self-loop and backward-edge rules                                                                   |
| `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`          |     16 | Trace outcomes, load/compute/scoring/impact deadlines, errors, logging disabled, deep-network improving candidate                                                                            |
| `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`  |      3 | Native analysis refused; slow compute settles within fake-clock deadline plus grace; deep-network candidate returns; answered workers terminate cleanly; unanswered-request negative control |
| `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts` |      7 | Unsettled asynchronous analysis timeout, successful completion, deadline forwarding, race-budget boundaries and failed-chunk handling                                                        |

The command also passed 15 documentation-boundary tests, two formatting tests
and the 12 tests in each of the neuron UUID and semantic-version invariant
files. The four issue-specific files above account for 34 of its 75 tests.

The worker tests use a real Deno worker and the production message/analysis
loops, with injected native responses and clocks. They do not exercise an actual
production workload or prove a real host's wall-clock deadline. In particular,
the gated-read test in `DiscoverAnalysisPerChunkTimeout.ts` releases its reads
in `beforeCleanUp`: it proves analysis-loop settlement, not public request
settlement while those reads remain pending.

### Pending-read cleanup limitation

Before the follow-up change below, a public `recordDirectory` probe reproduced
the verifier's reported limitation on this branch. It used a one-hidden-neuron
creature, four binary training records, a forced focus neuron, a three-second
analysis budget and `discoveryAnalysisPerChunkMaxMs: 0`. Injected dependencies
kept recording available, made native `analyzeParallel` return `null`, and held
the fallback focus-neuron record reads on an unresolved promise. The injected
environment reader returned `"1"` for `NEAT_DISCOVERY_AWAIT_CLEANUP`; no shared
process environment was changed.

The probe observed the analysis deadline's `aborted mid-flight` message and
entry into cleanup. The request was still pending with two record reads held.
Releasing those reads allowed `recordDirectory` to settle with
`analysisOutcome="stalled"`. This was an ad hoc verification probe, not a new
committed regression test or a production-host reproduction.

The source explained the result at the time:

- `DiscoverStructureBase.ts::cleanUp` awaits `Promise.allSettled` over the
  combined analysis tail and `pendingDataOperations` without a time bound.
- `DataRecorder.ts::runCleanup` awaits that cleanup when
  `NEAT_DISCOVERY_AWAIT_CLEANUP=1`; `recordFiles` awaits `runCleanup` before
  returning its analysis result.
- The analysis-loop timeout therefore did not bound this public request path. An
  unresolved focus-neuron read could keep the request pending after analysis had
  timed out, so the unconditional "always answers" criterion was recorded as
  partial.

**Follow-up (2026-12-22):** a later change closes this implementation case for
the paths listed above (cleanup, focus selection, fallback analysis, native
squash and combined analysis); it does not cover work outside those awaits.
`DataRecorder.runCleanup` now bounds its wait for
`DiscoverStructureBase.cleanUp()` at the later of the analysis deadline and the
cleanup start, plus `CLEANUP_DEADLINE_GRACE_MS` (2,000 ms). With
`NEAT_DISCOVERY_AWAIT_CLEANUP=1`, a cleanup still running at that point no
longer holds the request: `recordDirectory` returns its result, logs a warning
containing `cleanup still running`, and the cleanup continues in the background,
always logging `cleanup failed` on failure and logging its completion only when
discovery logging is on. When `DiscoverStructureBase.isDrainingForCleanup()`
shows cleanup still waiting on in-flight reads at the bound, the
result-checkpoint barrier is released so `WorkerProcessor` does not wait its 60
s for an abandoned drain; a removal already under way still holds it. The error
path in `recordFiles` now goes through the same bounded `runCleanup`. If the
abandoned reads settle later, the background removal can delete a
`worker-result-checkpoint.json` written after the barrier was released; the
result was already returned on the wire, so this costs only the lost-message
safety net. Focus selection is bounded the same way: `runAnalysisLoop` races
`selectNeuronsWeightedByError` (which can wait on native ranking) against the
analysis deadline plus the per-chunk grace, abandons it with a
`focus selection still running` WARN, and reports `analysis-timeout` on the
first pass. The native-path squash analysis is now raced the same way, logging a
`squash analysis still running` WARN and reporting `stalled` while keeping the
native candidates already mapped. A squash that stops itself at the analysis
deadline inside the grace reports the cut, so the first pass reports
`analysis-timeout` rather than `completed`. The native combined analysis is
raced against the same bound, logging `native combined analysis still running`,
stopping before any mapping and reporting `stalled`. Regression tests:

- `test/ErrorGuidedStructuralEvolution/FocusSelectionDeadline.ts` (unit)
- `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts` (unit, native
  squash or combined analysis that never settles, and a real squash analysis
  that stops itself at the deadline)
- `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts` (public
  `recordDirectory`, native analysis unavailable, a focus-neuron record read
  held open, awaited cleanup, including the native-ranking case)
- the barrier cases in
  `test/ErrorGuidedStructuralEvolution/DiscoveryCleanupReporting.ts`

This did not change the production-evidence criterion, which was still missing
at that point.

## Production evidence searched

This section and its rechecks are kept as the history of the search. They looked
only at the failure-log archive and concluded that the evidence had to be copied
from a host by hand. That was wrong: the hosts also publish log snapshots to a
second repository, which holds the
[closing evidence](#closing-production-evidence-grq-7-on-9142-20-december-2026).

The frozen production-log archive snapshot is
`Develop@8bc45e7cc69bc4cced89b6a1bcc50f35d78e56b1`, committed at
`2026-12-21T21:53:14Z`. Its recursive tree reported `truncated: false`; neither
accepted host's log is present.

- `GRQ-7-nigel.log`: no commits from the #4336 merge (`2026-12-18T18:47:23Z`)
  through this snapshot. Its latest path change is
  `401ce5411192023bda77d680ae8e0cedd52f76f6`, removal on `2026-12-15T03:07:04Z`.
- `GRQ-16-grq.log`: the same post-fix query returned `[]`. Its latest path
  change is `8e5024c373c746ada70d62cacfc08ea0c81cb1a3`, removal on
  `2026-12-17T03:06:29Z`. The owner's 16 December comment on #4280 accepts this
  no-GPU host as an alternative evidence source.
- The paginated archive history in that window contained 216 commits across
  three pages; no commit subject named GRQ-7 or GRQ-16. This subject search
  supplements the path queries and complete current tree; it does not prove
  anything about unpublished logs or differently named historical files.

At that snapshot, release availability is confirmed:
[v9.1.42](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.42),
published `2026-12-18T18:47:42Z`, resolves directly to the #4336 merge commit
`c9d8195661f157e1a80feba2a0266abf241b3535`. The downstream consumer's
`deno.json` at `Develop@c76ec346849e880fdebed5fda992ab71bb34aeeb` pins
`jsr:@stsoftware/neat-ai@9.1.43`. A source pin does not establish what either
accepted host executed.

| Required production evidence                                                        | Result at the final recheck                 |
| ----------------------------------------------------------------------------------- | ------------------------------------------- |
| Host and actually executed fixed release                                            | Missing for both accepted hosts             |
| GPU analysis unavailable during the discovery                                       | Missing on a fixed-release run              |
| Discovery identifier and complete analysis/response trace                           | Missing                                     |
| Matching `evolveDir` teardown and return context                                    | Missing                                     |
| Neither `results are lost` nor `could not be stopped` within that evidence interval | Not assessed: no qualifying interval exists |

The table is the result on 22 December. The
[closing evidence](#closing-production-evidence-grq-7-on-9142-20-december-2026)
found on 23 December supplies each row.

### Recheck (22 December 2026)

Archive `Develop@7b5fe244b6146948d27ce8b8eff05d1278e62160` (committed
`2026-12-22T08:38:46Z`) lists no files at its contents endpoint. Path-history
queries for `GRQ-7-nigel.log` and `GRQ-16-grq.log` with
`since=2026-12-18T18:47:23Z` both returned no commits. That window holds 257
archive commits, and none of their subjects names GRQ-7 or GRQ-16. The last
failure push from GRQ-16 was `2026-12-16T22:35:14Z`, and from GRQ-7 it was
`2026-12-14T15:15:25Z`. Before #4336 shipped, GRQ-16 pushed failure logs on 12,
15, 16 and 16 December. This is circumstantial only: no failing run from either
host has been published since the #4336 releases (9.1.42 and later, which still
lack #4370), but the archive cannot show whether either host ran at all.

The production log archive is a failure triage queue, not an archive of all
runs. The downstream consumer's log publisher pushes a run's log, cut to its
first 200 and last 2,000 lines when it is longer, only when that run fails; a
degraded-but-green run gets a separate `-degraded` file. Each host and user has
one fixed slot, so a later failure replaces an earlier one. Every log-push
commit subject among the archive's 500 most recent commits records a non-zero
exit status: 438 `status 1`, 2 `status 137`, 1 `status 133` and 1 `status 46`;
the rest are triage commits. Consequently, a run in which every stage passes is
never published. A published log can still hold a clean `evolveDir`, because the
run may have failed at a later stage: the
[9.1.42 production run](#production-run-on-9142-19-december-2026) is one. Triage
deletes each log once it has been classified, so the current tree says nothing
either way: GRQ-7 published a failure log on 14 December and GRQ-16 on 16
December, and both are absent now. Only the path history shows whether a failing
run was published, and neither the tree nor the history can show a pass or prove
that a run happened.

Release availability (22 December): the code changes of #4286, #4289, #4291 and
#4336 first shipped in
[v9.1.42](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.42), and
#4359 changed docs only. #4370 (merge commit `837917c5135d`; bounded cleanup,
focus selection, native squash and combined analysis) is **not** in the JSR
9.1.57 package. Three commits reached Develop within 45 seconds, all carrying
`"version": "9.1.57"`: `bb754d14` (#4346), then `837917c5` (#4370), then
`73908e8e` (#4371). The Publish workflow publishes a version only when JSR does
not have it yet. Its run for `bb754d14` published JSR 9.1.57
(`2026-12-22T10:18:53Z`). The run for `837917c5` was cancelled, and the run for
`73908e8e` skipped the publish step. JSR 9.1.57's
`src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts` and
`DataRecorder.ts` match `bb754d14` apart from rewritten import specifiers, and
contain neither `raceBudget` nor `CLEANUP_DEADLINE_GRACE_MS`, which #4370 added.
The [v9.1.57](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.57)
GitHub release tag points at `73908e8e` and does contain #4370, so the tag and
the JSR package of the same version differ. The consumer installs from JSR.
Until 9.1.58 was published at 11:49 UTC that day, 9.1.57 was the newest JSR
version, so no JSR release contained every fix (see the 9.1.58 recheck below).
The downstream consumer's `deno.json` at
`Develop@c6aaa7666ef3c6b90ab721187e74d3f789529b7f` pins
`jsr:@stsoftware/neat-ai@9.1.56`, which does not contain #4370. A source pin
still does not establish what either accepted host executed.

### Recheck (22 December 2026, after 9.1.58)

Checked at about 12:00 UTC. JSR `@stsoftware/neat-ai` 9.1.58 was published at
`2026-12-22T11:49:44Z` by Publish workflow run 51049767799 from Develop commit
`00b2987d691b` (the #4372 merge). Its published
`src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`
contains `raceBudget` and matches `00b2987d` apart from import lines, and its
`DataRecorder.ts` contains `CLEANUP_DEADLINE_GRACE_MS`. So 9.1.58 is the first
JSR release that contains #4370, and it was the newest JSR version at the time
of the check.

The downstream consumer's `deno.json` at
`Develop@8853596ea00b8e9bab69d09c53a993f02e33db28` (committed
`2026-12-22T11:31:53Z`) pins `jsr:@stsoftware/neat-ai@9.1.57`, which does not
contain #4370. The archive's newest commit is still
`Develop@7b5fe244b6146948d27ce8b8eff05d1278e62160`, with nothing new from GRQ-7
or GRQ-16.

The external remainder therefore waits only on the consumer moving its pin to
9.1.58 or later, and on an operator producing and copying one complete
fixed-release run log as the runbook describes. A source pin still does not
establish what either host executed, and absence of logs is not success.

### Recheck (22 December 2026, about 13:30 UTC)

JSR `@stsoftware/neat-ai` 9.1.59 was published at `2026-12-22T12:33:26Z` by
Publish workflow run 51058273647 from Develop commit `2acf559b1f35` (the #4374
merge, which changed documentation only). Its published
`DataRecorderAnalysis.ts` contains `raceBudget` and its `DataRecorder.ts`
contains `CLEANUP_DEADLINE_GRACE_MS`, so 9.1.59 also contains #4370 and is the
newest JSR version. The downstream consumer's `deno.json` is still at
`Develop@8853596ea00b8e9bab69d09c53a993f02e33db28` and pins
`jsr:@stsoftware/neat-ai@9.1.57`. The archive's newest commit is now
`Develop@0df2b3f4d006d7befbcb4422c0b9a71fc2cbd5ad` (`2026-12-22T13:18:58Z`), a
degraded green run from a different host; it has no commit touching the GRQ-7 or
GRQ-16 log paths, or their `-degraded` variants, since 9.1.58 was published. The
88 tests in the ten #4280 regression files under
`test/ErrorGuidedStructuralEvolution/` and
`test/discovery/NeuronErrorImpactEstimator.ts` pass at `2acf559b`.

Why the issue keeps returning to implementation: the Vibe Coder worker's
mixed-verification intake
([stSoftwareAU/VibeCoder#5971](https://github.com/stSoftwareAU/VibeCoder/issues/5971),
`classifyCriterion` in `worker/deno/lib/mixed_verification_intake.ts`) is meant
to move a post-release evidence criterion into a separate evidence issue so the
code issue can close. Its classifier counts a criterion as post-release evidence
only when the text has both a verification term (here `evidence`) and a
post-release context phrase such as "after release", "post-release", "once
deployed" or "in production". The closing criterion's wording, "a quoted GRQ-7
log on the fixed release", has no such phrase, so intake keeps it as code work,
and the issue is retried even when, as since #4370, no code is left to
implement. That classifier is in the Vibe Coder repository, not here, so the gap
cannot be fixed from this repository. This record does not reword the approved
issue text.

### Recheck (22 December 2026, about 15:30 UTC)

The downstream consumer now pins a fixed release. Its `deno.json` at
`Develop@9b5a317b3fb5d11399f9db0dd9c4b812082ed002` (committed
`2026-12-22T14:29:51Z`) pins `jsr:@stsoftware/neat-ai@9.1.59`; its parent
`c927fd9a3ec21c06bf3f1790ba543c8f1acbc706` pinned 9.1.57. That is the first
consumer pin on a JSR release containing #4370 (9.1.59's published source is
checked in the 13:30 recheck above). JSR 9.1.60, published at
`2026-12-22T14:12:14Z` from Develop commit `c455a75685da`, is now the newest
version; its published `DataRecorderAnalysis.ts` contains `raceBudget` and its
`DataRecorder.ts` contains `CLEANUP_DEADLINE_GRACE_MS`.

The production log archive's newest commit is
`Develop@9746605fc445cf382aef4c7d435c1f3b52a7c887` (`2026-12-22T14:23:39Z`). Its
tree holds two `-degraded` files from other hosts (GRQ-3 and Mac-Ultra-M2), and
neither concerns discovery. Path queries with `since=2026-12-22T11:49:44Z` (the
9.1.58 publication) for `GRQ-7-nigel.log`, `GRQ-16-grq.log` and their
`-degraded` variants each returned no commits. The pin had been in place for
about an hour at this check. No run from either host has been published to the
archive since 9.1.58, and no copied host log has been supplied to this record.

The 88 tests in the ten #4280 regression files under
`test/ErrorGuidedStructuralEvolution/` and
`test/discovery/NeuronErrorImpactEstimator.ts` pass at `c455a756`.

This supersedes the 12:00 recheck's statement that the remainder waits on the
consumer moving its pin. The external remainder now waits only on an operator on
GRQ-7 (or GRQ-16) producing and copying one complete run log on 9.1.58 or later
(the consumer now pins 9.1.59), as the runbook below describes. A source pin
still does not establish what either host executed, and absence of logs is not
success.

### Recheck (22 December 2026, about 18:20 UTC)

The downstream consumer moved again. Its `deno.json` at `Develop@dbdc474c`
(committed `2026-12-22T16:18:03Z`) pins `jsr:@stsoftware/neat-ai@9.1.60`, which
the 15:30 recheck above found contains `raceBudget` and
`CLEANUP_DEADLINE_GRACE_MS`. The pin is unchanged at its newest `deno.json`
commit, `1e77506b` (`2026-12-22T17:35:15Z`).

The log archive's head is now `d403b967` (`2026-12-22T18:11:25Z`). Its tree
holds four files: `GRQ-3-scorer.log` and `GRQ-3-rocket-degraded.log`, and
`Mac-Ultra-M2-elephant.log` and `Mac-Ultra-M2-grq-degraded.log`. The GRQ-3
scorer log reports `running version 9.1.60`. None of the four files has a single
`Discovery`, `[discovery-analysis]`, `results are lost` or
`could not be stopped` line (case-insensitive search): the two `-degraded` files
are short capability summaries (`sampler-final-loop` and `seed-local-scoring`),
so none says anything about this fault. Path queries with
`since=2026-12-20T00:00:00Z` for `GRQ-7-nigel.log`, `GRQ-16-grq.log` and their
`-degraded` variants each returned no commits.

The ten #4280 regression files — `test/discovery/NeuronErrorImpactEstimator.ts`
and, under `test/ErrorGuidedStructuralEvolution/`,
`AwaitedCleanupPendingReads.ts`, `DiscoverAnalysisChunking.ts`,
`DiscoverAnalysisPerChunkTimeout.ts`, `DiscoverSquashAnalysis.ts`,
`DiscoveryCleanupReporting.ts`, `FallbackAnalysisWorkerDeadline.ts`,
`FocusSelectionDeadline.ts`, `NativeAnalysisDeadline.ts` and
`NeuronAnalysisDeadline.ts`, each of which names Issue #4280 — returned
`ok | 88 passed | 0 failed` on top of `2fe31329`. That is the same set as the
88-test set the two earlier rechecks name.

The external remainder is unchanged: one complete run log, copied by an operator
from GRQ-7 (or GRQ-16) on 9.1.58 or later, as the runbook below describes. A pin
is not evidence of what either host ran, and absence of logs is not success.

### Recheck (22 December 2026, about 19:20 UTC)

The downstream consumer moved again. Its `deno.json` first pins
`jsr:@stsoftware/neat-ai@9.1.62` at `Develop@4e8f703e` (committed
`2026-12-22T18:24:25Z`), and its newest `deno.json` commit, `e320afc1`
(`2026-12-22T19:02:18Z`), still pins 9.1.62. JSR published 9.1.62 at
`2026-12-22T17:58:49Z`. Its published
`src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`
contains `raceBudget` and its `DataRecorder.ts` contains
`CLEANUP_DEADLINE_GRACE_MS`, the same check the 9.1.58 recheck above made. JSR's
newest release is now 9.1.63 (`2026-12-22T18:54:13Z`).

The log archive's head is now `7f5f4197` (`2026-12-22T19:08:55Z`). Its tree
still holds the same four files the 18:20 recheck above names. The two new
commits since then touch only `GRQ-3-scorer.log` (which still reports
`running version 9.1.60`) and `GRQ-3-rocket-degraded.log`. As in the 18:20
recheck, none of the four files has a `Discovery`, `[discovery-analysis]`,
`results are lost` or `could not be stopped` line. Path queries with
`since=2026-12-20T00:00:00Z` for `GRQ-7-nigel.log`, `GRQ-16-grq.log` and their
`-degraded` variants each returned no commits.

The same ten #4280 regression files the 18:20 recheck lists returned
`ok | 88 passed | 0 failed` on `b42006c8`.

The external remainder is unchanged: one complete run log, copied by an operator
from GRQ-7 (or GRQ-16) on 9.1.58 or later, as the runbook below describes. A pin
is not evidence of what either host ran, and absence of logs is not success.

### Recheck (22 December 2026, about 20:00 UTC)

The downstream consumer moved to `jsr:@stsoftware/neat-ai@9.1.63`. Its
`deno.json` first pins 9.1.63 at `Develop@6284d73e` (committed
`2026-12-22T19:30:43Z`); the previous `deno.json` commit, `e320afc1`, pinned
9.1.62. JSR published 9.1.63 at `2026-12-22T18:54:13Z`. Its published
`src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`
contains `raceBudget` and its `DataRecorder.ts` contains
`CLEANUP_DEADLINE_GRACE_MS`, the same check the 9.1.58 recheck above made. JSR's
newest release is now 9.1.64 (`2026-12-22T19:47:40Z`).

The log archive's head is now `df34039d` (`2026-12-22T19:37:28Z`, a `GRQ-3`
scorer commit). Its tree still holds the same four files the 18:20 recheck above
names. A case-insensitive search found no `discovery`, `results are lost` or
`could not be stopped` match in any of the four. Path queries with
`since=2026-12-20T00:00:00Z` for `GRQ-7-nigel.log`, `GRQ-16-grq.log` and their
`-degraded` variants each returned no commits.

The same ten #4280 regression files the 18:20 recheck lists returned
`ok | 88 passed | 0 failed` on `7d747aea`.

The external remainder is unchanged: one complete run log, copied by an operator
from GRQ-7 (or GRQ-16) on 9.1.58 or later, as the runbook below describes. A pin
is not evidence of what either host ran, and absence of logs is not success.

### Recheck (22 December 2026, about 20:40 UTC)

The downstream consumer moved to `jsr:@stsoftware/neat-ai@9.1.64`. Its
`deno.json` first pins 9.1.64 at `Develop@826c06c2` (committed
`2026-12-22T20:27:58Z`); the previous `deno.json` commit, `6284d73e`, pinned
9.1.63. JSR published 9.1.64 at `2026-12-22T19:47:40Z`. Its published
`src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`
contains `raceBudget` (5 matches) and its `DataRecorder.ts` contains
`CLEANUP_DEADLINE_GRACE_MS` (3 matches), the same check the 20:00 recheck above
made for 9.1.63. JSR's newest release is now 9.1.65 (`2026-12-22T20:33:10Z`).

The log archive's head is now `62bac5e9` (`2026-12-22T20:34:55Z`), which
modifies only `GRQ-3-scorer.log`; that log reports `running version 9.1.63`. The
tree still holds the same four files the 18:20 recheck above names. A
case-insensitive search found no `discovery`, `results are lost` or
`could not be stopped` match in any of the four. Path queries with
`since=2026-12-20T00:00:00Z` for `GRQ-7-nigel.log`, `GRQ-16-grq.log` and their
`-degraded` variants each returned no commits.

The same ten #4280 regression files the 18:20 recheck lists returned
`ok | 88 passed | 0 failed` on `14753192`.

The external remainder is unchanged: one complete run log, copied by an operator
from GRQ-7 (or GRQ-16) on 9.1.58 or later, as the runbook below describes. A pin
is not evidence of what either host ran, and absence of logs is not success.

### Recheck (22 December 2026, about 21:35 UTC)

The downstream consumer now pins `jsr:@stsoftware/neat-ai@9.1.65`; its newest
`deno.json` commit is `Develop@e2a7ebff` (`2026-12-22T21:27:30Z`). JSR published
9.1.65 at `2026-12-22T20:33:10Z`. Its published `DataRecorderAnalysis.ts`
contains `raceBudget` (5 matches) and its `DataRecorder.ts` contains
`CLEANUP_DEADLINE_GRACE_MS` (3 matches). JSR's newest release is now 9.1.66.

The log archive's head is now `73bbd2d9` (`2026-12-22T21:01:10Z`), a triage
commit that removed the four GRQ-3 and Mac-Ultra-M2 logs the earlier rechecks
name; its message lists no discovery problem. The archive's root listing is now
empty. Path queries with `since=2026-12-20T00:00:00Z` for `GRQ-7-nigel.log`,
`GRQ-16-grq.log` and their `-degraded` variants each still returned no commits.

The same ten #4280 regression files the 18:20 recheck lists returned
`ok | 88 passed | 0 failed` on `7e6b3428`.

The external remainder is unchanged: one complete run log, copied by an operator
from GRQ-7 (or GRQ-16) on 9.1.58 or later, as the runbook below describes. An
empty archive is not evidence of a clean run.

## Controlled reproduction (23 December 2026)

The issue comments named the exponential walk in
`src/discovery/NeuronErrorImpactEstimator.ts` as the likely cause but marked it
"inferred, not proven". It is now reproduced end to end: a real `evolveDir`,
real Deno workers and the real NEAT-AI-Discovery library (0.74.390, revision
`e0eacbaf`), with `NEAT_AI_DISCOVERY_GPU=off` and `NEAT_SCORER_GPU=off`. The
host was a Linux aarch64 container with Deno 2.9.9.

The creature came from `makeDeepLayeredCreature` with 28 layers of 100 neurons
and a fan-in of 6: 2,901 neurons and 16,900 synapses, close to the 2,885 and
17,376 of the production creature in the issue comments. The same scratch script
ran against three source trees:

| Source tree                                                  | Discoveries completed | Analyses entered / exited | `outcome=candidate` | `results are lost` | `could not be stopped` |
| ------------------------------------------------------------ | --------------------: | ------------------------: | ------------------: | -----------------: | ---------------------: |
| 9.1.24 (`456a319d`), the release in the GRQ-16 logs          |                0 of 1 |                     4 / 1 |                   0 |                  1 |                      1 |
| 9.1.24 with only `NeuronErrorImpactEstimator.ts` from 9.1.68 |                2 of 2 |                 146 / 146 |                  10 |                  0 |                      0 |
| 9.1.68 (`5e92aad0`)                                          |                3 of 3 |                 224 / 224 |                   6 |                  0 |                      0 |

The unmodified 9.1.24 run gave the issue's signature:

```text
[Discovery a5510d76-...] [discovery-analysis] analysis=squash neuron=L28-n31 phase=entered
   (no exit line for this squash)
[Neat] Discovery timeout reached after wall-clock deadline expired. Clearing stuck discoveries: 6397c1c4
[evolveDir] teardown: worker 1 still had a native Discovery call in flight after 5000 ms — terminating it anyway; native closure is not confirmed
[worker-2] terminated with 1 task(s) still in flight (6) — their results are lost (GRQ #4489)
[evolveDir] teardown: 1 worker(s) could not be stopped — native work may still be running after terminate(); call Deno.exit() once your work is done
```

`evolveDir` returned after 338 s, but the process never exited and was killed by
its 900 s limit. Replacing that one source file removed the fault, so the
estimator walk (fixed in #4336) is the cause of this reproduction. The
swapped-file run also had a shorter limit (3 minutes against 5), but the
unmodified run stalled on its first group of neurons, about a minute in, which
both limits allow for. The worker is busy in synchronous code, which is why the
race timer could not fire and a record read stayed open with no callback run.

The 9.1.68 run ended normally:

```text
[Neat] Discovery completed for 187e0cd6 after 63.4s
[Neat] Discovery completed for dd0055ef after 69.4s
[Neat] Discovery completed for 08a30a0a after 73.8s
[evolveDir] teardown complete: 3 worker(s) terminated, 0 detached; replay queue drained
```

To repeat it, build NEAT-AI-Discovery and set `NEAT_AI_DISCOVERY_LIB_PATH`. Give
the fixture's synapses random weights in ±0.6 and its hidden neurons `TANH` and
random biases in ±0.1, delete the creature's `uuid`, and call `evolveDir` on
1,000 random records (250 per file) with `log: 1`, `verbose: true`,
`threads: 3`, `populationSize: 10`, `trainPerGen: 0`, `timeoutMinutes: 5` (3 for
the swapped-file run), `discoverySampleRate: 1`,
`discoveryRecordTimeOutMinutes: 1`, `discoveryAnalysisTimeoutMinutes: 0.5` and
`discoveryMaxNeurons: 6`. Evolution is randomised, so the counts vary between
runs. A `timeoutMinutes` of 1 is too short for a discovery to be scheduled, and
4,000 records with a 30-second recording limit was too many to reach analysis.

This is one synthetic creature and one run per tree, not the production
creature, data or host. It does not replace the GRQ-7 log that the closing
criterion names.

## Production run on 9.1.42 (19 December 2026)

The earlier rechecks queried path history only for the GRQ-7 and GRQ-16 logs,
and searched other hosts' logs only in the tree of the moment. On 23 December
every log version pushed to the archive since #4336 merged was searched (473
file versions in 277 commits, up to `e81833ba`). Exactly one contains
`[discovery-analysis]` lines: `GRQ-11-nigel.log` at `15efa552`, a macOS host
running 9.1.42, the first release with #4336. The run was published because a
later stage failed; its `evolveDir` was clean.

| Discovery  | Squash analyses entered / exited | `outcome=candidate` | Analysis complete after | Response sent |
| ---------- | -------------------------------: | ------------------: | ----------------------: | ------------- |
| `ffe633a2` |                            2 / 2 |                   0 |                  53.2 s | Yes           |
| `c29f26e8` |                            2 / 2 |                   0 |                  53.4 s | Yes           |
| `3355c8b8` |                            6 / 6 |                   1 |                  51.3 s | Yes           |

```text
[Discovery 3355c8b8-...] [discovery-analysis] analysis=squash neuron=581b5c56-... phase=exited outcome=candidate elapsedMs=1195
Discovery 3355c8b8-... analysis timeout reached after evaluating 6 neuron(s)
Discovery 3355c8b8-... analysis complete, total time 51s 312ms, starting cleanup...
[Worker] Returning discovery response (taskID: 8, removalCandidates=53)...
[evolveDir] teardown complete: 12 worker(s) terminated, 0 detached; replay queue drained
```

This record had no earlier production evidence of two things. A squash that
found a better candidate, the branch that used to hang, finished in 1.2 s. A
discovery that reached its analysis deadline still answered, with partial
results. The published text has no `results are lost` and no
`could not be stopped` line.

It does not meet the closing criterion. The host is not GRQ-7 or GRQ-16, and its
GPU was in use (`[synapse=gpu neuron=gpu]`), so this is not the
native-analysis-unavailable path the issue reports. No `harmful-neuron` analysis
appears.

The published copy omits 3,031 lines from the middle of the run, so the start of
this `evolveDir`, its earlier worker requests and the start of `ffe633a2` are
not visible. That does not count against the other two discoveries, which are
visible from request through teardown. No line showing the caller receiving a
response is visible either.

## Closing production evidence: GRQ-7 on 9.1.42 (20 December 2026)

Each production host publishes the last 64 KB of its newest run log to the
public `GRQ-health` repository about every nine hours, whether the run passed or
failed. The earlier searches did not look there. On 23 December every snapshot
of `docs/GRQ-7/node-nigel.log` (25) and `docs/GRQ-16/node-grq.log` (26) since 14
December was read.

The evidence is `docs/GRQ-7/node-nigel.log` at GRQ-health commit
`0599437c05c154c8765cd0ec7ab74eeb26537de3`: nigel@GRQ-7, captured
`2026-12-20T10:40:23Z`, SHA-256
`48cd0b373c4aea280df1b377b83752a389a586cb5e7c4a6587f5e81f974739f2`. The run
started at `2026-12-20T09:20:15Z` and the producer ledger records exit status 0.
The snapshot is one unbroken tail, and it holds two discoveries from request to
`evolveDir` teardown:

| Discovery  |  Request | Analyses entered / exited | `outcome=candidate` | Analysis complete | Response | Teardown |
| ---------- | -------: | ------------------------: | ------------------: | ----------------: | -------: | -------: |
| `1646b4ce` |  line 12 |                     6 / 6 |                   2 |          line 193 | line 238 | line 266 |
| `8f17a9df` | line 283 |                     0 / 0 |                   0 |          line 363 | line 402 | line 412 |

The first discovery, with line numbers and long lines shortened:

```text
 12 [WorkerHandler] Posting discovery request to worker (taskID: 2)
 17 [neat-ai] running version 9.1.42
 26 [Worker] Starting discovery for creature (taskID: 2)...
 61 [Neat] Waiting for discovery to complete (2/42) - In progress: 4d7480c5
102 [Discovery 1646b4ce-...] Rust synapse analysis unavailable (... (NEAT_AI_DISCOVERY_GPU=off disables discovery's GPU probe and GPU-only analysis on this host)) for focus neuron(s): ...
107 [Discovery 1646b4ce-...] [discovery-analysis] analysis=squash neuron=output-0 phase=entered
143 [Discovery 1646b4ce-...] [discovery-analysis] analysis=squash neuron=neuron-893648379 phase=exited outcome=candidate elapsedMs=716
144 [Discovery 1646b4ce-...] [discovery-analysis] analysis=squash neuron=output-0 phase=exited outcome=none elapsedMs=765
145 [Discovery 1646b4ce-...] [discovery-analysis] analysis=harmful-neuron neuron=output-0 phase=exited outcome=none elapsedMs=769
193 Discovery 1646b4ce-... analysis complete, total time 8s 137ms, starting cleanup...
236 [Worker] Discovery complete for creature (taskID: 2), preparing response...
237 Discovery 1646b4ce-... cleanup complete.
238 [Worker] Returning discovery response (taskID: 2, removalCandidates=0)...
244 Waiting for training/discovery clean up 2
266 [evolveDir] teardown complete: 6 worker(s) terminated, 0 detached; replay queue drained
267 2026-12-20T10:38:30.685Z [INFO] [EvolveApp] [pid-3423562] Evolution result {...}
417 2026-12-20T10:38:52.526Z [INFO] [EvolveApp] [pid-3423562] EvolveApp exiting cleanly
```

The snapshot has no `results are lost` and no `could not be stopped` line. This
is the issue's own case: the same host and user, the GPU off, and the fallback
analysis in use.

**Caller receipt.** `[Neat] Discovery completed for …` is printed only when
`verbose` is on, and it is absent here. Two other signs, read against the 9.1.42
source, show that the caller had the answer:

- `Neat` prints `Waiting for training/discovery clean up` (line 244) only when
  it has no discovery in progress. At line 61 it was still waiting for this one.
- `WorkerHandlerBase.terminate()` prints `results are lost` when a request is
  still unanswered. That line is absent.

A failed or abandoned discovery also leaves the in-progress list, but each of
those paths logs it (`Clearing stuck discoveries`,
`Discovery failed for creature`, or a hard-deadline or wedged-generation
message). None of those lines appears.

**Which release counts as fixed.** 9.1.42 is the first release with #4336, the
change that removed the fault in the
[controlled reproduction](#controlled-reproduction-23-december-2026). The issue
asks for "the fixed release" and names no version. #4370, first in JSR 9.1.58,
bounds further waits that no log has shown to be a cause. The runbook below asks
for 9.1.58 or later; that is stricter than the closing criterion. No snapshot
yet holds a whole request-to-teardown interval on 9.1.58 or later:

- GRQ-7 on 9.1.59 (`13681e7c`): discovery `34de6608` exited all its analyses and
  returned its response. The runner's time budget then stopped the script before
  a teardown.
- GRQ-7 on 9.1.67 (`c3a9d430`): a clean teardown, with no discovery in view.
- GRQ-16 on 9.1.67 (`5524b6e6`): the time budget stopped the script during a
  discovery's analysis.

**What this log does not prove.** It meets the criterion as written, but alone
it does not separate fixed from unfixed releases:

- It is a small case: three focus neurons and 1.4 s of analysis, and it never
  reached its deadline. `8f17a9df` analysed no neurons.
- Clean discoveries also happened before the fix. On 9.1.38 (`7218fe35`),
  GRQ-7's discovery `7f3637c1` reached its deadline, answered and tore down
  cleanly. One of its `candidate` squashes took 36.5 s.
- The last snapshot with a failure line is GRQ-7 on 9.1.33 (`cecbca5e`, 17
  December). The next eight, all before 9.1.42, are clean too.

The proof that #4336 removed the cause is the controlled reproduction, which
changed that one source file and nothing else in the library.

**Supporting snapshots.** On 9.1.43 (`7313a935`), GRQ-7's discovery `4c086750`
is the harder case. It reached its analysis deadline after 26 neurons, answered,
and its `evolveDir` tore down cleanly. Its request is before the start of the
snapshot, so it is not the closing evidence:

```text
211 [Discovery 4c086750-...] [discovery-analysis] analysis=squash neuron=cf8e534b-... phase=exited outcome=skipped-deadline stage=before-load
218 Discovery 4c086750-... analysis timeout reached after evaluating 26 neuron(s)
220 Discovery 4c086750-... analysis complete, total time 54s 857ms, starting cleanup...
264 [Worker] Returning discovery response (taskID: 13, removalCandidates=44)...
497 [evolveDir] teardown complete: 6 worker(s) terminated, 0 detached; replay queue drained
```

GRQ-16 on 9.1.42 (`9dd15529`, lines 36 to 370) holds a whole clean interval too,
with five focus neurons.

Twenty GRQ-7 and GRQ-16 snapshots were taken after both hosts moved to 9.1.42 or
later (from 15:20 UTC on 19 December). None has either failure line, against
eight of the 31 earlier ones. Only seven of the 20 show a teardown, and in ten
the runner's time budget stopped the script during a discovery (seven analysing,
three recording). Those ten are not evidence either way, and this is not a
fleet-wide success rate.

## Verification runbook

The closing criterion is met by the
[GRQ-7 log above](#closing-production-evidence-grq-7-on-9142-20-december-2026).
This runbook is kept for anyone who wants to repeat the check on 9.1.58 or
later. Look first at the `GRQ-health` snapshots of `docs/GRQ-7/node-nigel.log`
and `docs/GRQ-16/node-grq.log`: a snapshot that holds the whole evidence
interval in step 3 needs no operator.

1. On GRQ-7, or the owner-accepted GRQ-16 alternative, use the existing
   production runner with NEAT-AI 9.1.58 or a later JSR release. Before the run,
   check that the published JSR source of that version contains #4370, for
   example `raceBudget` in
   `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts` and
   `CLEANUP_DEADLINE_GRACE_MS` in `DataRecorder.ts`. JSR 9.1.57 does not contain
   it (see the 22 December recheck). JSR 9.1.58 does (see the recheck after
   9.1.58); check any later version the same way. Capture its source commit,
   host/user, the run launcher's PID (the log's first line prints it with the
   start time), runtime release banner and run start/end times. Enable `log: 1`
   in the options passed to `evolveDir`; `shouldLogDiscovery` also accepts
   `verbose: true`, but the worker's start/completion messages specifically
   require `log`.
2. Keep native recording available and discovery enabled. On GRQ-7 set
   `NEAT_AI_DISCOVERY_GPU=off` for the runner; on GRQ-16 capture the runtime's
   no-usable-GPU diagnostic. Retain the runtime refusal/fallback lines too:
   setting an environment variable alone is not execution evidence. Allow a
   discovery to finish and the same `evolveDir` to return normally.
3. The **evidence interval** runs without a gap from the quoted discovery's
   request (`Posting discovery request to worker`) through the `evolveDir`
   teardown and normal return, including standard error. Every later step judges
   that interval. Prefer the complete log: copy the host log file to a private
   scratch location: `~/logs/node-<pid>.log`, where `<pid>` is the run
   launcher's PID recorded in step 1, or, if a later run has already started,
   the decompressed `~/logs/node-<pid>.log.gz`, which is complete but deleted
   after 7 days. Do not use `node.log` for a finished run: it is a symlink to
   the newest run. The archive receives only failing or degraded runs, so it
   never holds the log of a run in which every stage passed. A run that failed
   at a later stage is published as its first 200 and last 2,000 lines; that
   copy is usable when it holds the whole evidence interval, and the omitted
   lines are then recorded as not seen. A gzipped whole file is acceptable. A
   copy that does not hold the whole interval, a process kill inside it, an
   interrupted copy or an unfinished teardown is inconclusive.
4. Check the archive for a published run. A new push from either host after
   9.1.58 means some stage failed: triage it, and check whether its `evolveDir`
   was clean, because that interval can be the closing evidence. Freeze the
   archive commit and list its paths. These read-only commands inspect that
   snapshot without shallow-checkout assumptions. Set `archive_repository` to
   the production log archive's owner/repository identifier first; it is
   deployment configuration, omitted from this public document:

   ```sh
   set -euo pipefail
   : "${archive_repository:?Set archive_repository to the log archive owner/repository}"
   archive_revision=$(timeout 30 gh api "repos/$archive_repository/branches/Develop" --jq .commit.sha)
   timeout 30 gh api "repos/$archive_repository/git/trees/$archive_revision?recursive=1" \
     --jq '{sha,truncated,paths:[.tree[].path]}'
   timeout 30 gh api "repos/$archive_repository/commits?sha=$archive_revision&since=2026-12-22T10:18:03Z&path=GRQ-7-nigel.log&per_page=100" \
     --paginate --jq '[.[]|{sha,date:.commit.committer.date,subject:(.commit.message|split("\n")[0])}]'
   timeout 30 gh api "repos/$archive_repository/commits?sha=$archive_revision&since=2026-12-22T10:18:03Z&path=GRQ-16-grq.log&per_page=100" \
     --paginate --jq '[.[]|{sha,date:.commit.committer.date,subject:(.commit.message|split("\n")[0])}]'
   ```

   The `since` value is the publication time of the `v9.1.57` GitHub release, a
   lower bound that is earlier than any JSR release with #4370. The window is
   therefore a superset, and the release banner below decides which release ran.
   The path queries also return triage commits that remove a log; their subject
   names the triage, not a host run, and they are not runs. A push commit's
   subject names the host, user and exit status. The publish time alone does not
   show which release ran, so read the pushed log's runtime release banner: only
   a push from a JSR release verified in step 1 to contain #4370 (9.1.58 or
   later) is a failure on a release with #4370. A 9.1.57 push ran without #4370.
   Triage such a push for this issue's signature (`results are lost`,
   `could not be stopped`) before treating it as a recurrence, and check that
   the lost task was a discovery: replay and training workers print the same two
   lines. If the push instead holds a clean evidence interval, take it through
   steps 5 to 7. A degraded-but-green run is published under the same name with
   a `-degraded` suffix (for example `GRQ-7-nigel-degraded.log`); query those
   paths the same way. The evidence file is the host copy from step 3, or a
   `GRQ-health` snapshot or archive download that holds the evidence interval.
   Check that the interval is complete, and check that the archive tree was not
   truncated. Do not commit raw production logs, credentials, input data or
   domain-specific output here.
5. Record the full discovery identifier and worker/task identifier. Quote its
   neuron entry/exit lines, `analysis complete`, cleanup completion,
   `[Worker] Discovery complete ... preparing response...`, and caller-side
   receipt/result context. The worker completion message precedes response
   construction, so that line alone does not prove the caller received it. An
   `outcome=candidate` squash exit additionally exercises the former expensive
   estimator branch; report whether it occurred.
6. Trace forward to the matching `[evolveDir] teardown complete:` and normal
   return. Inspect the whole evidence interval, including lines after the
   teardown summary: `handleUnreclaimableWorkers` can emit its warning after the
   summary. Require no `results are lost` and no `could not be stopped` anywhere
   in the interval. Record the exact line range, teardown counts and surrounding
   run boundaries. A clean teardown from another run does not qualify.
7. Add a sanitised excerpt with the host, log file name, capture time and line
   numbers to this record, then reassess the closing criterion. Keep private
   repository links out of public documentation. Keep the criterion missing when
   any provenance, fallback, response or teardown boundary is absent.

The logging checks above were read in `DiscoveryPerformance.ts`,
`DiscoveryGpuPolicy.ts`, `DataRecorder.ts` and `WorkerProcessor.ts` under
`src/architecture/ErrorGuidedStructuralEvolution/` or
`src/multithreading/workers/`, and in `src/creature/BoundedEvolveTeardown.ts`.
No fleet-wide success rate has been verified.
