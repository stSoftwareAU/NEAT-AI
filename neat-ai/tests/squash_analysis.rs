//! Better activation functions, against what the TypeScript that this replaced
//! found in the same recordings.

mod common;

use std::cell::Cell;
use std::path::Path;

use common::{cases, fields, number, text};
use neat_ai::discovery::neuron_impact::NeuronImpact;
use neat_ai::discovery::squash_analysis::{Findings, SquashAnalysis};
use neat_ai_discovery::parquet_format::write_records_to_parquet;
use neat_ai_discovery::types::DiscoverRecord;
use neat_core::{Creature, JsonObject, JsonValue, parse_squash_name};
use tempfile::TempDir;

/// One recorded case, with its recording back in a file.
struct Case {
    name: String,
    creature: Creature,
    activations: Vec<f64>,
    folder: TempDir,
    neurons: Vec<String>,
    answers: JsonObject,
}

impl Case {
    fn read(case: &JsonValue) -> Self {
        let case = fields(case);
        let creature = case.get("creature").expect("a creature").to_string();
        let recorded = fields(case.get("records").expect("records"));
        let folder = TempDir::new().expect("a folder");
        let records: Vec<_> = recorded
            .iter()
            .flat_map(|(uuid, records)| items(records).iter().map(|record| read(uuid, record)))
            .collect();
        write(folder.path(), &records);
        Self {
            name: text(case, "name").to_string(),
            creature: Creature::from_json(&creature).expect("a creature"),
            activations: numbers(case.get("activations")),
            folder,
            neurons: recorded.iter().map(|(uuid, _)| uuid.to_string()).collect(),
            answers: case.clone(),
        }
    }

    fn run(&self, time_is_up: &dyn Fn() -> bool) -> Findings {
        let recording = self.folder.path().join(RECORDING);
        let mut random = || 0.5;
        let mut analysis = SquashAnalysis {
            creature: &self.creature,
            activations: &self.activations,
            recording: &recording,
            time_is_up,
            random: &mut random,
        };
        let findings = analysis.run(self.neurons.iter().map(String::as_str));
        findings.unwrap_or_else(|error| panic!("{}: {error}", self.name))
    }

    fn answers(&self, name: &str) -> &[JsonValue] {
        items(self.answers.get(name).expect("answers"))
    }
}

const RECORDING: &str = "discovery_data.parquet";

fn write(folder: &Path, records: &[DiscoverRecord]) {
    let path = folder.join(RECORDING);
    write_records_to_parquet(path.to_str().expect("a path"), records).expect("a recording");
}

fn items(value: &JsonValue) -> &[JsonValue] {
    value.as_array().expect("a list")
}

fn numbers(list: Option<&JsonValue>) -> Vec<f64> {
    let list = items(list.expect("numbers")).iter();
    list.map(|item| item.as_number().unwrap_or(f64::NAN))
        .collect()
}

fn read(uuid: &str, record: &JsonValue) -> DiscoverRecord {
    let [at, value, activation, errors] = items(record) else {
        panic!("a record has four parts");
    };
    let errors = numbers(Some(errors)).into_iter().map(|error| error as f32);
    DiscoverRecord::new(
        number(Some(at)) as u32,
        uuid.to_string(),
        value.as_number().map(|value| value as f32),
        number(Some(activation)) as f32,
        errors.collect(),
    )
}

fn recorded() -> Vec<Case> {
    let cases = cases("squash-analysis");
    items(&cases).iter().map(Case::read).collect()
}

/// The TypeScript kept Swish within wider limits than core does, which shows in
/// the fourth digit. The other functions agree to seven.
#[track_caller]
fn assert_near(what: &str, made: f64, recorded: f64) {
    let near = (made - recorded).abs() <= recorded.abs() * 1e-3 + 1e-9;
    assert!(near, "{what}: {made}, and it was {recorded}");
}

