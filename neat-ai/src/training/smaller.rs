//! Making a smaller copy of a creature that has just been trained.

use std::fmt::Display;

use neat_core::compact_creature::{
    CompactError, CompactMode, CompactOptions, CompactOutcome, CompactReport, CompactRule,
    TraceDependentPass, compact_creature_with_tags_until,
};
use neat_core::compact_tags::{creature_value, parse_request_tags};
use neat_core::compact_unity_constant::UnitySlot;
use neat_core::compact_unused_choice::{NeuronTraceStats, UnusedNeuronCandidate};
use neat_core::compact_unused_tags::compact_unused_pass_tags;
use neat_core::creature_validate::ValidateOptions;
use neat_core::{Creature, JsonObject, JsonValue, newborn_grace_remaining};

use super::finish::{Finish, GRACE};
use crate::identity::identity;
use crate::random;

/// The tag that says what a constant stands in for.
const UNITY_SLOT: &str = "compact-unity-slot";

/// What became of the smaller copy.
#[derive(Debug, Clone)]
pub enum Smaller {
    /// There is one.
    Made(Box<Creature>),
    /// There is nothing to take out.
    Nothing,
    /// The training was out of time.
    Late,
    /// The trained creature can't be made smaller, for this reason.
    Refused(String),
}

fn refused(reason: impl Display) -> Smaller {
    Smaller::Refused(reason.to_string())
}

/// Makes a smaller copy of `traced`: without the neuron that the training used
/// least, or else without what changes nothing.
///
/// `draw` gives numbers from 0 up to 1. `expired` says whether time is up.
pub(super) fn smaller(
    traced: &Creature,
    how: &Finish,
    draw: &mut dyn FnMut() -> f64,
    expired: &dyn Fn() -> bool,
) -> Smaller {
    make_smaller(traced, how, draw, expired).unwrap_or_else(|why| why)
}

fn make_smaller(
    traced: &Creature,
    how: &Finish,
    draw: &mut dyn FnMut() -> f64,
    expired: &dyn Fn() -> bool,
) -> Result<Smaller, Smaller> {
    let in_time = || {
        if expired() {
            Err(Smaller::Late)
        } else {
            Ok(())
        }
    };
    in_time()?;
    let mut found = match without_least_used(traced, how, draw, expired) {
        Err(Smaller::Late) => return Err(Smaller::Late),
        // Some neurons can't go, such as a frozen one. The safe way is still open.
        Err(_) => None,
        Ok(found) => found,
    };
    if found.is_none() {
        in_time()?;
        let safe = CompactOptions {
            mode: CompactMode::Safe,
            feedback_loop: how.feedback_loop,
        };
        found = compacted(traced, &safe, expired)?.map(|(creature, _)| creature);
    }
    let Some(creature) = found else {
        return Ok(Smaller::Nothing);
    };
    in_time()?;
    sound(creature)
}

/// `creature` as the smaller copy, unless it is no valid creature (Issue #3383).
pub(super) fn sound(creature: Creature) -> Result<Smaller, Smaller> {
    let rules = ValidateOptions {
        forward_only: creature.structure().forward_only,
        ..ValidateOptions::default()
    };
    creature.validate(&rules).map_err(refused)?;
    Ok(Smaller::Made(Box::new(creature)))
}

