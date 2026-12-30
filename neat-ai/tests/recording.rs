//! Recording what a creature does with the training data, against what the
//! TypeScript that this replaced recorded of the same files.

mod common;

use std::cell::Cell;
use std::fs;
use std::path::{Path, PathBuf};

use common::{cases, fields, number, text};
use neat_ai::Error;
use neat_ai::discovery::log::Level;
use neat_ai::discovery::recording::coverage::Coverage;
use neat_ai::discovery::recording::{ChunkSize, Recorded, Recording};
use neat_ai::discovery::squash_analysis::SquashAnalysis;
use neat_ai_discovery::parquet_format::read_records_from_parquet;
use neat_ai_discovery::types::DiscoverRecord;
use neat_core::{Creature, JsonObject, JsonValue};
use tempfile::TempDir;

/// The samples stay in memory until the end.
const ONE_CHUNK: ChunkSize = ChunkSize {
    batch: 1,
    records: usize::MAX,
    bytes: usize::MAX,
};

const PLAIN: &str = r#"{
    "input": 1, "output": 1,
    "neurons": [{"type": "output", "uuid": "output-0", "bias": 0.5, "squash": "IDENTITY"}],
    "synapses": [{"fromUUID": "input-0", "toUUID": "output-0", "weight": 2}]
}"#;

fn items(value: &JsonValue) -> &[JsonValue] {
    value.as_array().expect("a list")
}

fn numbers(value: &JsonValue) -> Vec<f64> {
    items(value).iter().map(|one| number(Some(one))).collect()
}

fn recorded() -> Vec<JsonObject> {
    let cases = cases("recording");
    items(&cases)
        .iter()
        .map(|one| fields(one).clone())
        .collect()
}

/// What a test asks of a recording, beyond the files.
struct Given {
    creature: Creature,
    sample_rate: f64,
    chunk: ChunkSize,
    keep_chunks: bool,
    deadline: f64,
    clock: Box<dyn Fn() -> f64>,
    is_stopped: Box<dyn Fn() -> bool>,
    random: Box<dyn FnMut() -> f64>,
}

impl Default for Given {
    fn default() -> Self {
        Self {
            creature: Creature::from_json(PLAIN).expect("a creature"),
            sample_rate: 1.0,
            chunk: ONE_CHUNK,
            keep_chunks: false,
            deadline: f64::INFINITY,
            clock: Box::new(|| 0.0),
            is_stopped: Box::new(|| false),
            random: Box::new(|| 0.5),
        }
    }
}

/// Chunks of `records` samples.
fn chunks_of(records: usize) -> ChunkSize {
    ChunkSize {
        records,
        ..ONE_CHUNK
    }
}

/// A clock that goes on by `step` milliseconds with each look at it.
fn ticking(step: f64) -> Box<dyn Fn() -> f64> {
    let time = Cell::new(0.0);
    Box::new(move || time.replace(time.get() + step))
}

/// A folder with training data, and room for the recording.
struct Place {
    folder: TempDir,
    files: Vec<PathBuf>,
}

impl Place {
    fn new<'a>(files: impl IntoIterator<Item = &'a [f32]>) -> Self {
        let folder = TempDir::new().expect("a folder");
        let files = files.into_iter().enumerate().map(|(at, values)| {
            let path = folder.path().join(format!("{at}.bin"));
            let bytes: Vec<_> = values.iter().flat_map(|one| one.to_le_bytes()).collect();
            fs::write(&path, bytes).expect("a file");
            path
        });
        let files = files.collect();
        Self { folder, files }
    }

    /// `count` files of ten records each.
    fn of_files(count: usize) -> Self {
        Self::new(vec![[0.25; 20].as_slice(); count])
    }

    fn record(&self, mut given: Given) -> Result<Recorded, Error> {
        Recording {
            creature: &given.creature,
            files: &self.files,
            sample_rate: given.sample_rate,
            folder: self.folder.path(),
            chunk: given.chunk,
            keep_chunks: given.keep_chunks,
            deadline: given.deadline,
            minimum_coverage: 0.5,
            clock: &*given.clock,
            is_stopped: &*given.is_stopped,
            random: &mut *given.random,
        }
        .run()
    }

    fn chunks(&self) -> usize {
        fs::read_dir(self.folder.path().join("chunks")).map_or(0, Iterator::count)
    }

    /// The records that were taken from each file, in the order of `files`.
    fn selected(&self) -> Vec<Vec<f64>> {
        let path = self.folder.path().join("selected_indices.json");
        let selected = fs::read_to_string(path).expect("the records are written down");
        let selected = JsonValue::parse(&selected).expect("JSON");
        let taken = self.files.iter().map(|file| {
            let records = fields(&selected).get(file.to_str().expect("a path"));
            records.map(numbers).unwrap_or_default()
        });
        taken.collect()
    }
}