#[test]
fn finds_the_same_functions_as_the_typescript() {
    for case in recorded() {
        let made = case.run(&|| false).better;
        let recorded = case.answers("candidates");
        let names = |made: Vec<&str>| made.join(" ");
        assert_eq!(
            names(made.iter().map(|made| made.neuron_uuid.as_str()).collect()),
            names(
                recorded
                    .iter()
                    .map(|one| text(fields(one), "neuronUuid"))
                    .collect()
            ),
            "{}",
            case.name,
        );
        for (made, recorded) in made.iter().zip(recorded) {
            let recorded = fields(recorded);
            let what = format!("{}, {}", case.name, made.neuron_uuid);
            let function = |name| parse_squash_name(name).expect("a function");
            assert_eq!(
                made.previous_squash,
                text(recorded, "previousSquash"),
                "{what}"
            );
            assert_eq!(
                function(made.squash),
                function(text(recorded, "squash")),
                "{what}"
            );
            for (name, made) in [
                ("expectedCreatureScoreGain", made.expected_gain),
                ("improvedError", made.improved_error),
                ("currentError", made.current_error),
            ] {
                assert_near(&format!("{what} {name}"), made, number(recorded.get(name)));
            }
        }
    }
}

#[test]
fn finds_the_same_harmful_neurons_as_the_typescript() {
    let mut count = 0;
    for case in recorded() {
        let made = case.run(&|| false).harmful;
        let recorded = case.answers("harmful");
        assert_eq!(made.len(), recorded.len(), "{}", case.name);
        assert!(made.is_sorted_by(|one, other| one.error >= other.error));
        for made in made {
            let mut recorded = recorded.iter().map(fields);
            let recorded = recorded.find(|one| text(one, "neuronUuid") == made.neuron_uuid);
            let recorded = recorded.expect("the same neurons");
            assert_eq!(made.records as f64, number(recorded.get("sampleCount")));
            assert_near(
                "the error",
                made.error,
                number(recorded.get("errorMagnitude")),
            );
            let average = number(recorded.get("averageActivation"));
            assert_near("the activation", made.average_activation, average);
            count += 1;
        }
    }
    assert!(count > 0, "no case has a harmful neuron");
}

#[test]
fn neurons_have_the_same_impact_as_in_the_typescript() {
    for case in recorded() {
        let impact = NeuronImpact::new(&case.creature, &case.activations);
        for (uuid, recorded) in fields(case.answers.get("impacts").expect("impacts")).iter() {
            let recorded = numbers(Some(recorded));
            let what = format!("{}, {uuid}", case.name);
            assert_near(&what, impact.of(uuid, None), recorded[0]);
            assert_near(&what, impact.of(uuid, Some(0.3)), recorded[1]);
        }
    }
}

/// The TypeScript gave a neuron named `RELU` a slope of 0 when the last thing it
/// gave was 0, and one named `ReLU`, which is the same function, a slope of 1.
/// One record says too little to write the neurons before it off.
#[test]
fn a_rectifier_that_last_gave_nothing_passes_the_error_on() {
    for squash in ["RELU", "ReLU"] {
        let creature = format!(
            r#"{{"input": 1, "output": 1,
                "neurons": [
                    {{"type": "hidden", "uuid": "before", "bias": 0, "squash": "IDENTITY"}},
                    {{"type": "output", "uuid": "output-0", "bias": 0, "squash": "{squash}"}}],
                "synapses": [
                    {{"fromUUID": "input-0", "toUUID": "before", "weight": 1}},
                    {{"fromUUID": "before", "toUUID": "output-0", "weight": 1}}]}}"#
        );
        let creature = Creature::from_json(&creature).expect("a creature");
        let impact = NeuronImpact::new(&creature, &[-1.0, -1.0, 0.0]);
        assert_near(squash, impact.of("before", None), 1.0);
    }
}

