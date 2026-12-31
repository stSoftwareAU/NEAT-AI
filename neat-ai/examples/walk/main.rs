//! Evolves a creature that finds its way home by walking, without any training data.
//!
//! ```sh
//! cargo run --release --example walk
//! ```

mod environment;

use std::error::Error;

use neat_ai::episodes::{Player, play};
use neat_ai::evolve::events::{Happening, Note};
use neat_ai::evolve::{Judge, Setup, evolve};
use neat_ai::neat_core::Creature;

use environment::Walk;

/// It has an input for each number that the walk shows, and does nothing yet.
const FIRST: &str = r#"{
    "input": 2,
    "output": 1,
    "neurons": [{"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}],
    "synapses": [{"fromUUID": "input-0", "toUUID": "output-0", "weight": 0}]
}"#;

const OPTIONS: &str = r#"{
    "seed": 1,
    "iterations": 50,
    "populationSize": 50,
    "episodesPerCreature": 5,
    "statistics": true
}"#;

fn main() -> Result<(), Box<dyn Error>> {
    let judge = Judge::Episodes(Player::of(Walk::default));
    let setup = Setup::new(OPTIONS.parse()?, judge);
    let first = Creature::from_json(FIRST)?;
    let ended = evolve(setup, first, Vec::new(), |note| {
        if let Note::Event(event) = note
            && let Happening::EvolverlMilestone(milestone) = event.what
        {
            println!(
                "Generation {}: a mean reward of {:.3}, in {:.1} steps",
                milestone.generation, milestone.best_score, milestone.mean_episode_steps
            );
        }
    })?;
    ended.result?;
    let (best, _) = ended.best.ok_or("no generation was complete")?;
    let walked = play(&mut Walk::default(), &best, 12345)?;
    println!(
        "The best creature then took {} steps on a walk that it did not know: {:?}",
        walked.trial.steps, walked.end
    );
    Ok(())
}
