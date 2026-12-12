## Summary

The `discovery_complete` training event reported `outcome: "no_change"` for
discovery runs whose analysis phase was skipped or cut short, for example when
the recording failed or record coverage was too low. `no_change` is documented
as "ran to completion but found no improvement", so those runs hid an
operational failure behind a "found nothing" label.
`chooseDiscoveryCompleteOutcome` now also reads the discover result's
`analysisOutcome` (added by #4244). When that value is present and not
`"completed"`, and no improvement was found, it returns a new
`"analysis_incomplete"` outcome, which the `DiscoveryCompleteEvent["outcome"]`
union now includes. Closes #4245.

## Spec

### Intent and Rationale

- The worker payload already carries `analysisOutcome` through
  `buildDiscoverResponsePayload`, and `ProcessCompletedResults.ts` passes that
  payload to `chooseDiscoveryCompleteOutcome`. Reading the field inside that
  helper fixes the label for every skip path with no new plumbing.
- One new label covers every non-`completed` value, both skipped analysis and
  analysis that was cut short (stalled, deadline, partial native result). None
  of them is a genuine empty search, so a consumer must not count any of them as
  `no_change`.

### Essential Design Decisions

- Precedence: `heap_critical_skip` > `improved` > `analysis_incomplete` >
  `no_change`.
- The issue suggests returning the skip outcome "whenever `analysisOutcome` is
  present and not `"completed"`". `improved` still wins over a cut-short value:
  - A pass that stalled or hit its deadline can still have built an improved
    creature, and `ProcessCompletedResults.ts` adds that creature to the
    population. Labelling it a skip would hide a real improvement.
  - The skip-only values (`skipped-*`, `native-analysis-unavailable`) return an
    empty result, so they never carry an improved creature.
  - The Spec reviewer called this a narrowing of the suggestion. It is
    deliberate.
- The heap boundary abort keeps its own `heap_critical_skip` label (Issue
  #2737). That result carries `analysisOutcome: "skipped-heap-critical"` as
  well, and the heap label still wins.
- An absent `analysisOutcome` (a result from an older worker) stays `no_change`,
  so this release adds no new failure for those results.
- The label is named `analysis_incomplete` rather than a "skip" name because it
  also covers analysis that ran but was cut short.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@beeb4196baba — since
  2026-12-10T09:39:55Z (issue opened) — NOT verified:
  `ProcessCompletedResults.ts` is named without a directory and is not a file at
  the root of Develop, so it was not checked.
- Classification: **actionable**. I listed the commits since the issue opened
  with `gh api` for `src/NEAT/DiscoveryOutcome.ts`,
  `src/NEAT/ProcessCompletedResults.ts`,
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorder.ts` and
  `src/config/TrainingEvent.ts`. The only hit is `e29a54e9` (#4244), which adds
  the `analysisOutcome` field this fix reads and does not contradict the issue.
  The repository has no `INTENT.md`.
- The full gate needs the native `rust_scorer`, and this worktree has no sibling
  `../NEAT-AI-scorer`. I built it from the host's NEAT-AI-scorer checkout at
  `396d576` into a scratch target directory and passed it with
  `--rust-scorer-bin`.

## Evidence

Backend-only change; no UI files are touched.

```mermaid
flowchart LR
    R[DataRecorder.recordFiles] -->|analysisOutcome| P[buildDiscoverResponsePayload]
    P --> C{chooseDiscoveryCompleteOutcome}
    C -->|heap boundary abort| H[heap_critical_skip]
    C -->|improved creature| I[improved]
    C -->|analysisOutcome not completed| A[analysis_incomplete]
    C -->|otherwise| N[no_change]
```

- `test/ErrorGuidedStructuralEvolution/RecordDirectoryAnalysisOutcome.ts` drives
  the real `recordDirectory` into the recording-failed and record-coverage skip
  paths. It passes each real result through `buildDiscoverResponsePayload` and
  `chooseDiscoveryCompleteOutcome` and asserts `analysis_incomplete`. The
  completed pass gives `no_change`.
- `test/NEAT/DiscoveryOutcome.ts` asserts `analysis_incomplete` for each of the
  ten non-`completed` `DiscoveryAnalysisOutcome` values, including
  `skipped-discovery-unavailable`, which no `recordDirectory` test drives.
- Issue numbers cited in the diff: #4245 (this issue), and #2737, which was
  already cited in the touched files.

## Standards Review

<!-- vibe-standards-review inputs="diff+docs/ENGINEERING_PRINCIPLES.md+AGENTS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer
  checked against `docs/ENGINEERING_PRINCIPLES.md` and `AGENTS.md`.
  - **Areas checked:** the outcome rule stays in the single
    `chooseDiscoveryCompleteOutcome` owner, with no fallback or second copy; the
    wire contract adds no numeric ids; results from older workers stay
    `no_change`.
  - **Review-enforced rules checked:** Australian English, no timing APIs or
    `Deno.env` in tests, no `console.*` or `@std/log`, a CHANGELOG entry for the
    public union change, and behaviour-not-implementation tests.
  - **Test strength:** the new `analysis_incomplete` assertions fail against the
    base code. The `completed`/`no_change`, `improved` and heap-precedence cases
    hold on base as well, and guard the boundary and the ordering.
  - **Result:** no violations.

## Test Plan

- `test/NEAT/DiscoveryOutcome.ts` gains four tests, and every existing test is
  unchanged:
  - every cut-short `analysisOutcome` gives `analysis_incomplete`;
  - `completed` gives `no_change`;
  - `improvedCreature` wins over a cut-short value;
  - the heap label wins over `skipped-heap-critical`.
- `test/ErrorGuidedStructuralEvolution/RecordDirectoryAnalysisOutcome.ts`: each
  of the three existing tests keeps its `analysisOutcome` assertion and adds an
  assertion on the event outcome, with no assertion removed.
- **Red run on base code:**
  - Type-check failed with
    `TS2353 ... 'analysisOutcome' does not exist in type
    'DiscoveryOutcomeInputs'`.
  - With `--no-check`, three tests failed:
    - both `recordDirectory` skip-path tests;
    - the cut-short table, at
      `analysisOutcome "heap-aborted" should be
      analysis_incomplete`.
- **Targeted run after the change:**
  - Ran `deno test` on `test/NEAT/DiscoveryOutcome.ts`,
    `test/ErrorGuidedStructuralEvolution/RecordDirectoryAnalysisOutcome.ts`,
    `test/ErrorGuidedStructuralEvolution/DiscoveryHeapAbortBoundaryIntegration.ts`,
    `test/multithreading/WorkerProcessor.ts` and
    `test/NEAT/TrainingEventEmitter.ts`.
  - Result: 40 passed, 0 failed.
- **Full gate:** ran
  `./quality.sh --rust-scorer-bin=<scratch build> < /dev/null` on the code
  commit `4fd83319`. Result: 10930 passed, 0 failed, 55 ignored.
- **Not checked:**
  - No test drives `ProcessCompletedResults.processCompletedResults` itself to
    the new label. Its call site is unchanged and passes the same payload object
    the tests above feed to the helper.
  - No `recordDirectory`-level test exists for `skipped-discovery-unavailable`.
    The unit table covers it.