fn read(recording: &Path, uuid: &str) -> Vec<DiscoverRecord> {
    let recording = recording.to_str().expect("a path");
    read_records_from_parquet(recording, uuid).expect("records")
}

/// Records the files of `case`.
fn record_case(case: &JsonObject) -> (Place, Recorded) {
    let files = items(case.get("files").expect("files")).iter();
    let files: Vec<Vec<f32>> = files
        .map(|file| items(file).iter().flat_map(numbers).map(|one| one as f32))
        .map(Iterator::collect)
        .collect();
    let place = Place::new(files.iter().map(Vec::as_slice));
    let creature = case.get("creature").expect("a creature").to_string();
    let recorded = place.record(Given {
        creature: Creature::from_json(&creature).expect("a creature"),
        keep_chunks: true,
        chunk: ChunkSize {
            batch: number(case.get("batchSize")) as usize,
            records: number(case.get("flushRecords")) as usize,
            bytes: usize::MAX,
        },
        ..Given::default()
    });
    (place, recorded.expect("a recording"))
}

/// The activations are in single precision, and processors differ in how they
/// round an exponential. After a few neurons that shows in the sixth digit.
#[track_caller]
fn assert_near(what: &str, made: f64, was: f64) {
    let near = (made - was).abs() <= was.abs().max(1.0) * 1e-5;
    assert!(near, "{what}: {made}, and it was {was}");
}

/// `was` has the record's number, the activation, the value and the errors.
#[track_caller]
fn assert_same(what: &str, made: &DiscoverRecord, was: &JsonValue) {
    let [record, activation, value, errors] = items(was) else {
        panic!("{what}: a record has four parts");
    };
    assert_eq!(f64::from(made.obs_index), number(Some(record)), "{what}");
    assert_near(what, f64::from(made.activation), number(Some(activation)));
    assert_eq!(made.value.is_some(), value.as_number().is_some(), "{what}");
    if let (Some(made), Some(was)) = (made.value, value.as_number()) {
        assert_near(what, f64::from(made), was);
    }
    let errors = numbers(errors);
    assert_eq!(made.errors.len(), errors.len(), "{what}");
    for (&made, was) in made.errors.iter().zip(errors) {
        assert_near(what, f64::from(made), was);
    }
}

/// Two things are not the TypeScript's. The samples of several files have numbers
/// of their own: it gave the same ones again in each chunk. And a neuron that no
/// error gets to has its own activation: it had the one of the chunk's last sample.
#[test]
fn direct_native_recording_analysis_parity() {
    for case in recorded() {
        let name = text(&case, "name");
        let (place, made) = record_case(&case);
        assert!(made.complete, "{name}: {:?}", made.log);
        let count = |of| number(case.get(of)) as usize;
        assert_eq!(made.coverage.records, count("recordsProcessed"), "{name}");
        assert_eq!(made.coverage.files, count("filesProcessed"), "{name}");
        assert_eq!(place.chunks(), count("chunks"), "{name}");

        let errors = fields(case.get("errors").expect("errors"));
        assert_eq!(made.errors.len(), errors.len(), "{name}");
        for (uuid, error) in &made.errors {
            let was = number(errors.get(uuid));
            assert_near(&format!("{name}, {uuid}"), *error, was);
        }

        let neurons = fields(case.get("recorded").expect("records"));
        assert_eq!(made.recording.is_some(), !neurons.is_empty(), "{name}");
        for (uuid, was) in neurons.iter() {
            let made = read(made.recording.as_deref().expect("a recording"), uuid);
            let was = items(was);
            assert_eq!(made.len(), was.len(), "{name}, {uuid}");
            for (made, was) in made.iter().zip(was) {
                assert_same(&format!("{name}, {uuid}"), made, was);
            }
        }
        if made.recording.is_some() {
            let selected = items(case.get("selected").expect("the records taken"));
            let mut made = place.selected();
            made.retain(|records| !records.is_empty());
            assert_eq!(made, selected.iter().map(numbers).collect::<Vec<_>>());
        }
    }
}

