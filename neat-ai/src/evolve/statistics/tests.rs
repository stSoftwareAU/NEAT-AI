use super::*;

fn points(scores: &[f64]) -> Vec<Point> {
    let point = |(at, &score): (usize, &f64)| Point {
        generation: at as u32 + 1,
        time_ms: at as f64 * 10.0,
        scored_count: at * 5,
        score,
    };
    scores.iter().enumerate().map(point).collect()
}

#[test]
fn a_milestone_is_the_first_score_that_has_that_much_of_the_improvement() {
    let improvement = Improvement::of(&points(&[-1.0, -0.4, -0.2, 0.0]));
    let generations: Vec<_> = improvement
        .milestones
        .iter()
        .map(|at| (at.fraction, at.point.generation))
        .collect();
    assert_eq!(generations, [(0.25, 2), (0.5, 2), (0.75, 3), (0.9, 4)]);
    assert_eq!(improvement.total_improvement, 1.0);
}

#[test]
fn a_run_that_improved_nothing_has_no_milestones() {
    assert_eq!(Improvement::of(&[]), Improvement::default());
    let improvement = Improvement::of(&points(&[-0.5]));
    assert_eq!(improvement.final_score, -0.5);
    assert!(improvement.milestones.is_empty());
}

#[test]
fn a_milestone_is_one_flat_object() {
    let improvement = Improvement::of(&points(&[0.0, 1.0]));
    let json = serde_json::to_value(&improvement.milestones[3]).unwrap();
    let expected = r#"{"fraction":0.9,"generation":2,"timeMs":10.0,"scoredCount":5,"score":1.0}"#;
    assert_eq!(
        json,
        serde_json::from_str::<serde_json::Value>(expected).unwrap()
    );
}

#[test]
fn the_rest_of_a_run_is_what_no_phase_took() {
    let phases = Phases {
        fitness_ms: 30.0,
        breeding_ms: 20.0,
        checkpoint_write_ms: Some(5.0),
        ..Phases::default()
    };
    let mut totals = PhaseTotals::default();
    totals.add(&phases);
    totals.add(&phases);
    let run = totals.of_run(150.0);
    assert_eq!((run.generations, run.checkpoint_write_ms), (2, 10.0));
    assert_eq!((run.total_ms, run.other_ms), (150.0, 40.0));
    // Clocks differ a little.
    assert_eq!(totals.of_run(100.0).other_ms, 0.0);
}

#[test]
fn tasks_wait_when_there_are_more_than_threads() {
    let phases = Phases {
        fitness_ms: 40.0,
        total_ms: 100.0,
        ..Phases::default()
    };
    let fast = Work {
        threads: 2,
        busy_ms: 120.0,
        depth: 8,
    };
    let heavy = Work {
        threads: 1,
        busy_ms: 130.0,
        depth: 1,
    };
    let throughput = Throughput::of(&phases, fast, heavy, 8);
    assert_eq!(throughput.non_fitness_ms, 60.0);
    assert_eq!(throughput.generations_per_hour, 36_000.0);
    assert_eq!(
        (throughput.fast_idle_ms, throughput.fast_wait_ms),
        (80.0, 45.0)
    );
    assert_eq!(
        (throughput.heavy_idle_ms, throughput.heavy_wait_ms),
        (0.0, 0.0)
    );
    assert_eq!(throughput.creatures_per_sec, 200.0);
}

#[test]
fn a_generation_that_took_no_time_has_no_rate() {
    let throughput = Throughput::of(&Phases::default(), Work::default(), Work::default(), 3);
    assert_eq!(throughput.generations_per_hour, 0.0);
    assert_eq!(throughput.creatures_per_sec, 0.0);
}
