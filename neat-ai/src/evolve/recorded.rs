//! What the TypeScript package made of the first generation of a run, while it still
//! did (NEAT-AI#4493).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use neat_core::Creature;
use neat_core::js_json::JsonValue;
use rust_scorer::cost::CostKind;

use super::corpus::Corpus;
use super::heavy::{Ends, Means};
use super::member::Member;
use super::mutate::Operators;
use super::state::Given;
use crate::colour::Colours;
use crate::discovery::gpu::Gpu;
use crate::options::{self, EvolveConfig, Value};
use crate::random::Numbers;

/// A recorded run of one generation.
pub(super) struct Recorded {
    pub(super) expected: JsonValue,
}

fn folder() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../test/fixtures/evolution/first-generation")
}

fn json(name: &str) -> JsonValue {
    let text = fs::read_to_string(folder().join(name)).unwrap();
    JsonValue::parse(&text).unwrap()
}

/// What a run was started with.
pub(crate) struct Input {
    pub(crate) options: JsonValue,
    pub(crate) creature: String,
}

/// What the recorded run was started with. Its records are written to the folder
/// `data`.
pub(crate) fn input(data: &Path) -> Input {
    let input = json("input.json");
    let mut bytes = Vec::new();
    for record in get(&input, "records").as_array().unwrap() {
        for side in ["input", "output"] {
            for value in get(record, side).as_array().unwrap() {
                bytes.extend((value.as_number().unwrap() as f32).to_le_bytes());
            }
        }
    }
    fs::write(data.join("0.bin"), bytes).unwrap();
    let mut options = get(&input, "options").as_object().unwrap().clone();
    options.insert("seed", get(&input, "seed").clone());
    Input {
        options: JsonValue::Object(options),
        creature: get(&input, "startingCreature").to_string(),
    }
}

/// What the recorded run was given, and the creature that it started with. Its records
/// are written to the folder `data`.
pub(super) fn given(data: &Path) -> (Given, Creature) {
    let Input { options, creature } = input(data);
    let options = Value::from_json(&options);
    let seed = options::seed(&options).unwrap().map(|seed| seed as u32);
    let numbers = Numbers::new(seed);
    let host = host();
    let resolved = options::resolve(&options, &host, &mut || numbers.next()).unwrap();
    let config = resolved.config;
    // TypeScript read the settings once more, and did not use the number.
    numbers.next();
    let given = Given {
        means: Means {
            corpus: Some(Arc::new(Corpus::open(data, 3, 2).unwrap())),
            environment: Arc::new(host.env),
            cost: CostKind::from_name(&config.cost_name).unwrap(),
            gpu: Gpu::Missing("none in a test".to_owned()),
            colours: Colours(false),
            config: Arc::new(config),
        },
        ends: Ends::default(),
        controls: Arc::default(),
        hearing: Arc::default(),
        operators: Operators::usual(),
        episodes: None,
        dna: Vec::new(),
        seed,
        numbers,
    };
    (given, Creature::from_json(&creature).unwrap())
}

pub(crate) fn host() -> options::Host {
    options::Host {
        cores: 4,
        env: options::Environment::default(),
        debug: false,
    }
}

impl Recorded {
    pub(super) fn read() -> Self {
        Self {
            expected: json("expected.json"),
        }
    }

    /// What was recorded under this name.
    pub(super) fn list(&self, name: &str) -> &[JsonValue] {
        get(&self.expected, name).as_array().unwrap()
    }

    /// The creatures that started the generation, best first, with their scores.
    pub(super) fn ranked(&self) -> Vec<Member> {
        let population = self.list("population");
        let scores = self.list("scores").iter();
        scores
            .map(|scored| {
                let uuid = text(scored, "uuid");
                let creature = population.iter().find(|one| text(one, "uuid") == uuid);
                let creature = get(creature.unwrap(), "creature").to_string();
                let mut member = Member::new(Creature::from_json(&creature).unwrap());
                assert_eq!(member.uuid(), uuid);
                member.set_score(number(scored, "error"), number(scored, "score"));
                member
            })
            .collect()
    }
}

/// The settings that a run has with these options, given as JSON.
pub(super) fn config(options: &str) -> EvolveConfig {
    let options = Value::from_json(&JsonValue::parse(options).unwrap());
    options::resolve(&options, &host(), &mut || 0.5)
        .unwrap()
        .config
}

pub(super) fn get<'a>(from: &'a JsonValue, name: &str) -> &'a JsonValue {
    from.as_object()
        .and_then(|object| object.get(name))
        .unwrap()
}

pub(super) fn text<'a>(from: &'a JsonValue, name: &str) -> &'a str {
    get(from, name).as_str().unwrap()
}

pub(super) fn number(from: &JsonValue, name: &str) -> f64 {
    get(from, name).as_number().unwrap()
}

/// Whether two numbers are the same but for how each language rounds.
pub(super) fn is_near(a: f64, b: f64) -> bool {
    a == b || (a - b).abs() <= 1e-9 * a.abs().max(b.abs())
}

/// Where two values differ. A measured number may be a little off, also where it is
/// the text of a tag. All else is exact.
pub(super) fn differences(actual: &JsonValue, expected: &JsonValue) -> Vec<String> {
    let mut found = Vec::new();
    differ(actual, expected, "", false, &mut found);
    found
}

fn is_measured(name: &str) -> bool {
    name == "score" || name == "error" || name.ends_with("Fitness")
}

fn differ(
    actual: &JsonValue,
    expected: &JsonValue,
    path: &str,
    measured: bool,
    found: &mut Vec<String>,
) {
    if let (Some(own), Some(others)) = (actual.as_array(), expected.as_array()) {
        if own.len() != others.len() {
            found.push(format!("{path}: {} not {}", own.len(), others.len()));
        }
        for (place, (own, other)) in own.iter().zip(others).enumerate() {
            differ(own, other, &format!("{path}[{place}]"), false, found);
        }
        return;
    }
    if let (Some(own), Some(others)) = (actual.as_object(), expected.as_object()) {
        let names = own.iter().chain(others.iter()).map(|(name, _)| name);
        let names: std::collections::BTreeSet<_> = names.collect();
        for name in names {
            let path = format!("{path}.{name}");
            let (Some(own), Some(other)) = (own.get(name), others.get(name)) else {
                found.push(format!("{path}: only one has it"));
                continue;
            };
            let tag = others.get("name").and_then(JsonValue::as_str);
            let measured = is_measured(if name == "value" {
                tag.unwrap_or_default()
            } else {
                name
            });
            differ(own, other, &path, measured, found);
        }
        return;
    }
    let number = |value: &JsonValue| {
        let text = || value.as_str()?.parse().ok();
        value.as_number().or_else(text)
    };
    let is_close = measured
        && number(actual)
            .zip(number(expected))
            .is_some_and(|(a, b)| is_near(a, b));
    if actual != expected && !is_close {
        found.push(format!("{path}: {actual} is not {expected}"));
    }
}
