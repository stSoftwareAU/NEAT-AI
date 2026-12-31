use std::sync::Arc;
use std::time::Duration;

use neat_core::JsonValue;
use tempfile::TempDir;

use super::*;
use crate::colour::Colours;
use crate::evolve::events::{Note, Notes};
use crate::evolve::recorded::{self, Recorded, differences, get, text};

/// A run with the population that was recorded.
fn started(folder: &TempDir) -> State {
    let (given, first) = recorded::given(folder.path());
    let notes = Arc::new(Notes::new(false, Colours(false)));
    let mut run = State::new(given, notes).unwrap();
    assert!(run.populate(first, Vec::new(), &|| true).unwrap());
    run
}

fn parsed(value: &impl serde::Serialize) -> JsonValue {
    JsonValue::parse(&serde_json::to_string(value).unwrap()).unwrap()
}

/// The creature as JSON. The order of the weights in its memetic record means
/// nothing, so they are sorted.
fn written(creature: &Creature) -> JsonValue {
    let mut creature = creature.clone();
    if let Some(record) = creature.memetic() {
        let mut record = record.clone();
        let mut weights = get(&JsonValue::Object(record.clone()), "weights")
            .as_array()
            .unwrap()
            .to_vec();
        weights.sort_by_key(ToString::to_string);
        record.insert("weights", JsonValue::Array(weights));
        creature.set_memetic(record).unwrap();
    }
    JsonValue::parse(&creature.to_json().unwrap()).unwrap()
}

#[test]
fn the_first_generation_is_the_recorded_one() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    let recorded = Recorded::read();
    let step = run.step(&|| true).unwrap().unwrap();

    let events = run.notes.read(Duration::ZERO).into_iter();
    let events: Vec<_> = events
        .filter_map(|note| match note {
            Note::Event(event) => Some(event.what),
            Note::Line(_) | Note::Ask(_) => None,
        })
        .collect();
    let [
        Happening::SpeciesAdjusted {
            species_summary, ..
        },
    ] = &events[..]
    else {
        panic!("{events:?}");
    };
    let expected = recorded.list("species");
    assert_eq!(species_summary.len(), expected.len());
    for (species, expected) in species_summary.iter().zip(expected) {
        let mut expected = expected.as_object().unwrap().clone();
        expected.remove("creatures");
        let found = differences(&parsed(species), &JsonValue::Object(expected));
        assert_eq!(found, Vec::<String>::new());
    }

    let champion = get(&recorded.expected, "champion");
    assert_eq!(step.fittest.uuid(), text(champion, "uuid"));

    let expected = recorded.list("nextPopulation");
    let uuids: Vec<_> = run.members.iter().map(Member::uuid).collect();
    let recorded: Vec<_> = expected.iter().map(|one| text(one, "uuid")).collect();
    assert_eq!(uuids, recorded);
    for (place, (member, expected)) in run.members.iter().zip(expected).enumerate() {
        let expected = Creature::from_json(&get(expected, "creature").to_string()).unwrap();
        let found = differences(&written(member.creature()), &written(&expected));
        assert_eq!(found, Vec::<String>::new(), "creature {place}");
    }
}

fn uuids(run: &State) -> Vec<String> {
    let members = run.members.iter();
    members.map(|member| member.uuid().to_owned()).collect()
}

/// What the run has said, as text.
fn said(run: &State) -> String {
    let mut text = String::new();
    for note in run.notes.read(Duration::ZERO) {
        if let Note::Line(line) = note {
            text += &line.text;
            text.push('\n');
        }
    }
    text
}

#[test]
fn a_run_gets_better_and_keeps_its_size() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    let mut scores = Vec::new();
    for generation in 1..=8 {
        let step = run.step(&|| true).unwrap().unwrap();
        assert_eq!(run.generation, generation);
        assert!(run.members.len() <= 20, "{}", run.members.len());
        let unique: std::collections::BTreeSet<_> = uuids(&run).into_iter().collect();
        assert_eq!(unique.len(), run.members.len());
        assert!(step.average < step.fittest.rank());
        scores.push(step.fittest.rank());
    }
    assert!(scores.is_sorted(), "{scores:?}");
    assert!(scores[0] < scores[7], "{scores:?}");
}

#[test]
fn a_generation_that_is_given_up_changes_nothing() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    run.step(&|| true).unwrap().unwrap();
    let before = uuids(&run);
    let best = run.fittest.clone().unwrap();
    said(&run);
    assert!(run.step(&|| false).unwrap().is_none());
    assert_eq!(uuids(&run), before);
    assert_eq!(run.fittest.as_ref().unwrap().uuid(), best.uuid());
    assert!(said(&run).contains("Generation 2 abandoned past the hard deadline while fitness"));
}

