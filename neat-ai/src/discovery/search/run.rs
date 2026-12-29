//! One search from its start to its end.

use std::fmt::Display;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use super::budget::Footprint;
use super::control::Control;
use super::duration::short;
use super::folder::Folder;
use super::forced::Forced;
use super::live::Live;
use super::passes::{Found, Passes};
use super::summary::{Candidates, Summary};
use super::voice::Voice;
use super::waiting::LeftBehind;
use super::{Outcome, Reached, Search, now};
use crate::Error;
use crate::discovery::log::Level::{Error as Bad, Info, Warn};
use crate::discovery::recording::Recording;
use crate::js_text::{grouped, number, to_fixed};
use crate::random::{self, Numbers};

/// How long a step may go on after its deadline, in milliseconds.
const GRACE: f64 = 1000.0;

/// How long the clean-up waits for the steps that were left behind.
const CLEANUP_GRACE: Duration = Duration::from_secs(2);

/// What a search is doing, for the log.
#[derive(Debug, Clone, Copy)]
enum Phase {
    Starting,
    Recording,
    Analysing,
}

/// A search that is under way.
struct Run<'a> {
    search: &'a Search,
    control: &'a Control,
    voice: Voice<'a>,
    started: f64,
    phase: Phase,
    folder: Folder,
    forced: Forced,
    summary: Summary<'a>,
    numbers: Numbers,
    left_behind: LeftBehind,
}

impl Search {
    /// Runs the search. `control` has its log, and can end it early.
    ///
    /// The folder of the search is gone afterwards, whether it went well or not,
    /// unless its files are to be kept.
    pub fn run(&self, control: &Control) -> Result<Found, Error> {
        let started = now();
        let voice = Voice {
            journal: &control.journal,
            id: &self.id,
            verbose: self.verbose,
        };
        let numbers = Numbers::new(self.seed);
        let files = self.files(&numbers)?;
        let rate = match self.sample_rate {
            1.0 => "100".to_string(),
            rate => to_fixed(rate * 100.0, 1),
        };
        voice.progress(format_args!(
            "with {} binary files, sample rate: {rate}%, batch size: {}",
            files.len(),
            grouped(self.chunk.batch)
        ));
        let folder = Folder::new(&self.folder, &self.id, self.reuse_recording)?;
        folder.log_size("discovery start", &control.journal);
        let forced = Forced::new(&self.creature, &self.neurons_first, &voice);
        let starting = now() - started;
        voice.progress(format_args!("initialize time {}", short(starting)));

        let mut run = Run {
            search: self,
            control,
            voice,
            started,
            phase: Phase::Starting,
            folder,
            forced,
            summary: Summary {
                id: &self.id,
                starting,
                ..Summary::default()
            },
            numbers,
            left_behind: LeftBehind::default(),
        };
        let found = run.search(&files);
        if let Err(cause) = &found {
            run.log_failure(cause);
        }
        let started_cleanup = now();
        run.clean_up();
        let Run { mut summary, .. } = run;
        let found = found?;
        if !found.outcome.is_skipped_early() {
            summary.cleanup = now() - started_cleanup;
            summary.total = now() - started;
            summary.effort = found.effort;
            summary.candidates = Candidates::from(&found);
            if self.verbose {
                control.journal.say(Info, summary.to_string());
            }
        }
        Ok(found)
    }

    /// The files with the training data, in a random order.
    fn files(&self, numbers: &Numbers) -> Result<Vec<PathBuf>, Error> {
        let unreadable = |cause: &dyn Display| Error::file(&self.data, "listing it", cause);
        let entries = fs::read_dir(&self.data).map_err(|cause| unreadable(&cause))?;
        let mut files = vec![];
        for entry in entries {
            let path = entry.map_err(|cause| unreadable(&cause))?.path();
            if path.extension().is_some_and(|extension| extension == "bin") {
                files.push(path);
            }
        }
        if files.is_empty() {
            return Err(unreadable(&"No binary files found in the data directory"));
        }
        // The order that a folder gives is no order at all, and not random either.
        files.sort_unstable();
        let mut order: Vec<_> = (0..files.len()).collect();
        random::shuffle(&mut order, &mut || numbers.next());
        Ok(order.into_iter().map(|at| files[at].clone()).collect())
    }
}

