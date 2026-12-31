use super::*;

fn environment(variables: &[(&str, &str)]) -> Environment {
    let owned = |&(name, value): &(&str, &str)| (name.to_owned(), value.to_owned());
    variables.iter().map(owned).collect()
}

#[test]
fn recording_takes_longer_for_a_larger_creature() {
    let smallest = for_size(3, 2);
    assert!((0.5..5.0).contains(&smallest), "{smallest}");
    assert_eq!(for_size(0, 0), 0.5);
    assert_eq!(for_size(10_000, 100_000), 10.0);
    assert_eq!(for_size(1_000, 10_000), 10.0);
    assert!(for_size(100, 500) > for_size(5, 4));
    assert!(for_size(20, 200) > for_size(20, 10));
    assert!(for_size(50, 20) > for_size(5, 20));
}

#[test]
fn recording_takes_ever_less_longer() {
    let times = [(10, 20), (20, 40), (40, 80)].map(|(n, s)| for_size(n, s));
    assert!(times[1] < 2.0 * times[0], "{times:?}");
    assert!(times[2] < 2.0 * times[1], "{times:?}");
}

/// What `minutes` come to when nothing cuts them, as recording and analysis.
fn divided(minutes: f64, recording: f64, analysis: f64) -> (f64, f64) {
    let parts = Budget::of(minutes, None).divide(recording, analysis);
    (parts.recording, parts.analysis)
}

#[test]
fn both_steps_fit_into_the_budget() {
    // With time to spare, each has the most that it may take.
    assert_eq!(divided(60.0, 5.0, 10.0), (5.0, 10.0));
    assert_eq!(divided(60.0, 3.0, 10.0), (3.0, 10.0));
    // Recording goes first, but leaves something to analyse in.
    assert_eq!(divided(9.0, 5.0, 10.0), (5.0, 4.0));
    assert_eq!(divided(2.0, 5.0, 10.0), (1.5, 0.5));
    assert_eq!(divided(1.0, 5.0, 10.0), (0.5, 0.5));
}

#[test]
fn less_than_a_minute_is_halved() {
    assert_eq!(divided(0.6, 5.0, 10.0), (0.3, 0.3));
    assert_eq!(divided(0.6, 0.1, 10.0), (0.1, 0.5));
}

#[test]
fn no_budget_gives_no_time() {
    assert_eq!(divided(0.0, 5.0, 10.0), (0.0, 0.0));
    assert_eq!(divided(-5.0, -1.0, -3.0), (0.0, 0.0));
}

const NOW: f64 = 1_000_000_000.0;

fn left(variables: &[(&str, &str)]) -> Option<f64> {
    left_of_task(&environment(variables), NOW)
}

#[test]
fn a_task_ends_when_the_environment_says_so() {
    let limit = (TASK_LIMIT, "10800");
    assert_eq!(left(&[(TASK_DEADLINE, "1000600"), limit]), Some(10.0));
    assert_eq!(left(&[(TASK_DEADLINE, "1000300")]), Some(5.0));
    assert_eq!(left(&[(TASK_DEADLINE, " 1000300 ")]), Some(5.0));
    // It gets no longer than its limit.
    let limited = [(TASK_DEADLINE, "1010000"), (TASK_LIMIT, "120")];
    assert_eq!(left(&limited), Some(2.0));
    // One that is over has nothing left.
    assert_eq!(left(&[(TASK_DEADLINE, "500"), limit]), Some(0.0));
}

#[test]
fn without_a_deadline_nobody_knows_what_is_left() {
    assert_eq!(left(&[]), None);
    assert_eq!(left(&[(TASK_DEADLINE, ""), (TASK_LIMIT, "")]), None);
    assert_eq!(left(&[(TASK_LIMIT, "10800")]), None);
    for text in [
        "soon",
        "-5",
        "+5",
        "1e9",
        "0",
        "1000600.5",
        "99999999999999999999",
    ] {
        assert_eq!(left(&[(TASK_DEADLINE, text)]), None, "{text}");
    }
}

#[test]
fn a_task_only_ever_cuts_what_the_run_gives() {
    let budget = |given, left| {
        let Budget { minutes, is_cut } = Budget::of(given, left);
        (minutes, is_cut)
    };
    assert_eq!(budget(4.0, None), (4.0, false));
    assert_eq!(budget(4.0, Some(180.0)), (4.0, false));
    assert_eq!(budget(4.0, Some(4.0)), (4.0, false));
    assert_eq!(budget(4.0, Some(2.0)), (2.0, true));
    assert_eq!(budget(4.0, Some(0.0)), (0.0, true));
    assert_eq!(budget(-5.0, None), (0.0, false));
}
