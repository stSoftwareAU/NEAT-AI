//! What every kind of change needs: a creature that is being changed, checked
//! and signed.

use std::collections::HashMap;
use std::path::Path;

use neat_core::{
    Creature, CreatureExport, JsonObject, JsonValue, NeuronExport, SynapseExport, SynapseType,
    parse_synapse_type,
};

use super::issues;
use crate::discovery::log::{Level, Log};
use crate::discovery::search::Control;
use crate::random::{self, Numbers, SeededRandom};

/// Where candidates are made, for one discovery run.
pub struct Workshop<'a> {
    /// The run's name, for the tags and the log.
    pub id: &'a str,
    /// Where a creature that came out broken is reported, when anywhere.
    pub issues: Option<&'a Path>,
    /// Answers a new UUID each time.
    pub new_uuid: &'a mut dyn FnMut() -> String,
    /// Answers a random number from 0 up to 1. Only a repair needs them.
    pub random: &'a mut dyn FnMut() -> f64,
    /// What there is to say.
    pub log: Log,
}

/// Lets `make` work for the run `id` as one step of a job, and logs what it had
/// to say. The step has a seed of its own when `numbers` have one.
pub(in crate::discovery) fn in_workshop<T>(
    numbers: &Numbers,
    control: &Control,
    id: &str,
    issues: Option<&Path>,
    make: impl FnOnce(&mut Workshop) -> T,
) -> T {
    let seed = numbers.step_seed();
    // The UUIDs go apart from the other numbers.
    let mut uuids = seed.map(|seed| SeededRandom::new(seed ^ 0x9E37_79B9));
    let mut numbers = seed.map(SeededRandom::new);
    let mut shop = Workshop {
        id,
        issues,
        new_uuid: &mut || uuids.as_mut().map_or_else(random::uuid, SeededRandom::uuid),
        random: &mut || {
            numbers
                .as_mut()
                .map_or_else(random::number, SeededRandom::next)
        },
        log: Log::default(),
    };
    let made = make(&mut shop);
    for line in shop.log.lines {
        control.journal.say(line.level, line.text);
    }
    made
}

/// Where the neuron `uuid` stands: the inputs first, then the rest in order.
pub(super) fn place(structure: &CreatureExport, uuid: &str) -> Option<usize> {
    let listed = structure.neurons.iter().position(|n| n.uuid == uuid);
    listed
        .map(|at| structure.input + at)
        .or_else(|| input(uuid).filter(|&at| at < structure.input))
}

/// Which input `uuid` names, as in `input-3`.
fn input(uuid: &str) -> Option<usize> {
    let digits = uuid.strip_prefix("input-")?;
    let at: usize = digits.parse().ok()?;
    (at.to_string() == digits).then_some(at)
}

pub(super) fn neuron<'a>(structure: &'a CreatureExport, uuid: &str) -> Option<&'a NeuronExport> {
    structure.neurons.iter().find(|n| n.uuid == uuid)
}

/// Whether synapses may lead to `neuron`.
pub(super) fn listens(neuron: &NeuronExport) -> bool {
    matches!(neuron.neuron_type.as_str(), "hidden" | "output")
}

pub(super) fn first_output(structure: &CreatureExport) -> usize {
    let first = structure
        .neurons
        .iter()
        .position(|n| n.neuron_type == "output");
    first.unwrap_or(structure.neurons.len())
}

pub(super) fn role(synapse: &SynapseExport) -> SynapseType {
    parse_synapse_type(synapse.synapse_type.as_deref())
}

pub(super) fn joins(synapse: &SynapseExport, from: &str, to: &str) -> bool {
    synapse.from_uuid == from && synapse.to_uuid == to
}

pub(super) fn plain_synapse(from: &str, to: &str, weight: f64) -> SynapseExport {
    SynapseExport {
        from_uuid: from.to_string(),
        to_uuid: to.to_string(),
        weight,
        synapse_type: None,
        frozen: None,
    }
}

/// Changes the structure of `creature`, as [`restructure`] does.
pub(super) fn edit(creature: &mut Creature, change: impl FnOnce(&mut CreatureExport)) {
    let mut structure = creature.structure().clone();
    change(&mut structure);
    restructure(creature, structure);
}

/// Gives `creature` another structure. Tags of what goes, go. What is remembered
/// goes altogether when any of it was of a neuron or a synapse that went.
pub(super) fn restructure(creature: &mut Creature, structure: CreatureExport) {
    let remembered = |creature: &Creature| {
        let memetic = creature.memetic()?;
        Some(["biases", "weights"].map(|part| memetic.get(part).cloned()))
    };
    let before = remembered(creature);
    creature.replace_structure(structure);
    if remembered(creature) != before {
        creature.clear_memetic();
    }
}

/// Reads `creature` back from its own file, which puts its rows in their
/// places, merges what is there twice and refuses what no creature may hold.
/// With `strip_recurrent`, a creature that goes forwards only first loses the
/// synapses that do not.
pub(super) fn reload(creature: &Creature, strip_recurrent: bool) -> Result<Creature, String> {
    let mut creature = creature.clone();
    if strip_recurrent && creature.structure().forward_only {
        edit(&mut creature, |structure| {
            let places: HashMap<_, _> = (structure.input..)
                .zip(&structure.neurons)
                .map(|(at, neuron)| (neuron.uuid.as_str(), at))
                .collect();
            let place = |uuid: &str| places.get(uuid).copied().or_else(|| input(uuid));
            structure.synapses.retain(|synapse| {
                match (place(&synapse.from_uuid), place(&synapse.to_uuid)) {
                    (Some(from), Some(to)) => from < to,
                    _ => true,
                }
            });
        });
    }
    let text = creature.to_json().map_err(|cause| cause.to_string())?;
    Creature::from_json(&text).map_err(|cause| cause.to_string())
}

