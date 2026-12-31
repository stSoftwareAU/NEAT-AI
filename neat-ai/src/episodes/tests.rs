use super::*;
use crate::error::Error;

/// It shows its number, and a step may do anything.
struct Scripted<F> {
    shows: usize,
    max_steps: u32,
    time_limit: Duration,
    step: F,
}

fn scripted<F>(step: F) -> Scripted<F>
where
    F: FnMut(&[f32], &mut [f32]) -> Result<Step, Fault> + Send,
{
    Scripted {
        shows: 1,
        max_steps: 6,
        time_limit: Duration::from_mins(1),
        step,
    }
}

impl<F: FnMut(&[f32], &mut [f32]) -> Result<Step, Fault> + Send> Environment for Scripted<F> {
    fn observation_len(&self) -> usize {
        self.shows
    }

    fn reset(&mut self, seed: u32, observation: &mut [f32]) -> Result<(), Fault> {
        assert!(observation.iter().all(|number| *number == 0.0));
        observation[0] = seed as f32;
        Ok(())
    }

    fn step(&mut self, output: &[f32], observation: &mut [f32]) -> Result<Step, Fault> {
        (self.step)(output, observation)
    }

    fn max_steps(&self) -> u32 {
        self.max_steps
    }

    fn time_limit(&self) -> Duration {
        self.time_limit
    }
}

const fn worth(reward: f64, terminated: bool) -> Step {
    Step { reward, terminated }
}

