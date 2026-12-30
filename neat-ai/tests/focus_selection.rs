//! The choice of the neurons to look at, against recorded cases.
//!
//! The cases come from the TypeScript that this replaced. Its weights hardly
//! followed the errors, so the weights and the neurons chosen by them were
//! worked out again, outside this crate, when that was put right (#4588).

mod common;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use common::{cases, fields, given, number, text};
use jiff::Timestamp;
use neat_ai::Error;
use neat_ai::discovery::focus::{Focus, FocusSelection, Method};
use neat_ai::discovery::focus_trace::Trace;
use neat_ai::discovery::log::Level;
use neat_ai_discovery::parquet_format::write_records_to_parquet;
use neat_ai_discovery::types::DiscoverRecord;
use neat_core::{Creature, JsonObject, JsonValue};
use tempfile::TempDir;

/// No recording was there when the cases were recorded. The ranking does
/// without one.
const NO_RECORDING: &str = "no-recording.parquet";

fn recorded() -> Vec<JsonObject> {
    let cases = cases("focus-selection");
    items(&cases)
        .iter()
        .map(|case| fields(case).clone())
        .collect()
}

fn items(value: &JsonValue) -> &[JsonValue] {
    value.as_array().expect("a list")
}

fn numbers(value: &JsonValue) -> Vec<f64> {
    items(value).iter().map(|one| number(Some(one))).collect()
}

/// Chooses as in the recorded `case`, and uses up all of its draws.
fn choose(case: &JsonObject) -> Focus {
    let creature = case.get("creature").expect("a creature").to_string();
    let errors = fields(case.get("recordedErrors").expect("errors")).iter();
    let errors: HashMap<_, _> = errors
        .map(|(uuid, error)| (uuid, error.as_number().unwrap_or(f64::NAN)))
        .collect();
    let mut draws = numbers(case.get("draws").expect("draws")).into_iter();
    let focus = FocusSelection {
        creature: &Creature::from_json(&creature).expect("a creature"),
        recording: Path::new(NO_RECORDING),
        recorded_errors: &errors,
        tried: &HashSet::new(),
        count: number(case.get("count")) as usize,
        cost_of_growth: number(case.get("costOfGrowth")),
        random: &mut || draws.next().expect("no more draws than were recorded"),
    }
    .run()
    .expect("a choice");
    assert_eq!(
        draws.next(),
        None,
        "{} took fewer draws",
        text(case, "name")
    );
    focus
}

/// The impacts went from TypeScript's numbers to single precision and back.
#[track_caller]
fn assert_near(what: &str, made: f64, recorded: f64) {
    let near = (made - recorded).abs() <= recorded.abs() * 1e-6;
    assert!(near, "{what}: {made}, and it was {recorded}");
}

#[test]
fn chooses_the_recorded_neurons() {
    for case in recorded() {
        let name = text(&case, "name");
        let focus = choose(&case);
        let answer = fields(case.get("answer").expect("an answer"));
        let neurons = items(answer.get("neurons").expect("neurons"));
        let chosen = focus.chosen.iter();
        let chosen: Vec<_> = chosen
            .map(|&at| focus.viable[at].neuron_uuid.as_str())
            .collect();
        let expected: Vec<_> = neurons
            .iter()
            .map(|one| text(fields(one), "neuronUuid"))
            .collect();
        assert_eq!(chosen, expected, "{name}");
        let mode = match focus.method {
            Method::NoneViable | Method::All => "all",
            Method::Weighted => "weighted",
            Method::Random => "random",
        };
        assert_eq!(mode, text(answer, "mode"), "{name}");
        for (&at, neuron) in focus.chosen.iter().zip(neurons) {
            assert_near(
                name,
                focus.weights[at],
                number(fields(neuron).get("weight")),
            );
        }
        if let Some(total) = given(answer, "totalWeight") {
            assert_near(name, focus.total_weight(), number(Some(total)));
            assert_near(
                name,
                focus.concentration(),
                number(answer.get("weightConcentrationRatio")),
            );
        }
        assert!(focus.removals.is_empty(), "{name}");
    }
}

