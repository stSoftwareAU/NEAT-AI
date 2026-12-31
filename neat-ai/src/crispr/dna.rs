//! What a piece of DNA says.

use std::fmt;

use crate::js_text::number;
use crate::js_text::trim;
use crate::options::{Value, parse_number};

/// Why a piece of DNA is left out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    /// The kind of reason, such as `INVALID_DNA`.
    pub code: &'static str,
    /// The same for a person to read.
    pub message: String,
}

impl Refused {
    pub(super) fn new(code: &'static str, message: impl Into<String>) -> Self {
        let message = message.into();
        Self { code, message }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new("INVALID_DNA", message)
    }
}

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "({}): {}", self.code, self.message)
    }
}

impl std::error::Error for Refused {}

/// How the neurons of a piece of DNA go into a creature.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Before the outputs, which stay as they are.
    Insert,
    /// After the outputs. Those become hidden, and the DNA has new ones.
    Append,
}

/// A change to make to a creature.
#[derive(Debug, Clone, PartialEq)]
pub struct Dna {
    /// Its name. What it adds to a creature is tagged with that.
    pub id: String,
    /// Where its neurons go.
    pub mode: Mode,
    pub(super) neurons: Vec<DnaNeuron>,
    pub(super) synapses: Vec<DnaSynapse>,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct DnaNeuron {
    pub is_output: bool,
    /// What synapses call it.
    pub names: Vec<Name>,
    /// Its place in the creature that the DNA was written for.
    pub index: Option<f64>,
    pub squash: String,
    pub bias: f64,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct DnaSynapse {
    pub from: End,
    pub to: End,
    pub weight: f64,
    pub role: Option<String>,
    pub comment: Option<String>,
}

/// What tells a neuron from the others: the number that TypeScript knows it by while
/// it runs, or its UUID.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Name {
    Id(f64),
    Uuid(String),
}

impl fmt::Display for Name {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Id(id) => f.write_str(&number(*id)),
            Self::Uuid(uuid) => f.write_str(uuid),
        }
    }
}

/// Where a synapse of the DNA starts or ends.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum End {
    /// At a neuron, whether the DNA adds it or not.
    Named(Name),
    /// At a place in the creature.
    At(f64),
    /// At a place that moves along with the neurons that the DNA adds.
    Relative(f64),
}

impl Dna {
    /// Reads what somebody wrote. Old DNA has `nodes` and `connections` where others
    /// have `neurons` and `synapses`.
    pub fn read(dna: &Value) -> Result<Self, Refused> {
        if !matches!(dna, Value::Group(_) | Value::List(_)) {
            return Err(Refused::invalid("DNA must be a non-null object"));
        }
        let id = text(dna, "id").filter(|id| !trim(id).is_empty());
        let id = id.ok_or_else(|| Refused::invalid("DNA 'id' must be a non-empty string"))?;
        let mode = match dna.get("mode") {
            Value::Undefined => Mode::Append,
            mode if mode.as_text() == Some("append") => Mode::Append,
            mode if mode.as_text() == Some("insert") => Mode::Insert,
            mode => {
                let mode = mode.quoted();
                return Err(Refused::invalid(format!(
                    r#"DNA 'mode' must be "insert" or "append", got: {mode}"#
                )));
            }
        };
        let neurons = match parts(dna, "neurons", "nodes") {
            Value::Undefined => &[],
            neurons => list(neurons, "neurons")?,
        };
        let neurons = neurons.iter().enumerate();
        let neurons = neurons.map(|(at, neuron)| {
            DnaNeuron::read(neuron, mode).map_err(|why| about("Neuron", at, &why, neuron))
        });
        let neurons = neurons.collect::<Result<_, _>>()?;
        let synapses = list(parts(dna, "synapses", "connections"), "synapses")?;
        let synapses = synapses.iter().enumerate();
        let synapses = synapses.map(|(at, synapse)| {
            DnaSynapse::read(synapse, mode).map_err(|why| about("Synapse", at, &why, synapse))
        });
        Ok(Self {
            id: id.to_string(),
            mode,
            neurons,
            synapses: synapses.collect::<Result<_, _>>()?,
        })
    }
}

/// The setting `name` of the DNA, or what it was called before.
fn parts<'a>(dna: &'a Value, name: &str, before: &str) -> &'a Value {
    match dna.get(name) {
        Value::Undefined | Value::Null => dna.get(before),
        parts => parts,
    }
}

fn list<'a>(parts: &'a Value, name: &str) -> Result<&'a [Value], Refused> {
    match parts {
        Value::List(parts) => Ok(parts),
        _ => Err(Refused::invalid(format!("DNA '{name}' must be an array"))),
    }
}

/// `why` the neuron or synapse `at` a place cannot be used, with all that it says.
fn about(kind: &str, at: usize, why: &str, part: &Value) -> Refused {
    let (name, part) = (kind.to_lowercase(), part.quoted());
    Refused::invalid(format!("{kind} at index {at}{why} — {name}: {part}"))
}

fn text<'a>(part: &'a Value, name: &str) -> Option<&'a str> {
    part.get(name).as_text()
}

fn comment(part: &Value) -> Option<String> {
    let comment = text(part, "comment").filter(|comment| !comment.is_empty());
    comment.map(str::to_string)
}

fn finite(part: &Value, name: &str) -> Option<f64> {
    match part.get(name) {
        Value::Number(value) if value.is_finite() => Some(*value),
        _ => None,
    }
}

fn is_given(part: &Value, name: &str) -> bool {
    *part.get(name) != Value::Undefined
}

fn is_object(part: &Value) -> Result<(), String> {
    match part {
        Value::Group(_) | Value::List(_) => Ok(()),
        _ => Err(" must be a non-null object".to_string()),
    }
}

