use neat_core::JsonObject;

use super::super::{answer, object, search};
use super::*;

const FITTEST: &str = r#"{
    "input": 2, "output": 1,
    "neurons": [{"type": "output", "uuid": "output-0", "squash": "IDENTITY", "bias": 0.5}],
    "synapses": [
        {"fromUUID": "input-0", "toUUID": "output-0", "weight": 0.25},
        {"fromUUID": "input-1", "toUUID": "output-0", "weight": -0.75}
    ]
}"#;
const OTHER: &str = r#"{
    "input": 2, "output": 1,
    "neurons": [{"type": "output", "uuid": "output-0", "squash": "IDENTITY", "bias": 0.4}],
    "synapses": [
        {"fromUUID": "input-0", "toUUID": "output-0", "weight": 0.2},
        {"fromUUID": "input-1", "toUUID": "output-0", "weight": -0.5}
    ]
}"#;

fn ask(call: &str, tuning: &str, fields: &str) -> Result<JsonObject, Error> {
    // What comes after the first line of a request is creatures.
    let fields = fields.replace('\n', "");
    let answer = answer(&format!(
        r#"{{"call": "tuning.{call}", "tuning": "{tuning}"{fields}}}"#
    ))?;
    let answer = JsonValue::parse(&answer).expect("JSON");
    Ok(answer.as_object().expect("an object").clone())
}

fn refusal(call: &str, tuning: &str, fields: &str) -> String {
    let refused = ask(call, tuning, fields).expect_err("it should be refused");
    refused.to_string()
}

/// A generation of the fittest and one other, which is of its species.
fn start(tuning: &str, scores: [&str; 2], species: &str) -> Result<JsonObject, Error> {
    start_with(FITTEST, tuning, scores, species)
}

fn start_with(
    fittest: &str,
    tuning: &str,
    scores: [&str; 2],
    species: &str,
) -> Result<JsonObject, Error> {
    let [score, other] = scores;
    let fields = format!(
        r#", "fittest": {fittest}, "score": {score}, "seed": 4491, "outcomes": [],
        "population": [{{"uuid": "other", "score": {other}}}],
        "species": {species}, "closestSpecies": [], "remembering": [],
        "populationSize": 20, "filled": 18,
        "share": {{
            "successRateWindow": 1, "minPopulationFraction": 0.2,
            "maxPopulationFraction": 0.2, "basePopulationFraction": 0.2
        }}"#
    );
    ask("start", tuning, &fields)
}