/// Every number and text of `recorded` is in `made`, in the same place.
#[track_caller]
fn assert_same(what: &str, made: &JsonValue, recorded: &JsonValue) {
    match (made, recorded) {
        (JsonValue::Number(made), JsonValue::Number(recorded)) => {
            assert_near(what, *made, *recorded);
        }
        (JsonValue::Array(made), JsonValue::Array(recorded)) => {
            assert_eq!(made.len(), recorded.len(), "{what}");
            for (at, (made, recorded)) in made.iter().zip(recorded).enumerate() {
                assert_same(&format!("{what}[{at}]"), made, recorded);
            }
        }
        (JsonValue::Object(made), JsonValue::Object(recorded)) => {
            let names = |object: &JsonObject| {
                let names = object.iter().map(|(name, _)| name.to_string());
                names.collect::<Vec<_>>()
            };
            assert_eq!(names(made), names(recorded), "{what}");
            for (name, recorded) in recorded.iter() {
                let made = made.get(name).expect("the same names");
                assert_same(&format!("{what}.{name}"), made, recorded);
            }
        }
        _ => assert_eq!(made, recorded, "{what}"),
    }
}

#[test]
fn writes_down_how_it_chose_as_recorded() {
    let mut written = 0;
    for case in recorded() {
        let Some(trace) = given(&case, "trace") else {
            continue;
        };
        let folder = TempDir::new().expect("a folder");
        let path = Trace {
            folder: folder.path(),
            discovery_id: "discovery",
            cost_of_growth: number(case.get("costOfGrowth")),
            retry: None,
            now: Timestamp::UNIX_EPOCH,
        }
        .write(&choose(&case))
        .expect("a file")
        .expect("some neurons were chosen");
        assert_eq!(path, folder.path().join("focus-selection.json"));

        let made = read(&path);
        assert_eq!(text(&made, "timestamp"), "1970-01-01T00:00:00Z");
        let mut recorded = JsonObject::default();
        for (name, value) in fields(trace).iter() {
            recorded.insert(name, value.clone());
            if name == "discoveryID" {
                let timestamp = made.get("timestamp").expect("a time").clone();
                recorded.insert("timestamp", timestamp);
            }
        }
        assert_same(
            text(&case, "name"),
            &JsonValue::Object(made),
            &JsonValue::Object(recorded),
        );
        written += 1;
    }
    assert_eq!(written, 5);
}

fn read(path: &Path) -> JsonObject {
    let text = fs::read_to_string(path).expect("the file");
    fields(&JsonValue::parse(&text).expect("JSON")).clone()
}

/// `hidden` neurons side by side, between one input and one output. The first
/// one hardly reaches the output.
fn creature(hidden: usize) -> Creature {
    let neurons = (0..hidden)
        .map(|at| format!(r#"{{"type":"hidden","uuid":"hidden-{at}","squash":"TANH","bias":0}},"#));
    let synapses = (0..hidden).map(|at| {
        let weight = if at == 0 { 1e-9 } else { 1.0 };
        format!(
            r#"{{"fromUUID":"input-0","toUUID":"hidden-{at}","weight":1}},
               {{"fromUUID":"hidden-{at}","toUUID":"output-0","weight":{weight}}}"#
        )
    });
    let creature = format!(
        r#"{{"input":1,"output":1,"neurons":[{}
            {{"type":"output","uuid":"output-0","squash":"IDENTITY","bias":0}}],
            "synapses":[{}]}}"#,
        neurons.collect::<String>(),
        synapses.collect::<Vec<_>>().join(",")
    );
    Creature::from_json(&creature).expect("a creature")
}

/// What a choice from [`creature`] is made with.
struct Ask<'a> {
    hidden: usize,
    recording: &'a Path,
    errors: &'a [(&'a str, f64)],
    tried: &'a [&'a str],
    count: usize,
    cost: f64,
    draws: &'a [f64],
}

impl Default for Ask<'_> {
    fn default() -> Self {
        Self {
            hidden: 4,
            recording: Path::new(NO_RECORDING),
            errors: &[],
            tried: &[],
            count: 2,
            cost: 0.001,
            draws: &[],
        }
    }
}

impl Ask<'_> {
    fn run(&self) -> Result<Focus, Error> {
        let mut draws = self.draws.iter().copied();
        FocusSelection {
            creature: &creature(self.hidden),
            recording: self.recording,
            recorded_errors: &self.errors.iter().copied().collect(),
            tried: &self.tried.iter().map(|uuid| uuid.to_string()).collect(),
            count: self.count,
            cost_of_growth: self.cost,
            random: &mut || draws.next().expect("another draw"),
        }
        .run()
    }

    fn focus(&self) -> Focus {
        self.run().expect("a choice")
    }
}

fn chosen(focus: &Focus) -> Vec<&str> {
    let mut chosen: Vec<_> = focus
        .chosen
        .iter()
        .map(|&at| focus.viable[at].neuron_uuid.as_str())
        .collect();
    chosen.sort_unstable();
    chosen
}

