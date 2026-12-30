//! Whole searches, against those that the TypeScript made of the same creature
//! and data. They run without a GPU, so they find other activation functions
//! and nothing else.

mod common;

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::sync::Arc;

use common::{fields, given, list, number, text};
use neat_ai::discovery::gpu::Gpu;
use neat_ai::discovery::log::Level;
use neat_ai::discovery::recording::ChunkSize;
use neat_ai::discovery::search::{Control, Found, Limits, Outcome, Search, Usage};
use neat_core::{Creature, JsonObject, JsonValue};
use tempfile::TempDir;

/// The reason that the recorded searches had no GPU.
const NO_GPU: &str =
    "NEAT_AI_DISCOVERY_GPU=off disables discovery's GPU probe and GPU-only analysis on this host";

/// How the TypeScript's log called the neurons, with a number as the name.
const NEURONS: [(&str, &str); 7] = [
    ("1775329649", "hidden-2"),
    ("1775329650", "hidden-1"),
    ("206680569", "constant-0"),
    (" -1", " output-0"),
    ("=-1", "=output-0"),
    ("'0'", "'input-0'"),
    ("'1'", "'input-1'"),
];

const MEGABYTE: f64 = 1024.0 * 1024.0;

/// The units of a time in the log.
const UNITS: [&str; 7] = ["ms", "µs", "ns", "d", "h", "m", "s"];

fn recorded() -> JsonValue {
    let steps = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test/fixtures/discovery/search/steps.json"
    );
    let steps = fs::read_to_string(steps).expect("the recorded searches are in the repository");
    JsonValue::parse(&steps).expect("the recorded searches are JSON")
}

/// A folder with `files` files of training data, and the search that all the
/// recorded ones start from.
fn setting(recorded: &JsonValue, files: usize) -> (TempDir, Search) {
    let folder = TempDir::new().expect("a folder");
    let data = folder.path().join("data");
    fs::create_dir(&data).expect("a folder for the data");
    for file in 0..files {
        let values = (0..30).flat_map(|record| {
            let at = (record + file * 7) as f64;
            let first = at.sin() as f32;
            let second = ((record * 2 + file) as f64).cos() as f32;
            let output = f64::from(first) * 0.8 - f64::from(second) * 0.3;
            [first, second, output as f32]
        });
        let bytes: Vec<_> = values.flat_map(f32::to_le_bytes).collect();
        fs::write(data.join(format!("s{file}.bin")), bytes).expect("training data");
    }
    let creature = fields(recorded).get("creature").expect("a creature");
    let creature = Creature::from_json(&creature.to_string()).expect("a valid creature");
    let search = Search {
        creature: Arc::new(creature),
        id: "ID".to_string(),
        data,
        folder: folder.path().join("runs"),
        keep_files: false,
        reuse_recording: false,
        sample_rate: 1.0,
        chunk: ChunkSize {
            batch: 8,
            records: 1000,
            bytes: 1 << 20,
        },
        minimum_coverage: 0.0,
        recording_time: 300_000.0,
        analysis_time: 600_000.0,
        hard_deadline: None,
        neurons: 10,
        neurons_at_a_time: 2,
        time_per_analysis: 0.0,
        neurons_first: vec![],
        cost_of_growth: 1e-7,
        cost_name: "MSE".to_string(),
        memory: Limits::default(),
        gpu: Gpu::Missing(NO_GPU.to_string()),
        verbose: true,
        // One that chooses as the TypeScript happened to.
        seed: Some(8),
    };
    (folder, search)
}