fn tune_beside_other(tuning: &str, run: &str) -> Result<JsonObject, Error> {
    let fields = format!(r#", "run": "{run}", "creature": {OTHER}, "score": "0.5""#);
    ask("tune", tuning, &fields)
}

/// Tunes beside a creature that was trained, in two rounds.
fn result(tuning: &str, run: &str, score: &str) -> Result<JsonObject, Error> {
    let fields = format!(
        r#", "run": "{run}", "source": {FITTEST}, "score": {score}, "seed": 4491,
        "trained": {OTHER}, "trainedScore": "0.5",
        "rounds": [{{"count": 3}}, {{"count": 2, "backtrack": true}}]"#
    );
    ask("result", tuning, &fields)
}

fn text(answer: &JsonObject, name: &str) -> String {
    answer.get(name).expect("a field").to_string()
}

#[test]
fn a_generation_asks_for_a_creature_and_hands_over_what_it_makes() {
    let started = start("whole", ["\"0.75\"", "0.5"], r#"["other"]"#).expect("it starts");
    assert_eq!(text(&started, "size"), "4");
    let other = r#"{"operation":"fineTuneImprovement","uuid":"other"}"#;
    assert_eq!(text(&started, "wants"), other);
    assert_eq!(text(&started, "source"), other);
    assert_eq!(text(&started, "restoredTags"), "null");

    let tuned = tune_beside_other("whole", "whole-1").expect("it tunes");
    assert_eq!(text(&tuned, "found"), "3");
    assert_eq!(text(&tuned, "wants"), other, "one more is due");
    for _ in 0..3 {
        let taken = ask("take", "whole", "").expect("a candidate");
        let candidate = text(&taken, "creature");
        let candidate = Creature::from_json(&candidate).expect("a whole creature");
        assert_eq!(candidate.tags().get("approach"), Some("fine"));
    }
    let none = refusal("take", "whole", "");
    assert_eq!(none, "this tuning has no candidate left");

    ask("end", "whole", "").expect("it ends");
    assert!(!TUNINGS.has("whole"));
}

#[test]
fn a_record_without_a_score_is_passed_over() {
    let restored = |name: &str, score: &str| {
        let record = format!(
            r#", "memetic": {{"generation": 4{score}, "biases": {{"output-0": 0.4}}, "weights": []}}}}"#
        );
        let fittest = FITTEST.trim_end().strip_suffix('}').expect("an object");
        let fittest = format!("{fittest}{record}");
        let started = start_with(&fittest, name, ["0.75", "0.5"], "[]").expect("it starts");
        ask("end", name, "").expect("it ends");
        text(&started, "restoredTags") != "null"
    };
    assert!(restored("scored", r#", "score": 0.6"#));
    // An old record can lack one, and -Infinity is null in a file.
    assert!(!restored("unscored", ""));
    assert!(!restored("null-score", r#", "score": null"#));
}

#[test]
fn nothing_is_made_beside_creatures_that_are_as_fit() {
    let started = start("equal", ["0.5", "0.5"], r#"["other"]"#).expect("it starts");
    assert_eq!(started.iter().count(), 0);
    assert!(!TUNINGS.has("equal"));
}

#[test]
fn scores_that_make_no_sense_are_refused() {
    for score in ["null", "\"NaN\""] {
        let refused = start("no-score", ["0.75", score], "[]").expect_err("it has no score");
        assert_eq!(refused.to_string(), "Creature other has invalid score");
    }
    let refused = start("fitter", ["0.75", "0.8"], "[]").expect_err("it is fitter");
    assert_eq!(
        refused.to_string(),
        "Previous fittest has a higher score than fittest, this should not happen"
    );
    let refused = start("no-number", ["\"high\"", "0.5"], "[]").expect_err("not a score");
    assert!(refused.to_string().contains("'score'"), "{refused}");
}

#[test]
fn a_tuning_has_to_be_started_and_given_what_it_wants() {
    let refused = tune_beside_other("unknown", "unknown-1").expect_err("it never started");
    assert_eq!(refused.to_string(), "this tuning has not started");

    start("missing", ["0.75", "0.5"], r#"["other"]"#).expect("it starts");
    let missing = refusal("tune", "missing", r#", "run": "missing-1""#);
    assert_eq!(missing, "The creature to tune is missing");
    for tuning in ["unknown", "missing"] {
        ask("end", tuning, "").expect("it ends");
    }
}

#[test]
fn a_stop_keeps_the_candidates_that_are_finished() {
    let stop = |run: &str| {
        let look = JsonValue::parse(&format!(r#"{{"run": "{run}", "stop": "over"}}"#));
        let look = look.expect("JSON");
        search::look(&Request(look.as_object().expect("an object"))).expect("an answer");
    };

    let whole = result("trained", "trained-1", "0.75").expect("it tunes");
    assert_eq!(text(&whole, "found"), "[3,2]");
    assert_eq!(text(&whole, "cutShort"), "false");

    // What it found before stays, and a round after the stop finds nothing.
    stop("trained-2");
    let cut = result("trained", "trained-2", "0.75").expect("a stop is no failure");
    assert_eq!(text(&cut, "found"), "[0,0]");
    assert_eq!(text(&cut, "cutShort"), "true");
    for _ in 0..5 {
        ask("take", "trained", "").expect("a finished candidate");
    }
    ask("end", "trained", "").expect("it ends");
}

#[test]
fn the_same_seed_makes_the_same_candidates() {
    let [first, second] = ["seed-1", "seed-2"].map(|tuning| {
        result(tuning, tuning, "0.75").expect("it tunes");
        let taken: Vec<_> = (0..5)
            .map(|_| text(&ask("take", tuning, "").expect("a candidate"), "creature"))
            .collect();
        ask("end", tuning, "").expect("it ends");
        taken
    });
    assert_eq!(first, second);
}

/// A creature with an `IF` that `input-2` feeds, in the role of this synapse.
fn if_creature(shared: &str) -> String {
    format!(
        r#"{{
            "input": 3, "output": 1,
            "neurons": [
                {{"type": "hidden", "uuid": "if0", "squash": "IF", "bias": 0}},
                {{"type": "output", "uuid": "output-0", "squash": "IDENTITY", "bias": 0}}
            ],
            "synapses": [
                {{"fromUUID": "input-0", "toUUID": "if0", "weight": 1, "type": "condition"}},
                {{"fromUUID": "input-1", "toUUID": "if0", "weight": 1, "type": "negative"}},
                {{"fromUUID": "input-2", "toUUID": "if0", {shared}}},
                {{"fromUUID": "if0", "toUUID": "output-0", "weight": 1}}
            ]
        }}"#
    )
}

#[test]
fn a_candidate_that_cannot_be_made_whole_is_dropped_and_the_others_stay() {
    // The same synapse, without a role in one and as `positive` in the other. A
    // candidate has both, and in some the two add up to nothing.
    let source = if_creature(r#""weight": 0.5"#);
    let trained = if_creature(r#""weight": 1, "type": "positive""#);
    let fields = format!(
        r#", "run": "if-1", "source": {source}, "score": 0.75, "seed": 4491,
        "trained": {trained}, "trainedScore": "0.5",
        "quantumStep": {{"minStep": 0.5, "maxStep": 0.5, "errorScale": 0}},
        "rounds": [{{"count": 6}}]"#
    );
    let tuned = ask("result", "if", &fields).expect("one candidate is no failure");
    assert_eq!(text(&tuned, "found"), "[3]");
    let found = tuned.get("found").and_then(JsonValue::as_array);
    let found = found.and_then(|rounds| rounds[0].as_number());
    for _ in 0..found.expect("a count") as usize {
        let taken = ask("take", "if", "").expect("a candidate");
        Creature::from_json(&text(&taken, "creature")).expect("a whole creature");
    }
    ask("end", "if", "").expect("it ends");

    let look = JsonValue::parse(r#"{"run": "if-1", "end": true}"#).expect("JSON");
    let look = search::look(&Request(look.as_object().expect("an object")));
    let look = object(look.expect("an answer")).to_string();
    let source = Creature::from_json(&source).expect("a valid creature");
    let id = crate::identity::identity(&source);
    assert_eq!(
        look,
        format!(
            r#"{{"lines":[{{"level":"warn","text":"Fine tuning dropped a candidate from creature {id} that can't be made whole (unrepairableDropped=2): Merging the edges from input-2 into if0 would change what its IF squash computes"}}]}}"#
        )
    );
}