fn said(focus: &Focus, level: Level, words: &str) -> bool {
    let lines = focus.log.lines.iter();
    lines
        .filter(|line| line.level == level)
        .any(|line| line.text.contains(words))
}

#[test]
fn an_error_that_is_no_amount_counts_as_none() {
    let focus = Ask {
        errors: &[
            ("hidden-1", f64::NAN),
            ("hidden-2", f64::INFINITY),
            ("hidden-3", -5.0),
            ("output-0", 2.0),
        ],
        ..Ask::default()
    }
    .focus();
    assert_eq!(chosen(&focus), ["output-0"]);
}

#[test]
fn all_have_the_same_chance_when_none_has_a_weight() {
    let focus = Ask {
        cost: 0.0,
        draws: &[0.0; 4],
        ..Ask::default()
    }
    .focus();
    assert_eq!(focus.method, Method::Random);
    assert_eq!(focus.viable.len(), 5);
    assert_eq!(chosen(&focus).len(), 2);
    assert_ne!(focus.chosen[0], focus.chosen[1]);
    assert!(said(
        &focus,
        Level::Warn,
        "none of them has a recorded error"
    ));
    assert!(said(&focus, Level::Warn, "All have the same chance"));
}

/// The errors of the hidden neurons `1..=count`.
fn pool(count: usize, error: impl Fn(usize) -> f64) -> Vec<(String, f64)> {
    let neurons = 1..=count;
    neurons
        .map(|at| (format!("hidden-{at}"), error(at)))
        .collect()
}

fn concentration(errors: &[(String, f64)]) -> f64 {
    let errors: Vec<_> = errors
        .iter()
        .map(|(uuid, error)| (uuid.as_str(), *error))
        .collect();
    let focus = Ask {
        hidden: errors.len() + 1,
        errors: &errors,
        cost: 0.0,
        draws: &[0.1, 0.9],
        ..Ask::default()
    }
    .focus();
    assert_eq!(focus.method, Method::Weighted);
    focus.concentration()
}

#[test]
fn one_neuron_gets_few_of_the_draws_however_many_there_are() {
    for count in [49, 1672] {
        let share = concentration(&pool(count, |at| if at == 1 { 500.0 } else { 1.0 }));
        assert!(share < 0.5, "{count}: {share}");
    }
}

#[test]
fn equal_neurons_keep_equal_parts() {
    assert_near("a part", concentration(&pool(20, |_| 0.5)), 1.0 / 20.0);
}

#[test]
fn the_rest_is_filled_up_when_the_draw_keeps_coming_to_the_same_neuron() {
    // Only one has a weight. After the first draw, eleven are in vain, and the
    // last three put the others in some order.
    let focus = Ask {
        cost: 0.0,
        errors: &[("output-0", 2.0)],
        draws: &[0.5; 15],
        ..Ask::default()
    }
    .focus();
    assert_eq!(focus.method, Method::Weighted);
    assert_eq!(focus.viable[focus.chosen[0]].neuron_uuid, "output-0");
    assert_eq!(focus.chosen.len(), 2);
    assert_ne!(focus.chosen[0], focus.chosen[1]);
}

/// How often each of 20 neurons is chosen, the output first, when `count` are
/// chosen 2,000 times. Its error is `most`, and those of the others go up from 1 to 2.
fn times_chosen(most: f64, count: usize) -> Vec<usize> {
    let names: Vec<_> = (1..20).map(|at| format!("hidden-{at}")).collect();
    let others = names.iter().enumerate();
    let mut errors = vec![("output-0", most)];
    errors.extend(others.map(|(at, name)| (name.as_str(), 1.0 + at as f64 / 18.0)));
    let mut state = 4588_u32;
    let mut random = || {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        f64::from(state) / (f64::from(u32::MAX) + 1.0)
    };
    let creature = creature(20);
    let mut times = vec![0; errors.len()];
    for _ in 0..2_000 {
        let focus = FocusSelection {
            creature: &creature,
            recording: Path::new(NO_RECORDING),
            recorded_errors: &errors.iter().copied().collect(),
            tried: &HashSet::new(),
            count,
            cost_of_growth: 0.001,
            random: &mut random,
        }
        .run()
        .expect("a choice");
        assert_eq!(focus.method, Method::Weighted);
        for uuid in chosen(&focus) {
            let at = errors.iter().position(|(name, _)| *name == uuid);
            times[at.expect("one with an error")] += 1;
        }
    }
    times
}

