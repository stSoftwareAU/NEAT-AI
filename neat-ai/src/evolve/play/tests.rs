use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::time::Duration;

use neat_core::JsonValue;

use super::*;
use crate::colour::Colours;
use crate::episodes::{Fault, Step};
use crate::evolve::events::Note;
use crate::evolve::member::tests::small;

/// It is worth the seed to play it. An odd one may be trouble.
#[derive(Default)]
struct Worth {
    seed: u32,
    trouble: Option<Trouble>,
}

#[derive(Clone, Copy, PartialEq)]
enum Trouble {
    Fails,
    Panics,
    NeverEnds,
}

impl Environment for Worth {
    fn observation_len(&self) -> usize {
        1
    }

    fn reset(&mut self, seed: u32, _: &mut [f32]) -> Result<(), Fault> {
        self.seed = seed;
        Ok(())
    }

    fn step(&mut self, _: &[f32], _: &mut [f32]) -> Result<Step, Fault> {
        let is_odd = self.seed % 2 == 1;
        match self.trouble {
            Some(Trouble::Fails) if is_odd => return Err("it is odd".into()),
            Some(Trouble::Panics) if is_odd => panic!("how odd"),
            _ => {}
        }
        Ok(Step {
            reward: f64::from(self.seed),
            terminated: self.trouble != Some(Trouble::NeverEnds),
        })
    }

    fn max_steps(&self) -> u32 {
        u32::MAX
    }
}

fn worth(trouble: Option<Trouble>) -> Player {
    Player::of(move || Worth { seed: 0, trouble })
}

fn episodes(player: Player, options: &str) -> Result<Episodes, Error> {
    let options = Value::from_json(&JsonValue::parse(options).unwrap());
    Episodes::new(player, &options, 7, &small(1.0))
}

fn ask(count: usize, seeds: &[u32]) -> Ask {
    let creature = |place: usize| (place.to_string().into(), Arc::new(small(place as f64)));
    Ask {
        generation: 3,
        creatures: (0..count).map(creature).collect(),
        seeds: seeds.to_vec(),
    }
}

#[test]
fn every_creature_plays_every_episode_on_any_number_of_threads() {
    for threads in [1, 3] {
        let made = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&made);
        let player = Player::of(move || {
            count.fetch_add(1, Ordering::Relaxed);
            Worth::default()
        });
        let episodes = episodes(player, "{}").unwrap();
        assert!(episodes.plays());
        for _ in 0..3 {
            let mut log = Log::default();
            let played = episodes.play(threads, &ask(20, &[2, 5]), &mut log, &|| true);
            let (verdicts, _) = played.unwrap().unwrap().unwrap();
            assert_eq!(verdicts.len(), 20);
            for verdict in verdicts {
                let rewards: Vec<_> = verdict.trials.iter().map(|trial| trial.reward).collect();
                assert_eq!(rewards, [2.0, 5.0]);
            }
        }
        // They are used again.
        assert!(made.load(Ordering::Relaxed) <= threads);
    }
}

#[test]
fn an_environment_that_fails_ends_it_all() {
    for (trouble, words) in [
        (Trouble::Fails, "the environment failed: it is odd"),
        (Trouble::Panics, "the environment panicked: how odd"),
    ] {
        let episodes = episodes(worth(Some(trouble)), "{}").unwrap();
        let mut log = Log::default();
        let played = episodes.play(2, &ask(50, &[2, 3]), &mut log, &|| true);
        let failure = played.unwrap().unwrap_err().to_string();
        assert!(failure.contains(words), "{failure}");
    }
}

#[test]
fn a_run_that_is_out_of_time_does_not_wait_for_an_episode() {
    let episodes = episodes(worth(Some(Trouble::NeverEnds)), "{}").unwrap();
    let left = AtomicU32::new(5);
    let go_on = || {
        left.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |left| {
            left.checked_sub(1)
        })
        .is_ok()
    };
    let start = Instant::now();
    let played = episodes.play(2, &ask(4, &[1]), &mut Log::default(), &go_on);
    assert!(played.unwrap().unwrap().is_none());
    assert!(start.elapsed() < Duration::from_secs(30));
}

