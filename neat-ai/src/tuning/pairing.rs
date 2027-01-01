//! The candidates that one other creature gives.

use std::collections::{HashMap, HashSet};

use neat_core::creature_type::Tags;
use neat_core::{
    Creature, CreatureExport, JsonObject, JsonValue, Momentum, SynapseExport, SynapseKey,
    memetic_momentum, next_ancestry, parse_synapse_type,
};

use super::coordination::{Change, coordinate};
use super::step::Way;
use super::tuner::Scored;
use crate::Error;

/// A bias or weight that both creatures have.
struct Shared {
    /// Its place among the neurons or synapses of the fittest creature.
    place: usize,
    /// What it is in the fittest creature.
    now: f64,
    /// What it is in the other one.
    before: f64,
    momentum: Option<Momentum>,
}

/// A neuron, with what can change in it.
struct Tunable {
    /// Where its bias is in the pairing's list, if that can change.
    bias: Option<usize>,
    /// Where the weights of the synapses into it are.
    weights: Vec<usize>,
}

/// The fittest creature beside another one, ready to make candidates from.
pub(super) struct Pairing<'a> {
    fittest: &'a Creature,
    way: Way,
    /// The fittest creature's structure, with the synapses that only the other one
    /// has. Their weights are 0 until tuning gives them another.
    structure: CreatureExport,
    /// The synapses added for that, which may go again.
    pub probes: Vec<SynapseKey>,
    /// Those of them that had tags in the other creature, and the tags. Finding a
    /// synapse takes a look at all of them, so the others are left out.
    tagged: Vec<(SynapseKey, Tags)>,
    biases: Vec<Shared>,
    weights: Vec<Shared>,
    neurons: Vec<Tunable>,
    /// The memetic record that every candidate starts from.
    record: JsonObject,
    /// The synapses that this record has a weight of.
    recorded: HashSet<(String, String)>,
}

impl<'a> Pairing<'a> {
    pub(super) fn new(fittest: &'a Creature, previous: &Scored, way: Way) -> Self {
        let mut structure = fittest.structure().clone();
        let mut before = previous.creature.structure().clone();
        add_missing(&structure, &mut before, way.forward_only);
        let probes = add_missing(&before, &mut structure, way.forward_only);
        let tagged = probes.iter().filter_map(|synapse| {
            let SynapseKey {
                from_uuid,
                to_uuid,
                role,
            } = synapse;
            let tags = previous.creature.synapse_tags(from_uuid, to_uuid, *role)?;
            (!tags.is_empty()).then(|| (synapse.clone(), tags.clone()))
        });
        let tagged = tagged.collect();

        let momentum = fittest.memetic().map(memetic_momentum).unwrap_or_default();
        let biases = shared_biases(&structure, &before, &momentum.biases.into_iter().collect());
        let weights = shared_weights(&structure, &before, &momentum.weights.into_iter().collect());
        let neurons = tunable(&structure, &biases, &weights);
        let record = match fittest.memetic() {
            Some(record) => next_record(record),
            None => first_record(previous.score),
        };
        Self {
            fittest,
            way,
            probes,
            tagged,
            biases,
            weights,
            neurons,
            recorded: recorded(&record),
            record,
            structure,
        }
    }

    /// The fittest creature with its biases and weights moved, or `None` when the
    /// two creatures are too much alike to say where to.
    pub(super) fn candidate(
        &self,
        random: &mut dyn FnMut() -> f64,
    ) -> Result<Option<Creature>, Error> {
        let mut moved = |shared: &Shared| Change {
            now: shared.now,
            next: self
                .way
                .next(shared.now, shared.before, shared.momentum, random),
        };
        let mut biases: Vec<_> = self.biases.iter().map(&mut moved).collect();
        let weights: Vec<_> = self.weights.iter().map(&mut moved).collect();

        let mut structure = self.structure.clone();
        let mut history = History::new(&self.record, &self.recorded);
        for neuron in &self.neurons {
            let mut into: Vec<_> = neuron.weights.iter().map(|&at| weights[at]).collect();
            if let Some(at) = neuron.bias {
                let bias = &mut biases[at];
                coordinate(bias, &mut into);
                if bias.next != bias.now {
                    let shared = &self.biases[at];
                    let neuron = &mut structure.neurons[shared.place];
                    neuron.bias = bias.next;
                    history.bias(&neuron.uuid, shared.before);
                }
            }
            for (weight, &at) in into.iter().zip(&neuron.weights) {
                if weight.next != weight.now {
                    let shared = &self.weights[at];
                    let synapse = &mut structure.synapses[shared.place];
                    synapse.weight = weight.next;
                    history.weight(synapse, shared.before);
                }
            }
        }
        let Some((record, adjusted)) = history.finish() else {
            return Ok(None);
        };

        let mut candidate = self.fittest.clone();
        candidate.replace_structure(structure);
        for (synapse, tags) in &self.tagged {
            let SynapseKey {
                from_uuid,
                to_uuid,
                role,
            } = synapse;
            if let Some(own) = candidate.synapse_tags_mut(from_uuid, to_uuid, *role) {
                own.clone_from(tags);
            }
        }
        candidate
            .set_memetic(record)
            .map_err(|failure| Error::invalid(failure.message))?;
        let tags = candidate.tags_mut();
        tags.set("approach", "fine");
        tags.remove("approach-logged");
        tags.set("adjusted", &adjusted);
        Ok(Some(candidate))
    }
}