#[test]
fn a_neuron_with_more_error_is_chosen_more_often() {
    let times = times_chosen(3.0, 3);
    // Four at a time, or chance alone could change the order.
    let groups: Vec<usize> = times[1..]
        .chunks(4)
        .map(|group| group.iter().sum())
        .collect();
    assert!(groups[..4].is_sorted(), "{times:?}");
    assert!(times[19] > times[1] * 2, "{times:?}");
    assert!(times[0] > times[19], "{times:?}");
}

#[test]
fn one_neuron_with_nearly_all_the_error_gets_about_a_quarter_of_the_draws() {
    let times = times_chosen(1e6, 1);
    let share = times[0] as f64 / times.iter().sum::<usize>() as f64;
    assert!((0.2..0.3).contains(&share), "{times:?}");
}

#[test]
fn no_neuron_has_more_than_a_quarter_of_the_weight() {
    let focus = |errors: &[(&str, f64)]| {
        Ask {
            hidden: 6,
            errors,
            count: 1,
            draws: &[0.0],
            ..Ask::default()
        }
        .focus()
    };
    let share = |focus: &Focus, uuid: &str| {
        let at = focus.viable.iter().position(|one| one.neuron_uuid == uuid);
        focus.weights[at.expect("a viable neuron")] / focus.total_weight()
    };
    let others = [
        ("hidden-1", 1.0),
        ("hidden-2", 1.1),
        ("hidden-3", 1.2),
        ("hidden-4", 1.3),
        ("hidden-5", 1.4),
    ];

    let mut errors = others.to_vec();
    errors.push(("output-0", 1e6));
    let one = focus(&errors);
    assert_near("the heaviest", share(&one, "output-0"), 0.25);
    assert!(share(&one, "hidden-5") < 0.25);
    let gain = |uuid| {
        let of = one.viable.iter().find(|one| one.neuron_uuid == uuid);
        (of.expect("a viable neuron").potential() - 0.001).powi(2)
    };
    let ratio = share(&one, "hidden-5") / share(&one, "hidden-1");
    assert_near("the others", ratio, gain("hidden-5") / gain("hidden-1"));

    errors[4].1 = 1e5;
    let two = focus(&errors);
    assert_near("the heaviest", share(&two, "output-0"), 0.25);
    assert_near("the next", share(&two, "hidden-5"), 0.25);
    assert!(share(&two, "hidden-4") < 0.25);

    errors[4].1 = 1.4;
    errors[5].1 = 0.25;
    let none = focus(&errors);
    let viable = none.viable.iter();
    let gains = viable.map(|one| (one.potential() - 0.001).powi(2));
    assert_eq!(none.weights, gains.collect::<Vec<_>>());
}

#[test]
fn every_neuron_has_its_turn_before_any_has_a_second_one() {
    let names: Vec<_> = (1..100).map(|at| format!("hidden-{at}")).collect();
    // The errors go from 1 to 10,000, so a few neurons have most of the weight.
    let errors = names.iter().enumerate();
    let errors: Vec<_> = errors
        .map(|(at, name)| (name.as_str(), 10_f64.powf(at as f64 / 24.5)))
        .collect();
    // Spread evenly, by the golden ratio.
    let draws: Vec<_> = (1..200)
        .map(|at| (f64::from(at) * 0.618_034).fract())
        .collect();
    let mut tried: Vec<String> = vec![];
    while tried.len() < names.len() {
        let focus = Ask {
            hidden: 100,
            errors: &errors,
            tried: &tried.iter().map(String::as_str).collect::<Vec<_>>(),
            count: 9,
            draws: &draws,
            ..Ask::default()
        }
        .focus();
        let new: Vec<_> = chosen(&focus).into_iter().map(String::from).collect();
        assert_eq!(new.len(), 9);
        assert!(new.iter().all(|one| !tried.contains(one)), "{new:?}");
        tried.extend(new);
    }
    let focus = Ask {
        hidden: 100,
        errors: &errors,
        tried: &tried.iter().map(String::as_str).collect::<Vec<_>>(),
        ..Ask::default()
    }
    .focus();
    assert_eq!(focus.method, Method::NoneViable);
    assert!(said(&focus, Level::Info, "that are left"));
    assert!(!said(&focus, Level::Warn, "costOfGrowth"));
}

