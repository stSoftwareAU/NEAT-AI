//! `neat_ai evolve`, run as a person or a script would.

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Output, Stdio};

use neat_ai::checkpoint;
use neat_core::Creature;
use serde_json::{Value, json};
use tempfile::TempDir;

/// Writes the recorded first generation's creature and data to `folder`, with these
/// options.
fn prepare(folder: &Path, options: &Value) {
    let input = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../test/fixtures/evolution/first-generation/input.json");
    let input: Value = serde_json::from_str(&fs::read_to_string(input).unwrap()).unwrap();
    let mut data = Vec::new();
    for record in input["records"].as_array().unwrap() {
        for side in ["input", "output"] {
            for value in record[side].as_array().unwrap() {
                data.extend((value.as_f64().unwrap() as f32).to_le_bytes());
            }
        }
    }
    let mut all = input["options"].as_object().unwrap().clone();
    all.extend(options.as_object().unwrap().clone());
    fs::create_dir_all(folder.join("data")).unwrap();
    fs::write(folder.join("data/0.bin"), data).unwrap();
    fs::write(folder.join("options.json"), json!(all).to_string()).unwrap();
    let creature = input["startingCreature"].to_string();
    fs::write(folder.join("creature.json"), creature).unwrap();
}

fn program(folder: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_neat_ai"));
    command.current_dir(folder).args([
        "evolve",
        "--creature",
        "creature.json",
        "--data",
        "data",
        "--options",
        "options.json",
        "--result",
        "best.json",
    ]);
    command
}

fn run(folder: &Path) -> Output {
    program(folder).output().unwrap()
}

fn outcome(output: &Output) -> Value {
    let said = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{said}");
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn it_evolves_a_creature_with_its_settings() {
    let folder = TempDir::new().unwrap();
    let options = json!({"iterations": 3, "log": 1, "seed": 5, "mutation": ["ADD_NODE"]});
    prepare(folder.path(), &options);
    let output = run(folder.path());
    let first = outcome(&output);
    assert_eq!(first["generation"], 3);
    let said = String::from_utf8(output.stderr).unwrap();
    assert_eq!(said.matches("Generation ").count(), 3, "{said}");
    let best = fs::read_to_string(folder.path().join("best.json")).unwrap();
    Creature::from_json(&best).unwrap();
    let best: Value = serde_json::from_str(&best).unwrap();
    let mut tags = best["tags"].as_array().unwrap().iter();
    let score = tags.find(|tag| tag["name"] == "score").unwrap()["value"].clone();
    let score: f64 = score.as_str().unwrap().parse().unwrap();
    assert_eq!(Some(score), first["score"].as_f64());

    // The seed makes it go the same way again.
    let again = outcome(&run(folder.path()));
    assert_eq!(again["score"], first["score"]);
}

#[test]
fn it_says_no_more_than_its_log_level() {
    let folder = TempDir::new().unwrap();
    let options = json!({"iterations": 1, "log": 1, "logLevel": "none"});
    prepare(folder.path(), &options);
    let output = run(folder.path());
    outcome(&output);
    assert_eq!(String::from_utf8(output.stderr).unwrap(), "");
}

#[test]
fn it_says_what_is_wrong() {
    let wrong = |options: Value| {
        let folder = TempDir::new().unwrap();
        prepare(folder.path(), &options);
        let output = run(folder.path());
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert!(!folder.path().join("best.json").exists());
        String::from_utf8(output.stderr).unwrap()
    };
    let unknown = wrong(json!({"mutation": ["ADD_NOISE"]}));
    assert!(unknown.contains("ADD_NOISE"), "{unknown}");
    let budget = wrong(json!({"squashBudget": {"allowedSquashes": ["TANH"]}}));
    assert!(budget.contains("squashBudget.allowedSquashes"), "{budget}");
    let size = wrong(json!({"populationSize": "many"}));
    assert!(size.contains("Population Size must be a number"), "{size}");

    let output = Command::new(env!("CARGO_BIN_EXE_neat_ai"))
        .arg("evolve")
        .output()
        .unwrap();
    let said = String::from_utf8(output.stderr).unwrap();
    assert!(said.contains("--creature is missing\n\nUsage: "), "{said}");
}

/// Kills a run after this many generations, whatever it does then, and starts another
/// one from what it left.
fn interrupted(generations: usize, more: &Value) {
    let folder = TempDir::new().unwrap();
    let mut options = json!({
        "iterations": 1_000_000, "log": 1, "creatureStore": "store", "checkpointEveryGeneration": true,
    });
    let all = options.as_object_mut().unwrap();
    all.extend(more.as_object().unwrap().clone());
    prepare(folder.path(), &options);
    let mut child = program(folder.path())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let said = BufReader::new(child.stderr.take().unwrap());
    let scores: Vec<f64> = said
        .lines()
        .map(Result::unwrap)
        .filter_map(|line| {
            let rest = line.split("Generation ").nth(1)?;
            let (_, rest) = rest.split_once(" score ")?;
            rest.split(' ').next()?.parse().ok()
        })
        .take(generations)
        .collect();
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(scores.len(), generations);

    let store = folder.path().join("store");
    let kept = checkpoint::load(&store).unwrap();
    assert_eq!(kept.damaged.len(), 0);
    assert!(!kept.creatures.is_empty());

    options["iterations"] = json!(1);
    prepare(folder.path(), &options);
    let outcome = outcome(&run(folder.path()));
    assert!(outcome["generation"].as_u64().unwrap() >= 1);
    // The line of a generation comes after its population is saved, so the last score
    // that was told is never lost.
    let last = scores[generations - 1];
    let score = outcome["score"].as_f64().unwrap();
    assert!(score >= last, "{score} after {last}");
}

#[test]
fn a_run_that_was_killed_goes_on_from_its_last_generation() {
    interrupted(1, &json!({}));
    interrupted(4, &json!({}));
}

#[test]
fn a_run_that_was_killed_while_it_trained_goes_on_too() {
    let more = json!({"trainPerGen": 2, "costName": "MSE"});
    interrupted(3, &more);
}
