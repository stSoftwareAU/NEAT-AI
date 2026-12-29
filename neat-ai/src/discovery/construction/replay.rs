//! Making again a change that is in the success cache.

use std::collections::{HashMap, HashSet};

use neat_core::{Creature, CreatureExport, JsonObject, JsonValue, SynapseExport};

use super::fields::{ends, object, objects, optional_number, string, text};
use super::removal::Reason;
use super::workshop::{Built, Workshop, joins, neuron, place};
use crate::discovery::weight_exponent::weight_exponent;

/// What an entry says of the synapse that was removed, the best source first.
const REMOVED_SYNAPSE: [&str; 3] = [
    "harmfulSynapseCandidate",
    "synapseCandidate",
    "synapseDetails",
];

/// The kind of change in `entry`, and what was asked for.
fn read(entry: &JsonObject) -> Option<(&str, &JsonObject)> {
    Some((text(entry, "changeType"), object(entry, "rustRequest")?))
}

/// The ends of `link`, when `structure` has both.
fn known_ends<'a>(structure: &CreatureExport, link: &'a JsonObject) -> Option<(&'a str, &'a str)> {
    let (from, to) = ends(link);
    (place(structure, from).is_some() && place(structure, to).is_some()).then_some((from, to))
}

/// The synapse without a role from the one neuron to the other.
fn plain<'a>(structure: &'a CreatureExport, (from, to): (&str, &str)) -> Option<&'a SynapseExport> {
    let mut synapses = structure.synapses.iter();
    synapses.find(|s| joins(s, from, to) && s.synapse_type.is_none())
}

/// Whether `creature` is already as `entry` would make it.
///
/// A neuron that is not there cannot be told from one that never was, so the
/// removal of a neuron never counts as done.
pub fn is_already_applied(creature: &Creature, entry: &JsonObject) -> bool {
    let structure = creature.structure();
    let Some((change_type, request)) = read(entry) else {
        return false;
    };
    let given = |name| object(request, name);
    let applied = match change_type {
        "remove-synapse" => ["harmfulSynapseCandidate", "synapseDetails"]
            .into_iter()
            .find_map(|name| known_ends(structure, given(name)?))
            .map(|ends| plain(structure, ends).is_none()),
        "add-synapses" => given("synapseCandidate")
            .and_then(|synapse| known_ends(structure, synapse))
            .map(|ends| plain(structure, ends).is_some()),
        "change-squash" => given("squashCandidate").and_then(|change| {
            let squash = Some(text(change, "squash")).filter(|squash| !squash.is_empty());
            let neuron = neuron(structure, text(change, "neuronUuid"))?;
            Some(squash.is_some() && neuron.squash.as_deref() == squash)
        }),
        "coordinated-structural" => given("coordinatedStructuralCandidate")
            .and_then(|plan| plan_is_applied(structure, &objects(plan, "operations"))),
        "add-neurons" => given("neuronDetails").and_then(|details| has_like(structure, details)),
        _ => None,
    };
    applied.unwrap_or(false)
}

/// Whether the synapses are as `steps` leave them. `None` when that cannot be
/// told, as for a step that is about a neuron.
fn plan_is_applied(structure: &CreatureExport, steps: &[&JsonObject]) -> Option<bool> {
    // The weight that each synapse should have, or None for one that should go.
    let mut expected: HashMap<_, Option<f64>> = HashMap::new();
    for step in steps {
        let step_type = text(step, "type");
        if !matches!(step_type, "removeSynapse" | "addSynapse" | "setWeight") {
            return None;
        }
        let ends = known_ends(structure, step)?;
        if step_type == "removeSynapse" {
            expected.insert(ends, None);
        } else if step_type == "addSynapse" || expected.get(&ends) != Some(&None) {
            let weight = optional_number(step, "weight").unwrap_or(f64::NAN);
            expected.insert(ends, Some(weight));
        }
    }
    let mut all = expected.iter();
    (!steps.is_empty()).then(|| {
        all.all(|(&ends, &weight)| match (plain(structure, ends), weight) {
            (synapse, None) => synapse.is_none(),
            (Some(synapse), Some(weight)) => nearly_equal(synapse.weight, weight),
            (None, Some(_)) => false,
        })
    })
}

fn nearly_equal(a: f64, b: f64) -> bool {
    let apart = (a - b).abs();
    apart <= 1e-12 || apart <= 1e-7 * 1_f64.max(a.abs()).max(b.abs())
}

/// Whether a hidden neuron much like the one in `details` is already there,
/// between the same two.
fn has_like(structure: &CreatureExport, details: &JsonObject) -> Option<bool> {
    let (from, to) = known_ends(structure, details)?;
    let exponent = |name| {
        optional_number(details, name)
            .filter(|value| value.is_finite())
            .map(weight_exponent)
    };
    let bias = exponent("bias")?;
    let incoming = exponent("incomingWeight")?;
    let outgoing = exponent("outgoingWeight")?;
    let squash = Some(text(details, "squash")).filter(|squash| !squash.is_empty())?;
    let joined = |from: &str, to: &str, exponent| {
        let mut synapses = structure.synapses.iter();
        let first = synapses.find(|s| joins(s, from, to));
        first.is_some_and(|synapse| weight_exponent(synapse.weight) == exponent)
    };
    Some(structure.neurons.iter().any(|neuron| {
        neuron.neuron_type == "hidden"
            && neuron.squash.as_deref() == Some(squash)
            && weight_exponent(neuron.bias) == bias
            && joined(from, &neuron.uuid, incoming)
            && joined(&neuron.uuid, to, outgoing)
    }))
}

