//! What NEAT-AI-Discovery's analysis is given.

use std::sync::LazyLock;

use neat_ai_discovery::analysis::task_descriptor::{
    OutputSquashFamily, TargetRange, TargetTopology, TaskDescriptor,
};
use neat_ai_discovery::{CreatureJson, NeuronJson, SynapseJson, get_library_version_internal};
use neat_core::{Creature, JsonValue, cost};

/// The version of NEAT-AI-Discovery.
pub(super) fn version() -> Option<&'static str> {
    static VERSION: LazyLock<Option<String>> = LazyLock::new(|| {
        let about = JsonValue::parse(&get_library_version_internal().ok()?).ok()?;
        Some(about.as_object()?.get("version")?.as_str()?.to_string())
    });
    VERSION.as_deref()
}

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

/// What the cost of this name says about the targets of a creature with
/// `outputs` outputs. Of a caller's own cost nothing is known, and its name goes
/// no further.
pub(super) fn task(cost_name: &str, outputs: usize) -> TaskDescriptor {
    let task = cost::TaskDescriptor::from_cost_name(cost_name);
    TaskDescriptor {
        target_topology: match task.topology {
            cost::CostTopology::Independent => TargetTopology::Independent,
            cost::CostTopology::Simplex => TargetTopology::Simplex,
            cost::CostTopology::Margin => TargetTopology::Margin,
            cost::CostTopology::Unknown => TargetTopology::Unknown,
        },
        target_range: match task.range {
            cost::CostRange::Unbounded => TargetRange::Unbounded,
            cost::CostRange::Positive => TargetRange::Positive,
            cost::CostRange::Unit => TargetRange::Unit,
            cost::CostRange::SignedUnit => TargetRange::SignedUnit,
        },
        output_squash_family: match task.output_squash_family {
            cost::OutputSquashFamily::Unbounded => OutputSquashFamily::Unbounded,
            cost::OutputSquashFamily::Positive => OutputSquashFamily::Positive,
            cost::OutputSquashFamily::BoundedUnipolar => OutputSquashFamily::BoundedUnipolar,
            cost::OutputSquashFamily::BoundedBipolar => OutputSquashFamily::BoundedBipolar,
            cost::OutputSquashFamily::Any => OutputSquashFamily::Any,
        },
        num_outputs: outputs,
    }
}
