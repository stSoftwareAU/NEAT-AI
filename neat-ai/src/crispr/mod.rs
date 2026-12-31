//! Changes to a creature that somebody designed, each written down as a piece of DNA.

use std::collections::{HashMap, HashSet};

use neat_core::compact_tags::{creature_value, parse_request_tags};
use neat_core::creature::{parse_squash_name, parse_synapse_type};
use neat_core::creature_load::CreatureLoadError;
use neat_core::creature_validate::ValidateOptions;
use neat_core::{Creature, JsonObject, JsonValue, SquashType, SynapseType, finalise_exact_zero};

use crate::identity::identity;

mod dna;
#[cfg(test)]
mod tests;

pub use dna::{Dna, Mode, Refused, rename, upgrade};
use dna::{DnaNeuron, DnaSynapse, End, Name};

/// The tag that has the name of the DNA which a neuron or a synapse came from.
const TAG: &str = "CRISPR";

/// A creature with DNA in it.
#[derive(Debug, Clone)]
pub struct Edited {
    /// The creature. It remembers nothing of what it was.
    pub creature: Creature,
    /// The UUIDs of the neurons that the DNA has numbers for, each with its number.
    pub ids: Vec<(String, f64)>,
}

/// Puts `dna` into `creature`, or gives back `None` when it is in there.
///
/// DNA can go by the numbers that TypeScript has for neurons while it runs. `ids` are
/// those of the neurons of `creature`, in order and without the inputs. A creature
/// that comes straight from a file needs none. `uuid` names what is new.
pub fn apply(
    creature: &Creature,
    ids: Option<&[f64]>,
    dna: &Dna,
    uuid: &mut dyn FnMut() -> String,
) -> Result<Option<Edited>, Refused> {
    let mut draft = Draft::new(creature, ids, uuid)?;
    if draft.has(&dna.id) {
        return Ok(None);
    }
    match dna.mode {
        Mode::Insert => draft.insert(dna)?,
        Mode::Append => draft.append(dna)?,
    }
    let ids = std::mem::take(&mut draft.new_ids);
    let mut edited = draft.finish()?;
    let (before, after) = (identity(creature), identity(&edited));
    if before != after {
        let tags = edited.tags_mut();
        tags.set("CRISPR-SOURCE", &before);
        tags.set("CRISPR-DNA", &dna.id);
    }
    Ok(Some(Edited {
        creature: edited,
        ids,
    }))
}

/// What a [`Name`] is found by.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Key {
    Id(u64),
    Uuid(String),
}

impl Key {
    /// 0 and -0 are one number.
    fn id(id: f64) -> Self {
        Self::Id((id + 0.0).to_bits())
    }
}

impl From<&Name> for Key {
    fn from(name: &Name) -> Self {
        match name {
            Name::Id(id) => Self::id(*id),
            Name::Uuid(uuid) => Self::Uuid(uuid.clone()),
        }
    }
}

/// Where the neurons with a name are, inputs first. DNA written for another creature
/// can count on a place that this one doesn't have.
type Places = HashMap<Key, f64>;

/// A creature while it is changed. It is kept as it stands in a file, where the tags
/// are on the parts that they belong to.
struct Draft<'a> {
    creature: JsonObject,
    neurons: Vec<JsonObject>,
    synapses: Vec<JsonObject>,
    inputs: usize,
    forward_only: bool,
    /// The number of each neuron but the inputs, if it has one.
    ids: Vec<Option<f64>>,
    new_ids: Vec<(String, f64)>,
    uuid: &'a mut dyn FnMut() -> String,
}

