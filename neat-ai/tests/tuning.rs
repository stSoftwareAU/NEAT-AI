//! Fine tuning, held to what the TypeScript did with the same numbers.

mod common;

use std::cell::Cell;
use std::collections::HashMap;

use common::{fields, fixture, given, number, sorted, text};
use neat_ai::discovery::log::Log;
use neat_ai::identity::identity;
use neat_ai::tuning::{
    Generation, Member, Outcomes, Partner, Peers, Remembering, Scored, Share, StepSize, Tuner,
};
use neat_core::{Creature, JsonObject, JsonValue, SynapseType};

fn rows(cases: &JsonValue) -> &[JsonValue] {
    let rows = cases.as_array().unwrap_or_default();
    assert!(!rows.is_empty(), "there are no recorded cases");
    rows
}

fn items<'a>(case: &'a JsonObject, name: &str) -> &'a [JsonValue] {
    let list = given(case, name).and_then(JsonValue::as_array);
    list.unwrap_or_else(|| panic!("no list named {name}"))
}

/// A score, which is text when JSON has no number for it.
fn score(case: &JsonObject, name: &str) -> f64 {
    match case.get(name) {
        Some(JsonValue::String(score)) => score.parse().expect("a score"),
        score => number(score),
    }
}

fn creature(value: Option<&JsonValue>) -> Creature {
    let value = value.expect("a creature").to_string();
    Creature::from_json(&value).expect("a recorded creature is valid")
}

fn flag(case: &JsonObject, name: &str) -> bool {
    matches!(case.get(name), Some(JsonValue::Bool(true)))
}

/// The recorded numbers, one after the other.
struct Draws<'a> {
    numbers: &'a [JsonValue],
    used: Cell<usize>,
}

impl<'a> Draws<'a> {
    fn new(case: &'a JsonObject) -> Self {
        Self {
            numbers: items(case, "draws"),
            used: Cell::new(0),
        }
    }

    fn next(&self) -> f64 {
        let at = self.used.replace(self.used.get() + 1);
        number(self.numbers.get(at))
    }

    fn all_used(&self) -> bool {
        self.used.get() == self.numbers.len()
    }
}

fn step(case: &JsonObject) -> StepSize {
    let Some(step) = given(case, "step").or_else(|| given(case, "quantumStep")) else {
        return StepSize::FIXED;
    };
    let (step, default) = (fields(step), StepSize::default());
    let setting = |name, default| step.get(name).map_or(default, |value| number(Some(value)));
    StepSize {
        min: setting("minStep", default.min),
        max: setting("maxStep", default.max),
        error_scale: setting("errorScale", default.error_scale),
    }
}

/// A creature as text. The rows of its memetic record have no order.
fn as_text(creature: &Creature) -> String {
    let whole = JsonValue::parse(&creature.to_json().expect("a creature can be written"));
    let mut whole = whole.expect("a creature is JSON");
    let JsonValue::Object(whole) = &mut whole else {
        unreachable!("a creature is an object")
    };
    if let Some(JsonValue::Object(record)) = whole.get_mut("memetic")
        && let Some(JsonValue::Array(rows)) = record.get_mut("weights")
    {
        rows.sort_by_key(sorted);
    }
    sorted(&JsonValue::Object(whole.clone()))
}

#[test]
fn the_candidates_beside_one_creature_are_the_same() {
    let cases = fixture("tuning/improvements.json");
    for (at, case) in rows(&cases).iter().map(fields).enumerate() {
        let draws = Draws::new(case);
        let fittest = Scored {
            creature: creature(case.get("fittest")),
            score: score(case, "score"),
        };
        let previous = Scored {
            creature: creature(case.get("previous")),
            score: score(case, "previousScore"),
        };
        let mut tuner = Tuner::new(fittest, flag(case, "feedback"), step(case));
        assert_eq!(tuner.identity(), text(case, "uuid"), "case {at}");
        let count = number(case.get("count")) as usize;
        let back = flag(case, "back");
        let mut log = Log::default();
        let mut random = || draws.next();
        let found = tuner
            .improve(&previous, count, back, &mut random, &|| false, &mut log)
            .expect("tuning works");
        assert_eq!(log, Log::default(), "case {at}");
        let expected = items(case, "found").iter().map(fields);
        let expected: Vec<_> = expected
            .map(|found| {
                (
                    text(found, "uuid").to_string(),
                    as_text(&creature(found.get("creature"))),
                )
            })
            .collect();
        let found: Vec<_> = found.iter().map(|c| (identity(c), as_text(c))).collect();
        assert_eq!(found, expected, "case {at}");
        assert!(draws.all_used(), "case {at} drew fewer numbers");
    }
}

fn member(case: &JsonObject) -> Member {
    Member {
        uuid: text(case, "uuid").to_string(),
        score: score(case, "score"),
    }
}

