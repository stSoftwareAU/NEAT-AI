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

fn parent(bias: f64, memetic: &str) -> String {
    format!(
        r#"{{"input": 1, "output": 1, "forwardOnly": true{memetic}, "neurons": [
            {{"type": "hidden", "uuid": "h", "bias": {bias}, "squash": "TANH"}},
            {{"type": "output", "uuid": "output-0", "bias": {bias}, "squash": "TANH"}}],
            "synapses": [{{"fromUUID": "input-0", "toUUID": "h", "weight": 1}},
            {{"fromUUID": "h", "toUUID": "output-0", "weight": 1}}]}}"#
    )
    .replace('\n', "")
}

/// The first line of the answer and the child, for the parents given.
fn child(fields: &str, parents: &[String]) -> Result<(serde_json::Value, String), Error> {
    let options = r#"{"geneticCompatibilityThreshold": 0, "interSpeciesCrossoverThreshold": 0, "forwardOnly": true}"#;
    let owners = vec!["{}"; parents.len()].join(",");
    let request = format!(
        r#"{{"call": "breeding.child", "creature": null, "options": {options}, "parents": [{owners}]{fields}}}"#
    );
    let answer = answer(&[&[request], parents].concat().join("\n"))?;
    let (first, child) = answer.split_once('\n').unwrap_or((&answer, ""));
    let first = serde_json::from_str(first).expect("JSON");
    Ok((first, child.to_string()))
}

#[test]
fn a_seed_always_makes_the_same_child() {
    let parents = [parent(1.0, ""), parent(2.0, "")];
    let of = |seed: u32| child(&format!(r#", "seed": {seed}"#), &parents).expect("an answer");
    let children: Vec<_> = (1..20).map(|seed| of(seed).1).collect();
    let mixed = children.iter().filter(|child| !child.is_empty());
    let mixed: Vec<_> = mixed.collect();
    assert!(mixed.iter().all(|child| child.contains(r#""bias":1"#)));
    assert!(mixed.iter().all(|child| child.contains(r#""bias":2"#)));
    assert!(!mixed.is_empty() && mixed.len() < children.len());
    let again: Vec<_> = (1..20).map(|seed| of(seed).1).collect();
    assert_eq!(children, again);
}

#[test]
fn a_child_remembers_its_mother_or_else_its_father() {
    let record = r#", "memetic": {"generation": 3, "score": 7, "biases": {"h": 9}, "weights": []}"#;
    let (plain, remembering) = (|bias| parent(bias, ""), |bias| parent(bias, record));
    let born = |fields: &str, parents: &[String]| {
        let children = (1..20).map(|seed| {
            let fields = format!(r#", "seed": {seed}{fields}"#);
            child(&fields, parents).expect("an answer").1
        });
        let child = children.into_iter().find(|child| !child.is_empty());
        let child: serde_json::Value =
            serde_json::from_str(&child.expect("a child")).expect("JSON");
        child["memetic"]["score"].clone()
    };
    assert_eq!(born("", &[plain(1.0), plain(2.0)]), serde_json::Value::Null);
    assert_eq!(born("", &[plain(1.0), remembering(2.0)]), 7);
    assert_eq!(born("", &[remembering(1.0), plain(2.0)]), 7);
    assert_eq!(
        born(r#", "motherScore": 0.5"#, &[plain(1.0), plain(2.0)]),
        0.5
    );
    assert_eq!(
        born(r#", "motherScore": 0.5"#, &[plain(1.0), remembering(2.0)]),
        7
    );
}

#[test]
fn parents_that_cannot_be_crossed_are_refused() {
    let wide = parent(1.0, "").replace(r#""input": 1"#, r#""input": 2"#);
    let refused = child("", &[parent(1.0, ""), wide]).expect_err("an answer");
    let refused = refused.to_string();
    assert!(refused.contains("the parents have no child: "), "{refused}");
    let refused = child("", &[parent(1.0, "")])
        .expect_err("an answer")
        .to_string();
    assert!(refused.contains("a child has two parents"), "{refused}");
}
