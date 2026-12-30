/**
 * The creatures that discovery tries: what each one changed, and the calls that
 * make them.
 *
 * They are made in Rust, in `neat-ai/src/discovery/construction/`. The
 * functions here hand creatures over and read the new ones back.
 *
 * @module DiscoveryCandidates
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type {
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
  CandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import type {
  DiscoverResult,
  RemovalCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type {
  CoordinatedStructuralCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { subnetworkIndexSize } from "@discovery/SubnetworkHashIndex.ts";
import type { SuccessCacheEntry } from "@discovery/SuccessCache.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi, callNeatAiAbout } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

export type DiscoveryChangeType =
  | "add-synapses"
  | "add-neurons"
  | "coordinated-structural"
  | "remove-synapse"
  | "remove-neuron"
  | "remove-low-impact"
  | "cache-informed-removal"
  | "change-squash"
  | "combo-add-remove"
  | "combo-add-change"
  | "combo-all"
  | "combo-best-of-category"
  | "combo-successful";

/** Details of a discovered neuron for logging/debugging. */
export interface DiscoveredNeuronDetails {
  /** Short ID of the newly added hidden neuron (from creature after adding). */
  addedNeuronShortID?: string;
  /** Stable wire-format source endpoint. */
  fromNeuronUuid: string;
  /** Stable wire-format target endpoint. */
  toNeuronUuid: string;
  /** Incoming weight (source -> new neuron). */
  incomingWeight: number;
  /** Outgoing weight (new neuron -> target). */
  outgoingWeight: number;
  /** Bias of the new neuron. */
  bias: number;
  /** Activation function (squash) of the new neuron. */
  squash: string;
}

/** Details of a synapse removal for caching/logging. */
export interface SynapseRemovalDetails {
  /** Stable wire-format source endpoint. */
  fromNeuronUuid: string;
  /** Stable wire-format target endpoint. */
  toNeuronUuid: string;
}

export interface DiscoveryCandidateChange {
  type: DiscoveryChangeType;
  description?: string;
  expectedErrorReduction?: number;
  sampleSize?: number;
  /** Details of discovered neurons (for single neuron candidates). */
  neuronDetails?: DiscoveredNeuronDetails;
  /** Original Rust coordinated structural candidate response (for coordinated-structural candidates). */
  coordinatedStructuralCandidate?: CoordinatedStructuralCandidate;
  /** Details of synapse removal (for synapse removal candidates). */
  synapseDetails?: SynapseRemovalDetails;
  /** Original Rust synapse candidate response (for add-synapses candidates). */
  synapseCandidate?: CandidateSynapse;
  /** Original Rust neuron candidate response (for add-neurons candidates). */
  neuronCandidate?: CandidateNeuron;
  /** Original Rust squash candidate response (for change-squash candidates). */
  squashCandidate?: CandidateSquash;
  /** Original Rust removal candidate response (for remove-low-impact candidates). */
  removalCandidate?: RemovalCandidate;
  /** Original harmful neuron candidate response (for remove-neuron candidates). */
  harmfulNeuronCandidate?: CandidateHarmfulNeuron;
  /** Original harmful synapse candidate response (for remove-synapse candidates). */
  harmfulSynapseCandidate?: CandidateSynapse;
}

export interface DiscoveryCandidate {
  creature: Creature;
  change: DiscoveryCandidateChange;
}

export interface ScoredDiscoveryCandidate {
  candidate: DiscoveryCandidate;
  /** Measured score delta (candidateScore - originalScore) from Phase 1. */
  scoreDelta: number;
}

export interface BuildDiscoveryCandidatesOptions {
  /**
   * Whether to make only candidates with one change, because those that do well
   * are combined later.
   */
  skipCombinedCandidates?: boolean;

  /** A creature that came out broken is reported here, under `issues/`. */
  discoveryFailureCacheDir?: string;

  /**
   * The removals in this success cache are tried several at a time.
   */
  discoverySuccessCacheDir?: string;
}

interface Lines {
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
}

/** Makes a call and logs what it had to say. */
function construct<Answer extends Lines>(
  call: string,
  creature: Creature,
  { candidates, ...fields }: {
    candidates?: DiscoveryCandidate[];
    [field: string]: unknown;
  },
): { answer: Answer; creatures: Iterable<CreatureExport> } {
  const answered = callNeatAiAbout<Answer>(call, exportJSON(creature), {
    seed: seedForElsewhere(),
    ...fields,
    candidates: candidates?.map(({ creature, change }) => ({
      creature: exportJSON(creature),
      change,
    })),
  });
  for (const { level, text } of answered.answer.lines) getLogger()[level](text);
  return answered;
}

