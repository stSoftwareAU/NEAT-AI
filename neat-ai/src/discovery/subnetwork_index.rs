//! Finds what was tried before on a neuron that is wired up alike (Issue
//! #2531).
//!
//! A cache entry is filed here under a pattern: a hash of the neuron that the
//! change is about, its synapses and its neighbours. Names of neurons are not
//! part of it, so the same wiring in another creature gives the same pattern.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use neat_core::{JsonObject, JsonValue};

use super::cache_key::{exponent, hash, objects, present, text};
use crate::Error;

/// The names of cache entries by pattern. When it is full, the patterns that
/// nobody used for the longest time go first, oldest entry first.
#[derive(Debug, Default)]
pub struct SubnetworkIndex {
    limit: usize,
    count: usize,
    clock: u64,
    patterns: HashMap<String, Known>,
    /// The patterns by when each was last used.
    by_age: BTreeMap<u64, String>,
}

#[derive(Debug, Default)]
struct Known {
    used: u64,
    keys: VecDeque<String>,
}

impl SubnetworkIndex {
    /// An index of at most `limit` entries. With 0 it stays empty.
    pub fn new(limit: usize) -> Self {
        Self {
            limit,
            ..Self::default()
        }
    }

    /// How many entries it may hold.
    pub fn limit(&self) -> usize {
        self.limit
    }

    /// How many entries it holds.
    pub fn count(&self) -> usize {
        self.count
    }

    /// Files the cache entry named `key` under `pattern`.
    pub fn insert(&mut self, pattern: &str, key: &str) {
        if self.limit == 0 {
            return;
        }
        self.patterns.entry(pattern.to_string()).or_default();
        self.use_now(pattern).push_back(key.to_string());
        self.count += 1;
        while self.count > self.limit {
            self.forget_oldest();
        }
    }

    /// The names filed under `pattern`, oldest first.
    pub fn look_up(&mut self, pattern: &str) -> Vec<String> {
        if !self.patterns.contains_key(pattern) {
            return Vec::new();
        }
        self.use_now(pattern).iter().cloned().collect()
    }

    fn use_now(&mut self, pattern: &str) -> &mut VecDeque<String> {
        self.clock += 1;
        let known = self.patterns.get_mut(pattern).expect("a known pattern");
        self.by_age.remove(&known.used);
        self.by_age.insert(self.clock, pattern.to_string());
        known.used = self.clock;
        &mut known.keys
    }

    fn forget_oldest(&mut self) {
        let oldest = self
            .by_age
            .first_entry()
            .expect("a full index has a pattern");
        let known = self
            .patterns
            .get_mut(oldest.get())
            .expect("a known pattern");
        known.keys.pop_front();
        self.count -= 1;
        if known.keys.is_empty() {
            self.patterns.remove(&oldest.remove());
        }
    }
}

/// An index that several threads may use.
#[derive(Debug, Clone, Default)]
pub struct SharedIndex(Arc<Mutex<SubnetworkIndex>>);

impl SharedIndex {
    /// Files `entry` of a cache, which is about `change` to `base`. The index
    /// holds up to `limit` entries, and starts anew when that is another number
    /// than before.
    pub fn file(
        &self,
        limit: usize,
        base: &JsonObject,
        change: &JsonObject,
        entry: &JsonObject,
    ) -> Result<(), Error> {
        if let Some(key) = entry.get("key").and_then(JsonValue::as_str)
            && let Some(uuid) = focal_neuron(change)
            && let Some(pattern) = Wiring::new(base)?.pattern(uuid)?
        {
            let mut index = self.lock();
            if index.limit != limit {
                *index = SubnetworkIndex::new(limit);
            }
            index.insert(&pattern, key);
        }
        Ok(())
    }

    /// The keys of the entries about a neuron with one of `patterns`.
    pub fn look_up(&self, patterns: &[String]) -> Vec<String> {
        let mut index = self.lock();
        let keys = patterns.iter().flat_map(|pattern| index.look_up(pattern));
        keys.collect()
    }

    /// How many entries it holds.
    pub fn count(&self) -> usize {
        self.lock().count
    }

    fn lock(&self) -> MutexGuard<'_, SubnetworkIndex> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The neuron that `change` is about. Changes to several neurons have none.
pub fn focal_neuron(change: &JsonObject) -> Option<&str> {
    let places: &[(&str, &str)] = match change.get("type")?.as_str()? {
        "add-synapses" => &[
            ("synapseCandidate", "toNeuronUuid"),
            ("synapseCandidate", "fromNeuronUuid"),
            ("synapseDetails", "toNeuronUuid"),
        ],
        "add-neurons" => &[
            ("neuronCandidate", "toNeuronUuid"),
            ("neuronDetails", "toNeuronUuid"),
        ],
        "change-squash" => &[("squashCandidate", "neuronUuid")],
        "remove-low-impact" => &[("removalCandidate", "neuronUuid")],
        "remove-neuron" => &[("harmfulNeuronCandidate", "neuronUuid")],
        "remove-synapse" => &[
            ("synapseDetails", "toNeuronUuid"),
            ("harmfulSynapseCandidate", "toNeuronUuid"),
        ],
        _ => &[],
    };
    places
        .iter()
        .find_map(|&(details, name)| present(change.get(details)?.as_object()?, name))?
        .as_str()
}

/// The wiring of one creature, from which the pattern of each neuron is read.
#[derive(Debug)]
pub struct Wiring<'a> {
    neurons: HashMap<&'a str, &'a JsonObject>,
    /// The names of the hidden and output neurons, in the creature's order.
    changeable: Vec<&'a str>,
    ends: HashMap<&'a str, Ends<'a>>,
}

