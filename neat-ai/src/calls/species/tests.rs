use super::super::answer;
use super::*;

fn ask(call: &str, fields: &str) -> Result<String, Error> {
    answer(&format!(r#"{{"call": "species.{call}"{fields}}}"#))
}

fn add(genus: &str, uuid: &str, squash: &str) -> String {
    let fields = format!(
        r#", "genus": "{genus}", "uuid": "{uuid}", "build": {{
            "neurons": 1, "outputs": 1, "synapses": 2, "squashes": {{"{squash}": 1}}
        }}"#
    );
    ask("add", &fields.replace('\n', "")).expect("a species")
}

const IDENTITY: &str = r#"{"speciesKey":"413de85d-363e-5e1b-819d-07ac9112aca7"}"#;

#[test]
fn a_genus_waits_between_calls_until_it_is_ended() {
    assert_eq!(add("waits", "a", "IDENTITY"), IDENTITY);
    assert_eq!(add("waits", "b", "IDENTITY"), IDENTITY);
    let measured = ask("measure", r#", "genus": "waits", "scores": [3, null]"#);
    let expected = r#"{"species":[{"speciesKey":"413de85d-363e-5e1b-819d-07ac9112aca7","size":2,"bestRawFitness":3,"meanRawFitness":3,"adjustedFitness":1.5}]}"#;
    assert_eq!(measured.expect("statistics"), expected);
    ask("end", r#", "genus": "waits""#).expect("it ends");
    assert!(!GENERA.has("waits"));
}

#[test]
fn the_closest_species_may_be_none() {
    add("closest", "a", "TANH");
    let closest = |uuid: &str| {
        let fields = format!(r#", "genus": "closest", "uuid": "{uuid}", "neurons": 1"#);
        ask("closest", &fields).expect("an answer")
    };
    assert_eq!(closest("a"), r#"{"speciesKey":null}"#);
    add("closest", "b", "IDENTITY");
    assert_eq!(closest("a"), IDENTITY);
    ask("end", r#", "genus": "closest""#).expect("it ends");
}

#[test]
fn a_history_is_followed_until_it_is_ended() {
    add("followed", "a", "IDENTITY");
    ask("measure", r#", "genus": "followed", "scores": [1]"#).expect("statistics");
    let share = || {
        let fields = r#", "history": "run", "stagnation": {"enabled": true, "haltWindow": 1, "extinctionWindow": 2}, "places": {"413de85d-363e-5e1b-819d-07ac9112aca7": 5, "other": 5}"#;
        ask("share", fields).expect("places")
    };
    let follow = || ask("follow", r#", "history": "run", "genus": "followed""#).expect("followed");
    follow();
    let even = r#"{"places":{"413de85d-363e-5e1b-819d-07ac9112aca7":5,"other":5}}"#;
    assert_eq!(share(), even);
    follow();
    let halted = r#"{"places":{"413de85d-363e-5e1b-819d-07ac9112aca7":2,"other":8}}"#;
    assert_eq!(share(), halted);
    ask("end", r#", "history": "run""#).expect("it ends");
    assert!(!HISTORIES.has("run"));
    ask("end", r#", "genus": "followed""#).expect("it ends");
}

#[test]
fn what_makes_a_key_can_be_told() {
    let fields =
        r#", "build": {"neurons": 14, "outputs": 1, "synapses": 60, "squashes": {"TANH": 14}}"#;
    let likeness = ask("likeness", fields).expect("a likeness");
    assert!(likeness.contains(r#""neurons":1,"connectivity":2,"squashes":"TANH:H""#));
}

#[test]
fn a_species_of_its_own_can_be_measured() {
    let statistics = ask("statistics", r#", "scores": [8, 4, 6, 2]"#);
    let expected =
        r#"{"statistics":{"size":4,"bestRawFitness":8,"meanRawFitness":5,"adjustedFitness":2}}"#;
    assert_eq!(statistics.expect("statistics"), expected);
}

#[test]
fn a_creature_without_a_uuid_is_refused() {
    let refused = ask("add", r#", "genus": "refused""#).expect_err("no UUID");
    assert!(refused.to_string().contains("text named 'uuid'"));
}
