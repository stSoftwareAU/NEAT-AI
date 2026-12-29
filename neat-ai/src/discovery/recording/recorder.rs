//! What each neuron did with a sample, and its part in the error.

use neat_ai_discovery::NeuronData;
use neat_core::creature::{compile_creature, parse_synapse_type};
use neat_core::range::apply_get_range;
use neat_core::record_attribution::{RecordTopology, RecordTopologyInput};
use neat_core::topological_backprop::{
    NEURON_TYPE_CONSTANT, NEURON_TYPE_HIDDEN, NEURON_TYPE_INPUT, NEURON_TYPE_OUTPUT,
};
use neat_core::training_data::TrainingRecord;
use neat_core::{CompiledNetwork, Creature, SquashType, parse_squash_name};

use crate::Error;

/// No activation goes beyond this, `Number.MAX_SAFE_INTEGER`.
const FURTHEST: f64 = 9_007_199_254_740_991.0;

/// Runs one creature over samples. Inputs are left out of everything here:
/// NEAT-AI-Discovery adds them itself.
pub(super) struct Recorder {
    network: CompiledNetwork,
    topology: RecordTopology,
    inputs: usize,
    outputs: usize,
    uuids: Vec<String>,
    /// The absolute error of each neuron over all samples. `None` when no error
    /// ever got to it.
    errors: Vec<Option<f64>>,
}

/// What the neurons did with one sample.
pub(super) struct Recorded {
    pub(super) neurons: Vec<NeuronData>,
    /// The neurons that no part of the error got to, by their places in
    /// `neurons`.
    pub(super) unreached: Vec<usize>,
}

impl Recorder {
    /// Fails for a creature that cannot be run, and says why.
    pub(super) fn new(creature: &Creature) -> Result<Self, String> {
        let structure = creature.structure();
        let network = compile_creature(structure).map_err(|cause| cause.to_string())?;
        Ok(Self {
            network,
            topology: topology(creature)?,
            inputs: structure.input,
            outputs: structure.output,
            uuids: structure.neurons.iter().map(|n| n.uuid.clone()).collect(),
            errors: vec![None; structure.neurons.len()],
        })
    }

    pub(super) fn record(&mut self, sample: &TrainingRecord) -> Result<Recorded, Error> {
        // No sample may see what the one before it left behind.
        self.network.reset_state();
        self.network
            .activate_and_trace(&sample.inputs, self.outputs);
        let reached = self
            .topology
            .record(self.network.activations(), &sample.outputs)
            .map_err(|cause| Error::invalid(format!("the creature cannot be recorded: {cause}")))?;

        let activations = &self.network.activations()[self.inputs..];
        let neurons = self.uuids.iter().zip(activations);
        let neurons = neurons.map(|(uuid, &activation)| NeuronData {
            neuron_uuid: uuid.clone(),
            activation,
            value: None,
            errors: Vec::new(),
        });
        let mut neurons: Vec<_> = neurons.collect();
        let mut unreached = vec![true; neurons.len()];
        for one in reached {
            let Some(at) = one.neuron.checked_sub(self.inputs) else {
                continue;
            };
            unreached[at] = false;
            neurons[at].value = one.value.is_finite().then_some(one.value as f32);
            let error = one.error.filter(|error| error.is_finite());
            neurons[at].errors.extend(error.map(|error| error as f32));
            *self.errors[at].get_or_insert(0.0) += error.unwrap_or_default().abs();
        }
        let unreached = unreached.iter().enumerate();
        let unreached = unreached.filter_map(|(at, unreached)| unreached.then_some(at));
        Ok(Recorded {
            unreached: unreached.collect(),
            neurons,
        })
    }

    /// The absolute error of each neuron that some error got to, by UUID.
    pub(super) fn into_errors(self) -> Vec<(String, f64)> {
        let errors = self.uuids.into_iter().zip(self.errors);
        errors
            .filter_map(|(uuid, error)| Some((uuid, error?)))
            .collect()
    }
}

/// The creature as core takes it to share out an error.
fn topology(creature: &Creature) -> Result<RecordTopology, String> {
    let creature = creature.structure();
    let inputs = (0..creature.input).map(|at| format!("input-{at}"));
    let uuids = inputs.chain(creature.neurons.iter().map(|n| n.uuid.clone()));
    let places: std::collections::HashMap<_, _> =
        uuids.enumerate().map(|(at, uuid)| (uuid, at)).collect();
    let mut inward = vec![Vec::new(); places.len()];
    for synapse in &creature.synapses {
        inward[places[&synapse.to_uuid]].push(synapse);
    }

    let count = places.len();
    let mut neuron_types = vec![NEURON_TYPE_INPUT; count];
    let mut squash_types = vec![0; count];
    let mut biases = vec![0.0; count];
    let mut range_low = vec![0.0; count];
    let mut range_high = vec![0.0; count];
    let mut inward_counts = vec![0; count];
    let (mut from, mut weights, mut roles) = (Vec::new(), Vec::new(), Vec::new());
    for (at, neuron) in creature.neurons.iter().enumerate() {
        let at = creature.input + at;
        neuron_types[at] = match neuron.neuron_type.as_str() {
            "constant" => NEURON_TYPE_CONSTANT,
            "output" => NEURON_TYPE_OUTPUT,
            _ => NEURON_TYPE_HIDDEN,
        };
        if neuron_types[at] == NEURON_TYPE_CONSTANT {
            continue;
        }
        let squash = neuron.squash.as_deref().unwrap_or("IDENTITY");
        let squash = parse_squash_name(squash).map_err(|cause| cause.to_string())?;
        squash_types[at] = squash as u8;
        biases[at] = neuron.bias;
        (range_low[at], range_high[at]) = range(squash);
        inward_counts[at] = inward[at].len() as u32;
        for synapse in &inward[at] {
            from.push(places[&synapse.from_uuid] as u32);
            weights.push(synapse.weight);
            roles.push(parse_synapse_type(synapse.synapse_type.as_deref()) as u8);
        }
    }
    let input = RecordTopologyInput {
        neuron_types: &neuron_types,
        squash_types: &squash_types,
        biases: &biases,
        range_low: &range_low,
        range_high: &range_high,
        inward_counts: &inward_counts,
        from: &from,
        weights: &weights,
        roles: &roles,
        output_count: creature.output,
    };
    RecordTopology::new(&input).map_err(|cause| cause.to_string())
}

/// The activations that a neuron may be asked for. For the functions named here
/// this is not core's range, but what the TypeScript package always asked for.
fn range(squash: SquashType) -> (f64, f64) {
    match squash {
        SquashType::Cube => (-1e6, 1e6),
        SquashType::Square => (0.0, 1e6),
        SquashType::Tan => (-1000.0, 1000.0),
        SquashType::Selu | SquashType::Swish | SquashType::Mish => (-FURTHEST, FURTHEST),
        _ => {
            let (low, high) = apply_get_range(squash);
            (f64::from(low).max(-FURTHEST), f64::from(high).min(FURTHEST))
        }
    }
}
