//! Taking a synapse or a neuron away.

use neat_core::discovery_compensation::{
    CompensationMode, CompensationNeuron, CompensationSynapse, CompensationWriteKind,
    ConstantBiasDelta, SurvivorWeightDelta, apply_remove_neuron_compensation_rows,
};
use neat_core::prune_cleanup::cleanup_orphaned_neurons;
use neat_core::{
    Creature, CreatureExport, JsonObject, JsonValue, PruneError, PruneStats, UncompensatedReason,
    prune_neuron,
};

use super::behaviour_guard::{feeds_an_if, stays_close};
use super::fields::{ends, number, object, objects, optional_number, text};
use super::workshop::{Workshop, edit, joins, neuron, place, reload, same_network};
use crate::discovery::log::Log;
use crate::js_text::{number as js, to_exponential, to_fixed};

/// Why a neuron is removed, which decides what is known about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// It makes the answers worse. Its average activation must be known.
    Harmful,
    /// It hardly matters.
    LowImpact,
}

impl Reason {
    const fn context(self) -> &'static str {
        match self {
            Self::Harmful => "removeHarmfulNeuron",
            Self::LowImpact => "removeLowImpactNeuron",
        }
    }

    const fn operation(self) -> &'static str {
        match self {
            Self::Harmful => "remove-neuron",
            Self::LowImpact => "remove-low-impact",
        }
    }

    fn summary(self, proposal: &JsonObject) -> String {
        let uuid = text(proposal, "neuronUuid");
        let given = |name| number(proposal, name);
        match self {
            Self::Harmful => format!(
                "🗑️ Removed harmful neuron {uuid} (error: {}, avg activation: {})",
                to_exponential(given("errorMagnitude"), 2),
                to_fixed(given("averageActivation"), 4)
            ),
            Self::LowImpact => format!(
                "🪶 Removed low-impact neuron {uuid} (error: {}, impact: {}%)",
                to_fixed(given("totalError"), 4),
                to_fixed(given("impact") * 100.0, 2)
            ),
        }
    }
}

