//! How much of the training data a recording got through, and whether that is
//! enough to analyse.
//!
//! The files come in a random order, so the first few are a fair sample of them
//! all. When the time will not do for every file, the recording settles for as
//! many as it can finish, and is measured against those.

use std::fmt;

use crate::js_text::to_fixed;

/// How many files it takes to know how fast the recording goes.
const FILES_FOR_A_PACE: usize = 5;

/// How long it takes to know how fast the recording goes, in milliseconds.
const TIME_FOR_A_PACE: f64 = 30_000.0;

/// A narrowed recording has at least this many files. Fewer say too little about
/// the rest.
const FEWEST_FILES: usize = 10;

/// How much of the time left a narrowed recording is planned to take.
const TIME_TO_PLAN_FOR: f64 = 0.9;

/// How far a recording got.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Coverage {
    /// How many samples were recorded.
    pub records: usize,
    /// How many files were gone through, the last perhaps in part.
    pub files: usize,
    /// How many files the recording set out to go through.
    pub file_set: usize,
    /// How many files there are.
    pub all_files: usize,
    /// Whether the time ran out before `file_set` files were done.
    pub timed_out: bool,
}

/// What the pace so far comes to by the end of the time.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Projection {
    /// How many samples are recorded each second.
    pub records_per_second: f64,
    /// Which part of the samples will be recorded, from 0 to 1.
    pub fraction: f64,
    /// Which part is needed.
    pub minimum: f64,
    /// How many more minutes that would take.
    pub minutes_needed: f64,
}

impl Coverage {
    /// How many samples all of the files would give, going by those so far.
    #[must_use]
    pub fn expected_records(&self) -> f64 {
        let records = self.records as f64;
        if self.files == 0 || self.files >= self.file_set {
            return records;
        }
        let expected = records / self.files as f64 * self.file_set as f64;
        (expected + 0.5).floor().max(records)
    }

    /// Which part of the samples was recorded, from 0 to 1.
    #[must_use]
    pub fn fraction(&self) -> f64 {
        if self.records == 0 {
            return 0.0;
        }
        (self.records as f64 / self.expected_records()).min(1.0)
    }

    /// Whether an analysis would only waste its time on this. That takes a
    /// recording that ran out of time. A `minimum` of 0 never says so.
    #[must_use]
    pub fn is_too_little(&self, minimum: f64) -> bool {
        let narrowed = self.file_set < self.all_files;
        minimum > 0.0
            && self.timed_out
            && (self.records == 0
                || narrowed && self.files < FEWEST_FILES
                || self.fraction() < minimum)
    }

    /// What this will come to after another `remaining` milliseconds, if it took
    /// `elapsed` so far. `None` while it is too early to tell, or when there is no
    /// end to the time or no `minimum`.
    #[must_use]
    pub fn project(&self, elapsed: f64, remaining: f64, minimum: f64) -> Option<Projection> {
        let too_early = self.files < FILES_FOR_A_PACE || elapsed < TIME_FOR_A_PACE;
        let endless = remaining == f64::INFINITY;
        if too_early || endless || self.records == 0 || minimum <= 0.0 {
            return None;
        }
        let records = self.records as f64;
        let expected = self.expected_records();
        let records_per_second = records / (elapsed / 1000.0);
        let to_come = records_per_second * (remaining.max(0.0) / 1000.0);
        let missing = (minimum * expected - records).max(0.0);
        Some(Projection {
            records_per_second,
            fraction: ((records + to_come) / expected).min(1.0),
            minimum,
            minutes_needed: missing / records_per_second / 60.0,
        })
    }

    /// How many files can be finished in another `remaining` milliseconds, if it
    /// took `elapsed` for those so far.
    #[must_use]
    pub fn files_in_time(&self, elapsed: f64, remaining: f64) -> usize {
        let more = self.files as f64 * remaining.max(0.0) * TIME_TO_PLAN_FOR / elapsed;
        // The little extra is for a whole number that came out just below itself.
        let more = (more + 1e-9).floor() as usize;
        self.files
            .saturating_add(more)
            .max(FEWEST_FILES)
            .min(self.file_set)
    }
}

impl Projection {
    /// Whether the recording will end with too little.
    #[must_use]
    pub fn falls_short(&self) -> bool {
        self.fraction < self.minimum
    }
}

impl fmt::Display for Coverage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{} / ~{} records (~{}% coverage, {}/{} files)",
            grouped(self.records),
            grouped(self.expected_records() as usize),
            to_fixed(self.fraction() * 100.0, 1),
            self.files,
            self.file_set
        )
    }
}

impl fmt::Display for Projection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "projected ~{}% < required {}% at {} records/sec (need ~{} min to clear floor)",
            to_fixed(self.fraction * 100.0, 1),
            to_fixed(self.minimum * 100.0, 0),
            to_fixed(self.records_per_second, 0),
            to_fixed(self.minutes_needed, 0)
        )
    }
}

/// `number` with a comma between the thousands.
fn grouped(number: usize) -> String {
    let digits = number.to_string();
    let mut out = String::with_capacity(digits.len() * 4 / 3);
    for (at, digit) in digits.char_indices() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}