fn names(case: &JsonObject, name: &str) -> Vec<String> {
    let names = items(case, name).iter();
    names
        .map(|n| n.as_str().expect("a name").to_string())
        .collect()
}

#[test]
fn a_generation_tunes_beside_the_same_creatures() {
    let cases = fixture("tuning/generations.json");
    for (at, case) in rows(&cases).iter().map(fields).enumerate() {
        let draws = Draws::new(case);
        let population: Vec<_> = items(case, "population").iter().map(fields).collect();
        let previous = given(case, "previous").map(fields);
        let everyone = population.iter().copied().chain(previous);
        let creatures: HashMap<_, _> = everyone.map(|one| (text(one, "uuid"), one)).collect();
        let whole = |uuid: &str| Scored {
            creature: creature(creatures[uuid].get("creature")),
            score: score(creatures[uuid], "score"),
        };

        let genus = names(case, "genus");
        let remembering = genus.iter().filter_map(|uuid| {
            let Scored { creature, score } = whole(uuid);
            Some(Remembering {
                uuid: uuid.clone(),
                score,
                score_before: number(creature.memetic()?.get("score")),
            })
        });
        let peers = Peers {
            previous: previous.map(member),
            population: population.iter().copied().map(member).collect(),
            species: Some(names(case, "species")),
            closest_species: names(case, "closest"),
            remembering: remembering.collect(),
        };
        let config = fields(case.get("config").expect("a config"));
        let setting = |name| number(config.get(name)) as usize;
        let filled =
            genus.len() + setting("elitism") + number(case.get("trainingComplete")) as usize;
        let always = Share {
            min: 0.2,
            max: 0.2,
            base: 0.2,
        };
        let size = Outcomes::new(1).size(&always, setting("populationSize"), filled);

        let mut random = || draws.next();
        let fittest = whole(text(population[0], "uuid"));
        let feedback = flag(config, "feedbackLoop");
        let generation = Generation::new(fittest, peers, size, feedback, step(config));
        let (mut steps, mut found) = (vec![], vec![]);
        if let Some(mut generation) = generation.expect("the recorded peers are valid") {
            let restored = generation
                .restored()
                .map(|scored| identity(&scored.creature));
            while let Some(partner) = generation.partner(&mut random).expect("there is a species") {
                let done = format!("{}/{size}", found.len());
                let (operation, uuid, given) = match partner {
                    Partner::Member(uuid) => {
                        ("fineTuneImprovement", Some(uuid.clone()), Some(whole(uuid)))
                    }
                    Partner::Restored => ("fineTuneImprovement", restored.clone(), None),
                    Partner::Retry(uuid) => ("retry", Some(uuid.clone()), Some(whole(uuid))),
                };
                steps.push((operation.to_string(), uuid, done));
                let mut log = Log::default();
                let more = generation.tune(given, &mut random, &|| false, &mut log);
                found.extend(more.expect("tuning works"));
                assert_eq!(log, Log::default(), "case {at}");
            }
        }

        let expected: Vec<_> = items(case, "steps")
            .iter()
            .map(|step| {
                let step = step.as_array().expect("a step");
                let part = |at: usize| step[at].as_str().map(str::to_string);
                (part(0).unwrap(), part(1), part(2).unwrap())
            })
            .collect();
        // The TypeScript said "retry" before it knew whether there was one to retry.
        let named = |steps: Vec<(String, Option<String>, String)>| -> Vec<_> {
            let steps = steps.into_iter();
            steps
                .filter(|(operation, ..)| operation != "retry")
                .collect()
        };
        assert_eq!(named(steps), named(expected), "case {at}");
        let expected: Vec<_> = items(case, "found").iter().map(sorted).collect();
        let found: Vec<_> = found.iter().map(|found| sorted(&summary(found))).collect();
        assert_eq!(found, expected, "case {at}");
        assert!(draws.all_used(), "case {at} drew fewer numbers");
    }
}

fn summary(creature: &Creature) -> JsonValue {
    let tag = |name| match creature.tags().get(name) {
        Some(tag) => JsonValue::String(tag.to_string()),
        None => JsonValue::Null,
    };
    let generation = creature
        .memetic()
        .and_then(|record| record.get("generation"));
    JsonValue::Array(vec![
        JsonValue::String(identity(creature)),
        tag("approach"),
        tag("adjusted"),
        generation.cloned().unwrap_or(JsonValue::Null),
    ])
}

/// A case that makes several candidates, one of them only smaller.
fn long_case(cases: &JsonValue) -> &JsonObject {
    let mut cases = rows(cases).iter().map(fields);
    let long = cases.find(|case| items(case, "found").len() >= 4);
    long.expect("a recorded case with several candidates")
}

