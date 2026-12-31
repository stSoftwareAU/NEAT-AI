//! Evolves a creature that learns XOR: its answer is 1 when just one of its two inputs is.
//!
//! ```sh
//! cargo run --release --example xor
//! ```

use std::error::Error;
use std::fs;
use std::path::Path;

use neat_ai::evolve::{Judge, Setup, evolve};
use neat_ai::neat_core::{Creature, TrainingRecord};
use neat_ai::random::Numbers;

/// The two inputs, and the answer to them.
const XOR: [([f32; 2], f32); 4] = [
    ([0.0, 0.0], 0.0),
    ([0.0, 1.0], 1.0),
    ([1.0, 0.0], 1.0),
    ([1.0, 1.0], 0.0),
];

const OPTIONS: &str = r#"{
    "seed": 42,
    "populationSize": 100,
    "targetError": 0.02,
    "iterations": 1000,
    "timeoutMinutes": 2,
    "discoverySampleRate": -1
}"#;

fn main() -> Result<(), Box<dyn Error>> {
    let file = std::env::temp_dir().join("neat-ai-xor.json");
    run(&file)?;
    println!("The creature is in {}", file.display());
    Ok(())
}

/// Evolves the creature, and saves it to `file`.
fn run(file: &Path) -> Result<(), Box<dyn Error>> {
    let numbers = Numbers::new(Some(42));
    let first = Creature::new(2, 1, &mut || numbers.next())?;
    let records = XOR.map(|(inputs, answer)| TrainingRecord {
        inputs: inputs.to_vec(),
        outputs: vec![answer],
    });

    let setup = Setup::new(OPTIONS.parse()?, Judge::Records(records.to_vec()));
    let ended = evolve(setup, first, Vec::new(), |_| ())?;
    let outcome = ended.result?;
    let (best, _) = ended.best.ok_or("no generation was complete")?;
    println!(
        "{} generations, and an error of {:?}",
        outcome.generation, outcome.error
    );

    fs::write(file, best.to_json()?)?;
    let saved = Creature::from_json(&fs::read_to_string(file)?)?;
    for (inputs, answer) in XOR {
        let given = saved.activate(&inputs)?[0];
        println!("{inputs:?} should give {answer}, and gives {given:.3}");
        if (given - answer).abs() >= 0.5 {
            return Err("it did not learn XOR".into());
        }
    }
    Ok(())
}

#[test]
fn it_learns_xor() {
    let file = std::env::temp_dir().join(format!("neat-ai-xor-{}.json", std::process::id()));
    let went = run(&file).map_err(|cause| cause.to_string());
    fs::remove_file(&file).expect("the creature was saved");
    assert_eq!(went, Ok(()));
}
