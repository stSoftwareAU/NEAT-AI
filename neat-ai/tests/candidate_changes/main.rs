//! What discovery does to a creature: each kind of change, how changes go
//! together, and which are left out.
//!
//! The recorded cases in `candidate_construction.rs` pin every field and every
//! line of the log. These tests say why, on networks small enough to read.

mod candidates;
mod combined;
mod coordinated;
mod growth;
mod removal;
mod replay;

use std::fmt::Write;

use neat_ai::discovery::construction::{Built, Workshop};
use neat_ai::discovery::log::Log;
use neat_core::{Creature, JsonObject, JsonValue, SynapseType, ValidateOptions};

/// A creature written as text, such as `"h 0.1, output-0 0 TANH"` for its neurons
/// and `"input-0>h 0.5, h>output-0 1"` for its synapses. A neuron without a
/// squash is an IDENTITY, and a synapse may end with its type.
fn network(inputs: usize, neurons: &str, synapses: &str) -> Creature {
    drawn(inputs, neurons, synapses, false)
}

/// As [`network`], for a creature that must run forwards.
fn forward(inputs: usize, neurons: &str, synapses: &str) -> Creature {
    drawn(inputs, neurons, synapses, true)
}

fn drawn(inputs: usize, neurons: &str, synapses: &str, forward_only: bool) -> Creature {
    let mut outputs = 0;
    let neurons = neurons.split(", ").map(|neuron| {
        let mut words = neuron.split(' ');
        let [uuid, bias] = [(); 2].map(|()| words.next().expect("a name and a bias"));
        let output = uuid.starts_with("output-");
        outputs += usize::from(output);
        let kind = if output { "output" } else { "hidden" };
        let squash = words.next().unwrap_or("IDENTITY");
        format!(r#"{{"uuid":"{uuid}","type":"{kind}","bias":{bias},"squash":"{squash}"}}"#)
    });
    let neurons = neurons.collect::<Vec<_>>().join(",");
    let synapses = synapses.split(", ").map(|synapse| {
        let (from, rest) = synapse.split_once('>').expect("two ends");
        let mut words = rest.split(' ');
        let [to, weight] = [(); 2].map(|()| words.next().expect("an end and a weight"));
        let kind = words.next().map(|kind| format!(r#","type":"{kind}""#));
        let kind = kind.unwrap_or_default();
        format!(r#"{{"fromUUID":"{from}","toUUID":"{to}","weight":{weight}{kind}}}"#)
    });
    let synapses = synapses.collect::<Vec<_>>().join(",");
    creature(&format!(
        r#"{{"input":{inputs},"output":{outputs},"forwardOnly":{forward_only},
            "neurons":[{neurons}],"synapses":[{synapses}]}}"#
    ))
}

fn creature(text: &str) -> Creature {
    Creature::from_json(text).expect("a creature")
}

/// `creature` with another field in its file.
fn with(creature: &Creature, field: &str, value: JsonValue) -> Creature {
    let mut file = json(&creature.to_json().expect("text"));
    file.insert(field, value);
    self::creature(&JsonValue::Object(file).to_string())
}

/// `creature` with what evolution remembers of it.
fn remembering(creature: &Creature, memetic: &str) -> Creature {
    with(creature, "memetic", JsonValue::Object(json(memetic)))
}

/// `number` as people write it. Core keeps a neuron that always says the same in
/// single precision.
fn round(number: f64) -> f64 {
    if number.abs() > 1e6 {
        return number;
    }
    (number * 1e7).round() / 1e7
}

fn neurons(creature: &Creature) -> String {
    let neurons = creature.structure().neurons.iter().map(|neuron| {
        let mut text = format!("{} {}", neuron.uuid, round(neuron.bias));
        if let Some(squash) = neuron.squash.as_deref().filter(|&s| s != "IDENTITY") {
            write!(text, " {squash}").expect("text takes text");
        }
        text
    });
    neurons.collect::<Vec<_>>().join(", ")
}

fn synapses(creature: &Creature) -> String {
    let synapses = creature.structure().synapses.iter().map(|synapse| {
        let (from, to) = (&synapse.from_uuid, &synapse.to_uuid);
        let mut text = format!("{from}>{to} {}", round(synapse.weight));
        if let Some(kind) = &synapse.synapse_type {
            write!(text, " {kind}").expect("text takes text");
        }
        text
    });
    synapses.collect::<Vec<_>>().join(", ")
}

/// Checks that `creature` can be computed, survives being written and read, and
/// has exactly these neurons, in this order, and these synapses, in any.
#[track_caller]
fn assert_network(creature: &Creature, expected: [&str; 2]) {
    assert_valid(creature);
    assert_eq!(neurons(creature), expected[0]);
    let sorted = |text: &str| {
        let mut rows: Vec<_> = text.split(", ").map(str::to_string).collect();
        rows.sort_unstable();
        rows
    };
    assert_eq!(sorted(&synapses(creature)), sorted(expected[1]));
}

#[track_caller]
fn assert_valid(creature: &Creature) {
    let options = ValidateOptions {
        forward_only: creature.structure().forward_only,
        ..ValidateOptions::default()
    };
    creature.validate(&options).expect("a creature that works");
    let text = creature.to_json().expect("text");
    let read = self::creature(&text);
    assert_eq!(read.to_json().expect("text"), text);
}

fn json(text: &str) -> JsonObject {
    let value = JsonValue::parse(text).unwrap_or_else(|cause| panic!("{cause}: {text}"));
    value.as_object().expect("an object").clone()
}

fn text<'a>(object: &'a JsonObject, name: &str) -> Option<&'a str> {
    object.get(name).and_then(JsonValue::as_str)
}

