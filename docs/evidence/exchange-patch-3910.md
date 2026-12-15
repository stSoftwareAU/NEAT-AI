# Island exchange: patch, git delta or whole creature, measured (Issue #3910)

> [!NOTE]
> The study harness behind this result (its script, library, tests and
> `deno task`) was removed once the negative result was recorded, so failed
> experiments are not carried forward. It was last present at commit
> `c46bfa05a9`; check that commit out to run the reproduce commands below. The
> verdict and data here are kept as the record.

<!-- cspell:ignore PACKFILE uploadpack promisor -->

Should an island exchange ship a UUID-keyed patch, or a seed, instead of the
whole creature? This page measures the bytes on real promotions of the fleet's
shared cluster champion and records the decision. Produced by
`scripts/exchange_patch_study.ts` (library:
`scripts/lib/exchangePatchStudy.ts`); the machine-readable artefact is
[`exchange-patch-3910.json`](exchange-patch-3910.json).

```bash
deno task exchange-patch-study --dir=<directory of exports, named in publication order> --json=docs/evidence/exchange-patch-3910.json
```

The directory holds the exports as `cluster-NN.json` files, named in publication
order. The harness pairs each file with the next one in file-name order, and its
JSON names the directory by its basename only. The command refuses to run when
`scripts/` or `src/` has uncommitted changes, so the recorded `commit` names the
code that ran. `--allow-dirty` overrides that and records `dirty: true`.

Each export is read under a 64 MiB limit (about six times the largest real
export). A larger file is refused with an error naming it, before it is
allocated in full. Only regular `.json` files directly inside the directory are
read.

The harness reads the exports and never writes them. It rebuilds every target
from its patch and checks the result against the target. Nothing under `src/`
imports it. Its tests are in `test/scripts/ExchangePatchStudy.ts`.

## What was measured

The 21 most recent versions of the fleet's shared cluster champion. Every team
pulls this creature at the start of a run, and a significantly improved model is
promoted to it. The champion lives in a private repository, so this page names
no repository and the files are anonymised: `cluster-00.json` (oldest) to
`cluster-20.json`. The 21 versions give 20 consecutive real promotions. Each
version is the base the receiver already holds for the next one.

- Each creature has about 10,600 neurons, 63,000–68,700 synapses, 2,511 inputs
  and 1 output.
- Each export is 9.1–10.0 MB of pretty-printed JSON.
- The 21 versions were published between 2026-12-03 and 2026-12-12.

The issue's 5.7 MB `best.json` is a local, uncommitted Forests output. It is in
no repository, so the committed cluster champion was measured instead.

For anyone with access to the private repository, the inputs were fetched like
this. Reverse the commit list so that `cluster-00.json` is the oldest.

```bash
# List the commits that touched the champion file (newest first)
gh api "repos/<owner>/<cluster-repo>/commits?path=<file>&per_page=21"

# Fetch each version by commit SHA
gh api "repos/<owner>/<cluster-repo>/contents/<file>?ref=<sha>" -H "Accept: application/vnd.github.raw"
```

## The patch

The patch is keyed by identity, never by position.

- Neurons are identified by `uuid`.
- Synapses are identified by `(fromUUID, toUUID, type)`, with `type` null when
  the synapse carries no role.
- Neurons and synapses are ordered sequences. Each placed element names the
  element that precedes it in the target, so array order is reproduced exactly.
- The patch records the SHA-256 checksum of its base. A patch refuses any other
  base.
- Changed elements carry their full value.
- Top-level keys that changed or were removed are recorded by key.

Every one of the 20 patches reconstructed its target exactly (canonical JSON
equality).

## Results

All sizes are bytes. _Full gzip_ is the gzip of the whole target export. _Patch
gzip_ is the gzip of the patch. _Git delta estimate_ is the size of a git pack
holding the base and the target, less the size of a pack holding the base alone.
It is an **estimate**, not an observed transfer: git may store the target whole
and delta the base against it, so the subtraction does not isolate what a
receiver that already holds the base is sent. The neuron and synapse columns
give removed/placed counts.

> [!WARNING]
> The git column below was produced by that estimate and has **not** been
> re-measured. The harness now measures observed bytes instead: it commits the
> base to a sender repository, clones it into a receiver, commits the target and
> records the pack the receiver's `git fetch` is sent (`gitFetchBytes`). The 21
> private exports were not available when that change was made, so the 20 rows
> were not re-run. Re-run the command above to replace the estimate column with
> observed fetch bytes.

