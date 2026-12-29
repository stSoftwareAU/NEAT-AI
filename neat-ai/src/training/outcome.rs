//! What a finished run amounts to: the error to record, and how much of the
//! finishing work there is still time for.

use std::fs;
use std::path::{Path, PathBuf};

use neat_core::{JsonObject, JsonValue};

use crate::js_text::{number, parse_float, trim};
use crate::training::settings::is_past;

/// The trainer's error measurement of the best weights.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum BestMeasure {
    /// Over every record, with this mean.
    Full(f64),
    /// Over some of the records only, so it is no score.
    Partial,
    /// Not measured.
    Unmeasured,
}

impl BestMeasure {
    /// The trainer's name for it.
    pub fn kind(self) -> &'static str {
        match self {
            Self::Full(_) => "full",
            Self::Partial => "partial",
            Self::Unmeasured => "unmeasured",
        }
    }
}

/// What the trainer answered.
#[derive(Debug, Clone, PartialEq)]
pub enum Response {
    /// From a trainer that takes a deadline: the answer says it all.
    Deadline {
        /// The measurement of the best weights.
        best_measure: BestMeasure,
        /// Epochs that ran to their end.
        completed_epochs: f64,
        /// Whether the deadline stopped the run.
        timed_out: bool,
        /// Whether a stopped run had changed any weight.
        weights_changed: bool,
        /// Where a stopped run was.
        phase: Option<String>,
    },
    /// From an older trainer: its journal, when it can be read, says more.
    Legacy {
        /// The best error it reports.
        best_mse: Option<f64>,
        /// The epochs it reports.
        epochs: f64,
        /// Its record of each epoch.
        journal_path: Option<PathBuf>,
    },
}

/// A run that the trainer has finished with.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    /// The creature's error before training, when it has one.
    pub carried_error: Option<f64>,
    /// The time now.
    pub now: f64,
    /// When the run is out of time, or zero for never.
    pub timeout_ts: f64,
    /// What the trainer answered.
    pub response: Response,
}

/// The finishing work a run gets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Finalisation {
    /// Nothing was trained: give the input creature back.
    Input,
    /// Out of time: give the trained weights back as they are.
    Stopped,
    /// All of it.
    Full,
}

/// What a run amounts to.
#[derive(Debug, Clone, PartialEq)]
pub struct Outcome {
    /// Epochs to report, at least one.
    pub iteration: f64,
    /// The error to record. `None` when there is none to trust.
    pub error: Option<f64>,
    /// Whether the trainer's deadline stopped the run.
    pub timed_out: bool,
    /// The measurement, from a trainer that gives one.
    pub best_measure: Option<BestMeasure>,
    /// The finishing work to do.
    pub finalisation: Finalisation,
    /// What to tell the log, when the run was cut short.
    pub note: Option<String>,
}

/// The creature's error before training: the first of its `error` and
/// `untrained-error` tags that starts with a finite number.
pub fn carried_error(error_tag: Option<&str>, untrained_error_tag: Option<&str>) -> Option<f64> {
    error_tag
        .and_then(parse_float)
        .or_else(|| untrained_error_tag.and_then(parse_float))
}

/// Settles what `run` amounts to.
pub fn judge(run: &Run) -> Outcome {
    let late = is_past(run.now, run.timeout_ts);
    let late_note = || {
        late.then(|| {
            "reached its deadline before finalisation; returning the trained weights without a compacted copy"
                .to_string()
        })
    };
    let finalisation = if late {
        Finalisation::Stopped
    } else {
        Finalisation::Full
    };
    match &run.response {
        Response::Legacy {
            best_mse,
            epochs,
            journal_path,
        } => {
            let journal = journal_path.as_deref().and_then(read_journal);
            let (error, epochs) = journal.unwrap_or((*best_mse, *epochs));
            Outcome {
                iteration: epochs.max(1.0),
                error,
                timed_out: false,
                best_measure: None,
                finalisation,
                note: late_note(),
            }
        }
        Response::Deadline {
            best_measure,
            completed_epochs,
            timed_out,
            weights_changed,
            phase,
        } => {
            // Stopped before it trained anything.
            let untrained = *timed_out && *completed_epochs == 0.0 && !*weights_changed;
            // Only a full measurement is a score. A partial one never is, and
            // none is made up.
            let (error, error_note) = match (best_measure, run.carried_error) {
                (BestMeasure::Full(mse), _) => (Some(*mse), String::new()),
                (_, None) => (
                    None,
                    "; error is NaN (no finite pre-training error tag or untrained-error tag)"
                        .to_string(),
                ),
                (_, Some(carried)) => (
                    Some(carried),
                    format!(
                        "; error carried from the pre-training error ({}, the error or untrained-error tag)",
                        number(carried)
                    ),
                ),
            };
            let note = if *timed_out {
                let returning = if untrained {
                    "; returning the input creature"
                } else {
                    "; returning the trained weights without a compacted copy"
                };
                Some(format!(
                    "stopped by the native deadline (phase {}, {} epoch(s), weights changed: {weights_changed}, best measure: {}){error_note}{returning}",
                    phase.as_deref().unwrap_or("unknown"),
                    number(*completed_epochs),
                    best_measure.kind(),
                ))
            } else {
                late_note()
            };
            Outcome {
                iteration: completed_epochs.max(1.0),
                error,
                timed_out: *timed_out,
                best_measure: Some(*best_measure),
                finalisation: match (untrained, *timed_out) {
                    (true, _) => Finalisation::Input,
                    (false, true) => Finalisation::Stopped,
                    (false, false) => finalisation,
                },
                note,
            }
        }
    }
}