/// `traced` without the neuron that did least in the training, or `None` when each
/// of them earns its place. One that was not seen to work, or is still new, stays.
fn without_least_used(
    traced: &Creature,
    how: &Finish,
    draw: &mut dyn FnMut() -> f64,
    expired: &dyn Fn() -> bool,
) -> Result<Option<Creature>, Smaller> {
    let neurons = &traced.structure().neurons;
    let tag = |uuid: &str, name| traced.neuron_tags(uuid)?.get(name);
    let mut shuffled: Vec<_> = (0..neurons.len()).collect();
    random::shuffle(&mut shuffled, draw);
    let candidates = neurons.iter().map(|neuron| UnusedNeuronCandidate {
        trace: traced.neuron_trace(&neuron.uuid).and_then(seen),
        newborn_grace_remaining: newborn_grace_remaining(tag(&neuron.uuid, GRACE)),
    });
    let constants = neurons.iter().filter(|one| one.neuron_type == "constant");
    let unity_slots = constants.filter_map(|constant| {
        let slot = tag(&constant.uuid, UNITY_SLOT)?;
        let slot = ["0", "1", "2"].iter().position(|known| *known == slot)?;
        Some(UnitySlot {
            uuid: constant.uuid.clone(),
            slot: slot as u8,
        })
    });
    let options = CompactOptions {
        mode: CompactMode::TraceDependent(TraceDependentPass {
            candidates: candidates.collect(),
            shuffled,
            plank_constant: how.plank_constant,
            unity_slots: unity_slots.collect(),
            unity_uuid: random::uuid(),
            reconnect_draws: Vec::new(),
        }),
        feedback_loop: false,
    };
    let Some((mut creature, report)) = compacted(traced, &options, expired)? else {
        return Ok(None);
    };
    if let Some(constant) = report.unity_constant
        && let Some(tags) = creature.neuron_tags_mut(&constant.uuid)
    {
        tags.set(UNITY_SLOT, &constant.slot.to_string());
    }
    if identity(&creature) == identity(traced) {
        return Ok(None);
    }
    let tags = creature.tags_mut();
    let mut removals = report.steps.iter();
    let removal = removals.find(|step| step.rule == CompactRule::UnusedNeuronRemoval);
    if let Some(removed) = removal.and_then(|step| step.removed_neurons.first()) {
        tags.set("unused", removed);
    }
    let synapses = traced.structure().synapses.len();
    tags.set("old-synapses", &synapses.to_string());
    Ok(Some(creature))
}

/// `creature` after one pass of compaction, or `None` when that changes nothing.
fn compacted(
    creature: &Creature,
    options: &CompactOptions,
    expired: &dyn Fn() -> bool,
) -> Result<Option<(Creature, CompactReport)>, Smaller> {
    let structure = creature.structure();
    let text = creature.to_json().map_err(refused)?;
    let mut tags = parse_request_tags(&format!("{{\"creature\":{text}}}")).map_err(refused)?;
    let report = compact_creature_with_tags_until(structure, options, None, &mut tags, expired);
    let report = report.map_err(|error| match error {
        CompactError::DeadlineExceeded { .. } => Smaller::Late,
        other => refused(other),
    })?;
    if report.outcome == CompactOutcome::NoOp {
        return Ok(None);
    }
    let smaller = creature_value(&report.creature, &tags).map_err(refused)?;
    let mut smaller = Creature::from_json(&smaller.to_string()).map_err(refused)?;
    // What it remembers is about the creature that it was.
    smaller.clear_memetic();
    let tags = smaller.tags_mut();
    *tags = creature.tags().clone();
    tags.set("approach", "compact");
    tags.remove("approach-logged");
    let neurons = compact_unused_pass_tags(structure).old_neurons;
    tags.set("old-neurons", &neurons.to_string());
    Ok(Some((smaller, report)))
}

/// What a trace says of its neuron, or `None` when nothing was measured.
///
/// The trainer can count a neuron that it has not seen active. Its highest and
/// lowest are not finite then.
fn seen(trace: &JsonObject) -> Option<NeuronTraceStats> {
    let number = |name| {
        let number = trace.get(name).and_then(JsonValue::as_number);
        number.filter(|number| number.is_finite())
    };
    let total_activation = match trace.get("totalActivation") {
        None => None,
        Some(_) => Some(number("totalActivation")?),
    };
    Some(NeuronTraceStats {
        count: number("count").filter(|count| *count > 0.0)? as u64,
        maximum_activation: number("maximumActivation")?,
        minimum_activation: number("minimumActivation")?,
        total_activation,
    })
}
