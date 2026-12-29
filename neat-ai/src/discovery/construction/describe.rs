//! What a change is called, for people and for the log.

use neat_core::{Creature, JsonObject, JsonValue};

use super::fields::{ends, number, optional_number, pairs, string, text};
use super::workshop::{Built, counted, neuron};
use crate::js_text::{to_exponential, to_fixed};

/// The end of a UUID, which is enough to tell neurons apart. A plain name, such
/// as `input-3`, stays as it is.
pub fn short_id(uuid: &str) -> &str {
    let length = uuid.chars().count();
    if length <= 15 || uuid.matches('-').count() < 2 {
        return uuid;
    }
    let (at, _) = uuid.char_indices().nth(length - 8).expect("it is longer");
    &uuid[at..]
}

/// The two neurons of `proposal`, as `a -> b`.
pub(super) fn link(proposal: &JsonObject) -> String {
    let (from, to) = ends(proposal);
    format!("{} -> {}", short_id(from), short_id(to))
}

/// The number of `name`, with two decimals and a power of ten.
pub(super) fn tiny(proposal: &JsonObject, name: &str) -> String {
    to_exponential(number(proposal, name), 2)
}

/// Which squash changes to which, and what that should gain.
pub(super) fn squash_change(base: &Creature, proposal: &JsonObject) -> String {
    let uuid = text(proposal, "neuronUuid");
    let neuron = neuron(base.structure(), uuid);
    let old = neuron.and_then(|n| n.squash.as_deref());
    let gain = optional_number(proposal, "expectedCreatureScoreGain");
    let gain = gain.map(|gain| format!(" expected: {}%", to_fixed(gain * 100.0, 1)));
    format!(
        "{} ({} -> {}{})",
        short_id(uuid),
        old.unwrap_or("undefined"),
        text(proposal, "squash"),
        gain.unwrap_or_default()
    )
}

pub(super) fn coordinated(steps: &[&JsonObject]) -> String {
    let &[step] = steps else {
        return format!("🧩 Coordinated structural ({})", counted(steps.len(), "op"));
    };
    let neuron = short_id(text(step, "neuronUuid"));
    let squash = text(step, "squash");
    match text(step, "type") {
        "removeSynapse" => format!("✂️ Removed synapse {}", link(step)),
        "addSynapse" => format!("🔗 Added synapse {}", link(step)),
        "setWeight" => format!("⚙️ Set synapse weight {}", link(step)),
        "addNeuron" => format!("💡 Added neuron {neuron} ({squash})"),
        "removeNeuron" => format!("🗑️ Removed neuron {neuron}"),
        "changeSquash" => format!("🎨 Changed activation for {neuron} -> {squash}"),
        "setBias" => format!("📐 Set neuron bias {neuron}"),
        _ => "🧩 Structural change".to_string(),
    }
}

/// The kinds of change that take neurons out.
const PRUNING: [&str; 3] = [
    "remove-low-impact",
    "remove-neuron",
    "cache-informed-removal",
];

/// Whether a change of this kind takes something out.
pub(super) fn is_removal(change_type: &str) -> bool {
    change_type == "remove-synapse" || PRUNING.contains(&change_type)
}

/// Changes of these kinds, `count` in all, made together.
pub(super) fn combination(types: &[&str], count: usize) -> String {
    let removal = types.iter().any(|&kind| is_removal(kind));
    let removal_only = types.iter().all(|&kind| is_removal(kind));
    let neurons = types.contains(&"add-neurons");
    let synapses = types.contains(&"add-synapses");
    let addition = neurons || synapses;
    let squash = types.contains(&"change-squash");

    let emoji = if types.len() >= 3 {
        "🏆"
    } else if removal && addition {
        "🦋"
    } else if squash && (removal || addition) {
        "⚡"
    } else if removal {
        "✂️"
    } else if neurons && synapses {
        "🌱"
    } else if addition {
        "🧬"
    } else if squash {
        "🎭"
    } else {
        "🔬"
    };
    let words = match types {
        ["add-neurons"] => format!("Added {}", counted(count, "neuron")),
        ["add-synapses"] => format!("Added {}", counted(count, "synapse")),
        ["change-squash"] => format!("Changed {}", counted(count, "activation function")),
        ["remove-synapse"] => format!("Removed {}", counted(count, "synapse")),
        [one] if PRUNING.contains(one) => {
            format!("Pruned {}", counted(count, "low-impact neuron"))
        }
        [one] => format!(
            "Applied {count} {one} change{}",
            if count == 1 { "" } else { "s" }
        ),
        _ if removal_only => format!("Pruned {}", counted(count, "low-impact neuron")),
        _ if removal && addition => "Restructured network: pruned and expanded".to_string(),
        _ if squash => "Optimised network structure and activations".to_string(),
        _ if addition => "Expanded network with new structure".to_string(),
        _ => format!("Applied {}", counted(count, "structural improvement")),
    };
    format!("{emoji} {words}")
}

/// The record of a change. The details follow in the order they are added.
pub(super) struct Change(JsonObject);

impl Change {
    pub(super) fn new(change_type: &str, description: impl Into<String>) -> Self {
        Self(pairs([
            ("type", string(change_type)),
            ("description", string(description)),
        ]))
    }

    /// What it should gain, and how many samples say so. What is not known is
    /// left out.
    pub(super) fn expecting(mut self, gain: Option<f64>, samples: Option<f64>) -> Self {
        for (name, value) in [("expectedErrorReduction", gain), ("sampleSize", samples)] {
            if let Some(value) = value {
                self.0.insert(name, JsonValue::Number(value));
            }
        }
        self
    }

    pub(super) fn with(mut self, name: &str, details: &JsonObject) -> Self {
        self.0.insert(name, JsonValue::Object(details.clone()));
        self
    }

    /// This change, with the `creature` that it made.
    pub(super) fn made(self, creature: Creature) -> Built {
        let change = self.0;
        Built { creature, change }
    }
}