/// One sample each, with what the TypeScript's `Creature.record` said of the
/// neurons that the error reaches. The name of a case says what it shows.
#[test]
fn shares_the_error_of_a_sample_as_the_typescript_did() {
    for case in items(&cases("attribution")).iter().map(fields) {
        let name = text(case, "name");
        let sample = ["input", "expected"].map(|of| numbers(case.get(of).expect("numbers")));
        let sample: Vec<_> = sample.concat().into_iter().map(|one| one as f32).collect();
        let place = Place::new([sample.as_slice()]);
        let creature = case.get("creature").expect("a creature");
        let made = place.record(Given {
            creature: Creature::from_json(&creature.to_string()).expect("a creature"),
            ..Given::default()
        });
        let recording = made.expect("a recording").recording.expect("a recording");

        let reached = fields(case.get("records").expect("records"));
        for neuron in items(fields(creature).get("neurons").expect("neurons")) {
            let uuid = text(fields(neuron), "uuid");
            let what = format!("{name}, {uuid}");
            let made = read(&recording, uuid);
            let [made] = made.as_slice() else {
                panic!("{what}: one record, not {made:?}");
            };
            match reached.get(uuid) {
                Some(was) => {
                    let was = [&[JsonValue::Number(0.0)], items(was)].concat();
                    assert_same(&what, made, &JsonValue::Array(was));
                }
                None => assert!(made.errors.is_empty(), "{what}: {made:?}"),
            }
        }
    }
}

#[test]
fn leaves_nothing_but_the_recording() {
    let place = Place::of_files(2);
    let made = place.record(Given {
        chunk: chunks_of(4),
        ..Given::default()
    });
    let made = made.expect("a recording");
    let recording = made.recording.expect("a recording");
    assert_eq!(read(&recording, "output-0").len(), 20);
    assert!(!place.folder.path().join("chunks").exists());
}

/// What a neuron did is joined to what another did by the sample's number.
#[test]
fn no_two_samples_have_the_same_number() {
    let place = Place::of_files(3);
    let made = place.record(Given {
        sample_rate: 0.5,
        chunk: chunks_of(4),
        keep_chunks: true,
        random: Box::new(|| 0.0),
        ..Given::default()
    });
    let recording = made.expect("a recording").recording.expect("a recording");
    assert_eq!(place.chunks(), 4);
    let numbers = read(&recording, "output-0").into_iter();
    let numbers: Vec<_> = numbers.map(|one| one.obs_index).collect();
    assert_eq!(numbers.len(), 15);
    assert!(numbers.is_sorted_by(|one, next| one < next), "{numbers:?}");
    // In the first file it is the record's place.
    let first = place.selected()[0].clone();
    let numbers = numbers.iter().map(|&one| f64::from(one));
    assert_eq!(numbers.take(5).collect::<Vec<_>>(), first);
}

#[test]
fn a_neuron_that_no_error_gets_to_has_its_own_activation() {
    // The output takes "twice" for an input above zero and "once" for the others.
    // An error goes back to the one that was taken, and never gets to the other.
    let creature = r#"{
        "input": 1, "output": 1,
        "neurons": [
            {"type": "hidden", "uuid": "once", "bias": 0, "squash": "IDENTITY"},
            {"type": "hidden", "uuid": "twice", "bias": 0, "squash": "IDENTITY"},
            {"type": "output", "uuid": "output-0", "bias": 0, "squash": "IF"}
        ],
        "synapses": [
            {"fromUUID": "input-0", "toUUID": "once", "weight": 1},
            {"fromUUID": "input-0", "toUUID": "twice", "weight": 2},
            {"fromUUID": "input-0", "toUUID": "output-0", "weight": 1, "type": "condition"},
            {"fromUUID": "twice", "toUUID": "output-0", "weight": 1, "type": "positive"},
            {"fromUUID": "once", "toUUID": "output-0", "weight": 1, "type": "negative"}
        ]
    }"#;
    let place = Place::new([[1.0, 5.0, -2.0, 5.0, 3.0, 5.0, -4.0, 5.0].as_slice()]);
    let made = place.record(Given {
        creature: Creature::from_json(creature).expect("a creature"),
        ..Given::default()
    });
    let recording = made.expect("a recording").recording.expect("a recording");
    for (uuid, activations, reached) in [
        ("once", [1.0, -2.0, 3.0, -4.0], [false, true, false, true]),
        ("twice", [2.0, -4.0, 6.0, -8.0], [true, false, true, false]),
    ] {
        let records = read(&recording, uuid);
        let own: Vec<_> = records.iter().map(|one| one.activation).collect();
        assert_eq!(own, activations, "{uuid}");
        let has_error: Vec<_> = records.iter().map(|one| !one.errors.is_empty()).collect();
        assert_eq!(has_error, reached, "{uuid}");
    }
}