/// What a candidate remembers of the changes made to it.
struct History<'a> {
    record: JsonObject,
    known: &'a HashSet<(String, String)>,
    new: HashSet<(String, String)>,
    biases: usize,
    weights: usize,
}

impl<'a> History<'a> {
    fn new(record: &JsonObject, known: &'a HashSet<(String, String)>) -> Self {
        Self {
            record: record.clone(),
            known,
            new: HashSet::new(),
            biases: 0,
            weights: 0,
        }
    }

    /// The bias of `neuron` changed, and was `before` in the other creature. An
    /// older value stays, though one of 0 has always counted as none.
    fn bias(&mut self, neuron: &str, before: f64) {
        self.biases += 1;
        let Some(JsonValue::Object(biases)) = self.record.get_mut("biases") else {
            return;
        };
        let older = biases.get(neuron).and_then(JsonValue::as_number);
        if older.is_none_or(|older| older == 0.0) {
            biases.insert(neuron, JsonValue::Number(before));
        }
    }

    /// The weight of `synapse` changed, and was `before` in the other creature. The
    /// record has one weight for each pair of neurons, and an older one stays.
    fn weight(&mut self, synapse: &SynapseExport, before: f64) {
        self.weights += 1;
        let ends = (synapse.from_uuid.clone(), synapse.to_uuid.clone());
        if self.known.contains(&ends) || !self.new.insert(ends) {
            return;
        }
        if let Some(JsonValue::Array(rows)) = self.record.get_mut("weights") {
            rows.push(JsonValue::Object(JsonObject::from_pairs([
                (
                    "fromUUID".to_string(),
                    JsonValue::String(synapse.from_uuid.clone()),
                ),
                (
                    "toUUID".to_string(),
                    JsonValue::String(synapse.to_uuid.clone()),
                ),
                ("weight".to_string(), JsonValue::Number(before)),
            ])));
        }
    }

    /// The record, and how many weights and biases changed. `None` when none did.
    fn finish(self) -> Option<(JsonObject, String)> {
        let counted = |count: usize, one: &str, more: &str| match count {
            0 => None,
            1 => Some(format!("1 {one}")),
            _ => Some(format!("{count} {more}")),
        };
        let adjusted = [
            counted(self.weights, "weight", "weights"),
            counted(self.biases, "bias", "biases"),
        ];
        let adjusted: Vec<_> = adjusted.into_iter().flatten().collect();
        (!adjusted.is_empty()).then(|| (self.record, adjusted.join(", ")))
    }
}

/// What the generation after `record` starts from.
fn next_record(record: &JsonObject) -> JsonObject {
    let mut next = record.clone();
    let generation = record.get("generation").and_then(JsonValue::as_number);
    let generation = generation.unwrap_or_default();
    if generation > 0.0 {
        next.insert("ancestry", JsonValue::Array(next_ancestry(record)));
    }
    next.insert("generation", JsonValue::Number(generation + 1.0));
    next
}

fn first_record(score: f64) -> JsonObject {
    JsonObject::from_pairs([
        ("generation".to_string(), JsonValue::Number(1.0)),
        ("score".to_string(), JsonValue::Number(score)),
        (
            "biases".to_string(),
            JsonValue::Object(JsonObject::from_pairs([])),
        ),
        ("weights".to_string(), JsonValue::Array(vec![])),
    ])
}

fn recorded(record: &JsonObject) -> HashSet<(String, String)> {
    let rows = record.get("weights").and_then(JsonValue::as_array);
    let rows = rows.unwrap_or_default().iter();
    rows.filter_map(|row| {
        let end = |name| Some(row.as_object()?.get(name)?.as_str()?.to_string());
        Some((end("fromUUID")?, end("toUUID")?))
    })
    .collect()
}

fn key(synapse: &SynapseExport) -> SynapseKey {
    SynapseKey {
        from_uuid: synapse.from_uuid.clone(),
        to_uuid: synapse.to_uuid.clone(),
        role: parse_synapse_type(synapse.synapse_type.as_deref()),
    }
}

