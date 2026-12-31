//! What a run tells whoever started it while it goes on: the lines for the log and
//! the events, in the order they happened.

use std::collections::BTreeMap;
use std::sync::{Condvar, Mutex, PoisonError};
use std::time::Duration;

use jiff::Timestamp;
use serde::Serialize;

use super::judge::Ask;
pub use super::play::{Milestone, Played};
use super::regressions::Reason;
use super::statistics::{Phases, Throughput};
use crate::colour::Colours;
use crate::discovery::log::{Level, Line, Log};
use crate::mutation::Report;

/// The species that a generation has.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesSummary {
    /// What its creatures have in common.
    pub species_key: String,
    /// How many there are.
    pub size: usize,
    /// The best score among them.
    pub best_raw_fitness: f64,
    /// Their mean score.
    pub mean_raw_fitness: f64,
    /// That score shared among them.
    pub adjusted_fitness: f64,
}

/// What became of a discovery.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[allow(missing_docs)]
pub enum Discovered {
    Improved,
    NoChange,
    Timeout,
    HeapCriticalSkip,
    AnalysisIncomplete,
}

/// Something that happened in a run. A score that is not a number is sent as
/// `null`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
#[allow(missing_docs)]
pub enum Happening {
    /// A generation is over.
    GenerationComplete(Box<Generation>),
    /// The best score has stopped rising.
    PlateauDetected {
        generation: u32,
        stagnation_count: u32,
        plateau_threshold: u64,
        improvement_rate: Option<f64>,
        mutation_multiplier: f64,
    },
    /// A discovery ended.
    DiscoveryComplete {
        outcome: Discovered,
        candidate_count: usize,
        elapsed_ms: f64,
    },
    /// A creature played its episodes. One of no use is left out.
    EpisodeTrials(Played),
    /// A generation came that a run with `statistics` tells more of, or the last one.
    EvolverlMilestone(Milestone),
    /// The scored creatures were divided into species.
    SpeciesAdjusted {
        species_count: usize,
        compatibility_threshold: f64,
        species_summary: Vec<SpeciesSummary>,
    },
    /// A creature was not trained, because training has stopped helping.
    TrainingSkipped {
        uuid: String,
        reason: Reason,
        threshold: u64,
        consecutive_no_progress: u64,
        total_skipped: u64,
    },
}

/// What a generation came to.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(missing_docs)]
pub struct Generation {
    pub generation: u32,
    /// The UUID of the fittest creature so far.
    pub best_uuid: String,
    pub best_fitness: f64,
    pub average_fitness: f64,
    pub population_size: usize,
    pub average_neurons: f64,
    pub average_synapses: f64,
    pub elapsed_ms: f64,
    pub phase_timing: Phases,
    pub throughput: Throughput,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_generation: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warmup_lock_active: Option<bool>,
    pub squash_histogram: BTreeMap<String, usize>,
    pub mutation_operators: Report,
}

/// Something that happened, and when.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Event {
    /// The time, as ISO 8601 has it.
    pub timestamp: String,
    /// What it was.
    #[serde(flatten)]
    pub what: Happening,
}

/// One thing that a run has to say.
#[derive(Debug, Clone, PartialEq)]
pub enum Note {
    /// A line for the log.
    Line(Line),
    /// Something that happened.
    Event(Box<Event>),
    /// A question about creatures, for which the run waits.
    Ask(Ask),
}

#[derive(Debug, Default)]
struct Unread {
    notes: Vec<Note>,
    /// Whether these are the last ones.
    is_over: bool,
}

/// The notes that nobody has read yet. Any thread of the run may add to them.
#[derive(Debug, Default)]
pub struct Notes {
    unread: Mutex<Unread>,
    came: Condvar,
    verbose: bool,
    colours: Colours,
}

impl Notes {
    /// None yet. A `verbose` run says more.
    pub fn new(verbose: bool, colours: Colours) -> Self {
        Self {
            verbose,
            colours,
            ..Self::default()
        }
    }

    /// Whether the run says more than it has to.
    pub const fn verbose(&self) -> bool {
        self.verbose
    }

    /// How to colour what is said.
    pub const fn colours(&self) -> Colours {
        self.colours
    }