/// Whether `structure` has every neuron that the change is about.
fn is_about(structure: &CreatureExport, change_type: &str, request: &JsonObject) -> bool {
    let given = |name| object(request, name);
    let link =
        |link: Option<&JsonObject>| link.is_some_and(|link| known_ends(structure, link).is_some());
    let neuron = |name| {
        let uuid = given(name).map(|change| text(change, "neuronUuid"));
        uuid.is_some_and(|uuid| place(structure, uuid).is_some())
    };
    match change_type {
        "add-synapses" => link(given("synapseCandidate")),
        "add-neurons" => link(given("neuronCandidate")),
        "remove-synapse" => link(REMOVED_SYNAPSE.into_iter().find_map(given)),
        "change-squash" => neuron("squashCandidate"),
        "remove-low-impact" => neuron("removalCandidate"),
        "remove-neuron" => neuron("harmfulNeuronCandidate"),
        _ => false,
    }
}

/// The change that `entry` holds, as a candidate has it.
fn change(entry: &JsonObject, request: &JsonObject) -> JsonObject {
    let mut change =
        JsonObject::from_pairs([("type".to_string(), string(text(entry, "changeType")))]);
    if let Some(description) = entry.get("description") {
        change.insert("description", description.clone());
    }
    for name in [
        "neuronCandidate",
        "synapseCandidate",
        "squashCandidate",
        "removalCandidate",
        "harmfulNeuronCandidate",
        "harmfulSynapseCandidate",
        "synapseDetails",
    ] {
        if let Some(details) = object(request, name) {
            change.insert(name, JsonValue::Object(details.clone()));
        }
    }
    change
}

impl Workshop<'_> {
    /// `base` with the change that `entry` holds, or `None` when it cannot be
    /// made or changes nothing.
    pub fn apply_entry(&mut self, base: &Creature, entry: &JsonObject) -> Option<Creature> {
        let (change_type, request) = read(entry)?;
        let key = Some(text(entry, "key")).filter(|key| !key.is_empty());
        let mut shop = Workshop {
            id: key.unwrap_or("replay"),
            issues: None,
            new_uuid: &mut *self.new_uuid,
            random: &mut *self.random,
            log: std::mem::take(&mut self.log),
        };
        let given = |name| object(request, name);
        let creature = match change_type {
            "coordinated-structural" => given("coordinatedStructuralCandidate").and_then(|plan| {
                let creature = shop.apply_coordinated(base, plan);
                shop.or_left_out(creature, change_type)
            }),
            "add-synapses" => {
                given("synapseCandidate").and_then(|synapse| shop.add_synapses(base, &[synapse]))
            }
            "add-neurons" => {
                given("neuronCandidate").and_then(|neuron| shop.add_neurons(base, &[neuron]))
            }
            "change-squash" => {
                given("squashCandidate").and_then(|squash| shop.change_squash(base, &[squash]))
            }
            "remove-synapse" => REMOVED_SYNAPSE
                .into_iter()
                .find_map(given)
                .and_then(|synapse| shop.remove_synapse(base, synapse)),
            "remove-neuron" => given("harmfulNeuronCandidate")
                .and_then(|neuron| shop.remove_neuron(base, neuron, Reason::Harmful)),
            "remove-low-impact" => given("removalCandidate")
                .and_then(|neuron| shop.remove_neuron(base, neuron, Reason::LowImpact)),
            _ => None,
        };
        self.log = shop.log;
        creature
    }

    /// Up to `most` candidates made from `base` by changes that helped before.
    ///
    /// Those in `alike`, which changed neurons wired like one of `base`, come
    /// first, and then those that helped the most. What is in `known`, or already
    /// so in `base`, is passed over, and so are combinations.
    pub fn supplement(
        &mut self,
        base: &Creature,
        entries: &[JsonObject],
        alike: &HashSet<String>,
        known: &HashSet<String>,
        most: usize,
    ) -> Vec<Built> {
        let is_single = |entry: &&JsonObject| {
            let change_type = text(entry, "changeType");
            !change_type.starts_with("combo-") && change_type != "coordinated-structural"
        };
        let mut entries: Vec<_> = entries.iter().filter(is_single).collect();
        let rank = |entry: &JsonObject| {
            let is_alike = alike.contains(text(entry, "key"));
            (
                is_alike,
                optional_number(entry, "scoreDelta").unwrap_or(0.0),
            )
        };
        entries.sort_by(|a, b| {
            let (a, b) = (rank(a), rank(b));
            b.0.cmp(&a.0).then(b.1.total_cmp(&a.1))
        });

        let mut built = Vec::new();
        for entry in entries {
            if built.len() == most {
                break;
            }
            let Some((change_type, request)) = read(entry) else {
                continue;
            };
            if known.contains(text(entry, "key"))
                || is_already_applied(base, entry)
                || !is_about(base.structure(), change_type, request)
            {
                continue;
            }
            if let Some(creature) = self.apply_entry(base, entry) {
                let change = change(entry, request);
                built.push(Built { creature, change });
            }
        }
        if !built.is_empty() {
            self.log.info(format!(
                "[SupplementFromCache] Loaded {} historical success{} from cache for combination \
                 building",
                built.len(),
                if built.len() == 1 { "" } else { "es" }
            ));
        }
        built
    }
}