/// The best error and the epochs completed, as an older trainer's journal
/// records them. `None` when it cannot be read, or a line of it is not a
/// record: the trainer's own answer then stands.
fn read_journal(path: &Path) -> Option<(Option<f64>, f64)> {
    // A folder or a pipe is no journal.
    if !fs::metadata(path).ok()?.is_file() {
        return None;
    }
    let text = fs::read(path).ok()?;
    let mut baseline = None;
    let mut best: Option<f64> = None;
    let mut completed = 0.0_f64;
    for line in String::from_utf8_lossy(&text).split('\n') {
        if trim(line).is_empty() {
            continue;
        }
        let record = JsonValue::parse(line).ok()?;
        if record == JsonValue::Null {
            return None;
        }
        let Some(record) = record.as_object() else {
            continue;
        };
        if record.get("kind").and_then(JsonValue::as_str) != Some("epoch") {
            continue;
        }
        completed = completed.max(figure(record, "epoch").unwrap_or(0.0));
        baseline = baseline.or_else(|| figure(record, "beforeMse"));
        if record.get("accepted") == Some(&JsonValue::Bool(true))
            && let Some(after) = figure(record, "afterMse")
        {
            best = Some(best.map_or(after, |best| best.min(after)));
        }
    }
    Some((best.or(baseline), completed))
}

