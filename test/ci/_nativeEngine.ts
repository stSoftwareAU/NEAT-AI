import { assert } from "@std/assert";
import { parse } from "@std/yaml";

/**
 * Shared loaders for the Issue #4407 native-engine CI tests: the local
 * composite action, the seed workflow, and the engine inputs the consuming
 * workflows pass to that action. Kept out of the test files so importing them
 * does not register their tests a second time.
 */

export const ACTION_PATH = ".github/actions/native-engine/action.yml";
export const SEED_WORKFLOW = ".github/workflows/seed-native-engines.yml";
export const NATIVE_ENGINE_USES = "./.github/actions/native-engine";

export interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  shell?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}

export interface Job {
  permissions?: unknown;
  strategy?: { matrix?: Record<string, unknown> };
  steps?: Step[];
}

export interface Workflow {
  on?: Record<string, unknown>;
  permissions?: unknown;
  concurrency?: { group?: string; "cancel-in-progress"?: unknown };
  jobs?: Record<string, Job>;
}

export interface ActionFile {
  inputs?: Record<string, unknown>;
  runs?: { using?: string; steps?: Step[] };
}

export async function readYaml<T>(path: string): Promise<T> {
  return parse(await Deno.readTextFile(path)) as T;
}

/** The `engine` input of every local native-engine step in a workflow. */
export function nativeEngineInputs(wf: Workflow): string[] {
  const engines: string[] = [];
  for (const job of Object.values(wf.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      const engine = step.with?.engine;
      if (step.uses === NATIVE_ENGINE_USES && typeof engine === "string") {
        engines.push(engine);
      }
    }
  }
  return engines;
}

/** The env of the action's `prepare` step, where the pins and RUSTFLAGS live. */
export async function nativeEnginePrepareEnv(): Promise<
  Record<string, string>
> {
  const action = await readYaml<ActionFile>(ACTION_PATH);
  const prepare = action.runs?.steps?.find((s) => s.id === "prepare");
  assert(prepare, `${ACTION_PATH} must define a prepare step`);
  return prepare.env ?? {};
}