#[test]
fn takes_the_share_of_each_file_that_was_asked_for() {
    let place = Place::of_files(2);
    let mut draws = [0.9, 0.1, 0.4, 0.7].into_iter().cycle();
    let made = place.record(Given {
        sample_rate: 0.25,
        random: Box::new(move || draws.next().unwrap_or_default()),
        ..Given::default()
    });
    assert_eq!(made.expect("a recording").coverage.records, 6);
    // Worked out by hand, from a Fisher-Yates shuffle with these draws.
    assert_eq!(place.selected(), [[2.0, 6.0, 7.0], [7.0, 8.0, 9.0]]);
}

#[test]
fn a_chunk_is_full_by_the_memory_it_takes() {
    let place = Place::of_files(1);
    let made = place.record(Given {
        keep_chunks: true,
        chunk: ChunkSize {
            bytes: 600,
            ..ONE_CHUNK
        },
        ..Given::default()
    });
    assert!(made.expect("a recording").complete);
    // A neuron takes 200 bytes, and two numbers 8.
    assert_eq!(place.chunks(), 4);
}

#[test]
fn stops_when_the_time_is_up() {
    let place = Place::of_files(3);
    let made = place.record(Given {
        deadline: 100.0,
        clock: ticking(7.0),
        ..Given::default()
    });
    let made = made.expect("a recording");
    assert!(made.complete && made.coverage.timed_out);
    assert_eq!(made.coverage.files, 2);
    assert!((10..20).contains(&made.coverage.records));
    let recording = made.recording.expect("a recording");
    assert_eq!(read(&recording, "output-0").len(), made.coverage.records);
    let [line] = made.log.lines.as_slice() else {
        panic!("one line, not {:?}", made.log);
    };
    assert_eq!(line.level, Level::Warn);
    assert!(line.text.contains("Timeout reached"), "{}", line.text);
}

#[test]
fn records_one_sample_when_there_is_no_time_at_all() {
    let place = Place::of_files(3);
    let made = place.record(Given {
        deadline: -1.0,
        ..Given::default()
    });
    let made = made.expect("a recording");
    assert_eq!(made.coverage.records, 1);
    assert!(made.coverage.timed_out);
    assert!(made.recording.is_some());
}

// The clock counts whole milliseconds, so it can stand at the deadline for a
// while.
#[test]
fn the_time_is_up_at_the_deadline_itself() {
    let place = Place::of_files(3);
    let made = place.record(Given {
        deadline: 0.0,
        ..Given::default()
    });
    let made = made.expect("a recording");
    let coverage = made.coverage;
    assert_eq!((coverage.files, coverage.records), (1, 1));
    assert!(coverage.timed_out);
    assert!(made.too_little(0.5).is_some(), "{coverage:?}");
}

#[test]
fn settles_for_the_files_that_the_time_will_do_for() {
    let place = Place::of_files(40);
    let made = place.record(Given {
        deadline: 100_000.0,
        // Some 7 seconds a file, so about 13 of the 40 are done in time.
        clock: ticking(600.0),
        ..Given::default()
    });
    let made = made.expect("a recording");
    let coverage = made.coverage;
    assert_eq!(coverage.all_files, 40);
    assert!(
        (FEWEST..20).contains(&coverage.file_set),
        "{coverage:?} is about 13 files"
    );
    assert_eq!(coverage.files, coverage.file_set);
    assert!(!coverage.timed_out);
    assert_eq!(made.too_little(0.5), None);
    let said = &made.log.lines[0].text;
    let from = format!(
        "narrowing record set to {}/40 shuffled files: projected ~",
        coverage.file_set
    );
    assert!(said.contains(&from), "{said}");
    assert!(made.projected_fraction.expect("a projection") < 0.5);
}