/// Adds what it sees to what it did last.
fn adder() -> Creature {
    Creature::from_json(
        r#"{"input": 1, "output": 1, "forwardOnly": false,
            "neurons": [
                {"type": "hidden", "uuid": "sum", "bias": 0, "squash": "IDENTITY"},
                {"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}],
            "synapses": [
                {"fromUUID": "input-0", "toUUID": "sum", "weight": 1},
                {"fromUUID": "sum", "toUUID": "sum", "weight": 1},
                {"fromUUID": "sum", "toUUID": "output-0", "weight": 1}]}"#,
    )
    .unwrap()
}

#[test]
fn an_episode_adds_its_rewards_up_until_it_is_over() {
    let mut left = 3;
    let mut environment = scripted(move |_, _| {
        left -= 1;
        Ok(worth(0.5, left == 0))
    });
    let episode = play(&mut environment, &adder(), 1).unwrap();
    let trial = Trial {
        reward: 1.5,
        steps: 3,
    };
    assert_eq!((episode.trial, episode.end), (trial, End::Terminated));
}

#[test]
fn an_episode_that_never_ends_is_cut_short() {
    let mut environment = scripted(|_, _| Ok(worth(1.0, false)));
    let episode = play(&mut environment, &adder(), 1).unwrap();
    assert_eq!((episode.trial.steps, episode.end), (6, End::MaxSteps));

    // Its last step may still be the end.
    let mut left = 6;
    let mut environment = scripted(move |_, _| {
        left -= 1;
        Ok(worth(1.0, left == 0))
    });
    let episode = play(&mut environment, &adder(), 1).unwrap();
    assert_eq!((episode.trial.steps, episode.end), (6, End::Terminated));

    let mut environment = scripted(|_, _| {
        std::thread::sleep(Duration::from_millis(5));
        Ok(worth(1.0, false))
    });
    environment.time_limit = Duration::from_millis(1);
    let episode = play(&mut environment, &adder(), 1).unwrap();
    assert_eq!((episode.trial.steps, episode.end), (1, End::TimeLimit));
    assert!(episode.elapsed >= Duration::from_millis(5));
}

#[test]
fn a_creature_remembers_within_an_episode_and_not_beyond() {
    let creature = adder();
    let mut network = compile_creature(creature.structure()).unwrap();
    let mut buffers = Buffers::of(&creature);
    let mut seen = Vec::new();
    for _ in 0..2 {
        let outputs = std::sync::Mutex::new(Vec::new());
        let mut environment = scripted(|output, observation| {
            let mut outputs = outputs.lock().unwrap();
            outputs.push(output[0]);
            observation[0] = 1.0;
            Ok(worth(0.0, outputs.len() == 3))
        });
        play_on(&mut environment, &mut network, &mut buffers, 1, &|| true).unwrap();
        seen.push(outputs.into_inner().unwrap());
    }
    assert_eq!(seen, [[1.0, 2.0, 3.0], [1.0, 2.0, 3.0]]);
}

#[test]
fn what_is_no_number_makes_the_creature_of_no_use() {
    let mut environment = scripted(|_, observation| {
        observation[0] = f32::NAN;
        Ok(worth(9.0, false))
    });
    let episode = play(&mut environment, &adder(), 1).unwrap();
    assert_eq!(episode.end, End::NotFinite);
    assert_eq!(
        (episode.trial.reward, episode.trial.steps),
        (f64::NEG_INFINITY, 1)
    );
}

#[test]
fn an_episode_stops_when_nobody_waits_for_it() {
    let asked = std::cell::Cell::new(0);
    let go_on = || {
        asked.set(asked.get() + 1);
        asked.get() < 3
    };
    let creature = adder();
    let mut network = compile_creature(creature.structure()).unwrap();
    let mut environment = scripted(|_, _| Ok(worth(1.0, false)));
    let mut buffers = Buffers::of(&creature);
    let episode = play_on(&mut environment, &mut network, &mut buffers, 1, &go_on).unwrap();
    assert_eq!((episode.trial.steps, episode.end), (2, End::Stopped));
}

#[test]
fn an_environment_that_cannot_be_used_is_refused() {
    let refusal = |change: fn(&mut Scripted<fn(&[f32], &mut [f32]) -> Result<Step, Fault>>)| {
        let mut environment =
            scripted((|_, _| Ok(worth(0.0, true))) as fn(&[f32], &mut [f32]) -> _);
        change(&mut environment);
        match play(&mut environment, &adder(), 1).unwrap_err() {
            Error::Invalid(why) => why,
            other => panic!("{other:?}"),
        }
    };
    assert!(refusal(|it| it.shows = 0).contains("its observations have no numbers"));
    let sizes = refusal(|it| it.shows = 3);
    assert!(
        sizes.contains("have 3 numbers, and the creature has 1 inputs"),
        "{sizes}"
    );
    assert!(refusal(|it| it.max_steps = 0).contains("may not have any steps"));
    assert!(refusal(|it| it.time_limit = Duration::ZERO).contains("may not take any time"));

    let mut environment = scripted(|_, _| Err("the motor is stuck".into()));
    let failure = play(&mut environment, &adder(), 1).unwrap_err().to_string();
    assert!(
        failure.contains("the environment failed: the motor is stuck"),
        "{failure}"
    );
}

#[test]
fn each_generation_has_seeds_of_its_own() {
    let seeds = Seeds {
        count: 3,
        base: 42,
        fixed: false,
    };
    // The TypeScript package gave these until this took over (NEAT-AI#4508).
    assert_eq!(seeds.of(1), [3_712_240_066, 2_683_821_388, 1_474_260_931]);
    assert_eq!(seeds.of(2), [1_732_903_491, 2_761_364_035, 3_970_903_516]);
    assert_eq!(Seeds { count: 1, ..seeds }.of(1), [3_712_240_066]);
    let fixed = Seeds {
        fixed: true,
        ..seeds
    };
    assert_eq!(fixed.of(1), [142_593_372, 1_171_084_067, 2_199_579_555]);
    assert_eq!(fixed.of(9), fixed.of(1));
    let largest = Seeds {
        count: 1,
        base: u32::MAX,
        fixed: false,
    };
    assert_eq!(largest.of(1000), [654_761_635]);

    let far = Seeds {
        count: 100,
        ..seeds
    };
    let mut all: Vec<_> = (1..=100)
        .flat_map(|generation| far.of(generation))
        .collect();
    all.sort_unstable();
    all.dedup();
    assert!(all.len() > 9_990, "{} of 10,000 differ", all.len());
}
