# 📊 Per-operator mutation telemetry (Issue #3971)

The Markov Chain Monte Carlo ([MCMC](GLOSSARY.md#-acronyms)) acceptance of
mutations was first counted **in aggregate** (Issue #2201): proposed, accepted
and rejected. That aggregate cannot answer the question a structural-evolution
change has to be judged against: _is `AddNeuron` rejected more often than
`ModWeight`, at what depth did the rejected change land, and how much evaluation
wall-clock went into offspring that were then thrown away?_

Per-operator mutation telemetry answers exactly those. It is **always on** — it
adds no evaluations, only counters around evaluations already being paid for.

Terms below follow the house vocabulary in the
[canonical glossary](GLOSSARY.md): a **creature** is one candidate neural
network (a genome/phenotype), an **elite** is a top-ranked creature carried into
the next generation unchanged, and **memetic** evolution is the
gradient-refinement pass that runs beside mutation.

## What is recorded, per operator, per generation

| Field                                           | Meaning                                                                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `proposed`                                      | Times the operator was invoked.                                                                                      |
| `noChange`                                      | Times it reported no change, or produced an identical Universally Unique Identifier ([UUID](GLOSSARY.md#-acronyms)). |
| `applied`                                       | Times it actually changed the creature.                                                                              |
| `reverted`                                      | Applied changes rolled back before any evaluation (a turn that failed, or a Metropolis-Hastings rejection).          |
| `mcmcAccepted` / `mcmcRejected`                 | M-H decisions covering a batch containing this operator.                                                             |
| `evaluated`                                     | Offspring carrying this operator that reached `Fitness.calculate()`.                                                 |
| `accepted` / `rejected`                         | Of those, how many survived selection into the next generation.                                                      |
| `evaluationMs`                                  | Evaluation wall-clock spent on offspring carrying this operator.                                                     |
| `scoreDelta`                                    | `count` / `min` / `median` / `max` of (offspring score − parent score).                                              |
| `deltaUnavailable`                              | Evaluated offspring with no usable baseline, so no delta sample.                                                     |
| `depthBuckets`                                  | Mutations applied **this** generation, bucketed by the depth of the mutation site.                                   |
| `acceptedDepthBuckets` / `rejectedDepthBuckets` | Depth buckets joined with the selection outcome, carried across the evaluation lag below.                            |
| `soleAttributed` / `coAttributed`               | Whether this operator was alone on the offspring, or shared it.                                                      |

### The row spans two generations

Evolution cannot evaluate an offspring in the generation that made it: it is
bred and mutated at the end of generation G and scored at the start of G+1. So
within one report, `proposed` / `noChange` / `applied` / `depthBuckets` describe
mutations made **this** generation, while `evaluated` / `accepted` / `rejected`
/ `scoreDelta` / `evaluationMs` describe offspring mutated **earlier** and only
now selected on. That is why the depth bucket is also reported joined with the
outcome — `acceptedDepthBuckets` and `rejectedDepthBuckets` travel with the
offspring, so "does the rejection rate depend on the depth at which the change
landed?" is answerable from a single row.

The distribution is reported deliberately — **not the mean**. At the 1e-5
margins production runs decide on, a mean over a heavy-tailed delta says
nothing.

## Where it is emitted

Alongside the existing per-generation diagnostics — no new output channel:

- on the `generation_complete` training event as `mutationOperators`;
- on `EvolveResult.mutationOperators`;
- as a `[MutationOps] …` line on the verbose log, beside `[Timing]`,
  `[Utilisation]` and `[Throughput]`.

## Attribution model

```mermaid
flowchart LR
  B[Breed: parent score recorded] --> P[Mutation chosen: proposed]
  P --> N[noChange — cost nothing]
  P --> A[applied: operator + depth bucket]
  A --> R[reverted — failed turn or M-H rejection]
  A --> E[Fitness.calculate: evaluated + wall-clock]
  A -.->|de-duplicated or culled| D[discarded — never evaluated]
  E --> F[end of the generation: accepted or rejected by selection]
```

Three rules make the numbers honest:

- **Attribution survives breeding, and every operator is credited.** An
  offspring may carry several mutations. Each one is attributed the offspring's
  whole outcome, including its evaluation wall-clock, so the per-operator
  `evaluationMs` can sum past the once-per-offspring `attribution.evaluationMs`.
  Evaluations also run concurrently across the worker pool, so `evaluationMs` is
  summed per-creature occupancy rather than exclusive wall-clock — with N
  workers it can exceed the generation's fitness phase by up to N×. The report
  carries `soleAttributed` / `coAttributed` and a plain-language
  `attribution.note` so a co-attributed operator is never mistaken for one
  credited alone.
- **`noChange` is not `rejected`.** `ADD_NODE` can find nothing to change; that
  costs nothing. Booking it as a rejection would flatter the baseline in the
  wrong direction.
- **Offspring that never reached evaluation are excluded.** A creature the
  `DeDuplicator` replaced never reaches `Fitness.calculate()`, so it appears in
  neither `evaluated` nor `evaluationMs`; after a generation of slack it is
  reported under `attribution.discardedOffspring`.

## Score-delta baseline

The delta is measured against the **parent** score: `ParallelBreeding` records
the ranked parent's score for each offspring it produces
(`lastParentBaselines`), and the library reads it when the mutation lands. A
creature that already carries a score of its own (an elite being re-mutated) is
measured against that instead. The score is captured **at evaluation time**,
because an offspring dropped from the population is disposed — which clears its
score — before the generation ends, and a rejected structural mutation is
precisely the delta worth measuring. When no baseline exists (the seed
population's first mutations, for example) the offspring is counted in
`deltaUnavailable` rather than given a guessed delta.

## Decisions and operators

`report.mcmc` counts M-H **decisions**, not operators, so `proposed` is always
`accepted` plus `rejected`. The per-operator `mcmcAccepted` / `mcmcRejected`
credit every operator in the batch, so they sum to a multiple of the aggregate —
never to a smaller number.

## Cost

Every hook is a counter or one map write **per mutation**, never per synapse.
The single non-constant call is the depth bucket, which walks the topology, so
it is computed for **structural** mutations only. Weight and bias mutations, the
overwhelming majority, report the `unknown` bucket and never trigger the walk.

## Related

- [`neat-ai/src/mutation/report.rs`](../neat-ai/src/mutation/report.rs) — the
  counting.
- [`src/NEAT/MutationOperatorReport.ts`](../src/NEAT/MutationOperatorReport.ts)
  — the report shapes carried on the training event.
- [`neat-ai/src/mutation/acceptance.rs`](../neat-ai/src/mutation/acceptance.rs)
  — the acceptance of mutations.
- [`neat-ai/src/mutation/squashes.rs`](../neat-ai/src/mutation/squashes.rs) —
  the per-role fitness-delta EMA that shares the same layer bucketing.
