/**
 * Benchmark: one `fix()` finalisation on a large public synthetic creature
 * (NEAT-AI #4266).
 *
 * `fix()` ends in core's narrow `exactZero` finalisation: the whole creature
 * round-trips through `exportJSON` → WASM `compact_creature` (exactZero) →
 * `loadFrom`, plus the identity recompute (makeUUID). This bench times that
 * batch end to end on a creature of the size the issue names (~1,500 neurons,
 * ~20,000 synapses), to record the cost of finalising at a producer boundary.
 *
 * Methodology:
 *   - The creature is built deterministically once at module load by
 *     `buildLargeCreatureJSON` (`test/fixtures/LargeCreatureFixture.ts`, whose
 *     size is pinned by a test) from a fixed-seed LCG.
 *   - Each iteration clones the creature (structural clone of the export),
 *     loads it with `Creature.fromJSON` (the `validate: false` hot path) and
 *     calls `fix()`. The clone keeps every iteration independent of the
 *     previous one's mutations.
 *   - The fixed creature has no exact-zero edges, so core answers `noOp` and
 *     the measured cost is the fixed overhead of the boundary, not a rewrite.
 */
import { Creature } from "@creature";
import { fix } from "@creature/CreatureMutation.ts";
import { buildLargeCreatureJSON } from "../test/fixtures/LargeCreatureFixture.ts";

const exportJSON = buildLargeCreatureJSON({
  inputs: 50,
  outputs: 5,
  hidden: 1445,
  synapses: 20_000,
  seed: 4266,
});

Deno.bench("fix() finalisation (1,500 neurons / 20,000 synapses)", () => {
  const creature = Creature.fromJSON(structuredClone(exportJSON), false);
  fix(creature);
});