#[test]
fn takes_every_neuron_once_when_there_are_too_few() {
    for hidden in [0, 1, 2, 50] {
        let focus = Ask {
            hidden,
            errors: &[("output-0", 2.0)],
            count: 100,
            ..Ask::default()
        }
        .focus();
        let mut viable: Vec<_> = focus
            .viable
            .iter()
            .map(|one| one.neuron_uuid.as_str())
            .collect();
        viable.sort_unstable();
        assert_eq!(chosen(&focus), viable, "{hidden}");
        assert!(viable.contains(&"output-0"), "{hidden}");
        let mut weights = focus.weights.iter();
        assert!(
            weights.all(|weight| weight.is_finite() && *weight >= 0.0),
            "{hidden}"
        );
    }
}

#[test]
fn a_recording_shows_which_neurons_may_go() {
    let folder = TempDir::new().expect("a folder");
    let recording = folder.path().join("discovery_data.parquet");
    let neurons = ["hidden-0", "hidden-1", "hidden-2", "hidden-3", "output-0"];
    let records: Vec<_> = (0..20)
        .flat_map(|at| {
            neurons.map(|uuid| {
                let input = at as f32 / 10.0;
                DiscoverRecord::new(at, uuid.to_string(), Some(input), input.tanh(), vec![0.1])
            })
        })
        .collect();
    write_records_to_parquet(recording.to_str().expect("a path"), &records).expect("a recording");

    let focus = Ask {
        recording: &recording,
        errors: &neurons.map(|uuid| (uuid, 2.0)),
        count: 9,
        ..Ask::default()
    }
    .focus();
    let removals: Vec<_> = focus
        .removals
        .iter()
        .map(|one| one.neuron_uuid.as_str())
        .collect();
    assert_eq!(removals, ["hidden-0"]);
    assert!(said(
        &focus,
        Level::Info,
        "Found 1 removal candidate (impact"
    ));
}

#[test]
fn a_creature_that_cannot_be_ranked_is_an_error() {
    let creature = r#"{"input":1,"output":1,"neurons":[
        {"type":"hidden","uuid":"loop","squash":"TANH","bias":0},
        {"type":"output","uuid":"output-0","squash":"IDENTITY","bias":0}],
        "synapses":[
        {"fromUUID":"input-0","toUUID":"loop","weight":1},
        {"fromUUID":"loop","toUUID":"loop","weight":1},
        {"fromUUID":"loop","toUUID":"output-0","weight":1}]}"#;
    let error = FocusSelection {
        creature: &Creature::from_json(creature).expect("a creature"),
        recording: Path::new(NO_RECORDING),
        recorded_errors: &HashMap::new(),
        tried: &HashSet::new(),
        count: 1,
        cost_of_growth: 0.001,
        random: &mut || 0.0,
    }
    .run()
    .expect_err("Discovery takes no creature with a loop");
    let error = error.to_string();
    assert!(error.contains("the neurons cannot be ranked"), "{error}");
}

#[test]
fn there_is_no_choosing_none() {
    let ask = Ask {
        count: 0,
        ..Ask::default()
    };
    assert!(ask.run().is_err());
}

#[test]
fn each_later_choice_has_a_file_of_its_own() {
    let focus = Ask {
        errors: &[("output-0", 2.0)],
        ..Ask::default()
    }
    .focus();
    let folder = TempDir::new().expect("a folder");
    let mut trace = Trace {
        folder: folder.path(),
        discovery_id: "run",
        cost_of_growth: 0.001,
        retry: Some(2),
        now: Timestamp::UNIX_EPOCH,
    };
    let path = trace.write(&focus).expect("a file").expect("a choice");
    assert_eq!(path, folder.path().join("focus-selection-retry-2.json"));
    assert_eq!(number(read(&path).get("retryNumber")), 2.0);

    let missing = folder.path().join("missing");
    trace.folder = &missing;
    let error = trace.write(&focus).expect_err("there is no such folder");
    assert!(error.to_string().contains("focus-selection-retry-2.json"));
}

#[test]
fn nothing_is_written_down_when_there_was_no_choice() {
    let focus = Ask {
        cost: 10.0,
        ..Ask::default()
    }
    .focus();
    assert_eq!(focus.method, Method::NoneViable);
    assert!(said(&focus, Level::Warn, "No viable neurons"));
    let folder = TempDir::new().expect("a folder");
    let written = Trace {
        folder: folder.path(),
        discovery_id: "run",
        cost_of_growth: 10.0,
        retry: None,
        now: Timestamp::UNIX_EPOCH,
    }
    .write(&focus);
    assert_eq!(written.expect("no error"), None);
}