/// Whether both would answer every question alike: the same neurons and
/// synapses, in any order. Tags and memories do not count.
pub(super) fn same_network(a: &CreatureExport, b: &CreatureExport) -> bool {
    fn sorted<'a, T, K: Ord>(rows: &'a [T], key: impl Fn(&'a T) -> K) -> Vec<K> {
        let mut keys: Vec<K> = rows.iter().map(key).collect();
        keys.sort_unstable();
        keys
    }
    let neurons = |creature: &'_ CreatureExport| {
        sorted(&creature.neurons, |n| {
            (
                n.uuid.clone(),
                n.neuron_type.clone(),
                (n.bias + 0.0).to_bits(),
                n.squash.clone().unwrap_or_default(),
                n.frozen == Some(true),
            )
        })
    };
    let synapses = |creature: &'_ CreatureExport| {
        sorted(&creature.synapses, |s| {
            (
                s.from_uuid.clone(),
                s.to_uuid.clone(),
                (s.weight + 0.0).to_bits(),
                s.synapse_type.clone().unwrap_or_default(),
                s.frozen == Some(true),
            )
        })
    };
    a.neurons.len() == b.neurons.len()
        && a.synapses.len() == b.synapses.len()
        && neurons(a) == neurons(b)
        && synapses(a) == synapses(b)
}

/// `count` of `what`, such as "2 synapses".
pub(super) fn counted(count: usize, what: &str) -> String {
    let plural = match what {
        _ if count == 1 => "",
        "squash" => "es",
        _ => "s",
    };
    format!("{count} {what}{plural}")
}

/// Checks that `creature` can be computed.
pub(super) fn check(creature: &Creature) -> Result<(), neat_core::ValidationFailure> {
    let options = neat_core::ValidateOptions {
        forward_only: creature.structure().forward_only,
        ..Default::default()
    };
    creature.validate(&options).map(|_| ())
}

impl Workshop<'_> {
    /// Checks `creature`, made from `base` by `operation` on `proposal`, and
    /// repairs it when it is broken. Answers whether it had to, or `None` when
    /// it cannot be repaired.
    pub(super) fn make_valid(
        &mut self,
        creature: &mut Creature,
        base: &Creature,
        operation: &str,
        proposal: &JsonValue,
    ) -> Option<bool> {
        let Err(failure) = check(creature) else {
            return Some(false);
        };
        let id = self.id;
        if self.issues.is_some() {
            issues::report_broken(self, creature, base, operation, proposal, &failure);
        }
        self.log.warn(format!(
            "[Discovery {id}] Creature became invalid after {operation}: {} - {}. \
             This is a bug that should be investigated. Attempting fix() as last resort.",
            failure.class, failure.message
        ));
        let forward_only = creature.structure().forward_only;
        let repaired = creature
            .repair(forward_only, self.random)
            .map_err(|cause| cause.to_string())
            .and_then(|_| check(creature).map_err(|failure| failure.message));
        if let Err(cause) = repaired {
            self.log.say(
                Level::Error,
                format!(
                    "[Discovery {id}] fix() failed to repair creature after {operation}. Error: {cause}"
                ),
            );
            return None;
        }
        Some(true)
    }

    /// Signs `creature` as the work of this run.
    pub(super) fn sign(&self, creature: &mut Creature, summary: &str, repaired: bool) {
        let tags = creature.tags_mut();
        tags.set("approach", "discovery");
        tags.set("discoveryID", self.id);
        tags.set("Discovery", summary);
        if repaired {
            tags.set("discovery-fix-required", "true");
        }
        tags.remove("approach-logged");
    }
}

/// A creature that discovery made, and what was done to make it.
#[derive(Debug, Clone)]
pub struct Built {
    /// The creature with the change made.
    pub creature: Creature,
    /// What was changed: `type`, `description` and the details of that type.
    pub change: JsonObject,
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINE: &str = r#"{"input":1,"output":1,"forwardOnly":true,
        "neurons":[{"uuid":"a","type":"hidden","bias":0.1,"squash":"IDENTITY"},
            {"uuid":"output-0","type":"output","bias":0,"squash":"IDENTITY"}],
        "synapses":[{"fromUUID":"input-0","toUUID":"a","weight":0.2},
            {"fromUUID":"a","toUUID":"output-0","weight":0.3}]}"#;

    #[test]
    fn a_change_that_leads_backwards_is_repaired() {
        let base = Creature::from_json(LINE).expect("a creature");
        let mut looped = base.clone();
        edit(&mut looped, |structure| {
            structure.synapses.push(plain_synapse("a", "a", 0.5));
        });
        let mut workshop = Workshop {
            id: "test",
            issues: None,
            new_uuid: &mut || unreachable!("no neuron is new here"),
            random: &mut || 0.5,
            log: Log::default(),
        };
        let repaired = workshop.make_valid(&mut looped, &base, "unit", &JsonValue::Null);
        assert_eq!(repaired, Some(true));
        assert_ne!(workshop.log, Log::default());
        assert!(same_network(looped.structure(), base.structure()));
    }

    #[test]
    fn a_change_that_breaks_nothing_is_left_alone() {
        let base = Creature::from_json(LINE).expect("a creature");
        let mut workshop = Workshop {
            id: "test",
            issues: None,
            new_uuid: &mut || unreachable!("no neuron is new here"),
            random: &mut || unreachable!("nothing is repaired here"),
            log: Log::default(),
        };
        let checked = workshop.make_valid(&mut base.clone(), &base, "unit", &JsonValue::Null);
        assert_eq!(checked, Some(false));
        assert_eq!(workshop.log, Log::default());
    }
}