    /// The notes so far, once there are any, `wait` is over or none are to come.
    /// Nobody else gets them again.
    pub fn read(&self, wait: Duration) -> Vec<Note> {
        let unread = self.unread.lock().unwrap_or_else(PoisonError::into_inner);
        let came = self.came.wait_timeout_while(unread, wait, |unread| {
            unread.notes.is_empty() && !unread.is_over
        });
        let (mut unread, _) = came.unwrap_or_else(PoisonError::into_inner);
        std::mem::take(&mut unread.notes)
    }

    /// Says that none are to come, so that nobody waits for them.
    pub(super) fn close(&self) {
        let mut unread = self.unread.lock().unwrap_or_else(PoisonError::into_inner);
        unread.is_over = true;
        drop(unread);
        self.came.notify_all();
    }

    pub(crate) fn debug(&self, text: impl Into<String>) {
        self.say(Level::Debug, text);
    }

    pub(crate) fn info(&self, text: impl Into<String>) {
        self.say(Level::Info, text);
    }

    pub(crate) fn warn(&self, text: impl Into<String>) {
        self.say(Level::Warn, text);
    }

    pub(crate) fn error(&self, text: impl Into<String>) {
        self.say(Level::Error, text);
    }

    /// Says something that only a verbose run has to say.
    pub(crate) fn detail(&self, text: impl FnOnce() -> String) {
        if self.verbose {
            self.info(text());
        }
    }

    /// Adds what a part of the run has said.
    pub(crate) fn add(&self, log: Log) {
        self.leave(log.lines.into_iter().map(Note::Line));
    }

    pub(crate) fn happened(&self, what: Happening) {
        let timestamp = Timestamp::now();
        let timestamp = format!("{timestamp:.3}");
        self.leave([Note::Event(Box::new(Event { timestamp, what }))]);
    }

    pub(super) fn ask(&self, ask: Ask) {
        self.leave([Note::Ask(ask)]);
    }

    fn say(&self, level: Level, text: impl Into<String>) {
        let text = text.into();
        self.leave([Note::Line(Line { level, text })]);
    }

    fn leave(&self, notes: impl IntoIterator<Item = Note>) {
        let mut unread = self.unread.lock().unwrap_or_else(PoisonError::into_inner);
        unread.notes.extend(notes);
        drop(unread);
        self.came.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_are_read_once_and_in_order() {
        let notes = Notes::new(false, Colours(false));
        notes.info("first");
        notes.happened(Happening::DiscoveryComplete {
            outcome: Discovered::NoChange,
            candidate_count: 2,
            elapsed_ms: 5.0,
        });
        notes.detail(|| unreachable!("this run is not verbose"));
        notes.warn("last");

        let read = notes.read(Duration::ZERO);
        let [Note::Line(first), Note::Event(event), Note::Line(last)] = &read[..] else {
            panic!("{read:?}")
        };
        assert_eq!((first.level, first.text.as_str()), (Level::Info, "first"));
        assert_eq!((last.level, last.text.as_str()), (Level::Warn, "last"));
        let time = &event.timestamp;
        assert!(time.len() == 24 && time.ends_with('Z'), "{time}");
        let mut event = (**event).clone();
        event.timestamp = "then".to_owned();
        assert_eq!(
            serde_json::to_string(&event).unwrap(),
            r#"{"timestamp":"then","kind":"discovery_complete","outcome":"no_change","candidateCount":2,"elapsedMs":5.0}"#
        );
        assert_eq!(notes.read(Duration::ZERO), []);
    }

    #[test]
    fn nobody_waits_for_notes_that_do_not_come() {
        let notes = Notes::new(false, Colours(false));
        std::thread::scope(|scope| {
            let reader = scope.spawn(|| notes.read(Duration::from_secs(60)));
            notes.close();
            assert_eq!(reader.join().unwrap(), []);
        });
        notes.info("the last one");
        assert_eq!(notes.read(Duration::from_secs(60)).len(), 1);
        assert_eq!(notes.read(Duration::from_secs(60)), []);
    }

    #[test]
    fn a_reader_is_told_as_soon_as_there_is_something() {
        let notes = Notes::new(true, Colours(false));
        std::thread::scope(|scope| {
            let reader = scope.spawn(|| notes.read(Duration::from_secs(60)));
            notes.detail(|| "here".to_owned());
            assert_eq!(reader.join().unwrap().len(), 1);
        });
    }
}
