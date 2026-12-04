/**
 * Discovery GPU policy from the `NEAT_AI_DISCOVERY_GPU` environment variable
 * (Issue #4200).
 *
 * On a CPU-only Linux host, NEAT-AI used to call the Discovery cdylib's
 * `check_gpu_available` and `analyze_parallel` symbols regardless of the host's
 * GPU. Both create a Vulkan wgpu instance, which loads Mesa and libLLVM
 * in-process and can abort the whole process (SIGABRT "Option 'use-dbg-addr'
 * registered more than once"). The Discovery library does not read this
 * variable, so NEAT-AI must honour it itself: when it disables the GPU,
 * NEAT-AI never calls those two symbols.
 *
 * Values (trimmed, case-insensitive), the same set NEAT-AI-Discovery's own
 * `parse_gpu_mode` accepts (`src/config/user_facing.rs`):
 * - unset or empty: GPU allowed (the default).
 * - `on`, `auto`: GPU allowed.
 * - `off`: GPU disabled.
 * - anything else (including `1`, `true`, `yes`, `0`, `false`): fails closed and
 *   is treated as off. Discovery classifies the same values as invalid and
 *   refuses to probe, so accepting one here would only advertise a GPU that the
 *   native side then refuses. A GPU-off host also never initialises a GPU
 *   driver because of a typo.
 *
 * @module
 */

import type { EnvReader } from "@workers/WorkerHeapBudget.ts";
import {
  discoveryNativeLifecycleId,
  discoveryTeardownReason,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";

/** Environment variable that turns Discovery's GPU probe and analysis off. */
export const DISCOVERY_GPU_ENV = "NEAT_AI_DISCOVERY_GPU";

/** Values that leave the GPU allowed. */
const GPU_ALLOWED_VALUES: ReadonlySet<string> = new Set(["on", "auto"]);

/** Values that disable the GPU. */
const GPU_DISABLED_VALUES: ReadonlySet<string> = new Set(["off"]);

/** Longest raw value echoed back in a fail-closed reason. */
const MAX_ECHOED_VALUE_CHARS = 32;

/**
 * Returns the reason the GPU is disabled by `NEAT_AI_DISCOVERY_GPU`, or
 * `undefined` when the GPU is allowed.
 *
 * An unrecognised value returns a reason rather than `undefined`, so the GPU is
 * disabled (fail closed).
 *
 * @param env - Environment reader (defaults to `Deno.env`).
 */
export function discoveryGpuDisabledReason(
  env: EnvReader = Deno.env,
): string | undefined {
  let raw: string | undefined;
  try {
    raw = env.get(DISCOVERY_GPU_ENV) ?? undefined;
  } catch {
    // No --allow-env (or reader threw): the variable cannot be read, so it
    // cannot be honoured and behaviour is unchanged.
    return undefined;
  }
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const normalised = trimmed.toLowerCase();
  if (normalised === "") return undefined;
  if (GPU_ALLOWED_VALUES.has(normalised)) return undefined;
  if (GPU_DISABLED_VALUES.has(normalised)) {
    return `${DISCOVERY_GPU_ENV}=${trimmed} disables discovery's GPU probe and GPU-only analysis on this host`;
  }
  const echoed = JSON.stringify(raw.slice(0, MAX_ECHOED_VALUE_CHARS));
  return `${DISCOVERY_GPU_ENV}=${echoed} is not a recognised value (on, auto, off); treating it as off so a GPU-off host never initialises a GPU driver`;
}

/**
 * Returns why NEAT-AI must not call a GPU-reaching Discovery symbol right now,
 * or `undefined` when it may.
 *
 * Teardown is checked first (Issue #4200): once this worker's teardown has
 * begun, no new GPU probe or native analysis pass may start, whatever
 * `NEAT_AI_DISCOVERY_GPU` says. Otherwise the variable decides, as in
 * {@link discoveryGpuDisabledReason}.
 *
 * @param env - Environment reader (defaults to `Deno.env`).
 */
export function discoveryGpuRefusalReason(
  env: EnvReader = Deno.env,
): string | undefined {
  return discoveryTeardownReason() ?? discoveryGpuDisabledReason(env) ??
    (discoveryNativeLifecycleId() === 0
      ? "native GPU lifecycle unavailable; upgrade NEAT-AI-Discovery"
      : undefined);
}