#[derive(Debug, Default)]
struct Ends<'a> {
    incoming: Vec<&'a JsonObject>,
    outgoing: Vec<&'a JsonObject>,
    neighbours: HashSet<&'a str>,
}

impl<'a> Wiring<'a> {
    /// Reads `creature`, which is in the export format.
    pub fn new(creature: &'a JsonObject) -> Result<Self, Error> {
        let mut neurons = HashMap::new();
        let mut changeable = Vec::new();
        for neuron in objects(creature, "neurons")? {
            let Some(uuid) = neuron.get("uuid").and_then(JsonValue::as_str) else {
                continue;
            };
            neurons.insert(uuid, neuron);
            let kind = neuron.get("type").and_then(JsonValue::as_str);
            if matches!(kind, Some("hidden" | "output")) {
                changeable.push(uuid);
            }
        }
        let mut ends: HashMap<_, Ends> = HashMap::new();
        for synapse in objects(creature, "synapses")? {
            let end = |name: &str| {
                synapse
                    .get(name)
                    .and_then(JsonValue::as_str)
                    .ok_or_else(|| {
                        Error::invalid(format!("a synapse has no neuron named in {name}"))
                    })
            };
            let (from, to) = (end("fromUUID")?, end("toUUID")?);
            let target = ends.entry(to).or_default();
            target.incoming.push(synapse);
            target.neighbours.insert(from);
            let source = ends.entry(from).or_default();
            source.outgoing.push(synapse);
            source.neighbours.insert(to);
        }
        Ok(Self {
            neurons,
            changeable,
            ends,
        })
    }

    /// The pattern around the neuron named `uuid`, or nothing when the creature
    /// does not list it. Inputs are not listed.
    pub fn pattern(&self, uuid: &str) -> Result<Option<String>, Error> {
        let Some(neuron) = self.neurons.get(uuid) else {
            return Ok(None);
        };
        let none = Ends::default();
        let ends = self.ends.get(uuid).unwrap_or(&none);
        let neighbours = sorted(ends.neighbours.iter().map(|neighbour| {
            let ends = &self.ends[neighbour];
            match self.neurons.get(neighbour) {
                Some(neuron) => outline(neuron, ends),
                None => Ok(format!("INPUT:{}", ends.counts())),
            }
        }))?;
        let weights = |synapses: &[&JsonObject]| {
            sorted(synapses.iter().map(|synapse| size(synapse, "weight")))
        };
        Ok(Some(hash(&format!(
            "F:{}||IW:{}||OW:{}||N:{}",
            outline(neuron, ends)?,
            weights(&ends.incoming)?.join(","),
            weights(&ends.outgoing)?.join(","),
            neighbours.join("|")
        ))))
    }

    /// The patterns around all hidden and output neurons, in the creature's
    /// order.
    pub fn patterns(&self) -> Result<Vec<String>, Error> {
        let patterns = self.changeable.iter().map(|uuid| self.pattern(uuid));
        patterns.filter_map(Result::transpose).collect()
    }
}

impl Ends<'_> {
    fn counts(&self) -> String {
        format!("i{}:o{}", self.incoming.len(), self.outgoing.len())
    }
}

fn outline(neuron: &JsonObject, ends: &Ends) -> Result<String, Error> {
    let squash = present(neuron, "squash").map_or_else(|| "?".into(), text);
    let bias = match present(neuron, "bias") {
        Some(_) => size(neuron, "bias")?,
        None => "z".into(),
    };
    Ok(format!("{squash}:{}:b{bias}", ends.counts()))
}

/// The sign and power of ten of a weight or bias.
fn size(fields: &JsonObject, name: &str) -> Result<String, Error> {
    let exponent = exponent(fields, name)?;
    let value = fields.get(name).and_then(JsonValue::as_number);
    Ok(match value.unwrap_or_default() {
        0.0 => "z".into(),
        value if value < 0.0 => format!("-{exponent}"),
        _ => format!("+{exponent}"),
    })
}

fn sorted(items: impl Iterator<Item = Result<String, Error>>) -> Result<Vec<String>, Error> {
    let mut items: Vec<_> = items.collect::<Result<_, _>>()?;
    items.sort();
    Ok(items)
}
