# 👶 Crossover corpus

The child `Offspring.breed` makes today from two parents and a list of random
answers, so the Rust in NEAT-AI-core can be checked against it (Issue #4475).
The gate is `test/breed/RustCrossoverParity.ts`.

`cases.json` holds one list of cases:

| Field              | Meaning                                                              |
| ------------------ | -------------------------------------------------------------------- |
| `name`, `notes`    | What the case is, and why its answer is what it is                   |
| `mother`, `father` | The parents, as creature exports                                     |
| `options`          | The options of `Offspring.breed`. One that is left out was not given |
| `draws`            | Every number the random source gave, in order                        |
| `uuids`            | Every UUID minted for a new neuron, in order                         |
| `expected`         | The export of the child, or `null` when these parents make none      |

## 📌 Reading a case

- **Use every answer.** One draw or UUID more or less than the case lists is a
  failure, because a real run would go another way from there on.
- **Compare numbers exactly.** They are what TypeScript saves. A blended or
  drawn weight is only added, multiplied and divided, which every engine rounds
  alike.
- **Order counts.** Neurons and synapses are listed as the export lists them.

## 🎲 Which draw does what

1. **The path.** Parents that are less alike than both thresholds take one draw.
   Below a half plants a piece of the father in the mother first. A half or more
   blends his weights into hers first. Each falls back on the other, and then on
   the steps below.
2. **A piece.** One draw picks among the best three pieces. Each input of its
   first neurons takes one for the weight. Each last neuron takes one for the
   output it feeds and one for that weight.
3. **A blend.** One draw is the mother's share, from 0.6 to 0.9.
4. **Everyone else.** Each of the father's neurons takes one draw, in his order,
   and a half or more takes his. A frozen neuron takes none.
5. **Neurons still missing.** Each neuron that a taken one reads takes a draw if
   the mother has it. Inputs are among them, although the answer makes no
   difference to an input.

## ⚠️ What is not here

- **Two neurons with one name.** `Offspring.breed` renames the second, but a
  creature that is loaded from an export never brings two. The minted UUIDs here
  are all for planted pieces.
- **A minted UUID that is taken.** Only a seeded run asks again.
- **Neurons with the names of old files.** NEAT-AI-core treats them otherwise on
  purpose (Issue #4454).

## 🔁 Recording again

Write a new case by hand without `expected`, or change the TypeScript on
purpose, then:

```bash
deno run -A test/fixtures/breed/crossover/record.ts && deno fmt test/fixtures/breed/crossover
```

The draws and UUIDs a case already lists are used first, so list the ones that
steer it and leave the rest to the script. Read the difference before you commit
it. Never edit an `expected` to make a test pass.