/// In one thing the recorded logs are not the TypeScript's: a pass no longer
/// draws from the neurons that had their turn (#4588).
#[test]
fn a_search_goes_as_the_typescripts_did() {
    let recorded = recorded();
    for case in list(&recorded, "cases") {
        let case = fields(case);
        let name = text(case, "name");
        let options = fields(case.get("options").expect("options"));
        let files = number(case.get("files")) as usize;
        let (folder, mut search) = setting(&recorded, files);
        change(&mut search, options);
        if given(case, "damaged").is_some() {
            fs::write(search.data.join("s0.bin"), [0; 7]).expect("a damaged file");
        }
        if name.contains("files of the run before") {
            let before = Search {
                keep_files: true,
                reuse_recording: false,
                ..search.clone()
            };
            before.run(&Control::default()).expect("the search before");
        }

        let control = Control::default();
        let found = search.run(&control);

        let expected = fields(case.get("result").expect("a result"));
        match &found {
            Ok(found) => check(name, found, expected),
            Err(cause) => {
                let expected = text(expected, "failed").replace("DiscoveryError: ", "");
                assert_eq!(hide(&cause.to_string(), folder.path()), expected, "{name}");
            }
        }
        let left = names(&folder.path().join("runs/ID"));
        let expected = given(case, "left").and_then(JsonValue::as_array);
        let expected = expected.unwrap_or_default().iter();
        let expected: BTreeSet<_> = expected.filter_map(JsonValue::as_str).collect();
        assert_eq!(
            left,
            expected.into_iter().map(String::from).collect(),
            "{name}"
        );

        let log = control.take_log().lines;
        // The summary has a test of its own, and the recorded logs do not have it.
        let log = log.iter().filter(|line| !line.text.starts_with('\n'));
        let said: Vec<_> = log
            .map(|line| (level(line.level), plain(&hide(&line.text, folder.path()))))
            .collect();
        let lines = given(case, "lines").and_then(JsonValue::as_array);
        let expected: Vec<_> = lines
            .expect("lines")
            .iter()
            .map(fields)
            .map(|line| (text(line, "level"), plain(&named(text(line, "text")))))
            .collect();
        for (said, expected) in said.iter().zip(&expected) {
            assert_eq!(said, expected, "{name}");
        }
        assert_eq!(said.len(), expected.len(), "{name}");
    }
}

/// Changes `search` by the options of a recorded one.
fn change(search: &mut Search, options: &JsonObject) {
    for (option, value) in options.iter() {
        match option {
            "log" => search.verbose = false,
            "discoveryAnalysisChunkSize" => search.neurons_at_a_time = number(Some(value)) as usize,
            "discoveryDisableCleanup" => search.keep_files = true,
            "discoveryFocusNeuronUUIDs" => {
                let neurons = value.as_array().unwrap_or_default().iter();
                let neurons = neurons.filter_map(JsonValue::as_str);
                search.neurons_first = neurons.map(String::from).collect();
            }
            "discoveryHardDeadlineTS" => search.hard_deadline = value.as_number(),
            "discoveryMaxNeurons" => search.neurons = number(Some(value)) as usize,
            "discoveryMinRecordCoverage" => search.minimum_coverage = number(Some(value)),
            "discoverySkipRecordPhase" => search.reuse_recording = true,
            other => panic!("no search was recorded with {other}"),
        }
    }
}

/// Compares what a search found with what the TypeScript found.
fn check(name: &str, found: &Found, expected: &JsonObject) {
    let outcome = text(expected, "analysisOutcome");
    assert_eq!(found.outcome.as_str(), outcome, "{name}");

    let squashes = given(expected, "candidateSquashes").and_then(JsonValue::as_array);
    let squashes = squashes.unwrap_or_default();
    assert_eq!(found.squashes.len(), squashes.len(), "{name}");
    for (found, expected) in found.squashes.iter().zip(squashes) {
        let expected = fields(expected);
        assert_eq!(found.neuron_uuid, text(expected, "neuronUuid"), "{name}");
        let previous = text(expected, "previousSquash");
        assert_eq!(found.previous_squash, previous, "{name}");
        let squash = text(expected, "squash");
        assert_eq!(either_relu(found.squash), either_relu(squash), "{name}");
        for (found, field) in [
            (found.expected_gain, "expectedCreatureScoreGain"),
            (found.improved_error, "improvedError"),
            (found.current_error, "currentError"),
        ] {
            let expected = number(expected.get(field));
            // The activations are of single precision, and their last figure is
            // up to the maths library of the system.
            let difference = (found - expected).abs();
            assert!(
                difference <= 1e-6 * expected.abs(),
                "{name}: {field} is {found}, not {expected}"
            );
        }
    }
    assert_eq!(found.synapses.len(), 0, "{name}");
    assert_eq!(found.neurons.len(), 0, "{name}");
    assert_eq!(found.coordinated.len(), 0, "{name}");
    assert!(found.harmful_synapse.is_none(), "{name}");
    assert_eq!(found.harmful_neurons, [], "{name}");
    assert_eq!(found.removals.len(), 0, "{name}");

    let reached = given(expected, "recordCoverage").map(fields);
    assert_eq!(found.reached.is_some(), reached.is_some(), "{name}");
    if let (Some(found), Some(expected)) = (&found.reached, reached) {
        let coverage = &found.coverage;
        for (found, field) in [
            (coverage.files, "filesProcessed"),
            (coverage.all_files, "totalFiles"),
            (coverage.records, "recordsProcessed"),
        ] {
            assert_eq!(found as f64, number(expected.get(field)), "{name}: {field}");
        }
        let projected = given(expected, "projectedCoverageFraction");
        assert_eq!(found.projected, projected.and_then(JsonValue::as_number));
    }
}