fn ends(from: &str, to: &str) -> String {
    format!(r#""fromNeuronUuid":"{from}","toNeuronUuid":"{to}""#)
}

/// A proposal to add or to remove the synapse `from` to `to`.
fn synapse(from: &str, to: &str, weight: f64) -> JsonObject {
    valued_synapse(from, to, weight, 0.03)
}

/// As [`synapse`], for a proposal that is expected to gain `gain`.
fn valued_synapse(from: &str, to: &str, weight: f64, gain: f64) -> JsonObject {
    let ends = ends(from, to);
    json(&format!(
        r#"{{{ends},"weight":{weight},"expectedCreatureScoreGain":{gain},"totalCount":10}}"#
    ))
}

/// A proposal to add a neuron between `from` and `to`: weight in, weight out,
/// bias and squash.
fn new_neuron(from: &str, to: &str, numbers: [f64; 3], squash: &str) -> JsonObject {
    let ends = ends(from, to);
    let [incoming, outgoing, bias] = numbers;
    json(&format!(
        r#"{{{ends},"incomingWeight":{incoming},"outgoingWeight":{outgoing},"bias":{bias},
            "squash":"{squash}","expectedCreatureScoreGain":0.03,"totalCount":10}}"#
    ))
}

fn new_squash(neuron: &str, squash: &str, previous: &str) -> JsonObject {
    json(&format!(
        r#"{{"neuronUuid":"{neuron}","squash":"{squash}","previousSquash":"{previous}",
            "expectedCreatureScoreGain":0.05}}"#
    ))
}

/// A proposal to remove a neuron that makes the answers worse and says `mean` on
/// average.
fn harmful(neuron: &str, mean: f64) -> JsonObject {
    json(&format!(
        r#"{{"neuronUuid":"{neuron}","errorMagnitude":0.5,"averageActivation":{mean},
            "expectedCreatureScoreGain":0.1,"sampleCount":20}}"#
    ))
}

/// A proposal to remove a neuron that hardly matters.
fn weak(neuron: &str) -> JsonObject {
    json(&format!(
        r#"{{"neuronUuid":"{neuron}","totalError":0.001,"impact":0.01,"reason":"low"}}"#
    ))
}

/// As [`weak`], where the neuron says `mean` on average.
fn weak_saying(neuron: &str, mean: f64) -> JsonObject {
    let mut proposal = weak(neuron);
    proposal.insert("meanActivation", JsonValue::Number(mean));
    proposal
}