#[test]
fn a_narrowed_recording_can_still_run_out_of_time() {
    let place = Place::of_files(40);
    let now = Cell::new(0.0);
    let made = place.record(Given {
        deadline: 100_000.0,
        // At first some 7 seconds a file. Once it has settled for fewer files,
        // each takes five times as long.
        clock: Box::new(move || {
            let step = if now.get() < 50_000.0 { 600.0 } else { 3_000.0 };
            now.replace(now.get() + step)
        }),
        ..Given::default()
    });
    let made = made.expect("a recording");
    let coverage = made.coverage;
    assert!(made.complete && coverage.timed_out, "{coverage:?}");
    assert!((FEWEST..20).contains(&coverage.file_set), "{coverage:?}");
    assert!(coverage.files < coverage.file_set, "{coverage:?}");
    assert!(made.too_little(0.5).is_some(), "{coverage:?}");
    let said: Vec<_> = made
        .log
        .lines
        .iter()
        .map(|line| line.text.as_str())
        .collect();
    assert!(said[0].contains("narrowing record set"), "{said:?}");
    assert!(
        said.iter().any(|line| line.contains("Timeout reached")),
        "{said:?}"
    );
}

/// A narrowed recording has at least this many files.
const FEWEST: usize = 10;

#[test]
fn a_recording_that_was_stopped_is_not_complete() {
    let place = Place::of_files(3);
    let looks = Cell::new(0);
    let made = place.record(Given {
        is_stopped: Box::new(move || looks.replace(looks.get() + 1) == 12),
        ..Given::default()
    });
    let made = made.expect("an answer");
    assert!(!made.complete);
    assert_eq!(made.recording, None);
    assert_eq!(made.coverage.records, 12);
}

#[test]
fn a_chunk_that_cannot_be_written_ends_the_recording() {
    let place = Place::of_files(3);
    // The chunks belong in a folder of this name.
    fs::write(place.folder.path().join("chunks"), "").expect("a file");
    let made = place.record(Given {
        chunk: chunks_of(4),
        ..Given::default()
    });
    let made = made.expect("an answer");
    assert!(!made.complete);
    assert_eq!(made.recording, None);
    assert_eq!(made.coverage.records, 4);
    assert_eq!(made.log.lines[0].level, Level::Error);
}

#[test]
fn a_recording_that_cannot_be_merged_is_not_complete() {
    let place = Place::of_files(1);
    fs::create_dir_all(
        place
            .folder
            .path()
            .join("discovery_data.parquet/in-the-way"),
    )
    .expect("a folder");
    let made = place.record(Given::default()).expect("an answer");
    assert!(!made.complete);
    assert_eq!(made.recording, None);
    assert_eq!(made.log.lines[0].level, Level::Error);
}

#[test]
fn a_creature_that_cannot_run_is_dropped() {
    let place = Place::of_files(1);
    let creature = PLAIN.replace("IDENTITY", "NO-SUCH-THING");
    let made = place.record(Given {
        creature: Creature::from_json(&creature).expect("a creature"),
        ..Given::default()
    });
    let made = made.expect("an answer");
    assert!(!made.complete);
    let [line] = made.log.lines.as_slice() else {
        panic!("one line, not {:?}", made.log);
    };
    assert_eq!(line.level, Level::Error);
    assert!(line.text.contains("Dropping the creature"), "{}", line.text);
}

/// The data comes from a creature whose hidden neuron is a `LeakyReLU`. The one
/// that is recorded has a `TANH` there, and a trace of noise.
#[test]
fn a_recording_shows_the_function_that_a_neuron_should_have() {
    let creature = Creature::from_json(
        r#"{
            "input": 3, "output": 1,
            "neurons": [
                {"type": "hidden", "uuid": "crippled", "bias": -0.002, "squash": "TANH"},
                {"type": "output", "uuid": "output-0", "bias": -0.123, "squash": "IDENTITY"}
            ],
            "synapses": [
                {"fromUUID": "input-0", "toUUID": "crippled", "weight": -0.3},
                {"fromUUID": "input-1", "toUUID": "crippled", "weight": -0.1},
                {"fromUUID": "input-2", "toUUID": "crippled", "weight": 0.000001},
                {"fromUUID": "crippled", "toUUID": "output-0", "weight": 0.6}
            ]
        }"#,
    )
    .expect("a creature");
    let samples: Vec<f32> = (0..1024)
        .flat_map(|at| {
            let [first, second, noise] = [1.0, 2.0, 3.0].map(|of| (f64::from(at) * of).sin());
            let value = -0.3 * first - 0.1 * second - 0.002;
            let leaky = if value > 0.0 { value } else { 0.01 * value };
            [first, second, noise, 0.6 * leaky - 0.123].map(|one| one as f32)
        })
        .collect();
    let place = Place::new([samples.as_slice()]);
    let recorded = place
        .record(Given {
            creature: creature.clone(),
            ..Given::default()
        })
        .expect("a recording");
    let findings = SquashAnalysis {
        creature: &creature,
        activations: &[0.0; 5],
        recording: &recorded.recording.expect("a recording"),
        time_is_up: &|| false,
        random: &mut || 0.5,
    }
    .run(["crippled"])
    .expect("findings");
    let [better] = findings.better.as_slice() else {
        panic!("one better function, not {findings:?}");
    };
    assert_eq!(better.previous_squash, "TANH");
    assert!(
        ["LeakyReLU", "RELU", "ReLU6"].contains(&better.squash),
        "{better:?}"
    );
}

