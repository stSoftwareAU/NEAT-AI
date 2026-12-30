//! What is known of the squashes that suit the neurons of a creature.
//!
//! One creature found some of it out itself, and others share the rest: the hive.

use std::collections::{HashMap, HashSet};

use neat_core::compact_tags::CompactionTags;
use neat_core::{Creature, squash_trial};

use super::stays;
use crate::discovery::log::Log;

/// The squash that suits each neuron, by the neuron's UUID.
pub type Knowledge = Vec<(String, String)>;

/// The hidden neurons of `creature`, with the squash that each has now.
pub fn hidden_neurons(creature: &Creature) -> Knowledge {
    let neurons = creature.structure().neurons.iter();
    neurons
        .filter(|neuron| neuron.neuron_type == "hidden")
        .filter_map(|neuron| Some((neuron.uuid.clone(), neuron.squash.clone()?)))
        .collect()
}

/// Drops from `local` and `hive` what is about none of `neurons`, and adds the
/// squash that a neuron has now where the hive knows none.
pub fn clean(neurons: &Knowledge, local: &mut Knowledge, hive: &mut Knowledge) -> Log {
    let mut log = Log::default();
    let there: HashSet<&str> = neurons.iter().map(|(uuid, _)| uuid.as_str()).collect();
    local.retain(|(uuid, _)| there.contains(uuid.as_str()));
    hive.retain(|(uuid, _)| {
        let is_there = there.contains(uuid.as_str());
        if !is_there {
            log.warn(format!(
                "Removing invalid hive knowledge for {uuid}: not found in the creature."
            ));
        }
        is_there
    });
    for (uuid, squash) in neurons {
        let known = hive.iter().position(|(known, _)| known == uuid);
        if known.is_some_and(|at| !hive[at].1.is_empty()) {
            continue;
        }
        log.warn(format!(
            "No hive knowledge for {uuid} with squash {squash}, adding."
        ));
        match known {
            Some(at) => hive[at].1.clone_from(squash),
            None => hive.push((uuid.clone(), squash.clone())),
        }
    }
    log
}

/// The hidden neurons of `creature` whose squash is not the one that suits them, with
/// the one that does. Those that may not change are left out, and so are those that
/// have it under another name.
pub fn to_test(creature: &Creature, known: &Knowledge) -> Knowledge {
    let known: HashMap<&str, &String> = known.iter().map(|(uuid, best)| (&**uuid, best)).collect();
    let structure = creature.structure();
    let changes = hidden_neurons(creature)
        .into_iter()
        .filter_map(|(uuid, squash)| {
            let best = *known.get(uuid.as_str())?;
            if *best == squash || best.is_empty() {
                return None;
            }
            let trial = squash_trial(structure, &uuid, best, &CompactionTags::default());
            (!trial.is_err_and(|cause| stays(&cause))).then(|| (uuid, best.clone()))
        });
    changes.collect()
}
