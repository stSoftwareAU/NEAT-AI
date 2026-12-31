//! Creatures that learn by playing, from outside: what they get for an episode and how
//! a whole run goes, held to what the TypeScript package made of it (NEAT-AI#4508).
//!
//! `test/fixtures/evolution/episodes/walk.json` was written by the TypeScript code while
//! it still did this work.

#[path = "../examples/walk/environment.rs"]
mod environment;

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use environment::Walk;
use neat_ai::episodes::{End, Environment, Fault, Player, Step, play};
use neat_ai::evolve::events::{Happening, Milestone, Note, Played};
use neat_ai::evolve::{Ended, Evolution, Judge, Setup};
use neat_ai::options::Value;
use neat_core::Creature;
use serde_json::json;

static RECORDED: LazyLock<serde_json::Value> = LazyLock::new(|| {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test/fixtures/evolution/episodes/walk.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
});

fn creature(json: &serde_json::Value) -> Creature {
    Creature::from_json(&json.to_string()).unwrap()
}

/// Whether they say the same. The library works a squash out with the mathematics of the
/// machine, and the package did with those of WebAssembly, so the last digits of a number
/// may differ.
fn alike(got: &serde_json::Value, recorded: &serde_json::Value) -> bool {
    use serde_json::Value::{Array, Number, Object};
    match (got, recorded) {
        (Number(got), Number(recorded)) => {
            let (got, recorded) = (got.as_f64().unwrap(), recorded.as_f64().unwrap());
            (got - recorded).abs() <= recorded.abs() * 1e-6
        }
        (Array(got), Array(recorded)) => {
            got.len() == recorded.len() && got.iter().zip(recorded).all(|(a, b)| alike(a, b))
        }
        (Object(got), Object(recorded)) => {
            got.len() == recorded.len()
                && got.iter().all(|(name, value)| {
                    let recorded = recorded.get(name);
                    recorded.is_some_and(|recorded| alike(value, recorded))
                })
        }
        _ => got == recorded,
    }
}

/// The recorded run with some more options.
fn started(player: Player, more: serde_json::Value) -> Evolution {
    let run = &RECORDED["run"];
    let mut options = run["options"].as_object().unwrap().clone();
    options.extend(more.as_object().unwrap().clone());
    let options = serde_json::Value::Object(options).to_string();
    let options = Value::from_json(&neat_core::JsonValue::parse(&options).unwrap());
    let setup = Setup::new(options, Judge::Episodes(player));
    Evolution::start(setup, creature(&run["creature"]), Vec::new()).unwrap()
}

#[derive(Default)]
struct Told {
    trials: Vec<Played>,
    milestones: Vec<Milestone>,
    generations: u32,
}

fn read(run: &Evolution) -> (Told, Ended) {
    let start = Instant::now();
    let mut told = Told::default();
    while start.elapsed() < Duration::from_mins(2) {
        let (notes, ended) = run.next(Duration::from_secs(60), None);
        for note in notes {
            let Note::Event(event) = note else { continue };
            match event.what {
                Happening::EpisodeTrials(played) => told.trials.push(played),
                Happening::EvolverlMilestone(milestone) => told.milestones.push(milestone),
                Happening::GenerationComplete(_) => told.generations += 1,
                _ => {}
            }
        }
        if let Some(ended) = ended {
            return (told, ended);
        }
    }
    panic!("the run does not end")
}

#[test]
fn an_episode_is_worth_what_it_was() {
    let mut walk = Walk::default();
    for played in RECORDED["episodes"].as_array().unwrap() {
        let creature = creature(&played["creature"]);
        for expected in played["episodes"].as_array().unwrap() {
            let seed = expected["seed"].as_u64().unwrap() as u32;
            let episode = play(&mut walk, &creature, seed).unwrap();
            let got = json!({
                "seed": seed,
                "reward": episode.trial.reward,
                "steps": episode.trial.steps,
                "terminated": episode.end == End::Terminated,
            });
            let name = &played["name"];
            assert!(alike(&got, expected), "{name}: {got} is not {expected}");
        }
    }
}