| Pair                    | Full bytes | Full gzip | Patch gzip | Git delta est. | Full gzip ÷ patch gzip | Neurons −/+ | Synapses −/+ |
| ----------------------- | ---------: | --------: | ---------: | -------------: | ---------------------: | ----------: | -----------: |
| cluster-00 → cluster-01 | 10,009,493 | 1,194,083 |      1,230 |            876 |                 970.80 |         0/1 |          0/6 |
| cluster-01 → cluster-02 | 10,008,717 | 1,194,172 |     52,009 |         43,401 |                  22.96 |         1/5 |      6/2,549 |
| cluster-02 → cluster-03 | 10,012,194 | 1,194,554 |     52,513 |         43,530 |                  22.75 |         0/9 |      0/2,570 |
| cluster-03 → cluster-04 | 10,012,161 | 1,194,546 |     51,933 |         42,654 |                  23.00 |         0/4 |      0/2,553 |
| cluster-04 → cluster-05 | 10,012,356 | 1,194,759 |     53,051 |         43,966 |                  22.52 |         0/5 |      0/2,585 |
| cluster-05 → cluster-06 | 10,012,323 | 1,194,738 |     52,202 |         42,936 |                  22.89 |         0/5 |      0/2,555 |
| cluster-06 → cluster-07 |  9,803,416 | 1,188,460 |     53,407 |         34,899 |                  22.25 |         1/4 |  1,284/1,282 |
| cluster-07 → cluster-08 |  9,780,301 | 1,185,964 |     73,264 |         59,041 |                  16.19 |        11/4 |    189/2,304 |
| cluster-08 → cluster-09 |  9,790,092 | 1,187,553 |     36,079 |         26,599 |                  32.92 |         0/4 |      0/1,077 |
| cluster-09 → cluster-10 |  9,239,025 | 1,162,310 |    122,278 |        103,116 |                   9.51 |    46/1,592 |  3,570/1,011 |
| cluster-10 → cluster-11 |  9,110,014 | 1,154,293 |    182,355 |        115,233 |                   6.33 |       53/23 |  4,516/5,345 |
| cluster-11 → cluster-12 |  9,113,662 | 1,154,983 |     38,065 |         29,807 |                  30.34 |       18/28 |    111/1,096 |
| cluster-12 → cluster-13 |  9,127,512 | 1,156,513 |      3,933 |          3,712 |                 294.05 |        0/18 |        23/95 |
| cluster-13 → cluster-14 |  9,146,018 | 1,159,066 |      4,000 |          4,363 |                 289.77 |        0/24 |         1/95 |
| cluster-14 → cluster-15 |  9,146,177 | 1,159,133 |        956 |            458 |               1,212.48 |         0/1 |          0/0 |
| cluster-15 → cluster-16 |  9,145,796 | 1,159,117 |      1,072 |            619 |               1,081.27 |         0/0 |          5/1 |
| cluster-16 → cluster-17 |  9,123,064 | 1,156,927 |     83,468 |         67,707 |                  13.86 |      14/167 |    179/2,553 |
| cluster-17 → cluster-18 |  9,107,120 | 1,153,029 |      5,327 |          4,760 |                 216.45 |       11/71 |       141/34 |
| cluster-18 → cluster-19 |  9,117,841 | 1,155,829 |      3,654 |          4,624 |                 316.32 |        4/27 |        24/39 |
| cluster-19 → cluster-20 |  9,114,147 | 1,153,761 |      3,286 |          2,875 |                 351.11 |        9/30 |        39/71 |

Medians over the 20 pairs: full 9,192,601 B; full gzip 1,160,721.5 B; patch
312,542.5 B; patch gzip 44,999 B; git delta estimate 32,353 B. The ratio of full
gzip to patch gzip has a minimum of 6.33 (cluster-10 → cluster-11), a median of
26.67 and a maximum of 1,212.48 (cluster-14 → cluster-15).

- The git delta estimate is smaller than the gzipped patch in 18 of 20 pairs.
  The two exceptions are cluster-13 → cluster-14 (4,363 against 4,000) and
  cluster-18 → cluster-19 (4,624 against 3,654).
- Changes per promotion vary widely. The smallest pair (cluster-00 → cluster-01)
  places one neuron and six synapses. The largest (cluster-10 → cluster-11)
  removes 53 and places 23 neurons, and removes 4,516 and places 5,345 synapses.
  Twelve of the twenty place more than 1,000 synapses. "Placed" counts new and
  re-valued synapses alike, so it is not a count of re-weights alone.
- Every promotion changes the top-level `tags`.

## What git transfers

Measured with git 2.47.3 against a local `file://` bare repository, using two
real consecutive versions (cluster-19 → cluster-20). Raw packs were captured
with `GIT_TRACE_PACKFILE`. This is the only observed transfer on this page; for
that pair the estimate in the table is 2,875 B, against 3,083 B observed.

- An ordinary (unfiltered) clone's `git fetch` received a 3,083-byte thin pack,
  which is the delta against the version the clone already held.
- A `--filter=blob:none` partial clone's `git fetch` received 208 bytes (commits
  and trees). Its following `git reset --hard` then lazily fetched the new blob
  whole: 1,222,973 bytes.

The recipe, with placeholders for the two exports:

