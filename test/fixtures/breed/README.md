# 🧬 Breeding corpora

What the TypeScript answered before breeding moved to Rust, so the Rust can be
checked against it (Issue #4474).

| Folder                            | Pins                                       |
| --------------------------------- | ------------------------------------------ |
| [`schedule/`](schedule/README.md) | who breeds with whom in a whole generation |

Four more were recorded here. Their cases are now in NEAT-AI-core, in
`neat-core/tests/golden`:

- `father_alignment.json` has the names that a father's neurons get from their
  mother's.
- `genetic_distance.json` has how alike two parents are.
- `crossover.json` has the child that two parents have. Core's `breed` answers
  it.
- `parent_choice.json` has the choice of one parent.

The answers are final: the TypeScript that gave them is gone. Never edit one to
make a test pass.