/// What `part` is called, by its `id` and by its `uuid`.
fn names(part: &Value, id: &str, uuid: &str) -> Vec<Name> {
    let id = finite(part, id).map(Name::Id);
    let uuid = text(part, uuid).map(|uuid| Name::Uuid(uuid.to_string()));
    id.into_iter().chain(uuid).collect()
}

impl DnaNeuron {
    fn read(neuron: &Value, mode: Mode) -> Result<Self, String> {
        is_object(neuron)?;
        let is_output = match text(neuron, "type") {
            Some("output") => true,
            Some("hidden") => false,
            _ => {
                let kind = match neuron.get("type") {
                    Value::Undefined => "undefined".to_string(),
                    kind => kind.quoted(),
                };
                return Err(format!(
                    r#": 'type' must be "output" or "hidden", got: {kind}"#
                ));
            }
        };
        if is_output && mode == Mode::Insert {
            return Err(": insert-mode DNA must not contain output neurons".to_string());
        }
        let squash = text(neuron, "squash").filter(|squash| !trim(squash).is_empty());
        let squash = squash.ok_or(": 'squash' must be a non-empty string")?;
        Ok(Self {
            is_output,
            names: names(neuron, "id", "uuid"),
            index: finite(neuron, "index"),
            squash: squash.to_string(),
            bias: finite(neuron, "bias").ok_or(": 'bias' must be a finite number")?,
            comment: comment(neuron),
        })
    }
}

impl DnaSynapse {
    fn read(synapse: &Value, mode: Mode) -> Result<Self, String> {
        is_object(synapse)?;
        let weight = finite(synapse, "weight").ok_or(": 'weight' must be a finite number")?;
        if mode == Mode::Insert {
            for (place, what) in [("", " (static index)"), ("Relative", "")] {
                for side in ["from", "to"] {
                    if is_given(synapse, &format!("{side}{place}")) {
                        return Err(format!(
                            ": insert-mode DNA must not use '{side}{place}'{what}; \
                             use '{side}Id' instead"
                        ));
                    }
                }
            }
        }
        Ok(Self {
            from: End::read(synapse, "from", "source", mode)?,
            to: End::read(synapse, "to", "target", mode)?,
            weight,
            role: text(synapse, "type").map(str::to_string),
            comment: comment(synapse),
        })
    }
}

impl End {
    fn read(synapse: &Value, side: &str, end: &str, mode: Mode) -> Result<Self, String> {
        let [id, uuid, relative] = ["Id", "UUID", "Relative"].map(|kind| format!("{side}{kind}"));
        if let Some(name) = names(synapse, &id, &uuid).into_iter().next() {
            return Ok(Self::Named(name));
        }
        let at = finite(synapse, side).map(Self::At);
        let relative_to = || finite(synapse, &relative).map(Self::Relative);
        at.or_else(relative_to).ok_or_else(|| match mode {
            Mode::Insert => {
                format!(": insert-mode synapse must have a {end} ('{id}' or '{uuid}')")
            }
            Mode::Append => format!(
                ": append-mode synapse must have at least one {end} reference \
                 ('{side}', '{id}', '{relative}', or '{uuid}')"
            ),
        })
    }
}

/// `dna` where every neuron that has one of the `aliases` for a name goes by what that
/// stands for. The aliases are all numbers, for the `id` of a neuron, or all UUIDs.
pub fn rename(dna: &Value, aliases: &Value) -> Value {
    let mut dna = dna.clone();
    let Value::Group(aliases) = aliases else {
        return dna;
    };
    let ids = aliases.first().is_some_and(|(alias, name)| {
        matches!(name, Value::Number(_)) && parse_number(alias).is_some()
    });
    let names = if ids {
        ["id", "fromId", "toId"]
    } else {
        ["uuid", "fromUUID", "toUUID"]
    };
    for (alias, name) in aliases {
        let alias = match parse_number(alias) {
            Some(alias) if ids => Value::Number(alias),
            _ => Value::Text(alias.clone()),
        };
        each_part(&mut dna, |part, value| {
            if names.contains(&part) && *value == alias {
                *value = name.clone();
            }
        });
    }
    dna
}

/// Shows `change` each setting of each neuron and synapse in `dna`, with its name.
fn each_part(dna: &mut Value, mut change: impl FnMut(&str, &mut Value)) {
    let Value::Group(dna) = dna else { return };
    for (name, parts) in dna {
        if !["neurons", "nodes", "synapses", "connections"].contains(&name.as_str()) {
            continue;
        }
        let Value::List(parts) = parts else { continue };
        for part in parts {
            let Value::Group(part) = part else { continue };
            for (name, value) in part {
                change(name, value);
            }
        }
    }
}

/// `dna` with the names that its parts have now, and with its mode.
pub fn upgrade(dna: &Value) -> Value {
    let mut dna = dna.clone();
    let Value::Group(settings) = &mut dna else {
        return dna;
    };
    for (before, name) in [("nodes", "neurons"), ("connections", "synapses")] {
        let Some(at) = settings.iter().position(|(key, _)| key == before) else {
            continue;
        };
        let (_, parts) = settings.remove(at);
        if parts != Value::Null && parts != Value::Undefined {
            settings.retain(|(key, _)| key != name);
            settings.push((name.to_string(), parts));
        }
    }
    let is_mode = |(key, _): &&mut (String, Value)| key == "mode";
    match settings.iter_mut().find(is_mode) {
        Some((_, mode)) if mode.as_text() == Some("insert") => {}
        Some((_, mode)) => *mode = "append".into(),
        None => settings.push(("mode".to_string(), "append".into())),
    }
    dna
}