#[test]
fn a_run_learns_what_it_did() {
    let expected = &RECORDED["run"];
    for threads in [1, 4] {
        let run = started(Player::of(Walk::default), json!({"threads": threads}));
        let (told, ended) = read(&run);
        let mut milestones = serde_json::to_value(&told.milestones).unwrap();
        for milestone in milestones.as_array_mut().unwrap() {
            let ms = milestone
                .as_object_mut()
                .unwrap()
                .remove("generationWallClockMs");
            assert!(ms.unwrap().as_f64().unwrap() >= 0.0);
        }
        let wanted = &expected["milestones"];
        assert!(alike(&milestones, wanted), "{milestones} is not {wanted}");

        let of_generation = |generation: u32| {
            let trials = told
                .trials
                .iter()
                .filter(|one| one.generation == generation);
            serde_json::to_value(trials.collect::<Vec<_>>()).unwrap()
        };
        let recorded = expected["trials"].as_array().unwrap();
        for generation in [1, 2, 12] {
            let wanted = recorded
                .iter()
                .filter(|one| one["generation"] == generation);
            let wanted: Vec<_> = wanted.cloned().collect();
            let (got, wanted) = (of_generation(generation), json!(wanted));
            assert!(alike(&got, &wanted), "{got} is not {wanted}");
        }

        let outcome = ended.result.unwrap();
        let got = json!({
            "error": outcome.error, "score": outcome.score, "generation": outcome.generation,
        });
        let wanted = &expected["outcome"];
        assert!(alike(&got, wanted), "{got} is not {wanted}");
        let (best, score) = ended.best.unwrap();
        assert_eq!(score, outcome.score);
        let tag = best
            .tags()
            .get("meanReward")
            .unwrap()
            .parse::<f64>()
            .unwrap();
        assert_eq!(tag, -outcome.error);
    }
}

#[test]
fn a_run_without_a_seed_plays_other_episodes() {
    let rewards = || {
        let options = json!({"seed": null, "iterations": 1});
        let (told, _) = read(&started(Player::of(Walk::default), options));
        told.trials[0].trial_rewards.clone()
    };
    let first = rewards();
    std::thread::sleep(Duration::from_millis(5));
    assert_ne!(rewards(), first);
}

/// A walk that goes wrong after some steps of all walks together.
struct Fragile {
    walk: Walk,
    left: Arc<AtomicU32>,
}

impl Environment for Fragile {
    fn observation_len(&self) -> usize {
        self.walk.observation_len()
    }

    fn reset(&mut self, seed: u32, observation: &mut [f32]) -> Result<(), Fault> {
        self.walk.reset(seed, observation)
    }

    fn step(&mut self, output: &[f32], observation: &mut [f32]) -> Result<Step, Fault> {
        let spare = self
            .left
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |left| {
                left.checked_sub(1)
            });
        spare.map_err(|_| "the ground gave way")?;
        self.walk.step(output, observation)
    }

    fn max_steps(&self) -> u32 {
        self.walk.max_steps()
    }
}

#[test]
fn a_run_whose_environment_fails_keeps_its_best_creature_and_can_go_on_from_it() {
    let folder = tempfile::TempDir::new().unwrap();
    let store = json!({"creatureStore": folder.path(), "checkpointEveryGeneration": true});
    let left = Arc::new(AtomicU32::new(4_000));
    let player = Player::of(move || Fragile {
        walk: Walk::default(),
        left: Arc::clone(&left),
    });
    let (told, ended) = read(&started(player, store));
    let failure = ended.result.unwrap_err().to_string();
    assert!(failure.contains("the ground gave way"), "{failure}");
    let (_, score) = ended.best.unwrap();
    assert!((1..12).contains(&told.generations), "{}", told.generations);
    // The last generation has no milestone of its own, because the run did not end well.
    assert!(told.milestones.iter().all(|it| it.generation != 12));

    let kept = neat_ai::checkpoint::load(folder.path()).unwrap();
    let kept = kept.creatures.into_iter().map(|(_, creature)| creature);
    let kept: Vec<_> = kept.collect();
    let scores = kept
        .iter()
        .filter_map(|it| it.tags().get("score")?.parse::<f64>().ok());
    let best = scores.fold(f64::NEG_INFINITY, f64::max);
    assert!((best - score).abs() < 1e-9, "{best} is not {score}");

    let run = &RECORDED["run"];
    let options = json!({"seed": 5, "iterations": 1, "populationSize": 12}).to_string();
    let options = Value::from_json(&neat_core::JsonValue::parse(&options).unwrap());
    let setup = Setup::new(options, Judge::Episodes(Player::of(Walk::default)));
    let again = Evolution::start(setup, creature(&run["creature"]), kept).unwrap();
    let (told, ended) = read(&again);
    assert_eq!((told.generations, ended.result.is_ok()), (1, true));
}