#[test]
fn a_generation_given_up_late_keeps_the_creatures_and_their_scores() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    // The more often it is asked before it is told to stop, the later that comes.
    for asked in [5, 20, 60, 120, 200] {
        let mut before = uuids(&run);
        let left = std::cell::Cell::new(asked);
        let go_on = || {
            left.set(left.get() - 1);
            left.get() > 0
        };
        let step = run.step(&go_on).unwrap();
        if step.is_some() {
            continue;
        }
        let mut after = uuids(&run);
        before.sort();
        after.sort();
        assert_eq!(after, before, "asked {asked} times");
        assert!(said(&run).contains("abandoned past the hard deadline"));
        // The run could go on from here.
        assert!(run.step(&|| true).unwrap().is_some());
    }
}

#[test]
fn a_piece_of_dna_joins_the_population_once() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    let dna = |text: &str| crispr::Dna::read(&crate::options::Value::from_json(&parse(text)));
    let good = r#"{"id": "more", "mode": "insert", "neurons": [
        {"type": "hidden", "id": 7, "uuid": "more-hidden", "bias": 0.5, "squash": "TANH"}
    ], "synapses": [
        {"fromUUID": "input-0", "toUUID": "more-hidden", "weight": 0.25},
        {"fromUUID": "more-hidden", "toUUID": "output-0", "weight": 0.5}
    ]}"#;
    run.dna = vec![
        super::super::state::Piece {
            name: "broken".to_owned(),
            dna: dna(r#"{"id": "broken", "mode": "sideways", "synapses": []}"#),
        },
        super::super::state::Piece {
            name: "more".to_owned(),
            dna: dna(good),
        },
    ];
    run.step(&|| true).unwrap().unwrap();
    let said = said(&run);
    assert!(said.contains("CRISPR 'broken' skipped ("), "{said}");
    let last = run.members.last().unwrap();
    assert!(
        last.tag("CRISPR-DNA")
            .is_some_and(|dna| dna.contains("more")),
        "{said}"
    );
}

fn parse(text: &str) -> JsonValue {
    JsonValue::parse(text).unwrap()
}

/// A run whose settings are changed before it starts out from `first`.
fn started_with(
    folder: &TempDir,
    is_verbose: bool,
    change: impl FnOnce(&mut crate::options::EvolveConfig, &mut Creature),
) -> State {
    let (mut given, mut first) = recorded::given(folder.path());
    change(Arc::make_mut(&mut given.means.config), &mut first);
    let notes = Arc::new(Notes::new(is_verbose, Colours(false)));
    let mut run = State::new(given, notes).unwrap();
    assert!(run.populate(first, Vec::new(), &|| true).unwrap());
    run
}

#[test]
fn structure_only_grows_until_the_warm_up_ends() {
    let folder = TempDir::new().unwrap();
    let mut run = started_with(&folder, false, |_, first| {
        first.tags_mut().set("warmupGenerations", "4");
        first.tags_mut().set("currentGeneration", "1");
    });
    let size = |member: &Member| member.creature().structure().synapses.len();
    let least = size(&run.members[0]);
    for generation in 2..=6_u8 {
        let step = run.step(&|| true).unwrap().unwrap();
        let is_locked = generation <= 4;
        let told = generation.to_string();
        let expected = is_locked.then_some(&told[..]);
        assert_eq!(step.fittest.tag("currentGeneration"), expected);
        assert_eq!(step.fittest.tag("warmupGenerations").is_some(), is_locked);
        if is_locked {
            assert!(run.members.iter().all(|member| size(member) >= least));
        }
    }
    let lifted = "warm-up: structural lock lifted at currentGeneration=5 (warmupGenerations=4)";
    assert_eq!(said(&run).matches(lifted).count(), 1);
}

#[test]
fn creatures_that_cannot_be_scored_have_no_children() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    for member in &mut run.members[3..] {
        member.set_score(f64::INFINITY, f64::NEG_INFINITY);
    }
    let worst = run.members[19].uuid()[..8].to_owned();
    let step = run.step(&|| true).unwrap().unwrap();
    assert!(step.fittest.rank().is_finite());
    let said = said(&run);
    let left_out = "has non-finite score (-Infinity), excluding from genus";
    assert_eq!(said.matches(left_out).count(), 17, "{said}");
    assert!(said.contains(&format!("Creature {worst} {left_out}")));
    assert!(run.step(&|| true).unwrap().is_some());
}

#[test]
fn each_score_is_written_for_later_runs() {
    let (folder, experiments) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let mut run = started_with(&folder, false, |config, _| {
        config.experiment_store = Some(experiments.path().to_str().unwrap().to_owned());
    });
    let scored = uuids(&run);
    let step = run.step(&|| true).unwrap().unwrap();
    let written = |uuid: &str| fs::read_to_string(score_file(experiments.path(), uuid)).unwrap();
    for uuid in &scored {
        assert!(written(uuid).parse::<f64>().unwrap().is_finite());
    }
    assert_eq!(written(step.fittest.uuid()), number(step.fittest.rank()));
}