/// `text` with one name for the two functions that do the same with these data.
/// Which of the two is tried first, and so wins, is up to chance.
fn either_relu(text: &str) -> String {
    text.replace("ReLU6", "RELU")
}

/// The names of what is in `folder`, if it is there.
fn names(folder: &Path) -> BTreeSet<String> {
    let entries = fs::read_dir(folder).into_iter().flatten();
    let names = entries.map(|entry| entry.expect("an entry").file_name());
    names
        .map(|name| name.into_string().expect("a name in UTF-8"))
        .collect()
}

/// `text` without the name of the folder that the test made.
fn hide(text: &str, folder: &Path) -> String {
    text.replace(folder.to_str().expect("a path in UTF-8"), "DIR")
}

const fn level(level: Level) -> &'static str {
    match level {
        Level::Debug => "debug",
        Level::Info => "info",
        Level::Warn => "warn",
        Level::Error => "error",
    }
}

/// A line of the TypeScript's log as it reads now: with the UUIDs of neurons in
/// place of numbers, and no name of the TypeScript's error class.
fn named(line: &str) -> String {
    let line = line.replace("DiscoveryError: ", "");
    let name = |line: String, (number, uuid): &(&str, &str)| line.replace(number, uuid);
    NEURONS.iter().fold(line, name)
}

/// `line` without what differs from one search to the next: times and sizes.
fn plain(line: &str) -> String {
    let line = &either_relu(line);
    let words = line.split_whitespace();
    let words = words.filter(|word| !is_time(word.trim_matches(['(', ')', ',', '.', ':'])));
    let words = words.map(|word| {
        if word.starts_with("elapsedMs=") {
            "elapsedMs"
        } else {
            word
        }
    });
    let words: Vec<_> = words.collect();
    match line.split_once(" MB across ") {
        Some(_) => {
            let size = words.iter().position(|word| *word == "MB").expect("a size");
            [&words[..size - 1], &words[size..]].concat().join(" ")
        }
        None => words.join(" "),
    }
}

/// Whether `word` is a time, or what is left of one of nothing.
fn is_time(word: &str) -> bool {
    let unit = word.trim_start_matches(|digit: char| digit.is_ascii_digit() || digit == '.');
    word.is_empty() || (unit.len() < word.len() && UNITS.contains(&unit))
}

#[test]
fn the_same_seed_makes_the_same_choices() {
    let recorded = recorded();
    let chosen = |seed| {
        let (_folder, mut search) = setting(&recorded, 4);
        search.neurons = 1;
        search.sample_rate = 0.4;
        search.seed = Some(seed);
        let found = search.run(&Control::default()).expect("a search");
        found.squashes
    };
    let seeds = 1..=4;
    let first: Vec<_> = seeds.clone().map(chosen).collect();
    let second: Vec<_> = seeds.map(chosen).collect();
    assert_eq!(first, second);
    assert!(
        first.iter().any(|found| *found != first[0]),
        "every seed made the same choices"
    );
}