impl Workshop<'_> {
    /// `base` without the proposed synapse, or `None` when it has none like it.
    pub fn remove_synapse(&mut self, base: &Creature, proposal: &JsonObject) -> Option<Creature> {
        let (from, to) = ends(proposal);
        let structure = base.structure();
        let complain = |log: &mut Log, what: String| {
            log.warn(format!("[DiscoverStructure] removeSynapse: {what}"));
        };
        if place(structure, from).is_none() || place(structure, to).is_none() {
            let what = format!("neuron(s) not found for synapse {from} -> {to}");
            complain(&mut self.log, what);
            return None;
        }
        let Some(at) = structure.synapses.iter().position(|s| joins(s, from, to)) else {
            let what = format!("synapse {from} -> {to} does not exist in creature");
            complain(&mut self.log, what);
            return None;
        };

        let mut remaining = structure.clone();
        remaining.synapses.remove(at);
        let mut creature = base.clone();
        let creature = cleanup_orphaned_neurons(&remaining)
            .map_err(|cause| cause.to_string())
            .and_then(|cleaned| {
                creature.replace_structure(cleaned.creature);
                reload(&creature, false)
            });
        let mut creature = self.or_left_out(creature, "remove-synapse")?;
        creature.clear_memetic();
        let whole = JsonValue::Object(proposal.clone());
        self.make_valid(&mut creature, base, "remove-synapse", &whole)?;
        if same_network(creature.structure(), structure) {
            let what =
                format!("synapse {from} -> {to} existed but removal had no structural effect");
            complain(&mut self.log, what);
            return None;
        }
        let summary = format!("☣️ Removed harmful synapse {from} -> {to}");
        self.sign(&mut creature, &summary, false);
        Some(creature)
    }

    /// `base` without the proposed neuron. What it told the others is made up
    /// for as well as is known. `None` when it cannot go.
    pub fn remove_neuron(
        &mut self,
        base: &Creature,
        proposal: &JsonObject,
        reason: Reason,
    ) -> Option<Creature> {
        let uuid = text(proposal, "neuronUuid");
        let structure = base.structure();
        if neuron(structure, uuid)?.neuron_type == "output" {
            return None;
        }
        let context = reason.context();
        let mean = match reason {
            Reason::Harmful => optional_number(proposal, "averageActivation"),
            Reason::LowImpact => optional_number(proposal, "meanActivation"),
        };
        let mean = mean.filter(|mean| mean.is_finite());
        if reason == Reason::Harmful && mean.is_none() {
            let given = optional_number(proposal, "averageActivation");
            let given = given.map_or_else(|| "undefined".to_string(), js);
            self.log.warn(format!(
                "[{context}] refusing {uuid}: averageActivation is {given}"
            ));
            return None;
        }

        let mut remaining = structure.clone();
        let remedy = object(proposal, "compensation");
        let compensated = remedy.is_some_and(|remedy| {
            let mean = mean.unwrap_or(f64::NAN);
            compensate(&mut self.log, &mut remaining, uuid, mean, remedy, context)
        });
        let mean = mean.filter(|_| !compensated).map(PruneStats::mean);
        let pruned = match prune_neuron(&remaining, uuid, mean.as_ref()) {
            Ok(pruned) => pruned,
            Err(refusal) => {
                let code = code(&refusal);
                self.log.warn(format!(
                    "[{context}] core refused to remove {uuid}: {code} — {refusal}"
                ));
                return None;
            }
        };
        let short = pruned
            .uncompensated
            .iter()
            .filter(|target| !(compensated && target.reason == UncompensatedReason::NoStatistics))
            .map(|target| {
                let code = match target.reason {
                    UncompensatedReason::NoStatistics => "NO_STATISTICS",
                    UncompensatedReason::AggregateTarget => "AGGREGATE_TARGET",
                };
                format!("{} ({code}, {})", target.target_uuid, target.squash)
            })
            .collect::<Vec<_>>();
        if !short.is_empty() {
            self.log.warn(format!(
                "[{context}] core removed {uuid} but could not compensate {} target(s): {}",
                short.len(),
                short.join(", ")
            ));
        }
        let mut remaining = pruned.creature;
        for neuron in &mut remaining.neurons {
            neuron.bias = self.log.clamp_bias(neuron.bias, context);
        }
        for synapse in &mut remaining.synapses {
            synapse.weight = self.log.clamp_weight(synapse.weight, context);
        }

        let mut creature = base.clone();
        creature.replace_structure(remaining);
        let whole = JsonValue::Object(proposal.clone());
        self.make_valid(&mut creature, base, reason.operation(), &whole)?;
        if feeds_an_if(structure, uuid)
            && !stays_close(
                &mut self.log,
                base,
                &creature,
                &format!("{context}({uuid})"),
            )
        {
            return None;
        }
        self.sign(&mut creature, &reason.summary(proposal), false);
        Some(creature)
    }

    /// The creature, or a line on why no creature may be like that.
    pub(super) fn or_left_out(
        &mut self,
        creature: Result<Creature, String>,
        operation: &str,
    ) -> Option<Creature> {
        creature
            .map_err(|cause| {
                self.log.warn(format!(
                    "[Discovery {}] {operation} left out: no creature may be like this: {cause}",
                    self.id
                ));
            })
            .ok()
    }
}

