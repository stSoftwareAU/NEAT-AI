## Summary

Measures what an island exchange costs on the wire in three forms: a UUID-keyed
patch, git's own delta, and the whole creature. The data is 20 real consecutive
promotions of the fleet's cluster champion. The change records the decision as
**neither**: no patch transport in NEAT-AI and no seed reconstruction. The git
figures for the 20 promotions are **estimates**; only one fetch was observed
(see Undiscoverable Facts).

It adds an opt-in harness (`deno task exchange-patch-study`,
`scripts/exchange_patch_study.ts` and `scripts/lib/exchangePatchStudy.ts`) with
its tests. It also adds the machine-readable artefact and an evidence page. The
measurement and decision are also posted on the issue
([original comment](https://github.com/stSoftwareAU/NEAT-AI/issues/3910#issuecomment-7649986821)).
That comment's git column is superseded: the
[correction comment](https://github.com/stSoftwareAU/NEAT-AI/issues/3910#issuecomment-7651624305)
labels the 20 git figures unvalidated estimates, and #4248 owns re-running them
as observed fetch bytes. Nothing under `src/` changes and no default changes.

Closes #3910.

## Spec

### Intent and Rationale

- The issue asks for a spike that measures first and then decides. The harness
  diffs each published champion against the version the receiver already holds.
  - It keys the patch by neuron `uuid` and synapse `(fromUUID, toUUID, type)`,
    and preserves order.
  - It identifies the base by SHA-256 and refuses a drifted base.
  - It proves the patch by rebuilding the target exactly. All 20 rebuilt.
- Git is measured beside the patch because the fleet already moves champions
  through git. Whether git already delivers a delta is the deciding fact. The
  harness measures it as the pack a receiver's `git fetch` is sent, with the
  receiver holding the base (`gitFetchBytes`).
- Each export is read under a 64 MiB limit (`DEFAULT_MAX_EXPORT_BYTES`), and an
  oversized file is refused by name before it is held in full.

### Essential Design Decisions

- **Patch transport is not adopted.** The gzipped patch has a median of 44,999
  B. The git delta estimate has a median of 32,353 B and is smaller in 18 of 20
  promotions. The one observed fetch (cluster-19 → cluster-20) was 3,083 B. The
  full file compresses to about 1.16 MB.
  - The whole-blob cost appears only on a `--filter=blob:none` partial clone.
    Its lazy blob fetch was observed to receive the whole 1,222,973 B blob,
    against a 3,083 B thin pack for an unfiltered fetch.
  - The lever is therefore GRQ's partial-clone policy (`worker/model_fetch.sh`,
    `GRQ_PARTIAL_CLONE_EXCLUDE`), not a second format to maintain. GRQ is not a
    dependency in this repository's manifests, so no change is pushed there. The
    owning repository is GRQ, and the basis is in the evidence page.
- The NEAT-AI-Rebase v1 enhancement format cannot carry these promotions. Its
  only payloads are `forestPatch` and `ockhamRemoval`, and twelve of the twenty
  promotions place more than 1,000 synapses.
- Seed reconstruction is not reachable:
  - New neurons take `crypto.randomUUID()` (`src/architecture/Neuron.ts:164`,
    `src/architecture/Offspring.ts:1023`,
    `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryNeuronAddition.ts:179`).
  - Evolution is wall-clock bounded (`timeoutMinutes`; `Date.now()` phases in
    `src/NEAT/NeatEvolution.ts`).
  - Evolution also runs across worker threads, and discovery runs on the GPU.
- The harness lives under `scripts/` and nothing in `src/` imports it, so the
  patch shape is a study instrument, not a wire format.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@e29a54e94875 — since
  2026-08-27T10:41:04Z (issue opened). The worker's check was unverified, so I
  checked by hand:
  - The issue's only named file, `GRQ/.forests-sampler/out/best.json`, is a
    local Forests output on a fleet host and is in no repository.
  - There is no `INTENT.md`, and `gh api …/commits?path=INTENT.md&since=…`
    returns 0.
  - Classification: **actionable**.
- Because that 5.7 MB file is not committed anywhere, the committed cluster
  champion was measured instead. That champion lives in a private repository, so
  the evidence page and artefact carry only aggregate byte counts and anonymised
  file names. Each version is 9.1–10.0 MB, and the 21 versions are dated
  2026-12-03 to 2026-12-12.
- The git transfer observation used git 2.47.3 against a local `file://` bare
  repository, not GitHub.
- The 20-row git figures are **estimates, not observed transfers**. They were
  produced by an earlier harness method: the size of a pack holding base and
  target, less a pack holding the base alone. A review pointed out that git can
  store the target whole and delta the base against it, so that difference need
  not equal what a receiver holding the base is sent. The harness now measures
  the fetch itself, but the 21 private exports were not available in this
  environment, so the 20 pairs were **not re-run**. The committed JSON labels
  the column as an estimate (`gitDeltaNote`), and the evidence page says the
  same. The decision therefore rests on one observed fetch plus the estimate
  until the study is re-run on the private repository's exports.
- `./quality.sh` needs a native `rust_scorer`. None was installed, so
  NEAT-AI-scorer was cloned and built in `/tmp` and passed with
  `--rust-scorer-bin`.

## Evidence

Purely a study harness plus documentation, with no UI. The evidence page is
`docs/evidence/exchange-patch-3910.md`, and the artefact is
`docs/evidence/exchange-patch-3910.json`.

| median over 20 promotions         | bytes       |
| --------------------------------- | ----------- |
| whole creature                    | 9,192,601   |
| whole creature, gzip              | 1,160,721.5 |
| UUID patch                        | 312,542.5   |
| UUID patch, gzip                  | 44,999      |
| git delta estimate (not observed) | 32,353      |

```mermaid
flowchart TD
    A["Receiver fetches new champion"] --> B{"Holds the previous version?"}
    B -- "no" --> W["Whole creature (~1.16 MB compressed)"]
    B -- "yes" --> C{"Clone blob-filtered?"}
    C -- "no" --> D["git thin-pack delta (estimated median 32 KB, ≈ gzipped UUID patch)"]
    C -- "yes" --> E["Lazy blob fetch: whole blob (~1.2 MB)"]
```

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Measured Δ-vs-full size on real island exchanges, published in the
  issue. — evidence: `docs/evidence/exchange-patch-3910.json`,
  `docs/evidence/exchange-patch-3910.md`, issue comment
  https://github.com/stSoftwareAU/NEAT-AI/issues/3910#issuecomment-7649986821
  (git column superseded by the correction at
  https://github.com/stSoftwareAU/NEAT-AI/issues/3910#issuecomment-7651624305;
  re-run owned by #4248) — reviewer: partial — reason: the reviewer saw only the
  diff and said "a committed evidence page is not a post on #3910". The table,
  medians and decision were posted on the issue in this run (linked), so the
  publication part is done.
- **met** — A decision recorded: adopt patch transport, adopt seed
  reconstruction, or neither, with the numbers behind it. — evidence:
  `docs/evidence/exchange-patch-3910.md` (Decision section) — reviewer: met
- **unrequested** — rewords the Coordination paragraph of
  `docs/evidence/island-exchange-4159.md` — reviewer: unrequested — reason: it
  said "#3910 (still open)" about this transport decision; the docs-owe rule
  requires fixing a sentence this change makes false.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer used
  `AGENTS.md` and `docs/ENGINEERING_PRINCIPLES.md`.
  - Identity: neurons are keyed by UUID and synapses by `(from, to, type)`, with
    no integer ids on the wire.
  - Invariants and dependencies: the semantic-version invariant is untouched.
    The logging policy, which covers `src/` only, is not breached. `Temporal` is
    used for `generatedAt`. No forbidden dependencies are added. Principle 7
    holds: no second transport path is added.
  - Testing rules, which are enforced by review: no timing APIs, no source
    grepping, no `Deno.env.set`, and behaviour assertions only.
  - Wording: Australian English and NEAT vs NEAT-AI usage are correct.
  - Cited `file:line` claims were checked against HEAD. No existing test was
    changed, and no violations were found.

## Test Plan

- Added `test/scripts/ExchangePatchStudy.ts`, 16 tests, 6 of them for the review
  round, with hand-built exports. They cover:
  - an exact rebuild covering a removed neuron, an inserted neuron, a changed
    neuron, a moved neuron, re-weighted, added and removed synapses, and two IF
    roles from one source;
  - literal expected patch contents;
  - top-level changes;
  - an empty patch for identical exports;
  - refusal of a drifted base by checksum, with an accepted control;
  - refusal of a missing `neurons` array, with a valid control;
  - refusal of a duplicate synapse triple;
  - file-name pair ordering;
  - refusal of fewer than two exports;
  - git fetch for one changed weight against all changed weights, using real
    `git`;
  - git fetch for a growing export (400 synapses appended) and for the reverse
    shrinking pair, each far under the whole-target cost, with a receiver that
    holds only the base;
  - git fetch for an identical blob (no blob sent);
  - the export size limit: an accepted input exactly at the limit, refusal one
    byte over, an oversized first export, an oversized later export (each named
    in the error), and a non-positive limit.
- `deno test --allow-read --allow-write --allow-env --allow-run=git test/scripts/ExchangePatchStudy.ts`:
  16 passed. `deno fmt`, `deno lint` and `deno check` are clean.
- `./quality.sh --rust-scorer-bin=<locally built rust_scorer>` on the earlier
  head (before the review round's harness change): passed.
  `ok | 10912 passed (5 steps) | 0 failed | 55 ignored`. It was **not re-run**
  on this head, because no `rust_scorer` binary is installed here. Only the
  changed harness, its tests, fmt, lint and check were run.
- Real-data run, on the earlier head and the earlier git method:
  `deno task exchange-patch-study --dir=<20-promotion directory> --json=…`
  reported `Pairs: 20; every pair reconstructs exactly: true`. The patch and
  rebuild figures do not depend on the git method.
- No existing test was edited.

Not done or not checked:

- Team submissions to the per-team archive were not measured.
- The 20 git figures were not re-measured as observed fetches (private inputs
  unavailable); re-run the study to replace them.
- GitHub's own pack generation was not observed; only a local `file://` remote
  was.
- No change was made to GRQ's clone policy, because GRQ is outside this
  repository's dependencies.