impl<'a> Draft<'a> {
    fn new(
        creature: &Creature,
        ids: Option<&[f64]>,
        uuid: &'a mut dyn FnMut() -> String,
    ) -> Result<Self, Refused> {
        let structure = creature.structure();
        let text = creature.to_json().map_err(broken)?;
        let Ok(JsonValue::Object(mut file)) = JsonValue::parse(&text) else {
            return Err(broken("the creature is no JSON object"));
        };
        file.remove("memetic");
        let mut parts = |name| match file.remove(name) {
            Some(JsonValue::Array(parts)) => parts
                .into_iter()
                .filter_map(|part| match part {
                    JsonValue::Object(part) => Some(part),
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        };
        let own = || structure.neurons.iter().map(|neuron| neuron.id);
        Ok(Self {
            neurons: parts("neurons"),
            synapses: parts("synapses"),
            creature: file,
            inputs: structure.input,
            forward_only: structure.forward_only,
            ids: ids.map_or_else(
                || own().map(|id| id.map(|id| id as f64)).collect(),
                |ids| ids.iter().copied().map(Some).collect(),
            ),
            new_ids: Vec::new(),
            uuid,
        })
    }

    /// Whether any of it came from the DNA called `id`.
    fn has(&self, id: &str) -> bool {
        self.neurons.iter().chain(&self.synapses).any(|part| {
            let tags = part.get("tags").and_then(JsonValue::as_array);
            tags.into_iter().flatten().any(|tag| {
                let JsonValue::Object(tag) = tag else {
                    return false;
                };
                text(tag, "name") == Some(TAG) && text(tag, "value") == Some(id)
            })
        })
    }

    fn count(&self) -> usize {
        self.inputs + self.neurons.len()
    }

    fn is_output(&self, neuron: usize) -> bool {
        text(&self.neurons[neuron], "type") == Some("output")
    }

    fn uuid_at(&self, place: usize) -> String {
        match place.checked_sub(self.inputs) {
            None => format!("input-{place}"),
            Some(neuron) => text(&self.neurons[neuron], "uuid")
                .unwrap_or_default()
                .to_string(),
        }
    }

    fn places(&self) -> Places {
        let inputs = (0..self.inputs).map(|input| Some(input as f64));
        let ids = inputs.chain(self.ids.iter().copied()).enumerate();
        ids.flat_map(|(place, id)| {
            let uuid = Key::Uuid(self.uuid_at(place));
            let names = id.map(Key::id).into_iter().chain([uuid]);
            names.map(move |name| (name, place as f64))
        })
        .collect()
    }

    /// Makes a neuron of what the DNA has, for the caller to put in its place, and
    /// answers with its number, if it has one.
    ///
    /// It gets the UUID in the DNA unless another neuron has that, so that DNA can go
    /// on from other DNA when the creature has been in a file.
    fn grow(&mut self, neuron: &DnaNeuron, dna: &Dna, known: &Places) -> (JsonObject, Option<f64>) {
        let (kind, uuid, id) = if neuron.is_output {
            let outputs = (0..self.neurons.len()).filter(|at| self.is_output(*at));
            let output = outputs.count();
            let id = -(output as f64) - 1.0;
            ("output", format!("output-{output}"), Some(id))
        } else {
            let free = |name: &&Name| !known.contains_key(&Key::from(*name));
            let (mut uuid, mut id) = (None, None);
            for name in neuron.names.iter().filter(free) {
                match name {
                    Name::Id(own) => id = Some(*own),
                    Name::Uuid(own) if !is_reserved(own) => uuid = Some(own.clone()),
                    Name::Uuid(_) => {}
                }
            }
            let uuid = uuid.unwrap_or_else(|| (self.uuid)());
            self.new_ids.extend(id.map(|id| (uuid.clone(), id)));
            ("hidden", uuid, id)
        };
        let grown = [
            ("type", text_value(kind)),
            ("uuid", JsonValue::String(uuid)),
            ("bias", JsonValue::Number(neuron.bias)),
            ("squash", text_value(&neuron.squash)),
            ("tags", tags(dna, neuron.comment.as_deref())),
        ];
        (object(grown), id)
    }

    /// Adds the neurons of `dna` before the outputs. A synapse of the DNA takes the
    /// place of the one that is there.
    fn insert(&mut self, dna: &Dna) -> Result<(), Refused> {
        for neuron in &dna.neurons {
            let known = self.places();
            let has = |name: &Name| known.contains_key(&Key::from(name));
            if neuron.names.iter().any(has) {
                continue;
            }
            let outputs = (0..self.neurons.len()).find(|at| self.is_output(*at));
            let at = outputs.unwrap_or(self.neurons.len());
            let (neuron, id) = self.grow(neuron, dna, &known);
            self.neurons.insert(at, neuron);
            self.ids.insert(at, id);
        }
        let places = self.places();
        let ends = find_all(dna, 0.0, &places, &places)?;
        let before = std::mem::take(&mut self.synapses);
        for (synapse, ends) in dna.synapses.iter().zip(ends) {
            self.connect(synapse, ends, dna)?;
        }
        let hears_roles = self.hearing_roles();
        let stays = |old: &JsonObject| {
            let mut added = self.synapses.iter();
            !added.any(|new| is_same(old, new, &hears_roles))
        };
        let kept: Vec<_> = before.into_iter().filter(stays).collect();
        self.synapses.extend(kept);
        Ok(())
    }

    /// Adds the neurons of `dna` at the end, and leaves alone every synapse that is
    /// there. The outputs of the DNA replace those of the creature, which stay as
    /// hidden neurons. A synapse of the DNA that starts at an output starts at the old
    /// one, and one that ends at an output ends at the new one.
    fn append(&mut self, dna: &Dna) -> Result<(), Refused> {
        let mut targets = self.places();
        let mut sources = targets.clone();
        let mut shift = 0.0;
        if !dna.neurons.is_empty() {
            let first = self.inputs + self.hide_outputs();
            let mut outputs = dna.neurons.iter().filter(|neuron| neuron.is_output);
            shift = match outputs.find_map(|output| output.index) {
                Some(index) => first as f64 - index + dna.neurons.len() as f64,
                None => self.count() as f64,
            };
            for neuron in &dna.neurons {
                let end = self.count() as f64;
                let place = neuron.index.map_or(end, |index| index + shift);
                let (grown, id) = self.grow(neuron, dna, &sources);
                if neuron.is_output {
                    let uuid = text(&grown, "uuid").unwrap_or_default().to_string();
                    for name in id.map(Key::id).into_iter().chain([Key::Uuid(uuid)]) {
                        targets.insert(name.clone(), place);
                        sources.entry(name).or_insert(place);
                    }
                }
                for name in &neuron.names {
                    let name = Key::from(name);
                    targets.entry(name.clone()).or_insert(place);
                    sources.entry(name).or_insert(place);
                }
                self.neurons.push(grown);
                self.ids.push(id);
            }
        }
        for (synapse, ends) in dna
            .synapses
            .iter()
            .zip(find_all(dna, shift, &sources, &targets)?)
        {
            self.connect(synapse, ends, dna)?;
        }
        Ok(())
    }

    /// Turns the outputs into hidden neurons. Answers where the first one is.
    fn hide_outputs(&mut self) -> usize {
        let outputs = (0..self.neurons.len()).filter(|at| self.is_output(*at));
        let outputs: Vec<usize> = outputs.collect();
        let mut renamed = HashMap::new();
        for at in &outputs {
            let uuid = JsonValue::String((self.uuid)());
            let neuron = &mut self.neurons[*at];
            neuron.insert("type", text_value("hidden"));
            if let Some(before) = text(neuron, "uuid") {
                renamed.insert(before.to_string(), uuid.clone());
            }
            neuron.insert("uuid", uuid);
        }
        for synapse in &mut self.synapses {
            for end in ["fromUUID", "toUUID"] {
                if let Some(uuid) = text(synapse, end).and_then(|end| renamed.get(end)) {
                    synapse.insert(end, uuid.clone());
                }
            }
        }
        outputs.first().copied().unwrap_or_default()
    }

    /// Adds `synapse` between the places of its `ends`, unless there is one like it.
    fn connect(
        &mut self,
        synapse: &DnaSynapse,
        ends: (f64, f64),
        dna: &Dna,
    ) -> Result<(), Refused> {
        let end = |side: &str, place: f64| {
            let is_there = place.fract() == 0.0 && (0.0..self.count() as f64).contains(&place);
            is_there.then_some(place as usize).ok_or_else(|| {
                let message = format!("Invalid connection ({side}): {place}");
                Refused::new("INVALID_CONNECTION", message)
            })
        };
        let (from, to) = (end("from", ends.0)?, end("to", ends.1)?);
        let uuids = (self.uuid_at(from), self.uuid_at(to));
        let mut parts = vec![
            ("fromUUID", text_value(&uuids.0)),
            ("toUUID", text_value(&uuids.1)),
            ("weight", JsonValue::Number(synapse.weight)),
            ("tags", tags(dna, synapse.comment.as_deref())),
        ];
        let role = synapse.role.as_deref();
        if let Some(role) = role
            && parse_synapse_type(Some(role)) != SynapseType::Standard
        {
            parts.push(("type", text_value(role)));
        }
        let added = object(parts);
        let hears_roles = self.hearing_roles();
        if self
            .synapses
            .iter()
            .any(|old| is_same(old, &added, &hears_roles))
        {
            return Ok(());
        }
        if self.forward_only && from >= to {
            let message = format!(
                "the creature only goes forward, and {} is not before {}",
                uuids.0, uuids.1
            );
            return Err(Refused::new("INVALID_CONNECTION", message));
        }
        self.synapses.push(added);
        Ok(())
    }

    /// The neurons that can hear another one more than once, each time in another
    /// role.
    fn hearing_roles(&self) -> HashSet<String> {
        let neurons = self.neurons.iter().filter(|neuron| {
            let squash = text(neuron, "squash").map(parse_squash_name);
            matches!(squash, Some(Ok(SquashType::If)))
        });
        let uuids = neurons.filter_map(|neuron| text(neuron, "uuid"));
        uuids.map(str::to_string).collect()
    }

    /// The creature, without what the DNA leaves with nothing to do.
    fn finish(mut self) -> Result<Creature, Refused> {
        let array = |parts: Vec<JsonObject>| {
            JsonValue::Array(parts.into_iter().map(JsonValue::Object).collect())
        };
        self.creature.insert("neurons", array(self.neurons));
        self.creature.insert("synapses", array(self.synapses));
        let text = JsonValue::Object(self.creature).to_string();
        let mut creature = Creature::from_json(&text).map_err(|cause| match cause {
            CreatureLoadError::Invalid(failure) => Refused::new(failure.reason, failure.message),
            cause => broken(cause),
        })?;

        let request = format!("{{\"creature\":{text}}}");
        let mut part_tags = parse_request_tags(&request).map_err(broken)?;
        let finalised = finalise_exact_zero(creature.structure(), &[], &mut part_tags);
        let finalised = finalised.map_err(broken)?;
        if finalised.changed {
            let tags = creature.tags().clone();
            let smaller = creature_value(&finalised.creature, &part_tags).map_err(broken)?;
            creature = Creature::from_json(&smaller.to_string()).map_err(broken)?;
            *creature.tags_mut() = tags;
        }
        let rules = ValidateOptions {
            forward_only: self.forward_only,
            ..ValidateOptions::default()
        };
        match creature.validate(&rules) {
            Ok(_) => Ok(creature),
            Err(failure) => Err(Refused::new(failure.reason, failure.message)),
        }
    }
}

/// Where each synapse of `dna` starts and ends. A place that goes along with the
/// neurons of the DNA is `shift` further.
fn find_all(
    dna: &Dna,
    shift: f64,
    sources: &Places,
    targets: &Places,
) -> Result<Vec<(f64, f64)>, Refused> {
    let mut missing: Vec<Name> = Vec::new();
    let mut find = |end: &End, places: &Places| match end {
        End::At(place) => *place,
        End::Relative(place) => place + shift,
        End::Named(name) => places.get(&Key::from(name)).copied().unwrap_or_else(|| {
            if !missing.contains(name) {
                missing.push(name.clone());
            }
            f64::NAN
        }),
    };
    let ends = dna
        .synapses
        .iter()
        .map(|synapse| (find(&synapse.from, sources), find(&synapse.to, targets)));
    let ends: Vec<_> = ends.collect();
    if missing.is_empty() {
        return Ok(ends);
    }
    missing.sort_by(|a, b| match (a, b) {
        (Name::Id(a), Name::Id(b)) => a.total_cmp(b),
        (Name::Uuid(a), Name::Uuid(b)) => a.cmp(b),
        (Name::Id(_), Name::Uuid(_)) => std::cmp::Ordering::Less,
        (Name::Uuid(_), Name::Id(_)) => std::cmp::Ordering::Greater,
    });
    let missing: Vec<_> = missing.iter().map(Name::to_string).collect();
    let message = format!("Unresolvable UUID references: {}", missing.join(", "));
    Err(Refused::new("MISSING_UUID", message))
}

/// Whether two synapses can't both be in a creature.
fn is_same(one: &JsonObject, other: &JsonObject, hears_roles: &HashSet<String>) -> bool {
    let same = |end| text(one, end) == text(other, end);
    let role = |synapse| parse_synapse_type(text(synapse, "type"));
    same("fromUUID")
        && same("toUUID")
        && (role(one) == role(other)
            || !text(one, "toUUID").is_some_and(|to| hears_roles.contains(to)))
}

/// Whether only an input or an output can have this UUID.
fn is_reserved(uuid: &str) -> bool {
    let number = ["input-", "output-"]
        .iter()
        .find_map(|kind| uuid.strip_prefix(kind));
    uuid.is_empty() || number.is_some_and(|number| number.bytes().all(|c| c.is_ascii_digit()))
}

fn tags(dna: &Dna, comment: Option<&str>) -> JsonValue {
    let comment = comment.map(|comment| ("comment", comment));
    let tags = [(TAG, dna.id.as_str())].into_iter().chain(comment);
    let tags = tags.map(|(name, value)| {
        JsonValue::Object(object([
            ("name", text_value(name)),
            ("value", text_value(value)),
        ]))
    });
    JsonValue::Array(tags.collect())
}

fn object(parts: impl IntoIterator<Item = (&'static str, JsonValue)>) -> JsonObject {
    let parts = parts.into_iter();
    JsonObject::from_pairs(parts.map(|(name, value)| (name.to_string(), value)))
}

fn text_value(text: &str) -> JsonValue {
    JsonValue::String(text.to_string())
}

fn text<'a>(part: &'a JsonObject, name: &str) -> Option<&'a str> {
    part.get(name).and_then(JsonValue::as_str)
}

fn broken(cause: impl ToString) -> Refused {
    Refused::new("INVALID_STATE", cause.to_string())
}