/// Lets `work` loose in a workshop where new neurons are called `new-1`, `new-2`
/// and so on, and where a repair at random is a failure. Answers what came of it
/// and what there was to say.
fn at_work<T>(work: impl FnOnce(&mut Workshop) -> T) -> (T, Vec<String>) {
    let mut count = 0;
    let mut shop = Workshop {
        id: "run",
        issues: None,
        new_uuid: &mut || {
            count += 1;
            format!("new-{count}")
        },
        random: &mut || unreachable!("nothing here is repaired at random"),
        log: Log::default(),
    };
    let made = work(&mut shop);
    let lines = shop.log.lines.into_iter().map(|line| line.text);
    (made, lines.collect())
}

/// What `work` makes, which must be something.
#[track_caller]
fn made(work: impl FnOnce(&mut Workshop) -> Option<Creature>) -> Creature {
    let (made, lines) = at_work(work);
    made.unwrap_or_else(|| panic!("nothing was made: {lines:?}"))
}

/// Checks that `work` makes nothing.
#[track_caller]
fn assert_nothing(work: impl FnOnce(&mut Workshop) -> Option<Creature>) {
    let (made, _) = at_work(work);
    assert!(made.is_none(), "made {:?}", made.as_ref().map(synapses));
}

fn synapse_tag<'a>(creature: &'a Creature, from: &str, to: &str, name: &str) -> Option<&'a str> {
    let tags = creature.synapse_tags(from, to, SynapseType::Standard)?;
    tags.get(name)
}

fn creature_tag<'a>(creature: &'a Creature, name: &str) -> Option<&'a str> {
    creature.tags().get(name)
}

/// Three hidden neurons side by side, and a way past them.
fn wide() -> Creature {
    network(
        3,
        "a 0.1, b 0.2, c 0.3, output-0 0",
        "input-0>a 0.5, input-1>b 0.6, input-2>c 0.7, a>output-0 0.8, b>output-0 0.9, \
         c>output-0 0.4, input-0>output-0 0.3",
    )
}

/// The candidates that a discovery which proposes `proposals` leads to.
fn build(base: &Creature, proposals: &[(&str, &[JsonObject])], singles_only: bool) -> Vec<Built> {
    let discovery = proposals.iter().map(|&(name, proposals)| {
        let proposals = proposals.iter().cloned().map(JsonValue::Object);
        let proposals: Vec<_> = proposals.collect();
        let value = match name {
            // There is only ever one of these.
            "removeHarmfulSynapse" => proposals[0].clone(),
            _ => JsonValue::Array(proposals),
        };
        (name.to_string(), value)
    });
    let discovery = JsonObject::from_pairs(discovery);
    at_work(|shop| shop.build(base, &discovery, &[], singles_only)).0
}

/// The rows that `creature` has and `base` lacks, after a plus, and those that it
/// lost, after a minus.
fn difference(base: &Creature, creature: &Creature) -> String {
    let rows = |creature| format!("{}, {}", neurons(creature), synapses(creature));
    let (before, after) = (rows(base), rows(creature));
    let missing = |sign: char, from: &str, rows: &str| {
        let from: Vec<_> = from.split(", ").collect();
        let missing = rows.split(", ").filter(|row| !from.contains(row));
        missing
            .map(|row| format!("{sign}{row}"))
            .collect::<Vec<_>>()
    };
    let mut rows = missing('-', &after, &before);
    rows.extend(missing('+', &before, &after));
    rows.join(", ")
}

/// What each candidate is, what it should gain and from how many samples.
fn summary(built: &[Built]) -> Vec<String> {
    let lines = built.iter().map(|built| {
        assert_valid(&built.creature);
        let number = |name| match built.change.get(name).and_then(JsonValue::as_number) {
            Some(number) => format!(" {}", round(number)),
            None => " -".to_string(),
        };
        let [kind, description] = ["type", "description"].map(|name| text(&built.change, name));
        let kind = kind.expect("a type");
        let description = description.expect("a description");
        let expected = number("expectedErrorReduction") + &number("sampleSize");
        format!("{kind}: {description}{expected}")
    });
    lines.collect()
}