#[test]
fn a_creature_that_cannot_be_activated_is_of_no_use() {
    let episodes = episodes(worth(None), "{}").unwrap();
    let mut asked = ask(2, &[2, 4]);
    let text = small(1.0).to_json().unwrap();
    let text = text.replacen("IDENTITY", "NOBODY_KNOWS", 1);
    let broken = Creature::from_json(&text).unwrap();
    asked.creatures[0].1 = Arc::new(broken);
    let mut log = Log::default();
    let played = episodes.play(1, &asked, &mut log, &|| true);
    let (verdicts, _) = played.unwrap().unwrap().unwrap();
    assert_eq!(verdicts[0].trials, [Trial::WORST; 2]);
    assert_eq!((verdicts[0].error, verdicts[1].error), (f64::INFINITY, 0.0));
    assert!(log.lines[0].text.contains("cannot be activated"));
}

#[test]
fn an_environment_for_other_creatures_is_refused_at_once() {
    let two = r#"{"input": 2, "output": 1,
        "neurons": [{"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}],
        "synapses": [{"fromUUID": "input-1", "toUUID": "output-0", "weight": 1}]}"#;
    let creature = Creature::from_json(two).unwrap();
    let refused = Episodes::new(worth(None), &Value::Undefined, 7, &creature);
    let refused = refused.unwrap_err().to_string();
    assert!(
        refused.contains("the environment cannot be used"),
        "{refused}"
    );
    let panics = Player::of(|| -> Worth { panic!("no simulator") });
    let refused = episodes(panics, "{}").unwrap_err().to_string();
    assert!(refused.contains("panicked: no simulator"), "{refused}");
    assert!(!episodes(Player::Caller, "{}").unwrap().plays());
}

#[test]
fn the_options_say_what_is_played() {
    let of = |options: &str| {
        let of = episodes(Player::Caller, options).unwrap();
        (of.seeds.count, of.seeds.fixed, of.statistics)
    };
    assert_eq!(of("{}"), (3, false, false));
    let all = r#"{"episodesPerCreature": 4.9, "fixedSeedSet": true, "statistics": true}"#;
    assert_eq!(of(all), (4, true, true));
    for few in ["0.5", "0", "-3"] {
        assert_eq!(of(&format!(r#"{{"episodesPerCreature": {few}}}"#)).0, 1);
    }
    let refused = episodes(Player::Caller, r#"{"episodesPerCreature": "many"}"#).unwrap_err();
    assert!(
        refused.to_string().contains("Episodes per creature"),
        "{refused}"
    );
}

#[test]
fn milestones_become_rarer() {
    let all: Vec<_> = (0..=100_000).filter(|&it| is_milestone(it)).collect();
    assert_eq!(
        all,
        [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 10_000, 100_000]
    );
}

#[test]
fn what_the_creatures_did_is_told() {
    let trials = |rewards: &[f64], steps| {
        let trials = rewards.iter().map(|&reward| Trial { reward, steps });
        Verdict::of_trials(trials.collect())
    };
    let verdicts = [
        trials(&[-1.0, -3.0], 10),
        trials(&[1.0, f64::NEG_INFINITY], 4),
        trials(&[2.0], 2),
    ];
    let notes = Notes::new(false, Colours(false));
    let steps = tell(5, ["a", "b", "c"].into_iter(), &verdicts, &notes);
    assert_eq!(steps, 30.0 / 5.0);
    let told = notes
        .read(Duration::ZERO)
        .into_iter()
        .map(|note| match note {
            Note::Event(event) => match event.what {
                Happening::EpisodeTrials(played) => played,
                other => panic!("{other:?}"),
            },
            other => panic!("{other:?}"),
        });
    let played = |creature: &str, rewards: &[f64], mean, spread, error| Played {
        generation: 5,
        creature_uuid: creature.to_owned(),
        trial_rewards: rewards.to_vec(),
        mean_reward: mean,
        std_reward: spread,
        error,
    };
    let expected = [
        played("a", &[-1.0, -3.0], -2.0, 1.0, 2.0),
        played("c", &[2.0], 2.0, 0.0, 0.0),
    ];
    assert_eq!(told.collect::<Vec<_>>(), expected);
    assert_eq!(tell(5, [].into_iter(), &[], &notes), 0.0);
}