#[test]
fn scores_that_cannot_be_written_end_the_run() {
    let folder = TempDir::new().unwrap();
    // A file is where the folder should be.
    let file = folder.path().join("0.bin");
    let mut run = started(&folder);
    Arc::make_mut(&mut run.means.config).experiment_store = Some(file.to_str().unwrap().to_owned());
    let error = run.step(&|| true).unwrap_err().to_string();
    assert!(error.contains("the score"), "{error}");
}

#[test]
fn a_generation_says_what_it_did_when_asked() {
    let folder = TempDir::new().unwrap();
    let mut run = started_with(&folder, true, |config, _| config.mutation_rate = 1.0);
    let first = run.step(&|| true).unwrap().unwrap();
    // What a change was worth is known once the creature has its score.
    let second = run.step(&|| true).unwrap().unwrap();
    assert!(
        first
            .operators
            .operators
            .iter()
            .any(|(_, own)| own.applied > 0)
    );
    assert!(
        second
            .operators
            .operators
            .iter()
            .any(|(_, own)| own.evaluated > 0)
    );
    let said = said(&run);
    for line in ["[Timing] fitness=", "[Throughput] wall=", "[MutationOps] "] {
        assert_eq!(said.matches(line).count(), 2, "{line}: {said}");
    }
}

#[test]
fn a_run_past_its_end_tunes_nothing_and_completes_the_generation() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    run.step(&|| true).unwrap().unwrap();
    said(&run);
    run.ends.end = Some(now() - 1.0);
    let step = run.step(&|| true).unwrap();
    assert!(step.is_some());
    assert!(said(&run).contains("fine-tune reached the run's end time; kept 0 candidate(s)"));
}

/// Creatures of a run, each with a score.
fn some_scored(run: &State, scores: &[f64]) -> Vec<Member> {
    let members = run.members.iter().zip(scores);
    members
        .map(|(member, &score)| {
            let mut member = member.clone();
            member.set_score(-score, score);
            member
        })
        .collect()
}

#[test]
fn a_creature_that_is_only_as_good_does_not_take_the_crown() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    let all = some_scored(&run, &[-0.5, -0.5, -0.4, -0.6]);
    let (first, is_new) = run.crown(&all[0]).unwrap();
    assert!(is_new);
    assert_eq!(first.uuid(), all[0].uuid());
    run.fittest = Some(first);

    let (still, is_new) = run.crown(&all[1]).unwrap();
    assert!(!is_new);
    assert_eq!(still.uuid(), all[0].uuid());
    assert!(said(&run).contains("reuse previous fittest."));

    let (better, is_new) = run.crown(&all[2]).unwrap();
    assert!(is_new);
    assert_eq!(
        (better.uuid(), better.tag("score")),
        (all[2].uuid(), Some("-0.4"))
    );

    let error = run.crown(&all[3]).unwrap_err().to_string();
    assert!(
        error.contains("Previous fittest has a higher score"),
        "{error}"
    );
}

#[test]
fn a_run_that_gets_no_further_mutates_more() {
    let folder = TempDir::new().unwrap();
    let mut run = started_with(&folder, true, |config, _| {
        config.plateau_detection.enabled = true;
        config.plateau_detection.window_size = 3;
        config.plateau_detection.response_mutation_multiplier = 2.0;
        config.mutation_rate = 0.3;
    });
    assert_eq!(run.mutation_rate(), 0.3);
    for _ in 0..4 {
        run.plateau.record(-0.5);
    }
    assert_eq!(run.mutation_rate(), 0.6);
    let line = "[Plateau] Stagnation detected - mutation rate increased from 30.0% to 60.0%";
    assert!(said(&run).contains(line));
    run.means = super::super::heavy::Means {
        config: Arc::new(crate::options::EvolveConfig {
            mutation_rate: 0.8,
            ..(*run.means.config).clone()
        }),
        ..run.means.clone()
    };
    assert_eq!(run.mutation_rate(), 1.0);
}

#[test]
fn many_trained_creatures_make_no_larger_population() {
    let folder = TempDir::new().unwrap();
    let run = started_with(&folder, true, |_, _| {});
    let some = |count: usize| -> Vec<Member> {
        let copies = run.members.iter().cycle().map(Member::copy);
        copies.take(count).collect()
    };
    let parts = Parts {
        elitists: some(2),
        trained: some(30),
        tuned: some(4),
        bred: some(3),
        edited: Vec::new(),
    };
    let elitists: Vec<_> = parts.elitists.iter().map(Member::id).collect();
    let members = run.assemble(parts, 2, 2);
    assert_eq!(members.len(), 20);
    let first: Vec<_> = members[..2].iter().map(Member::id).collect();
    assert_eq!(first, elitists);
    let line = "[PopulationBudget] Dropped 19 creature(s) to stay within the effective \
         population size of 20 (elitists=2, trained=30, fineTuned=4, bred=3 (offspring=2 of \
         breedingTarget=2), dna=0)";
    assert!(said(&run).contains(line));
}
