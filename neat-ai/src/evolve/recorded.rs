//! What the TypeScript package made of the first generation of a run, while it still
//! did (NEAT-AI#4493).

use std::path::Path;

use neat_core::Creature;
use neat_core::js_json::JsonValue;

use super::member::Member;
use crate::options::{self, EvolveConfig, Value};

/// A recorded run of one generation.
pub(super) struct Recorded {
    expected: JsonValue,
}

impl Recorded {
    pub(super) fn read() -> Self {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../test/fixtures/evolution/first-generation");
        let text = std::fs::read_to_string(folder.join("expected.json")).unwrap();
        let expected = JsonValue::parse(&text).unwrap();
        Self { expected }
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
    let host = options::Host {
        cores: 4,
        env: options::Environment::default(),
        debug: false,
    };
    options::resolve(&options, &host, &mut || 0.5)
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