/// Every neuron hears six of the layer before it, so there are more ways through
/// the creature than anyone can walk.
#[test]
fn impact_comes_soon_however_many_ways_lead_to_an_output() {
    let (layers, width) = (20, 30);
    let name = |layer, at| match layer {
        0 => format!("input-{at}"),
        _ => format!("L{layer}-n{at}"),
    };
    let mut neurons = Vec::new();
    let mut synapses = Vec::new();
    for layer in 1..=layers {
        for at in 0..width {
            let to = name(layer, at);
            neurons.push(format!(
                r#"{{"type": "hidden", "uuid": "{to}", "bias": 0, "squash": "IDENTITY"}}"#
            ));
            for heard in 0..6 {
                let from = name(layer - 1, (at + heard) % width);
                synapses.push(format!(
                    r#"{{"fromUUID": "{from}", "toUUID": "{to}", "weight": 1}}"#
                ));
            }
        }
    }
    neurons.push(
        r#"{"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}"#.to_string(),
    );
    for at in 0..width {
        let from = name(layers, at);
        synapses.push(format!(
            r#"{{"fromUUID": "{from}", "toUUID": "output-0", "weight": 1}}"#
        ));
    }
    let creature = format!(
        r#"{{"input": {width}, "output": 1, "neurons": [{}], "synapses": [{}]}}"#,
        neurons.join(","),
        synapses.join(","),
    );
    let creature = Creature::from_json(&creature).expect("a creature");
    let impact = NeuronImpact::new(&creature, &[]);
    // Each of a layer's neurons carries an equal part of the error.
    let part = 1.0 / f64::from(width);
    for neuron in ["L1-n0", "L10-n0", "L20-n29"] {
        assert_near(neuron, impact.of(neuron, None), part);
    }
}

/// One neuron that hears one input and gives it on, with a record for each of
/// `errors`.
fn single(squash: &str, errors: &[f32]) -> (Creature, TempDir) {
    let value = |at: usize| (at % 7) as f32 - 3.0;
    let records = errors.iter().enumerate();
    let records: Vec<_> = records
        .map(|(at, &error)| (value(at), value(at), error))
        .collect();
    single_with(squash, &records)
}

/// The same with the value, the activation and the error of each record.
fn single_with(squash: &str, records: &[(f32, f32, f32)]) -> (Creature, TempDir) {
    let creature = format!(
        r#"{{"input": 1, "output": 1,
            "neurons": [{{"type": "output", "uuid": "output-0", "bias": 0, "squash": "{squash}"}}],
            "synapses": [{{"fromUUID": "input-0", "toUUID": "output-0", "weight": 1}}]}}"#
    );
    let records: Vec<_> = (0..)
        .zip(records)
        .map(|(at, &(value, activation, error))| {
            DiscoverRecord::new(
                at,
                "output-0".to_string(),
                Some(value),
                activation,
                vec![error],
            )
        })
        .collect();
    let folder = TempDir::new().expect("a folder");
    write(folder.path(), &records);
    (Creature::from_json(&creature).expect("a creature"), folder)
}

fn look(
    creature: &Creature,
    recording: &Path,
    neuron: &str,
    time_is_up: &dyn Fn() -> bool,
) -> Result<Findings, neat_ai::Error> {
    let mut analysis = SquashAnalysis {
        creature,
        activations: &[],
        recording,
        time_is_up,
        random: &mut || 0.5,
    };
    analysis.run([neuron])
}

/// The slope comes from the function itself. The difference between two values
/// that are close is lost at this size: 3000 and 3000.0001 are one f32.
#[test]
fn a_linear_neuron_keeps_its_slope_however_large_its_values() {
    let records = [2990.0, 3000.0, 3010.0, 5000.0].map(|value| (value, value, -value));
    let (creature, folder) = single_with("IDENTITY", &records);
    let recording = folder.path().join(RECORDING);
    let findings = look(&creature, &recording, "output-0", &|| false).expect("findings");
    let [better] = &findings.better[..] else {
        panic!("one better function, not {:?}", findings.better);
    };
    // Four records are trusted for a tenth, and an output has the whole impact.
    let gained = (better.current_error - better.improved_error) / better.current_error;
    assert!(gained > 0.99, "{better:?}");
    assert_near("the gain", better.expected_gain, gained * 0.1);
}