fn figure(record: &JsonObject, name: &str) -> Option<f64> {
    record.get(name).and_then(JsonValue::as_number)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LATE_NOTE: &str = "reached its deadline before finalisation; returning the trained weights without a compacted copy";

    fn stopped(
        best_measure: BestMeasure,
        completed_epochs: f64,
        weights_changed: bool,
        carried_error: Option<f64>,
    ) -> Run {
        Run {
            carried_error,
            now: 2000.0,
            timeout_ts: 1000.0,
            response: Response::Deadline {
                best_measure,
                completed_epochs,
                timed_out: true,
                weights_changed,
                phase: Some("epoch".to_string()),
            },
        }
    }

    fn completed(now: f64, timeout_ts: f64) -> Run {
        Run {
            carried_error: Some(0.9),
            now,
            timeout_ts,
            response: Response::Deadline {
                best_measure: BestMeasure::Full(0.25),
                completed_epochs: 2.0,
                timed_out: false,
                weights_changed: false,
                phase: None,
            },
        }
    }

    fn legacy(journal_path: Option<PathBuf>) -> Run {
        Run {
            carried_error: Some(0.9),
            now: 500.0,
            timeout_ts: 1000.0,
            response: Response::Legacy {
                best_mse: Some(0.75),
                epochs: 5.0,
                journal_path,
            },
        }
    }

    fn journal(text: &str) -> (Option<f64>, f64) {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let path = folder.path().join("journal.jsonl");
        fs::write(&path, text).expect("a journal");
        let outcome = judge(&legacy(Some(path)));
        (outcome.error, outcome.iteration)
    }

    #[test]
    fn the_error_tag_comes_before_the_untrained_one() {
        assert_eq!(carried_error(Some("0.5"), Some("0.7")), Some(0.5));
        assert_eq!(carried_error(Some("undefined"), Some("0.7")), Some(0.7));
        assert_eq!(carried_error(None, Some("0.7 or so")), Some(0.7));
        assert_eq!(carried_error(Some("Infinity"), None), None);
        assert_eq!(carried_error(None, Some("undefined")), None);
        assert_eq!(carried_error(None, None), None);
    }

    #[test]
    fn a_run_out_of_time_before_it_began_gives_the_input_back() {
        for (carried, note) in [
            (
                Some(0.5),
                "stopped by the native deadline (phase epoch, 0 epoch(s), weights changed: false, best measure: unmeasured); error carried from the pre-training error (0.5, the error or untrained-error tag); returning the input creature",
            ),
            (
                None,
                "stopped by the native deadline (phase epoch, 0 epoch(s), weights changed: false, best measure: unmeasured); error is NaN (no finite pre-training error tag or untrained-error tag); returning the input creature",
            ),
        ] {
            let expected = Outcome {
                iteration: 1.0,
                error: carried,
                timed_out: true,
                best_measure: Some(BestMeasure::Unmeasured),
                finalisation: Finalisation::Input,
                note: Some(note.to_string()),
            };
            let run = stopped(BestMeasure::Unmeasured, 0.0, false, carried);
            assert_eq!(judge(&run), expected);
        }
    }

    #[test]
    fn a_run_stopped_after_training_keeps_its_weights() {
        for (epochs, changed) in [(0.0, true), (3.0, false), (3.0, true)] {
            let outcome = judge(&stopped(BestMeasure::Partial, epochs, changed, Some(0.5)));
            assert_eq!(outcome.finalisation, Finalisation::Stopped);
            // A partial measurement is never the error.
            assert_eq!(outcome.error, Some(0.5));
            assert_eq!(outcome.iteration, if epochs == 0.0 { 1.0 } else { 3.0 });
        }
        let outcome = judge(&stopped(BestMeasure::Partial, 3.0, true, None));
        assert_eq!(outcome.error, None);
        assert_eq!(
            outcome.note.as_deref(),
            Some(
                "stopped by the native deadline (phase epoch, 3 epoch(s), weights changed: true, best measure: partial); error is NaN (no finite pre-training error tag or untrained-error tag); returning the trained weights without a compacted copy"
            )
        );
    }

    #[test]
    fn a_full_measurement_is_the_error() {
        let outcome = judge(&stopped(BestMeasure::Full(0.25), 1.0, true, Some(0.5)));
        assert_eq!(outcome.error, Some(0.25));
        assert_eq!(
            outcome.note.as_deref(),
            Some(
                "stopped by the native deadline (phase epoch, 1 epoch(s), weights changed: true, best measure: full); returning the trained weights without a compacted copy"
            )
        );
    }

    #[test]
    fn a_completed_run_is_finalised_until_its_deadline_has_passed() {
        for (now, timeout_ts, finalisation, note) in [
            (1000.0, 1000.0, Finalisation::Full, None),
            (1001.0, 1000.0, Finalisation::Stopped, Some(LATE_NOTE)),
            (9e15, 0.0, Finalisation::Full, None),
        ] {
            let expected = Outcome {
                iteration: 2.0,
                error: Some(0.25),
                timed_out: false,
                best_measure: Some(BestMeasure::Full(0.25)),
                finalisation,
                note: note.map(str::to_string),
            };
            assert_eq!(judge(&completed(now, timeout_ts)), expected, "{now}");
        }
    }

    #[test]
    fn an_older_trainer_is_read_from_its_answer() {
        let expected = Outcome {
            iteration: 5.0,
            error: Some(0.75),
            timed_out: false,
            best_measure: None,
            finalisation: Finalisation::Full,
            note: None,
        };
        assert_eq!(judge(&legacy(None)), expected);
        let missing = Path::new("no-such-journal").to_path_buf();
        assert_eq!(judge(&legacy(Some(missing))), expected);

        let mut late = legacy(None);
        late.now = 1001.0;
        let outcome = judge(&late);
        assert_eq!(outcome.finalisation, Finalisation::Stopped);
        assert_eq!(outcome.note.as_deref(), Some(LATE_NOTE));
    }

    #[test]
    fn the_journal_keeps_the_best_accepted_epoch() {
        let text = concat!(
            "{\"kind\":\"start\",\"epoch\":9}\r\n",
            "{\"kind\":\"epoch\",\"epoch\":1,\"beforeMse\":0.8,\"afterMse\":0.4,\"accepted\":true}\n",
            "\n",
            "{\"kind\":\"epoch\",\"epoch\":2,\"beforeMse\":0.4,\"afterMse\":0.6,\"accepted\":true}\n",
            "{\"kind\":\"epoch\",\"epoch\":3,\"beforeMse\":0.4,\"afterMse\":0.1,\"accepted\":false}\n",
        );
        assert_eq!(journal(text), (Some(0.4), 3.0));
    }

    #[test]
    fn a_journal_with_nothing_accepted_gives_the_first_baseline() {
        let text = concat!(
            "{\"kind\":\"epoch\",\"epoch\":1,\"beforeMse\":null,\"accepted\":false}\n",
            "{\"kind\":\"epoch\",\"epoch\":2,\"beforeMse\":0.8,\"afterMse\":0.9,\"accepted\":false}\n",
        );
        assert_eq!(journal(text), (Some(0.8), 2.0));
        assert_eq!(journal(""), (None, 1.0));
    }

    #[test]
    fn a_broken_journal_leaves_the_answer_standing() {
        let epoch = r#"{"kind":"epoch","epoch":1,"beforeMse":0.8}"#;
        for broken in ["{\"kind\":", "null"] {
            let text = format!("{epoch}\n{broken}\n");
            assert_eq!(journal(&text), (Some(0.75), 5.0), "{broken}");
        }
    }
}