/// Makes up for the neuron `uuid`, which is about to go, as `remedy` says.
/// Answers whether it said how.
pub(super) fn compensate(
    log: &mut Log,
    structure: &mut CreatureExport,
    uuid: &str,
    mean: f64,
    remedy: &JsonObject,
    context: &str,
) -> bool {
    let folded = object(remedy, "constantNeuronBiasFold");
    let folded = folded.map(|fold| objects(fold, "foldedTargets"));
    let folded: Vec<_> = folded
        .unwrap_or_default()
        .into_iter()
        .map(|target| ConstantBiasDelta {
            target_uuid: text(target, "targetNeuronUuid"),
            delta: number(target, "biasDelta"),
        })
        .collect();
    let survivor = object(remedy, "removeNeuronCompensation").map(|survivor| SurvivorWeightDelta {
        survivor_uuid: text(survivor, "survivorNeuronUuid"),
        target_uuid: text(survivor, "targetNeuronUuid"),
        delta: number(survivor, "deltaWeight"),
    });
    let neurons: Vec<_> = structure
        .neurons
        .iter()
        .map(|n| CompensationNeuron {
            uuid: Some(&n.uuid),
            bias: n.bias,
        })
        .collect();
    let synapses: Vec<_> = structure
        .synapses
        .iter()
        .map(|s| CompensationSynapse {
            from_uuid: Some(&s.from_uuid),
            to_uuid: Some(&s.to_uuid),
            weight: s.weight,
        })
        .collect();
    let answer =
        apply_remove_neuron_compensation_rows(&neurons, &synapses, uuid, mean, &folded, survivor);
    for write in &answer.writes {
        match write.kind {
            CompensationWriteKind::MeanBias => {
                structure.neurons[write.index].bias = log.clamp_bias(write.raw, context);
            }
            CompensationWriteKind::ConstantBias => {
                let place = format!("{context}/constantFold");
                structure.neurons[write.index].bias = log.clamp_bias(write.raw, &place);
            }
            CompensationWriteKind::SurvivorWeight => {
                let place = format!("{context}/redistribute");
                structure.synapses[write.index].weight = log.clamp_weight(write.raw, &place);
            }
        }
    }
    if answer.missing_survivor
        && let Some(survivor) = object(remedy, "removeNeuronCompensation")
    {
        log.warn(format!(
            "[{context}] weight redistribution skipped: survivor synapse {} -> {} not found",
            text(survivor, "survivorNeuronUuid"),
            text(survivor, "targetNeuronUuid")
        ));
    }
    answer.mode != CompensationMode::None
}

/// Removes every synapse from the one neuron to the other, whatever its role.
/// A repair may put one back, so this is done until none is left.
pub(super) fn remove_every_synapse(
    shop: &mut Workshop,
    base: &Creature,
    proposal: &JsonObject,
) -> Result<Option<Creature>, String> {
    let (from, to) = ends(proposal);
    let has_one = |creature: &Creature| {
        let mut synapses = creature.structure().synapses.iter();
        synapses.any(|s| joins(s, from, to))
    };
    let mut creature = None;
    for _ in 0..10 {
        let current = creature.as_ref().unwrap_or(base);
        if !has_one(current) {
            break;
        }
        let mut next = current.clone();
        edit(&mut next, |structure| {
            structure.synapses.retain(|s| !joins(s, from, to));
        });
        let next = reload(&next, false)?;
        creature = Some(shop.make_valid_combination(next, "remove-synapse")?);
    }
    Ok(creature)
}

const fn code(refusal: &PruneError) -> &'static str {
    match refusal {
        PruneError::UnknownNeuron { .. } => "UNKNOWN_NEURON",
        PruneError::UnknownSynapse { .. } => "UNKNOWN_SYNAPSE",
        PruneError::Protected { .. } => "PROTECTED_NEURON",
        PruneError::UnknownNeuronType { .. } => "UNKNOWN_NEURON_TYPE",
        PruneError::NonFiniteStatistic { .. } => "NON_FINITE_STATISTIC",
        PruneError::NegativeVariance { .. } => "NEGATIVE_VARIANCE",
        PruneError::UnknownProxy { .. } => "UNKNOWN_PROXY",
        PruneError::DegenerateProxy { .. } => "DEGENERATE_PROXY",
        PruneError::InconsistentCovariance { .. } => "INCONSISTENT_COVARIANCE",
        PruneError::MissingProxyEdge { .. } => "MISSING_PROXY_EDGE",
        PruneError::Frozen { .. } => "FROZEN_NEURON",
        PruneError::FrozenSynapse { .. } => "FROZEN_SYNAPSE",
        PruneError::FrozenTopology(_) => "FROZEN_TOPOLOGY",
        PruneError::Cleanup(_) => "CLEANUP_FAILED",
    }
}
