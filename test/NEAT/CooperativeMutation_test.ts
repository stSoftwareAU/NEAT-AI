import { assertEquals } from "@std/assert";
import { mutateCooperatively } from "../../src/NEAT/CooperativeMutation.ts";

Deno.test(
  "mutation yields to a deadline and stops before the next creature",
  async () => {
    const visited: number[] = [];
    let abandoned = false;
    const complete = await mutateCooperatively([1, 2, 3], (creature) => {
      visited.push(creature);
      if (creature === 3) setTimeout(() => abandoned = true, 0);
    }, () => abandoned);
    assertEquals(complete, false);
    assertEquals(visited, [3]);
  },
);

Deno.test(
  "mutation visits every creature in the established reverse order",
  async () => {
    const visited: number[] = [];
    const complete = await mutateCooperatively([1, 2, 3], (creature) => {
      visited.push(creature);
    }, () => false);
    assertEquals(complete, true);
    assertEquals(visited, [3, 2, 1]);
  },
);
