## Summary

Adds public contract tests for `refitFrozenCandidates` and documents what they
pin. The migration of the frozen-structure check and refit to NEAT-AI-core was
delivered separately by
[PR #4344](https://github.com/stSoftwareAU/NEAT-AI/pull/4344), which closes
#4338. No production code changes here.

## What the tests pin

- An empty value list, or one where every value is rejected, still validates the
  target: a missing or unfrozen target throws `ValidationError`.
- Accepted candidates keep tags, memetic data and the semantic version, and are
  independent of one another and of the source creature.

The tests were written against the TypeScript implementation and run unchanged
against the core-backed one, so they check that the migration kept the contract.

## Documentation

- `docs/api/INTEROP.md` states both guarantees.
- `docs/TS_RUST_MIGRATION.md` lists the frozen rule and refit as core-owned.