#[test]
fn a_saturated_neuron_promises_next_to_nothing() {
    // LOGISTIC gives 1 for each, and 0 was wanted.
    let records = [40.0, 45.0, 50.0].map(|value| (value, 1.0, -2.0 * value));
    let (creature, folder) = single_with("LOGISTIC", &records);
    let recording = folder.path().join(RECORDING);
    let findings = look(&creature, &recording, "output-0", &|| false).expect("findings");
    let [better] = &findings.better[..] else {
        panic!("one better function, not {:?}", findings.better);
    };
    assert!(better.improved_error < better.current_error, "{better:?}");
    assert!(better.expected_gain < 1e-6, "{better:?}");
}

#[test]
fn stops_wherever_the_time_runs_out() {
    // 3,000 records take three looks at the clock for each pass over them.
    let (creature, folder) = single("IDENTITY", &[1.5; 3000]);
    let recording = folder.path().join(RECORDING);
    let run = |looks: usize| {
        let left = Cell::new(looks);
        let time_is_up = || match left.get() {
            0 => true,
            some => {
                left.set(some - 1);
                false
            }
        };
        let findings = look(&creature, &recording, "output-0", &time_is_up);
        (findings.expect("findings"), looks - left.get())
    };

    let (whole, looks) = run(usize::MAX);
    assert!(!whole.cut_short);
    assert_eq!(whole.better.len(), 1);
    assert!(looks > 3 * 32, "only {looks} looks at the clock");
    for (left, stage) in [
        (0, "before-load"),
        (1, "after-load"),
        (2, "compute"),
        (looks - 1, "compute"),
    ] {
        let (findings, _) = run(left);
        assert!(findings.cut_short, "{left}");
        assert!(findings.better.is_empty(), "{left}");
        let said = &findings.log.lines[0].text;
        assert!(
            said.contains(&format!("outcome=skipped-deadline stage={stage}")),
            "{said}"
        );
    }
    assert!(!run(looks).0.cut_short);
}

#[test]
fn says_what_it_did_with_each_neuron() {
    let (creature, folder) = single("IDENTITY", &[2e5; 4]);
    let recording = folder.path().join(RECORDING);
    let findings = look(&creature, &recording, "output-0", &|| false).expect("findings");
    let said: Vec<_> = findings
        .log
        .lines
        .iter()
        .map(|line| line.text.as_str())
        .collect();
    assert_eq!(said.len(), 2, "{said:?}");
    let start = "[discovery-analysis] analysis=squash neuron=output-0 outcome=candidate elapsedMs=";
    assert!(said[0].starts_with(start), "{said:?}");
    assert!(
        said[1].contains("4.00e+10 is beyond reason (1.00e+10)"),
        "{said:?}"
    );
}

#[test]
fn a_neuron_without_records_has_no_better_function() {
    let (creature, folder) = single("IDENTITY", &[1.0]);
    let records = [DiscoverRecord::new(
        0,
        "another".to_string(),
        None,
        1.0,
        vec![],
    )];
    write(folder.path(), &records);
    let recording = folder.path().join(RECORDING);
    let findings = look(&creature, &recording, "output-0", &|| false).expect("findings");
    assert!(findings.better.is_empty() && findings.harmful.is_empty() && !findings.cut_short);
}

#[test]
fn fails_with_the_neuron_and_the_reason() {
    let (creature, folder) = single("IDENTITY", &[1.0]);
    let recording = folder.path().join(RECORDING);
    let fail = |recording: &Path, neuron| {
        let error = look(&creature, recording, neuron, &|| false).expect_err("a failure");
        error.to_string()
    };
    let missing = folder.path().join("missing.parquet");
    let said = fail(&missing, "output-0");
    assert!(
        said.contains("missing.parquet") && said.contains("output-0"),
        "{said}"
    );
    std::fs::write(&missing, "not a recording").expect("a file");
    let said = fail(&missing, "output-0");
    assert!(
        said.contains("missing.parquet") && said.contains("output-0"),
        "{said}"
    );
    assert!(fail(&recording, "nobody").contains("nobody is not in the creature"));
}