/// What there is to analyse.
struct Data {
    recording: Option<PathBuf>,
    errors: Arc<Vec<(String, f64)>>,
}

impl Run<'_> {
    fn search(&mut self, files: &[PathBuf]) -> Result<Found, Error> {
        let data = match self.earlier_recording()? {
            Some(data) => data,
            None => match self.record(files)? {
                Ok(data) => data,
                Err(found) => return Ok(found),
            },
        };
        self.analyse(data)
    }

    /// The recording of an earlier search, if this one is to go by that.
    fn earlier_recording(&self) -> Result<Option<Data>, Error> {
        if !self.search.reuse_recording {
            return Ok(None);
        }
        let recording = self.folder.recording();
        let errors = self.folder.errors()?;
        match (&recording, &errors) {
            (Some(path), Some(_)) => {
                self.voice.detail(
                    Info,
                    format_args!(
                        "Skipping record phase - using existing parquet file: {}",
                        path.display()
                    ),
                );
                self.voice.progress(format_args!(
                    "skipping record phase - using existing parquet files from: {}",
                    self.folder.path().display()
                ));
            }
            (Some(_), None) => self.voice.detail(
                Info,
                "The existing parquet file has no errors beside it - proceeding with recording",
            ),
            (None, _) => self.voice.detail(
                Info,
                "No existing parquet files found - proceeding with recording",
            ),
        }
        Ok(recording.zip(errors).map(|(recording, errors)| Data {
            recording: Some(recording),
            errors: Arc::new(errors),
        }))
    }

    /// Records what the creature does with `files`. Answers with the end of the
    /// search when there is nothing to analyse.
    fn record(&mut self, files: &[PathBuf]) -> Result<Result<Data, Found>, Error> {
        let Self {
            search,
            control,
            voice,
            ..
        } = *self;
        self.phase = Phase::Recording;
        let recorded = Recording {
            creature: &search.creature,
            files,
            sample_rate: search.sample_rate,
            folder: self.folder.path(),
            chunk: search.chunk,
            keep_chunks: search.keep_files,
            deadline: search.until(self.started, search.recording_time),
            minimum_coverage: search.minimum_coverage,
            clock: &now,
            is_stopped: &|| control.is_stopped(),
            random: &mut || self.numbers.next(),
        }
        .run()?;
        // A recording that was stopped has only just failed.
        control.go_on()?;
        voice.relay(recorded.log.clone());
        self.folder.log_size("after recording", voice.journal);

        let coverage = recorded.coverage;
        let summary = &mut self.summary;
        summary.records = coverage.records;
        summary.files = coverage.files;
        summary.reading = recorded.elapsed;
        summary.recording = now() - self.started;
        if !recorded.complete {
            voice.journal.say(
                Warn,
                format!(
                    "⚠️  Discovery {}: Rust recording failed, discovery skipped.",
                    voice.id
                ),
            );
            return Ok(Err(Found {
                outcome: Outcome::SkippedRecordingFailed,
                ..Found::default()
            }));
        }
        voice.progress(format_args!(
            "scanned {} records from {}/{} files in {}",
            grouped(coverage.records),
            coverage.files,
            coverage.all_files,
            short(recorded.elapsed)
        ));
        voice.progress(format_args!("recorded time {}", short(summary.recording)));

        if let Some(why) = recorded.too_little(search.minimum_coverage) {
            let text = format!("Discovery {} {why}", voice.id);
            voice.journal.say(Warn, text);
            return Ok(Err(Found {
                outcome: Outcome::SkippedRecordCoverage,
                reached: Some(Reached {
                    coverage,
                    projected: recorded.projected_fraction,
                    elapsed: recorded.elapsed,
                }),
                ..Found::default()
            }));
        }
        if search.keep_files {
            self.folder.keep_errors(&recorded.errors)?;
        }
        Ok(Ok(Data {
            recording: recorded.recording,
            errors: Arc::new(recorded.errors),
        }))
    }

    fn analyse(&mut self, data: Data) -> Result<Found, Error> {
        let Self {
            search,
            control,
            voice,
            ..
        } = *self;
        self.phase = Phase::Analysing;
        let mut footprint = Footprint {
            neurons: search.neurons,
            chunk: search.neurons_at_a_time,
        };
        let usage = control.usage();
        let degraded = search.memory.is_short(&usage);
        if degraded {
            let smallest = footprint.smallest();
            voice.journal.say(
                Warn,
                format!(
                    "[Neat] Discovery {} analysis DEGRADED at extension boundary (heap CRITICAL {}%): continuing at {} (#3296)",
                    voice.id,
                    usage.heap_percent(),
                    footprint.changes(smallest)
                ),
            );
            footprint = smallest;
        }
        let deadline = search.until(now(), search.analysis_time);
        let minutes = number(search.analysis_time / 60_000.0);
        voice.progress(format_args!("analysis timeout extended by {minutes}m"));

        let mut steps = Live {
            voice,
            control,
            creature: Arc::clone(&search.creature),
            folder: self.folder.path(),
            recording: data.recording,
            errors: data.errors,
            forced: std::mem::take(&mut self.forced),
            limits: search.memory,
            memory_budget_mb: search.memory.for_analysis(&usage, voice.journal),
            cost_name: &search.cost_name,
            cost_of_growth: search.cost_of_growth,
            gpu: &search.gpu,
            deadline,
            last: None,
            removals: vec![],
            numbers: self.numbers.clone(),
            left_behind: LeftBehind::default(),
        };
        let passes = Passes {
            voice,
            footprint,
            degraded,
            chunk_budget: search.time_per_analysis,
            deadline,
            grace: GRACE,
        };
        let found = passes.run(&mut steps);
        self.left_behind = steps.left_behind;
        let found = found?;
        voice.progress(format_args!(
            "analysis complete, total time {}, starting cleanup...",
            short(now() - self.started)
        ));
        Ok(found)
    }

    fn log_failure(&self, cause: &Error) {
        let total = short(now() - self.started);
        let id = self.voice.id;
        let phase = match self.phase {
            Phase::Starting => "initialization",
            Phase::Recording => "file_processing",
            Phase::Analysing => "analysis_loop",
        };
        let starting = short(self.summary.starting);
        let reading = short(self.summary.reading);
        for line in [
            format!("❌ DISCOVERY ERROR for {id} after {total}:"),
            format!("   Error: {cause}"),
            format!("   Current phase: {phase}"),
            "   Phase timing diagnostics:".to_string(),
            format!("     - Initialize: {starting}"),
            format!("     - File processing: {reading}"),
            format!("     - Total: {total}"),
        ] {
            self.voice.journal.say(Bad, line);
        }
        self.voice.progress("error occurred, performing cleanup...");
    }

    /// Removes the folder, unless its files are to be kept.
    fn clean_up(&mut self) {
        let voice = self.voice;
        let path = self.folder.path().display().to_string();
        voice.progress("performing cleanup...");
        self.folder.log_size("before cleanup", voice.journal);
        if self.search.keep_files {
            self.folder.release();
            let text = format!("Cleanup disabled - preserving temporary files at: {path}");
            voice.detail(Info, text);
        } else if self.left_behind.end_within(CLEANUP_GRACE) {
            self.folder.release();
            if let Err(cause) = self.folder.remove() {
                let text = format!(
                    "❌ CRITICAL: Discovery {} cleanup failed - potential resource leak: {cause}",
                    voice.id
                );
                voice.journal.say(Bad, text);
                return;
            }
        } else {
            let folder = self.folder.clone();
            std::mem::take(&mut self.left_behind).afterwards(move || {
                folder.release();
                // What is left over goes with the next clean-up of old folders.
                let _ = folder.remove();
            });
            let text = format!(
                "⚠️ Discovery {} cleanup waits for a step that is still running. {path} goes once that ends.",
                voice.id
            );
            voice.journal.say(Warn, text);
            return;
        }
        voice.progress("cleanup complete.");
    }
}