#[test]
fn a_stop_between_two_candidates_keeps_the_ones_that_are_made() {
    let cases = fixture("tuning/improvements.json");
    let case = long_case(&cases);
    let scored = |creature_name, score_name| Scored {
        creature: creature(case.get(creature_name)),
        score: score(case, score_name),
    };
    let previous = scored("previous", "previousScore");
    let improve = |stop: &dyn Fn() -> bool| -> Vec<_> {
        let draws = Draws::new(case);
        let fittest = scored("fittest", "score");
        let mut tuner = Tuner::new(fittest, flag(case, "feedback"), step(case));
        let count = number(case.get("count")) as usize;
        let back = flag(case, "back");
        let mut random = || draws.next();
        let mut log = Log::default();
        let found = tuner.improve(&previous, count, back, &mut random, stop, &mut log);
        let found = found.expect("tuning works");
        found.iter().map(as_text).collect()
    };

    let whole = improve(&|| false);
    let mut lengths = vec![];
    for looks in 0.. {
        let left = Cell::new(looks);
        let found = improve(&|| match left.get() {
            0 => true,
            more => {
                left.set(more - 1);
                false
            }
        });
        assert_eq!(found, whole[..found.len()], "after {looks} looks");
        lengths.push(found.len());
        if found.len() == whole.len() {
            break;
        }
    }
    assert_eq!(lengths[0], 0);
    assert!(lengths.is_sorted(), "{lengths:?}");
    assert!(
        lengths
            .iter()
            .any(|length| (1..whole.len()).contains(length)),
        "no stop came between two candidates: {lengths:?}"
    );
}

#[test]
fn a_tuned_creature_put_back_is_the_one_it_was_tuned_beside() {
    let whole = |bias: f64, weight: f64| {
        let json = format!(
            r#"{{"input":3,"output":2,"neurons":[
                {{"type":"hidden","uuid":"hidden-3","squash":"Cosine","bias":3}},
                {{"type":"output","uuid":"output-0","squash":"IDENTITY","bias":{bias}}},
                {{"type":"output","uuid":"output-1","squash":"IDENTITY","bias":0}}
            ],"synapses":[
                {{"fromUUID":"input-0","toUUID":"hidden-3","weight":-0.3}},
                {{"fromUUID":"hidden-3","toUUID":"output-0","weight":{weight}}},
                {{"fromUUID":"input-2","toUUID":"output-1","weight":0.8}}
            ]}}"#
        );
        Creature::from_json(&json).expect("a valid creature")
    };
    let scored = |creature, score| Scored { creature, score };
    let previous = scored(whole(3.1, 0.5), -0.2);
    let mut tuner = Tuner::new(scored(whole(1.0, -0.5), -0.1), false, StepSize::default());
    let mut log = Log::default();
    let found = tuner.improve(&previous, 5, false, &mut || 0.5, &|| false, &mut log);
    let found = found.expect("tuning works");
    assert!(!found.is_empty());
    for tuned in found {
        let record = tuned.memetic().expect("it remembers the change");
        assert_eq!(number(record.get("generation")), 1.0);
        assert_eq!(number(record.get("score")), -0.2);
        let restored = tuned.restored(record, None).expect("it can be put back");
        let restored = restored.expect("there is something to put back");
        assert_eq!(identity(&restored), identity(&previous.creature));
    }
}

#[test]
fn a_synapse_from_the_other_creature_keeps_its_tags() {
    let whole = |bias: f64, more: &str| {
        let json = format!(
            r#"{{"input":3,"output":1,"neurons":[
                {{"type":"output","uuid":"output-0","squash":"IDENTITY","bias":{bias}}}
            ],"synapses":[
                {{"fromUUID":"input-0","toUUID":"output-0","weight":-0.3}}{more}
            ]}}"#
        );
        Creature::from_json(&json).expect("a valid creature")
    };
    let scored = |creature, score| Scored { creature, score };
    let more = r#",
        {"fromUUID":"input-1","toUUID":"output-0","weight":0.7},
        {"fromUUID":"input-2","toUUID":"output-0","weight":0.8,"tags":[{"name":"found","value":"here"}]}"#;
    let mut tuner = Tuner::new(scored(whole(1.0, ""), -0.1), false, StepSize::default());
    let previous = scored(whole(3.1, more), -0.2);
    let mut log = Log::default();
    let found = tuner.improve(&previous, 1, false, &mut || 0.5, &|| false, &mut log);
    let found = found.expect("tuning works");
    let tags = |from| found[0].synapse_tags(from, "output-0", SynapseType::Standard);
    assert_eq!(
        tags("input-2").expect("the synapse").get("found"),
        Some("here")
    );
    assert!(tags("input-1").expect("the synapse").is_empty());
}