function read(file: CreatureExport): Creature {
  const creature = Creature.fromJSON(file);
  CreatureUtil.makeUUID(creature);
  return creature;
}

function constructAll(
  ...request: Parameters<typeof construct>
): DiscoveryCandidate[] {
  const { answer: { candidates }, creatures } = construct<
    Lines & { candidates: { change: DiscoveryCandidateChange }[] }
  >(...request);
  return Array.from(creatures, (creature, at) => ({
    creature: read(creature),
    change: candidates[at].change,
  }));
}

function change(
  ...request: Parameters<typeof construct>
): Creature | undefined {
  const [creature] = construct(...request).creatures;
  return creature && read(creature);
}

/**
 * Makes candidates of `baseCreature` from what discovery proposed: one for each
 * proposal and, unless they are to be skipped, some with several at once. A
 * proposal that the creature cannot take is left out and logged.
 *
 * @throws when a file of the success cache cannot be read or is damaged.
 */
export function buildDiscoveryCandidates(
  baseCreature: Creature,
  discovery: DiscoverResult,
  {
    skipCombinedCandidates,
    discoveryFailureCacheDir,
    discoverySuccessCacheDir,
  }: BuildDiscoveryCandidatesOptions = {},
): DiscoveryCandidate[] {
  CreatureUtil.makeUUID(baseCreature);
  return constructAll("discovery.buildCandidates", baseCreature, {
    discovery,
    singlesOnly: skipCombinedCandidates,
    failureCacheDir: discoveryFailureCacheDir || undefined,
    successCacheDir: discoverySuccessCacheDir || undefined,
  });
}

/**
 * The candidates worth combining, the best first. Of those that change the same
 * thing, only the best is.
 */
export function pruneSuccessfulCandidatesForCombos(
  scored: ScoredDiscoveryCandidate[],
): DiscoveryCandidate[] {
  const { kept } = callNeatAi<{ kept: number[] }>("discovery.pruneSuccesses", {
    successes: scored.map(({ candidate: { change }, scoreDelta }) => ({
      change,
      scoreDelta,
    })),
  });
  return kept.map((at) => scored[at].candidate);
}

/** Makes candidates that combine `successful` ones of the same creature. */
export function buildCombinedFromSuccessful(
  baseCreature: Creature,
  discoveryID: string,
  successful: DiscoveryCandidate[],
): DiscoveryCandidate[] {
  if (successful.length < 2) return [];
  return constructAll("discovery.combineSuccesses", baseCreature, {
    discoveryID,
    candidates: successful,
  });
}

/**
 * Makes candidates of changes in the success cache that `existing` doesn't
 * have, starting with those about neurons wired up like one of `baseCreature`.
 *
 * @throws when a file of the cache cannot be read or is damaged.
 */
export function supplementFromCache(
  baseCreature: Creature,
  successCacheDir: string,
  existing: DiscoveryCandidate[],
  most = 5,
): DiscoveryCandidate[] {
  return constructAll("discovery.supplementFromCache", baseCreature, {
    cacheDir: successCacheDir,
    candidates: existing,
    indexSize: subnetworkIndexSize() || undefined,
    most,
  });
}

/**
 * `baseCreature` with all of `synapses` that it can take, or undefined when it
 * can take none.
 */
export function addDiscoveredSynapses(
  baseCreature: Creature,
  discoveryID: string,
  synapses: CandidateSynapse[],
  failureCacheDir?: string,
): Creature | undefined {
  return change("discovery.addSynapses", baseCreature, {
    discoveryID,
    synapses,
    failureCacheDir: failureCacheDir || undefined,
  });
}

/**
 * `baseCreature` with the change of a success cache entry, or undefined when it
 * cannot be made or changes nothing.
 */
export function applySuccessEntry(
  baseCreature: Creature,
  entry: SuccessCacheEntry,
): Creature | undefined {
  return change("discovery.applyEntry", baseCreature, { entry });
}

/** Whether `creature` already is as a success cache entry makes it. */
export function isAlreadyApplied(
  creature: Creature,
  entry: SuccessCacheEntry,
): boolean {
  return callNeatAi<{ applied: boolean }>("discovery.isAlreadyApplied", {
    creature: exportJSON(creature),
    entry,
  }).applied;
}