/// Give `to` each synapse of `from` that it lacks and has both neurons for, with a
/// weight of 0. Answers with those synapses.
///
/// With `forward_only` a synapse that would run backwards in `to` stays out. A
/// constant that gets a synapse becomes the hidden neuron it is in `from`, listed
/// after the constants that are left.
fn add_missing(
    from: &CreatureExport,
    to: &mut CreatureExport,
    forward_only: bool,
) -> Vec<SynapseKey> {
    let inputs = (0..to.input).map(|place| (format!("input-{place}"), place));
    let neurons = to.neurons.iter().enumerate();
    let neurons = neurons.map(|(place, neuron)| (neuron.uuid.clone(), to.input + place));
    let places: HashMap<String, usize> = inputs.chain(neurons).collect();
    let known: HashSet<_> = to.synapses.iter().map(key).collect();
    let squashes: HashMap<_, _> = from
        .neurons
        .iter()
        .map(|neuron| (neuron.uuid.as_str(), &neuron.squash))
        .collect();
    let mut added = Vec::new();
    for synapse in &from.synapses {
        let place = |uuid: &str| places.get(uuid).copied();
        let Some((start, end)) = place(&synapse.from_uuid).zip(place(&synapse.to_uuid)) else {
            continue;
        };
        let key = key(synapse);
        if (forward_only && start >= end) || known.contains(&key) {
            continue;
        }
        added.push(key);
        to.synapses.push(SynapseExport {
            weight: 0.0,
            ..synapse.clone()
        });
        if let Some(neuron) = end.checked_sub(to.input).map(|at| &mut to.neurons[at])
            && neuron.neuron_type == "constant"
        {
            if let Some(squash) = squashes.get(neuron.uuid.as_str()) {
                neuron.squash.clone_from(squash);
            }
            neuron.neuron_type = "hidden".to_string();
        }
    }
    // The sort is stable, and a constant hears nothing, so every synapse still
    // goes the way it did.
    to.neurons
        .sort_by_key(|neuron| neuron.neuron_type != "constant");
    added
}

/// The biases of the neurons that both creatures have with the same squash, from
/// the last neuron to the first.
fn shared_biases(
    fittest: &CreatureExport,
    previous: &CreatureExport,
    momenta: &HashMap<&str, Momentum>,
) -> Vec<Shared> {
    let previous = previous.neurons.iter();
    let previous: HashMap<_, _> = previous.map(|n| (n.uuid.as_str(), n)).collect();
    let neurons = fittest.neurons.iter().enumerate().rev();
    neurons
        .filter_map(|(place, neuron)| {
            let uuid = neuron.uuid.as_str();
            let before = previous.get(uuid)?;
            (before.squash == neuron.squash).then(|| Shared {
                place,
                now: neuron.bias,
                before: before.bias,
                momentum: momenta.get(uuid).copied(),
            })
        })
        .collect()
}

/// The weights of the synapses that both creatures have, from the last synapse to
/// the first.
fn shared_weights(
    fittest: &CreatureExport,
    previous: &CreatureExport,
    momenta: &HashMap<(&str, &str), Momentum>,
) -> Vec<Shared> {
    let previous = previous.synapses.iter();
    let previous: HashMap<_, _> = previous.map(|s| (key(s), s.weight)).collect();
    let synapses = fittest.synapses.iter().enumerate().rev();
    synapses
        .filter_map(|(place, synapse)| {
            let ends = (synapse.from_uuid.as_str(), synapse.to_uuid.as_str());
            Some(Shared {
                place,
                now: synapse.weight,
                before: *previous.get(&key(synapse))?,
                momentum: momenta.get(&ends).copied(),
            })
        })
        .collect()
}

/// Every neuron with something to change: first those whose bias can, and then
/// those that only have weights.
fn tunable(fittest: &CreatureExport, biases: &[Shared], weights: &[Shared]) -> Vec<Tunable> {
    let mut neurons = Vec::new();
    let mut places: HashMap<&str, usize> = HashMap::new();
    for (at, bias) in biases.iter().enumerate() {
        places.insert(&fittest.neurons[bias.place].uuid, at);
        neurons.push(Tunable {
            bias: Some(at),
            weights: vec![],
        });
    }
    for (at, weight) in weights.iter().enumerate() {
        let to = &fittest.synapses[weight.place].to_uuid;
        let place = *places.entry(to).or_insert_with(|| {
            neurons.push(Tunable {
                bias: None,
                weights: vec![],
            });
            neurons.len() - 1
        });
        neurons[place].weights.push(at);
    }
    neurons
}
