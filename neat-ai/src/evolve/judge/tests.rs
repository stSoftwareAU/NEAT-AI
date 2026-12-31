use super::*;
use crate::colour::Colours;
use crate::evolve::events::Note;
use crate::evolve::member::Member;
use crate::evolve::member::tests::small;

fn asked(generation: u32, count: usize) -> Ask {
    let name = |place: usize| (place.to_string().into(), Arc::new(small(place as f64)));
    Ask {
        generation,
        creatures: (0..count).map(name).collect(),
        seeds: Vec::new(),
    }
}

fn verdict(error: f64) -> Verdict {
    Verdict {
        error,
        ..Verdict::default()
    }
}

#[test]
fn the_caller_is_asked_once_and_the_run_waits() {
    let (hearing, notes) = (Hearing::default(), Notes::new(false, Colours(false)));
    std::thread::scope(|scope| {
        let run = scope.spawn(|| hearing.ask(asked(3, 2), &notes, &|| true));
        let read = notes.read(Duration::from_secs(60));
        let [Note::Ask(ask)] = &read[..] else {
            panic!("{read:?}")
        };
        assert_eq!((ask.generation, ask.creatures.len()), (3, 2));

        let verdicts = || vec![verdict(1.0), verdict(2.0)];
        assert!(
            !hearing.answer(2, verdicts()).unwrap(),
            "it is about an old one"
        );
        assert!(hearing.answer(3, vec![verdict(1.0)]).is_err());
        assert!(hearing.answer(3, verdicts()).unwrap());
        assert_eq!(run.join().unwrap().unwrap(), Some(verdicts()));
        assert!(
            !hearing.answer(3, verdicts()).unwrap(),
            "nobody waits for it"
        );
    });
}

#[test]
fn a_run_that_is_out_of_time_does_not_wait() {
    let (hearing, notes) = (Hearing::default(), Notes::new(false, Colours(false)));
    assert_eq!(hearing.ask(asked(1, 1), &notes, &|| false).unwrap(), None);
    assert!(!hearing.answer(1, vec![verdict(1.0)]).unwrap());
}

#[test]
fn a_caller_that_failed_is_not_asked_again() {
    let (hearing, notes) = (Hearing::default(), Notes::new(false, Colours(false)));
    hearing.fail("the simulator is gone");
    let failure = hearing.ask(asked(1, 1), &notes, &|| true).unwrap_err();
    assert!(failure.to_string().contains("the simulator is gone"));
    assert_eq!(notes.read(Duration::ZERO), []);
}

#[test]
fn an_error_that_cannot_be_used_gives_the_worst_score() {
    let members: Vec<_> = (0..4)
        .map(|place| Member::new(small(f64::from(place))))
        .collect();
    let entrants = members.iter().map(|member| Entrant {
        name: member.uuid(),
        creature: member.creature(),
    });
    let entrants: Vec<_> = entrants.collect();
    let errors = [0.5, f64::INFINITY, -1.0, f64::NAN];
    let mut log = Log::default();
    let scores = scores(&entrants, errors.map(verdict).into(), 8.0, 0.001, &mut log);
    let score = scores.creatures[0].score;
    assert!(score < 0.5 && score > 0.49, "{score}");
    for scored in &scores.creatures[1..] {
        assert_eq!(
            (scored.error, scored.score),
            (f64::INFINITY, f64::NEG_INFINITY)
        );
    }
    assert_eq!((scores.by_library, log.lines.len()), (1, 3));
    assert_eq!(scores.creatures[3].ms, 2.0);
}

#[test]
fn the_mean_reward_of_a_creature_makes_its_error() {
    let of = |rewards: &[f64]| {
        let trials = rewards.iter().map(|&reward| Trial { reward, steps: 1 });
        Verdict::of_trials(trials.collect())
    };
    let tags = |rewards: &str, mean: &str| {
        let tag = |name: &str, value: &str| (name.to_owned(), value.to_owned());
        vec![tag("trialRewards", rewards), tag("meanReward", mean)]
    };
    let bad = of(&[-1.0, -2.5, -4.0]);
    assert_eq!((bad.error, bad.tags), (2.5, tags("-1,-2.5,-4", "-2.5")));
    assert_eq!(bad.trials.len(), 3);
    for good in [&[3.0, -1.0][..], &[0.0]] {
        assert_eq!(of(good).error.to_bits(), 0.0_f64.to_bits(), "{good:?}");
    }
    for useless in [f64::NEG_INFINITY, f64::INFINITY, f64::NAN] {
        assert_eq!(of(&[5.0, useless]).error, f64::INFINITY);
    }
    assert_eq!(
        of(&[1.0, f64::NEG_INFINITY]).tags,
        tags("1,-Infinity", "-Infinity")
    );
}