/// The output weights are far apart, so a few neurons have most of the error.
#[test]
fn every_pass_looks_at_new_neurons() {
    let neurons = (0..100).map(|at| {
        format!(r#"{{"type":"hidden","uuid":"hidden-{at}","squash":"TANH","bias":0.01}},"#)
    });
    let synapses = (0..100).map(|at| {
        let weight = 10_f64.powf(f64::from(at) / 33.0 - 2.0);
        format!(
            r#"{{"fromUUID":"input-{}","toUUID":"hidden-{at}","weight":1}},
               {{"fromUUID":"hidden-{at}","toUUID":"output-0","weight":{weight}}}"#,
            at % 2
        )
    });
    let creature = format!(
        r#"{{"input":2,"output":1,"neurons":[{}
            {{"type":"output","uuid":"output-0","squash":"IDENTITY","bias":0}}],
            "synapses":[{}]}}"#,
        neurons.collect::<String>(),
        synapses.collect::<Vec<_>>().join(",")
    );
    let (_folder, mut search) = setting(&recorded(), 4);
    search.creature = Arc::new(Creature::from_json(&creature).expect("a valid creature"));
    search.neurons = 6;
    for seed in 1..=3 {
        search.seed = Some(seed);
        let found = search.run(&Control::default()).expect("a search");
        assert_eq!(found.effort.retries, 10, "seed {seed}");
        assert_eq!(found.effort.neurons, 66, "seed {seed}");
    }
}

#[test]
fn a_recording_without_usable_errors_is_not_gone_by() {
    let (folder, mut search) = setting(&recorded(), 1);
    search.keep_files = true;
    let before = search.run(&Control::default()).expect("the search before");
    let errors = folder.path().join("runs/ID/recorded_errors.json");
    search.reuse_recording = true;

    // An older version left none.
    fs::remove_file(&errors).expect("the errors");
    let control = Control::default();
    let found = search.run(&control).expect("a search that records");
    assert_eq!(found.squashes.len(), before.squashes.len());
    assert!(errors.is_file());
    let log = control.take_log().lines;
    let said = |what| log.iter().any(|line| line.text.contains(what));
    assert!(said("has no errors beside it") && said("scanned 30 records"));

    for (text, why) in [
        ("{", "recorded_errors.json"),
        ("[]", "it is not a JSON object"),
        (r#"{"hidden-1": "high"}"#, "no error for hidden-1"),
    ] {
        fs::write(&errors, text).expect("damaged errors");
        let cause = search.run(&Control::default()).expect_err(text);
        assert!(cause.to_string().contains(why), "{cause}");
    }
}

#[test]
fn a_search_that_is_short_of_memory_makes_one_small_pass() {
    let (_folder, mut search) = setting(&recorded(), 4);
    search.neurons = 5;
    search.neurons_at_a_time = 0;
    search.memory = Limits {
        enabled: true,
        warning: 0.7,
        critical: 0.85,
        ..Limits::default()
    };
    let control = Control::default();
    control.report(Usage {
        heap_used: 90.0 * MEGABYTE,
        heap: 95.0 * MEGABYTE,
        heap_limit: 100.0 * MEGABYTE,
        ..Usage::default()
    });

    let found = search.run(&control).expect("a search");

    assert_eq!(found.outcome, Outcome::HeapAborted);
    let lines = control.take_log().lines.into_iter();
    let warned = lines.filter(|line| matches!(line.level, Level::Warn));
    // What discovery holds is that of every search in this process, so the other
    // tests can add to it.
    let without_discovery = |text: &str| match text.split_once(" discovery=") {
        Some((before, after)) => format!("{before}{}", after.trim_start_matches(|c| c != ']')),
        None => text.to_string(),
    };
    let warned: Vec<_> = warned.map(|line| without_discovery(&line.text)).collect();
    let memory = "heap=90MB/95MB rss=0MB external=0MB";
    for expected in [
        "[Neat] Discovery ID analysis DEGRADED at extension boundary (heap CRITICAL 90%): continuing at minimal footprint: maxNeurons 5->2, chunkSize unbounded->4 (#3296)".to_string(),
        format!("[Neat] Discovery ID heap CRITICAL at degraded analysis start — running one minimal-footprint pass to completion [{memory}] (#3296)"),
        format!("[Neat] Discovery ID analysis aborted: heap CRITICAL during analysis loop after 2 neuron(s) [{memory}]"),
    ] {
        assert!(warned.contains(&expected), "{expected}\n{warned:#?}");
    }
    assert_eq!(found.squashes.len(), 2, "what it did find still counts");
}
