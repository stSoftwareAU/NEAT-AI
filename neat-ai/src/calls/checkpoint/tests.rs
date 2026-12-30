use std::fs;
use std::path::Path;

use tempfile::TempDir;

use super::super::answer;
use super::*;
use crate::checkpoint::load;

fn ask(call: &str, save: &str, fields: &str) -> Result<String, Error> {
    answer(&format!(
        r#"{{"call":"checkpoint.{call}","save":"{save}","creature":null{fields}}}"#
    ))
}

fn begin(save: &str, folder: &Path) {
    let folder = JsonValue::String(folder.to_str().expect("text").to_string());
    ask("begin", save, &format!(r#","folder":{folder}"#)).expect("it begins");
}

/// Asks to write `creatures`, each on a line of its own, from place 1 on.
fn add(save: &str, creatures: &[String]) -> Result<String, Error> {
    let candidates =
        (1..=creatures.len()).map(|place| format!(r#"{{"place":{place},"name":"n{place}"}}"#));
    let candidates: Vec<_> = candidates.collect();
    let request = format!(
        r#"{{"call":"checkpoint.add","save":"{save}","creature":null,"candidates":[{}]}}"#,
        candidates.join(",")
    );
    let mut lines = vec![request];
    lines.extend_from_slice(creatures);
    answer(&lines.join("\n"))
}

/// A creature with this `version`, whose memetic record has a weight for `from`.
fn creature(version: &str, from: &str) -> String {
    format!(
        r#"{{{version}"input":2,"output":1,"neurons":[{{"type":"output","uuid":"output-0","bias":0.5,"squash":"IDENTITY"}}],"synapses":[{{"fromUUID":"input-0","toUUID":"output-0","weight":1}}],"memetic":{{"generation":1,"score":0,"biases":{{"output-0":0.25}},"weights":[{{"fromUUID":"{from}","toUUID":"output-0","weight":2}}]}}}}"#
    )
}

const VERSION: &str = r#""semanticVersion":"4.0.0","#;

/// What the file at `place` has under `name`.
fn field(folder: &Path, place: usize, name: &str) -> Option<JsonValue> {
    let text = fs::read_to_string(folder.join(format!("{place}.json"))).expect("a file");
    let JsonValue::Object(creature) = JsonValue::parse(&text).expect("JSON") else {
        panic!("{text}");
    };
    creature.get(name).cloned()
}

#[test]
fn a_population_is_saved_in_as_many_calls_as_it_takes() {
    let around = TempDir::new().expect("a folder");
    let folder = around.path().join("store");
    begin("all", &folder);
    let candidates = [3, 1].map(|place| format!(r#"{{"place":{place}}}"#));
    let creature = creature(VERSION, "input-0");
    for candidate in candidates {
        let fields = format!(r#","candidates":[{candidate}]"#);
        let request =
            format!(r#"{{"call":"checkpoint.add","save":"all","creature":null{fields}}}"#);
        let wrote = answer(&format!("{request}\n{creature}"));
        assert_eq!(wrote.expect("written"), r#"{"leftOut":0,"lines":[]}"#);
    }
    ask("commit", "all", r#","leftOut":1"#).expect("saved");
    assert!(ask("commit", "all", r#","leftOut":1"#).is_err());
    ask("end", "all", "").expect("it ends");
    assert!(!SAVES.has("all"));

    let population = load(&folder).expect("a saved population");
    let places = population.creatures.iter().map(|&(place, _)| place);
    assert_eq!(places.collect::<Vec<_>>(), [1, 3]);
}

#[test]
fn what_was_written_goes_when_the_save_ends_without_a_commit() {
    let around = TempDir::new().expect("a folder");
    let folder = around.path().join("store");
    begin("ended", &folder);
    add("ended", &[creature(VERSION, "input-0")]).expect("written");
    ask("end", "ended", "").expect("it ends");
    let left = fs::read_dir(around.path()).expect("a folder");
    assert_eq!(left.count(), 0);
}

#[test]
fn a_save_that_did_not_begin_is_refused() {
    let refused = add("unknown", &[creature(VERSION, "input-0")]).expect_err("no save");
    assert_eq!(refused.to_string(), "the save has not begun, or is over");
    ask("end", "unknown", "").expect("nothing to end");
}

#[test]
fn a_record_of_what_the_creature_no_longer_has_is_left_out() {
    let around = TempDir::new().expect("a folder");
    let folder = around.path().join("store");
    begin("memetic", &folder);
    let whole = creature(VERSION, "input-0");
    let wrote = add("memetic", &[whole, creature(VERSION, "input-1")]).expect("written");
    assert_eq!(wrote.matches(r#""level":"warn""#).count(), 1, "{wrote}");
    let warning = "[CheckpointWriter] Pruned 1 dangling memetic reference(s) from creature n2 ";
    assert!(wrote.contains(warning), "{wrote}");
    ask("commit", "memetic", r#","leftOut":0"#).expect("saved");
    ask("end", "memetic", "").expect("it ends");

    let weights = |place| {
        let memetic = field(&folder, place, "memetic").expect("a record");
        let JsonValue::Object(memetic) = memetic else {
            panic!("{memetic}");
        };
        memetic
            .get("weights")
            .and_then(JsonValue::as_array)
            .map(<[_]>::len)
    };
    assert_eq!([1, 2].map(weights), [Some(1), Some(0)]);
}

#[test]
fn a_creature_is_saved_with_a_version_that_can_be_read_again() {
    let around = TempDir::new().expect("a folder");
    let folder = around.path().join("store");
    begin("version", &folder);
    let versions = [
        "2.0.0", "10.1.3", "", "0.0.1", "1.0.0", "abc", "4", "4.0", "4.0.x", "04.0.0",
    ];
    let mut creatures: Vec<_> = versions
        .iter()
        .map(|version| creature(&format!(r#""semanticVersion":"{version}","#), "input-0"))
        .collect();
    creatures.push(creature("", "input-0"));
    add("version", &creatures).expect("written");
    ask("commit", "version", r#","leftOut":0"#).expect("saved");
    ask("end", "version", "").expect("it ends");

    let saved = (1..=creatures.len()).map(|place| field(&folder, place, "semanticVersion"));
    let saved: Vec<_> = saved.map(|version| version.expect("a version")).collect();
    let version = |text: &str| JsonValue::String(text.to_string());
    let mut expected = vec![version("2.0.0"), version("10.1.3")];
    expected.resize(creatures.len(), version("4.0.0"));
    assert_eq!(saved, expected);
}

#[test]
fn a_candidate_without_a_creature_is_an_error() {
    let around = TempDir::new().expect("a folder");
    begin("short", &around.path().join("store"));
    let refused = ask("add", "short", r#","candidates":[{"place":1}]"#).expect_err("no creature");
    assert_eq!(
        refused.to_string(),
        "the request has 0 creatures for 1 candidates"
    );
    ask("end", "short", "").expect("it ends");
}

#[test]
fn a_creature_that_cannot_be_read_is_named_and_left_out() {
    let around = TempDir::new().expect("a folder");
    let folder = around.path().join("store");
    begin("broken", &folder);
    let whole = || creature(VERSION, "input-0");
    let neuron = r#"{"type":"hidden","uuid":"twice","bias":0.5,"squash":"IDENTITY"},"#;
    let broken = [
        // This is how a number that is not one is written in JSON.
        whole().replace(r#""weight":1"#, r#""weight":null"#),
        whole().replace(r#""bias":0.5"#, r#""bias":null"#),
        whole().replace("[{\"type\"", &format!("[{neuron}{neuron}{{\"type\"")),
        whole().replace(r#","squash":"IDENTITY""#, ""),
    ];
    let mut creatures = vec![whole()];
    creatures.extend(broken);
    creatures.push(whole());
    let wrote = add("broken", &creatures).expect("the others are written");
    assert!(wrote.starts_with(r#"{"leftOut":4,"#), "{wrote}");
    for place in 2..=5 {
        let warning = format!(
            "[CheckpointWriter] Skipping creature n{place} at place {place}, which cannot be \
             saved: "
        );
        assert!(wrote.contains(&warning), "{wrote}");
    }
    ask("commit", "broken", r#","leftOut":0"#).expect("saved");
    ask("end", "broken", "").expect("it ends");
    let population = load(&folder).expect("a saved population");
    let places = population.creatures.iter().map(|&(place, _)| place);
    assert_eq!(places.collect::<Vec<_>>(), [1, 6]);
}

#[test]
fn the_last_population_stays_when_no_creature_can_be_read() {
    let around = TempDir::new().expect("a folder");
    let folder = around.path().join("store");
    for (save, text) in [("good", creature(VERSION, "input-0")), ("bad", "{}".into())] {
        begin(save, &folder);
        add(save, &[text]).expect("an answer");
        let saved = ask("commit", save, r#","leftOut":2"#);
        ask("end", save, "").expect("it ends");
        if save == "bad" {
            let refused = saved.expect_err("nothing to save").to_string();
            assert!(refused.contains("none of the 2 creatures"), "{refused}");
        }
    }
    assert_eq!(load(&folder).expect("the last one").creatures.len(), 1);
}
