use super::*;

const START: f64 = 1_000_000_000_000.0;

/// The deadlines of a run of so many `minutes`, in minutes from its start.
fn deadlines(minutes: f64, factor: f64) -> [f64; 4] {
    let deadlines = Deadlines::of(START, minutes, factor).expect("deadlines");
    let Deadlines {
        end,
        overrun,
        hard,
        first_generation,
    } = deadlines;
    [end, overrun, hard, first_generation].map(|point| (point - START) / MINUTE)
}

#[test]
fn a_run_has_as_much_grace_as_time_but_no_more_than_a_quarter_of_an_hour() {
    for (minutes, expected) in [
        (0.5, [1.0, 1.0, 1.5, 3.5]),
        (1.0, [1.0, 1.0, 2.0, 6.0]),
        (2.0, [2.0, 2.0, 4.0, 12.0]),
        (5.0, [5.0, 5.0, 10.0, 30.0]),
        (15.0, [15.0, 15.0, 30.0, 90.0]),
        (45.0, [45.0, 45.0, 60.0, 120.0]),
        (60.0, [60.0, 60.0, 75.0, 135.0]),
        (120.0, [120.0, 120.0, 135.0, 195.0]),
    ] {
        assert_eq!(deadlines(minutes, 1.0), expected, "{minutes} minutes");
    }
}

#[test]
fn a_run_with_no_time_set_has_no_deadline() {
    for minutes in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(Deadlines::of(START, minutes, 1.0), None, "{minutes}");
    }
}

#[test]
fn the_factor_moves_only_the_last_start_of_a_generation() {
    assert_eq!(deadlines(1.0, 2.0), [1.0, 2.0, 2.0, 6.0]);
    for unusable in [0.0, -2.0, f64::NAN, f64::INFINITY] {
        assert_eq!(deadlines(1.0, unusable), deadlines(1.0, 1.0), "{unusable}");
    }
}

#[test]
fn less_than_half_a_minute_is_nothing_left() {
    let left = |seconds: f64| Allowance::left(START, Some(START + seconds * 1000.0));
    assert_eq!(left(600.0), Allowance::Minutes(10.0));
    assert_eq!(left(90.0), Allowance::Minutes(2.0));
    assert_eq!(left(30.0), Allowance::Minutes(1.0));
    assert_eq!(left(29.0), Allowance::Spent);
    assert_eq!(left(0.0), Allowance::Spent);
    assert_eq!(left(-600.0), Allowance::Spent);
    assert_eq!(Allowance::left(START, None), Allowance::Unlimited);
}

#[test]
fn a_cap_shortens_a_task_and_never_gives_it_more() {
    use Allowance::{Minutes, Spent, Unlimited};
    for (left, cap, expected) in [
        (Minutes(180.0), 3.0, Minutes(3.0)),
        (Minutes(2.0), 5.0, Minutes(2.0)),
        (Minutes(180.0), 0.0, Minutes(180.0)),
        (Minutes(180.0), f64::NAN, Minutes(180.0)),
        // A part of a minute counts as a whole one.
        (Minutes(180.0), 0.5, Minutes(1.0)),
        (Minutes(180.0), 2.4, Minutes(3.0)),
        (Unlimited, 5.0, Minutes(5.0)),
        (Unlimited, 0.0, Unlimited),
        (Spent, 5.0, Spent),
    ] {
        assert_eq!(left.at_most(cap), expected, "{left:?} with a cap of {cap}");
    }
}

#[test]
fn a_task_stops_at_the_first_of_its_deadlines() {
    let [soon, late] = [30.0, 240.0].map(|seconds| START + seconds * 1000.0);
    let minutes = Allowance::Minutes(2.0);
    let own = START + 120_000.0;
    assert_eq!(minutes.deadline(START, []), Some(own));
    assert_eq!(minutes.deadline(START, [late]), Some(own));
    assert_eq!(minutes.deadline(START, [late, soon]), Some(soon));
    assert_eq!(Allowance::Unlimited.deadline(START, [late]), Some(late));
    assert_eq!(Allowance::Unlimited.deadline(START, []), None);
}

#[test]
fn training_takes_at_least_a_second() {
    let worth = |left: f64| is_worth_training(START, Some(START + left));
    assert!(worth(1000.0));
    for left in [999.0, 93.0, 0.0, -250.0] {
        assert!(!worth(left), "{left} ms");
    }
    assert!(is_worth_training(START, None));
}

#[test]
fn a_task_is_overdue_only_once_the_grace_has_passed() {
    let overdue = |late: f64| is_overdue(START + late, Some(START), 30_000.0);
    assert!(!overdue(0.0));
    assert!(!overdue(30_000.0));
    assert!(overdue(30_001.0));
    assert!(!is_overdue(START, None, 30_000.0));
}

fn generation([elitists, trained, fine_tuned, bred, dna]: [usize; 5]) -> Generation {
    Generation {
        elitists,
        trained,
        fine_tuned,
        bred,
        dna,
    }
}

#[test]
fn a_generation_gives_up_children_first_and_elitists_never() {
    let full = [2, 3, 4, 5, 6];
    for (most, expected) in [
        (100, full),
        (20, full),
        (19, [2, 3, 4, 4, 6]),
        (15, [2, 3, 4, 0, 6]),
        (14, [2, 2, 4, 0, 6]),
        (12, [2, 0, 4, 0, 6]),
        (11, [2, 0, 3, 0, 6]),
        (8, [2, 0, 0, 0, 6]),
        (3, [2, 0, 0, 0, 1]),
        (2, [2, 0, 0, 0, 0]),
        (0, [2, 0, 0, 0, 0]),
    ] {
        let kept = generation(full).within(most);
        assert_eq!(kept, generation(expected), "at most {most}");
    }
}
