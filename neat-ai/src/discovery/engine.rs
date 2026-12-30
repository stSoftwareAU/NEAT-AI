//! What NEAT-AI-Discovery's analysis is given.

use neat_ai_discovery::{CreatureJson, NeuronJson, SynapseJson};
use neat_core::Creature;

/// `creature` as the analysis takes it, in single precision.
pub(super) fn creature(creature: &Creature) -> CreatureJson {
    let creature = creature.structure();
    let neurons = creature.neurons.iter().map(|neuron| {
        let squash = neuron.squash.as_deref().unwrap_or("IDENTITY");
        NeuronJson {
            uuid: neuron.uuid.clone(),
            neuron_type: neuron.neuron_type.clone(),
            squash: squash.to_ascii_uppercase(),
            bias: neuron.bias as f32,
        }
    });
    let synapses = creature.synapses.iter().map(|synapse| SynapseJson {
        from_uuid: synapse.from_uuid.clone(),
        to_uuid: synapse.to_uuid.clone(),
        weight: synapse.weight as f32,
        synapse_type: None,
    });
    CreatureJson {
        neurons: neurons.collect(),
        synapses: synapses.collect(),
        input: creature.input,
        output: creature.output,
    }
}