#[test]
fn says_which_file_is_damaged() {
    let place = Place::new([[1.0, 2.0, 3.0].as_slice()]);
    let error = place.record(Given::default()).expect_err("half a record");
    assert!(matches!(error, Error::File { .. }), "{error:?}");
    assert!(error.to_string().contains("0.bin"), "{error}");
}

/// The time ran out after `files` of `file_set`, with 100 records in each.
fn cut_short(files: usize, file_set: usize, all_files: usize) -> Coverage {
    Coverage {
        records: files * 100,
        files,
        file_set,
        all_files,
        timed_out: true,
    }
}

#[test]
fn a_part_of_the_files_stands_for_the_rest() {
    let coverage = Coverage {
        records: 1766,
        ..cut_short(110, 520, 520)
    };
    assert_eq!(coverage.expected_records(), 8348.0);
    assert_eq!(
        coverage.to_string(),
        "1,766 / ~8,348 records (~21.2% coverage, 110/520 files)"
    );
    // The first file was not finished, so it says nothing about the others.
    let first = Coverage {
        records: 50,
        ..cut_short(0, 10, 10)
    };
    assert_eq!(first.expected_records(), 50.0);
    assert!(!first.is_too_little(0.5));
}

#[test]
fn only_a_recording_that_ran_out_of_time_can_be_too_little() {
    assert!(cut_short(110, 520, 520).is_too_little(0.5));
    assert!(cut_short(0, 520, 520).is_too_little(0.5));
    assert!(!cut_short(9, 10, 10).is_too_little(0.5));
    assert!(!cut_short(1, 520, 520).is_too_little(0.0));
    let in_time = Coverage {
        timed_out: false,
        ..cut_short(1, 520, 520)
    };
    assert!(!in_time.is_too_little(0.5));
}

#[test]
fn a_narrowed_recording_needs_ten_files() {
    assert!(cut_short(60, 163, 520).is_too_little(0.5));
    assert!(cut_short(5, 10, 520).is_too_little(0.5));
    assert!(cut_short(9, 10, 520).is_too_little(0.5));
    assert!(!cut_short(10, 10, 520).is_too_little(0.5));
    assert!(!cut_short(5, 10, 520).is_too_little(0.0));
}

#[test]
fn projects_from_the_pace_so_far() {
    let so_far = cut_short(10, 520, 520);
    let projection = so_far.project(200_000.0, 3_400_000.0, 0.5);
    let projection = projection.expect("a projection");
    assert!(projection.falls_short());
    assert_eq!(
        projection.to_string(),
        "projected ~34.6% < required 50% at 5 records/sec (need ~83 min to clear floor)"
    );
    let enough = so_far.project(200_000.0, 6_000_000.0, 0.5);
    assert!(!enough.expect("a projection").falls_short());

    assert_eq!(cut_short(4, 520, 520).project(60_000.0, 1.0, 0.5), None);
    assert_eq!(so_far.project(29_999.0, 1.0, 0.5), None);
    assert_eq!(so_far.project(60_000.0, 1.0, 0.0), None);
    assert_eq!(so_far.project(60_000.0, f64::INFINITY, 0.5), None);
}

#[test]
fn plans_for_the_files_that_can_be_finished() {
    // Twenty seconds a file, for nine tenths of the time.
    let so_far = cut_short(10, 520, 520);
    assert_eq!(so_far.files_in_time(200_000.0, 3_400_000.0), 163);
    assert_eq!(
        cut_short(5, 520, 520).files_in_time(3_590_000.0, 10_000.0),
        10
    );
    assert_eq!(
        cut_short(10, 40, 40).files_in_time(10_000.0, 3_600_000.0),
        40
    );
    assert_eq!(
        cut_short(30, 520, 520).files_in_time(600_000.0, -5_000.0),
        30
    );
}
