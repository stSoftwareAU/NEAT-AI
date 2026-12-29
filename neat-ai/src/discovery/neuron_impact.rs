//! How much of a creature's error a neuron could take away.
//!
//! A cheap estimate, from the creature's shape and weights alone. It is not a
//! measurement: a large impact says that a change is worth trying.

use std::collections::HashMap;

use neat_core::{Creature, CreatureExport};

/// Weights that add up to less than this share out their neuron's error equally.
const NO_WEIGHT: f64 = 1e-9;

/// The impact of each neuron of one creature.
#[derive(Debug)]
pub struct NeuronImpact {
    index: HashMap<String, usize>,
    shares: Vec<f64>,
    slopes: Vec<f64>,
    downstream: Vec<f64>,
}

impl NeuronImpact {
    /// `activations` is what each neuron last gave, the inputs first and then
    /// the others in the creature's order. A neuron without one counts as not
    /// saturated.
    pub fn new(creature: &Creature, activations: &[f64]) -> Self {
        let creature = creature.structure();
        let inputs = (0..creature.input).map(|input| format!("input-{input}"));
        let others = creature.neurons.iter().map(|neuron| neuron.uuid.clone());
        let index: HashMap<_, _> = inputs.chain(others).zip(0..).collect();
        let place = |uuid: &str| index.get(uuid).copied();
        let synapses: Vec<_> = creature
            .synapses
            .iter()
            .filter_map(|synapse| {
                let (from, to) = (place(&synapse.from_uuid)?, place(&synapse.to_uuid)?);
                Some((from, to, synapse.weight.abs()))
            })
            .collect();
        let slopes = slopes(creature, activations);
        Self {
            shares: shares(creature, &synapses),
            downstream: downstream(creature, &synapses, &slopes),
            index,
            slopes,
        }
    }

    /// How much of the error the neuron `uuid` could take away, from 0 to 1.
    /// `slope` is that of its activation function where it mostly works. Without
    /// one, it is the slope at its last activation. A neuron that is not in the
    /// creature has no impact.
    pub fn of(&self, uuid: &str, slope: Option<f64>) -> f64 {
        let Some(&at) = self.index.get(uuid) else {
            return 0.0;
        };
        let slope = slope.unwrap_or(self.slopes[at]);
        let slope = if slope.is_finite() {
            slope.max(0.0)
        } else {
            1.0
        };
        (self.shares[at] * slope * self.downstream[at]).min(1.0)
    }
}

/// The part of the error that comes through each neuron. The outputs have equal
/// parts of it, and every neuron passes its own on to those it hears, by weight.
fn shares(creature: &CreatureExport, synapses: &[(usize, usize, f64)]) -> Vec<f64> {
    let count = creature.input + creature.neurons.len();
    let mut heard = vec![Vec::new(); count];
    for &(from, to, weight) in synapses {
        heard[to].push((from, weight));
    }
    let outputs = (0..count).filter(|&at| is_output(creature, at));
    let outputs: Vec<_> = outputs.collect();
    let mut shares = vec![0.0; count];
    for &output in &outputs {
        shares[output] = 1.0 / outputs.len() as f64;
    }
    // From the outputs back. A synapse that goes back credits its source, and
    // that is not passed on: it would go round for ever.
    for to in (0..count).rev() {
        let share = shares[to];
        let total: f64 = heard[to].iter().map(|(_, weight)| weight).sum();
        for &(from, weight) in &heard[to] {
            shares[from] += share
                * if total > NO_WEIGHT {
                    weight / total
                } else {
                    1.0 / heard[to].len() as f64
                };
        }
    }
    shares.into_iter().map(|share| share.min(1.0)).collect()
}

/// The least that is lost to saturation on the way from each neuron to an
/// output, as the product of the slopes on that way.
fn downstream(
    creature: &CreatureExport,
    synapses: &[(usize, usize, f64)],
    slopes: &[f64],
) -> Vec<f64> {
    let mut ends = vec![true; slopes.len()];
    for &(from, _, _) in synapses {
        ends[from] = is_output(creature, from);
    }
    let mut factors: Vec<f64> = ends
        .into_iter()
        .map(|end| f64::from(u8::from(end)))
        .collect();
    // The sources that come last are done first, so one round is enough unless
    // a synapse goes back. No slope is above 1, so going round gains nothing.
    let mut backwards: Vec<_> = synapses.iter().map(|&(from, to, _)| (from, to)).collect();
    backwards.sort_unstable_by(|one, other| other.cmp(one));
    loop {
        let mut changed = false;
        for &(from, to) in &backwards {
            let factor = slopes[to] * factors[to];
            if factor > factors[from] {
                factors[from] = factor;
                changed = true;
            }
        }
        if !changed {
            return factors;
        }
    }
}

/// The slope of each neuron's activation function at its last activation, from
/// 0 to 1. It is known for those that saturate, and taken as 1 for the others.
fn slopes(creature: &CreatureExport, activations: &[f64]) -> Vec<f64> {
    let inputs = std::iter::repeat_n(None, creature.input);
    let others = creature
        .neurons
        .iter()
        .map(|neuron| neuron.squash.as_deref());
    let slope = |(at, squash): (usize, Option<&str>)| {
        let activation = activations.get(at).copied();
        match (
            squash,
            activation.filter(|activation| activation.is_finite()),
        ) {
            (Some("TANH"), Some(activation)) => (1.0 - activation * activation).max(0.0),
            (Some("LOGISTIC"), Some(activation)) => (activation * (1.0 - activation)).max(0.0),
            _ => 1.0,
        }
    };
    inputs.chain(others).enumerate().map(slope).collect()
}

fn is_output(creature: &CreatureExport, at: usize) -> bool {
    at.checked_sub(creature.input)
        .is_some_and(|at| creature.neurons[at].neuron_type == "output")
}