```bash
ORIGIN="$PWD/origin.git"
git init --bare "$ORIGIN"
git -C "$ORIGIN" config uploadpack.allowFilter true

# Publish version N
git init work
cp cluster-19.json work/champion.json
git -C work add champion.json
git -C work -c user.name=study -c user.email=study@example.invalid commit -q -m "version N"
git -C work branch -M main
git -C work push -q "$ORIGIN" main

# Two receivers of version N: one unfiltered, one blob-filtered
git clone -q "$ORIGIN" full
git clone -q --filter=blob:none "$ORIGIN" partial

# Publish version N+1
cp cluster-20.json work/champion.json
git -C work -c user.name=study -c user.email=study@example.invalid commit -q -am "version N+1"
git -C work push -q "$ORIGIN" main

# Fetch, capturing the packs received
GIT_TRACE_PACKFILE="$PWD/full.pack" git -C full fetch origin
GIT_TRACE_PACKFILE="$PWD/partial.pack" git -C partial fetch origin
GIT_TRACE_PACKFILE="$PWD/partial-lazy.pack" git -C partial reset --hard origin/main
wc -c full.pack partial.pack partial-lazy.pack
```

GRQ's `worker/model_fetch.sh` clones its GRQ-* data repositories with
`--filter=blob:none` by default (`MODEL_FETCH_USE_PARTIAL_CLONE=1`, #2079). Its
exclusion list, `GRQ_PARTIAL_CLONE_EXCLUDE`, defaults to GRQ-sentiment-topics
only (`worker/shared/partial_clone_policy.sh`). So the cluster champion is
fetched as a promisor partial clone.

## Decision

**Patch transport: not adopted in NEAT-AI.** A UUID-keyed patch is about 27
times smaller than the compressed full file (median 44,999 B for the gzipped
patch, against 1,160,721.5 B for the gzipped full export). But git already sends
a delta of the same order whenever the receiver's clone holds the base: one
observed fetch of 3,083 B (cluster-19 → cluster-20), and an estimated median of
32,353 B over the 20 pairs, smaller than the gzipped patch in 18 of 20. The
estimate has not been checked against observed fetches for the other 19 pairs,
so "git sends a delta of the same order" rests on one observation plus the
estimate until the study is re-run.

The 5.7–10 MB the issue cites is the uncompressed working-tree size. On the
wire, git zlib-compresses it to about 1.16 MB. The remaining full-blob cost
appears only on a blob-filtered partial clone, where git's lazy fetch does not
negotiate a delta (1,222,973 B in the observation above). The cheap lever is
therefore the fetching repository's clone policy: keep the cluster champion's
repository unfiltered, which means putting it on the partial-clone exclusion
list. That policy lives in GRQ, not in NEAT-AI. A second patch format would
duplicate what git already does and add a reconstruction path to maintain.

Trade-off: an unfiltered clone keeps the history's blobs on disk, delta-packed.
That is the cost partial clone was adopted to avoid.

**Rebase enhancement format as the transport unit: not applicable.** The v1
format (NEAT-AI-Rebase `docs/enhancement-format.md`) has two payload kinds,
`forestPatch` and `ockhamRemoval`. It cannot express what these promotions
change: thousands of re-weighted synapses, and neurons added or removed by
ordinary evolution and training.

**Seed reconstruction: not reachable.** A receiver could in principle rebuild a
child from `(parent checksum, seed)`. The code does not allow it.

- New neurons take `crypto.randomUUID()` rather than the seeded generator:
  `src/architecture/Neuron.ts:164`, `src/architecture/Offspring.ts:1023`,
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryNeuronAddition.ts:179`.
- Evolution is wall-clock bounded (`timeoutMinutes` in
  `src/config/NeatConfig.ts`), and phase timing uses `Date.now()`
  (`src/NEAT/NeatEvolution.ts:252`).
- Work is spread across worker threads, and discovery runs on the GPU.

The promotions re-weight up to thousands of synapses through training.
Reproducing them from a seed would need a deterministic, versioned
mutation-and-training path, and that path does not exist.

**Fallback to whole creature: unchanged.** It is what happens today.

```mermaid
flowchart TD
    A{Receiver holds the base?} -- "no" --> W["Whole creature<br/>about 1.16 MB gzipped"]
    A -- "yes, unfiltered clone" --> G["git thin-pack delta<br/>estimated median 32 KB"]
    A -- "yes, partial clone" --> P["git lazy blob fetch<br/>whole blob, about 1.2 MB"]
```

## Caveats

- One champion lineage: 20 promotions over about 9 days (2026-12-03 to
  2026-12-12).
- Team submissions to the per-team archive were not measured.
- The git observation used a local `file://` remote, not GitHub. GitHub serves
  the same git protocol, but its pack generation was not observed.
- Patch sizes are for this harness's encoding: full element values, with no
  compression beyond gzip. A change that rewrites most weights makes the patch
  carry most of the file. The committed tests check the dense case only for
  git's fetch ("all-weight git fetch" in `test/scripts/ExchangePatchStudy.ts`).
  They do not compare a dense patch with the full file.
- The git delta column is an estimate (see Results), not observed fetch bytes,
  and only the cluster-19 → cluster-20 fetch was observed.

**Up to:** [docs/README.md](../README.md) (topic index).
