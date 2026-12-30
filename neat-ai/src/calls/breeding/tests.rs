use super::super::answer;
use super::*;

fn ask(call: &str, fields: &str) -> Result<String, Error> {
    answer(&format!(r#"{{"call": "{call}"{fields}}}"#))
}

/// Adds `count` creatures of one species to the `genus`.
fn fill(genus: &str, count: usize) {
    for uuid in 0..count {
        let build = r#"{"neurons": 1, "outputs": 1, "synapses": 2, "squashes": {"TANH": 1}}"#;
        let fields = format!(r#", "genus": "{genus}", "uuid": "{uuid}", "build": {build}"#);
        ask("species.add", &fields).expect("a species");
    }
}

fn start(name: &str, fields: &str) -> Result<String, Error> {
    let options =
        r#"{"selection": "POWER", "globalBreedingRate": 0.25, "diversityBreedingRate": 0"#;
    let fields = fields.replace("OPTIONS", options);
    let fields = format!(r#", "genus": "{name}", "breeding": "{name}", "seed": 1, {fields}"#);
    ask("breeding.start", &fields)
}

fn next(name: &str, fields: &str) -> Result<String, Error> {
    ask(
        "breeding.next",
        &format!(r#", "breeding": "{name}"{fields}"#),
    )
}

#[test]
fn a_generation_is_ranked() {
    let survivors = |fields: &str| ask("breeding.survivors", fields).expect("survivors");
    assert_eq!(
        survivors(r#", "scores": [1, 4, 1], "elitism": 1, "trainPerGen": 9"#),
        r#"{"order":[1,0,2],"average":2,"elitists":1,"toTrain":3}"#
    );
    assert_eq!(
        survivors(r#", "scores": [null, 4], "elitism": 1, "first": true, "trainPerGen": 9"#),
        r#"{"order":[1,0],"average":null,"elitists":2,"toTrain":1}"#
    );
}

#[test]
fn pairs_come_until_there_are_enough() {
    fill("enough", 2);
    let fields = r#""count": 2, "scores": [1, null], "earlier": [{"place": 1, "score": 2}], "options": OPTIONS}"#;
    assert_eq!(start("enough", fields).expect("a start"), "{}");
    let pairs: Vec<_> = (0..3)
        .map(|_| next("enough", "").expect("a pair"))
        .collect();
    let pair = [r#"{"mother":0,"father":1}"#, r#"{"mother":1,"father":0}"#];
    assert!(
        pairs[..2].iter().all(|got| pair.contains(&got.as_str())),
        "{pairs:?}"
    );
    assert_eq!(pairs[2], "{}");
    ask("breeding.end", r#", "breeding": "enough""#).expect("it ends");
    assert!(!BREEDINGS.has("enough"));
}

#[test]
fn a_father_that_cannot_be_used_makes_way_for_another() {
    fill("corrupt", 3);
    let fields = r#""count": 1, "scores": [1, 2, 3], "earlier": [], "options": OPTIONS}"#;
    start("corrupt", fields).expect("a start");
    let first = next("corrupt", "").expect("a pair");
    let second = next("corrupt", r#", "corrupt": true"#).expect("a pair");
    let mother = |pair: &str| pair.split(',').next().map(str::to_string);
    assert_eq!(mother(&second), mother(&first));
    assert_ne!(second, first);
    assert_eq!(
        next("corrupt", r#", "corrupt": true"#).expect("no pair"),
        "{}"
    );
}

#[test]
fn a_species_gets_the_mothers_that_are_its_own() {
    fill("places", 3);
    let fields = r#""count": 5, "scores": [1, 2, 3], "earlier": [], "options": OPTIONS}, "places": {"nobody": 4}"#;
    start("places", fields).expect("a start");
    assert_ne!(next("places", "").expect("a pair"), "{}");
    assert_eq!(next("places", "").expect("no pair"), "{}");
}

#[test]
fn likeness_comes_from_the_hidden_neurons() {
    fill("alike", 3);
    let options = r#", "options": {"selection": "POWER", "selectionPressure": {"power": 60}, "globalBreedingRate": 0, "diversityBreedingRate": 1, "compatibilityGating": {"enabled": false}}"#;
    let hidden = r#", "hidden": {"uuids": ["a", "b"], "neurons": [[0], [0, 1], [1]]}"#;
    let fields = format!(r#""count": 1, "scores": [3, 2, 1], "earlier": []{options}{hidden}"#);
    start("alike", &fields).expect("a start");
    assert_eq!(
        next("alike", "").expect("a pair"),
        r#"{"mother":0,"father":2}"#
    );
}

#[test]
fn what_makes_no_sense_is_refused() {
    let refused = |name: &str, fields: &str| {
        let refused = start(name, fields).expect_err("a refusal");
        assert!(!refused.to_string().is_empty());
    };
    refused(
        "nobody",
        r#""count": 1, "scores": [], "earlier": [], "options": OPTIONS}"#,
    );
    fill("one", 1);
    refused(
        "one",
        r#""count": 1, "scores": [1, 2], "earlier": [], "options": OPTIONS}"#,
    );
    let selection = r#""count": 1, "scores": [1], "earlier": [], "options": {"selection": "LUCK", "globalBreedingRate": 0, "diversityBreedingRate": 0}"#;
    refused("one", selection);
    next("never started", "").expect_err("a refusal");
}
