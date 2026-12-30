//! The neurons that the caller wants looked at before any others.

use neat_core::Creature;

use super::voice::Voice;
use crate::discovery::log::Level::{Info, Warn};

/// Neurons waiting for their turn.
#[derive(Debug, Default)]
pub(super) struct Forced {
    neurons: Vec<String>,
    served: usize,
}

impl Forced {
    /// Keeps those of `wanted` that can be looked at.
    pub(super) fn new(creature: &Creature, wanted: &[String], voice: &Voice) -> Self {
        let creature = creature.structure();
        let is_input = |uuid: &str| {
            let input = uuid.strip_prefix("input-").and_then(|at| at.parse().ok());
            input.is_some_and(|at: usize| at < creature.input)
        };
        let mut known = vec![];
        for uuid in wanted.iter().map(|uuid| uuid.trim()) {
            let neuron = creature.neurons.iter().find(|neuron| neuron.uuid == uuid);
            if neuron.is_some() || is_input(uuid) {
                let can_change = neuron.is_some_and(|neuron| neuron.neuron_type != "constant");
                known.push((uuid, can_change));
            } else {
                voice.detail(
                    Warn,
                    format!(
                        "Forced focus neuron '{uuid}' did not resolve to a known wire UUID or runtime id and will be ignored."
                    ),
                );
            }
        }
        if wanted.is_empty() {
            return Self::default();
        }
        if known.is_empty() {
            voice.detail(
                Warn,
                "Received empty discoveryFocusNeuronIds override; falling back to weighted selection.",
            );
            return Self::default();
        }
        let mut neurons: Vec<String> = vec![];
        for (uuid, can_change) in known {
            if !can_change {
                voice.detail(
                    Warn,
                    format!(
                        "Forced focus neuron '{uuid}' is not a selectable hidden/output neuron and will be ignored."
                    ),
                );
            } else if !neurons.iter().any(|neuron| neuron == uuid) {
                neurons.push(uuid.to_string());
            }
        }
        if neurons.is_empty() {
            voice.detail(
                Warn,
                "No valid forced focus neurons remained after filtering; reverting to weighted selection.",
            );
        } else {
            let list = neurons.join(", ");
            voice.detail(
                Info,
                format!("Applying forced discovery focus neurons: {list}"),
            );
        }
        Self { neurons, served: 0 }
    }

    /// The next `count`, or as many as are left. None once all had their turn.
    pub(super) fn next(&mut self, count: usize, voice: &Voice) -> Vec<String> {
        let waiting = &self.neurons[self.served..];
        if waiting.is_empty() {
            return vec![];
        }
        let next = waiting[..count.min(waiting.len())].to_vec();
        self.served += next.len();
        voice.detail(
            Info,
            format!(
                "Serving {} forced focus neuron(s) ({}/{} consumed).",
                next.len(),
                self.served,
                self.neurons.len()
            ),
        );
        if self.served == self.neurons.len() {
            voice.detail(
                Info,
                "All forced focus neurons evaluated; falling back to weighted selection.",
            );
        }
        next
    }
}
