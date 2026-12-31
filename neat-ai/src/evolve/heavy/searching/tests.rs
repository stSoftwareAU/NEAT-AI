use tempfile::TempDir;

use super::*;
use crate::colour::Colours;
use crate::evolve::heavy::tests::means;
use crate::evolve::member::tests::small;
use crate::options::Environment;

const PARTS: Parts = Parts {
    recording: 1.0,
    analysis: 1.0,
};

fn order(creature: Creature) -> Order {
    Order {
        source: Member::new(creature),
        parts: PARTS,
        hard_deadline: None,
        seed: Some(3),
    }
}

/// A creature with two neurons before its output, of which the second doesn't read
/// the input.
fn wide() -> Creature {
    let neuron =
        |uuid| format!(r#"{{"type":"hidden","uuid":"{uuid}","bias":0.1,"squash":"TANH"}}"#);
    let synapse = |from, to| format!(r#"{{"fromUUID":"{from}","toUUID":"{to}","weight":0.5}}"#);
    Creature::from_json(&format!(
        r#"{{"input":1,"output":1,"forwardOnly":true,
        "neurons":[{},{},{{"type":"output","uuid":"output-0","bias":0,"squash":"IDENTITY"}}],
        "synapses":[{},{},{}]}}"#,
        neuron("hidden-1"),
        neuron("hidden-2"),
        synapse("input-0", "hidden-1"),
        synapse("hidden-1", "hidden-2"),
        synapse("hidden-2", "output-0"),
    ))
    .unwrap()
}

#[test]
fn a_search_without_a_gpu_changes_no_structure() {
    let folder = TempDir::new().unwrap();
    let runs = folder.path().join("runs");
    let options = format!(
        r#"{{"costName":"MSE","verbose":true,"discoveryBaseDirectory":"{}"}}"#,
        runs.display()
    );
    let means = means(&folder, &options, Environment::default());
    let order = order(wide());
    let control = Control::default();
    let found = means
        .search(means.corpus.as_ref().unwrap(), &order, &control)
        .unwrap();

    assert_eq!(found.id, order.source.uuid());
    assert_eq!(found.outcome, Discovered::AnalysisIncomplete);
    assert!(found.creature.is_none());
    let log = control.take_log().lines;
    let start = format!(
        "[Neat] Discovery completed for {} after ",
        last_eight(&found.id)
    );
    let said = log.iter().filter(|line| line.text.starts_with(&start));
    assert_eq!(said.count(), 1);
    // The search has made its folder there, and cleared it away.
    assert!(runs.is_dir());
    assert!(!runs.join(&found.id).exists());
}

#[test]
fn a_search_that_is_stopped_finds_nothing() {
    let folder = TempDir::new().unwrap();
    let options = format!(
        r#"{{"costName":"MSE","discoveryBaseDirectory":"{}"}}"#,
        folder.path().join("runs").display()
    );
    let means = means(&folder, &options, Environment::default());
    let control = Control::default();
    control.stop("the run is over");
    let failed = means
        .search(means.corpus.as_ref().unwrap(), &order(wide()), &control)
        .unwrap_err();
    assert!(failed.to_string().contains("the run is over"), "{failed}");
}

#[test]
fn what_was_found_is_added() {
    let folder = TempDir::new().unwrap();
    let means = means(&folder, r#"{"costName":"MSE"}"#, Environment::default());
    let order = order(wide());
    let search = means.searching(means.corpus.as_ref().unwrap(), &order, Some(1));
    let improved = |proposals: &str| {
        let proposals = JsonValue::parse(proposals).unwrap();
        let proposals = proposals.as_array().unwrap();
        means.improved(
            &search,
            proposals,
            &Numbers::new(Some(1)),
            &Control::default(),
        )
    };

    let better =
        improved(r#"[{"fromNeuronUuid":"input-0","toNeuronUuid":"hidden-2","weight":0.25}]"#)
            .unwrap();
    let structure = better.structure();
    assert_eq!(structure.synapses.len(), 4);
    let added = |from: &str, to: &str| {
        let mut all = structure.synapses.iter();
        all.any(|synapse| synapse.from_uuid == from && synapse.to_uuid == to)
    };
    assert!(added("input-0", "hidden-2"));
    assert_eq!(better.tags().get("approach"), Some("discovered"));
    assert_eq!(better.tags().get("discoveryID"), Some(order.source.uuid()));
    assert!(improved("[]").is_none());
}

#[test]
fn the_outside_is_told_how_a_search_ended() {
    use Outcome::*;
    for ended in [
        Completed,
        SkippedRecordingFailed,
        SkippedRecordCoverage,
        SkippedMaxNeurons,
        AnalysisTimeout,
        Stalled,
        NativeAnalysisUnavailable,
        NativeAnalysisPartial,
    ] {
        assert_eq!(outcome(ended, true), Discovered::Improved);
        let without = match ended {
            Completed => Discovered::NoChange,
            _ => Discovered::AnalysisIncomplete,
        };
        assert_eq!(outcome(ended, false), without, "{ended:?}");
    }
    assert_eq!(outcome(HeapAborted, true), Discovered::HeapCriticalSkip);
    assert_eq!(outcome(HeapAborted, false), Discovered::HeapCriticalSkip);
}

#[test]
fn a_neuron_goes_by_its_uuid_or_its_number() {
    let text = |uuid: &str| FocusNeuron::Uuid(uuid.to_owned());
    let named = |neurons: &[FocusNeuron]| uuids_of(&wide(), neurons);
    assert_eq!(
        named(&[FocusNeuron::Id(0.0), FocusNeuron::Id(-1.0)]),
        ["input-0", "output-0"]
    );
    // The number that TypeScript gives the neuron `hidden-2`.
    let number = 1_775_329_649.0;
    assert_eq!(named(&[FocusNeuron::Id(number)]), ["hidden-2"]);
    assert_eq!(
        named(&[text(" hidden-1 "), text("1775329649"), text("input-0")]),
        ["hidden-1", "hidden-2", "input-0"]
    );
    // The search says that it doesn't know these.
    assert_eq!(
        named(&[FocusNeuron::Id(7.0), text("gone"), text(" "), text("-2")]),
        ["7", "gone", "-2"]
    );
}

#[test]
fn the_time_to_search_follows_from_the_size() {
    let folder = TempDir::new().unwrap();
    let means = means(&folder, "{}", Environment::default());
    let notes = Notes::new(true, Colours(false));
    let source = Member::new(small(1.0));
    let parts = means.time_to_search(&source, 30.0, &notes);
    assert_eq!(parts.recording, for_size(2, 1));
    assert_eq!(parts.analysis, 10.0);

    let said = notes.read(std::time::Duration::ZERO);
    let said = format!("{said:?}");
    assert!(
        said.contains("(neurons=2, synapses=1), effective="),
        "{said}"
    );
    assert!(said.contains("of 30m budget\""), "{said}");
}

#[test]
fn a_task_that_ends_soon_cuts_the_search() {
    let folder = TempDir::new().unwrap();
    let end = (system_epoch_ms() as f64 / 1_000.0 + 600.0).floor();
    let environment = [("GRQ_TASK_DEADLINE_EPOCH".to_owned(), number(end))];
    let means = means(&folder, "{}", environment.into_iter().collect());
    let notes = Notes::new(true, Colours(false));
    let parts = means.time_to_search(&Member::new(small(1.0)), 30.0, &notes);
    assert!(parts.recording + parts.analysis < 10.0);
    let said = format!("{:?}", notes.read(std::time::Duration::ZERO));
    assert!(said.contains("(clamped by task budget)"), "{said}");
}
