//! Recording what a creature does with the training data, for the analysis to go
//! by.

use std::fmt;
use std::path::{Path, PathBuf};

use neat_core::Creature;
use neat_core::training_data::{SeekingRecordReader, TrainingDataConfig};

use self::chunks::Chunks;
use self::coverage::Coverage;
use self::recorder::Recorder;
use super::log::{Level, Log};
use crate::{Error, random};

mod chunks;
pub mod coverage;
mod recorder;

/// The name of the file with a recording.
pub(super) const RECORDING: &str = "discovery_data.parquet";

/// When the samples so far go to disk.
#[derive(Debug, Clone, Copy)]
pub struct ChunkSize {
    /// How many samples are read between two looks at the size.
    pub batch: usize,
    /// The most samples to hold on to.
    pub records: usize,
    /// The most memory for them, in bytes.
    pub bytes: usize,
}

/// What is to be recorded.
pub struct Recording<'a> {
    /// The creature to run.
    pub creature: &'a Creature,
    /// The files with the training data, in a random order.
    pub files: &'a [PathBuf],
    /// Which part of each file to record, from 0 to 1.
    pub sample_rate: f64,
    /// Where the recording goes.
    pub folder: &'a Path,
    /// When the samples go to disk.
    pub chunk: ChunkSize,
    /// Whether to leave the chunks on disk, for whoever is looking into a problem.
    pub keep_chunks: bool,
    /// When to stop, by `clock`.
    pub deadline: f64,
    /// Which part of the samples an analysis needs.
    pub minimum_coverage: f64,
    /// The time in milliseconds.
    pub clock: &'a dyn Fn() -> f64,
    /// Whether the caller has given up on the recording.
    pub is_stopped: &'a dyn Fn() -> bool,
    /// Numbers from 0 up to 1. They decide which records are taken.
    pub random: &'a mut dyn FnMut() -> f64,
}

impl fmt::Debug for Recording<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Recording")
            .field("files", &self.files)
            .field("folder", &self.folder)
            .finish_non_exhaustive()
    }
}

/// What a recording came to.
#[derive(Debug, Default)]
pub struct Recorded {
    /// Whether it went well. If not, the log has why.
    pub complete: bool,
    /// The file with the recording. `None` when there was nothing to record.
    pub recording: Option<PathBuf>,
    /// The absolute error of each neuron over the recording, by UUID.
    pub errors: Vec<(String, f64)>,
    /// How far it got.
    pub coverage: Coverage,
    /// Which part of the samples it was last expected to get to.
    pub projected_fraction: Option<f64>,
    /// How long it took to go through the files, in milliseconds.
    pub elapsed: f64,
    /// What there is to say about it.
    pub log: Log,
}

/// How going through a file ended.
enum File {
    /// The recording can go on.
    Done,
    /// The recording ends here. The log has why.
    Failed,
}

impl Recording<'_> {
    /// Records until the files, or the time, are up.
    pub fn run(mut self) -> Result<Recorded, Error> {
        let mut recorded = Recorded {
            coverage: Coverage {
                file_set: self.files.len(),
                all_files: self.files.len(),
                ..Coverage::default()
            },
            ..Recorded::default()
        };
        let mut recorder = match Recorder::new(self.creature) {
            Ok(recorder) => recorder,
            Err(cause) => {
                recorded.fail(format!("Dropping the creature, which cannot run: {cause}"));
                return Ok(recorded);
            }
        };
        let mut chunks = Chunks::new(self.folder, self.creature, self.chunk);
        let started = (self.clock)();
        let mut narrowed = false;
        for file in self.files {
            match self.record_file(file, &mut recorder, &mut chunks, &mut recorded)? {
                File::Done => recorded.coverage.files += 1,
                File::Failed => return Ok(recorded),
            }
            if !narrowed {
                narrowed = self.narrow(started, &mut recorded);
            }
            let coverage = &mut recorded.coverage;
            if coverage.files >= coverage.file_set {
                break;
            }
            if (self.clock)() >= self.deadline {
                coverage.timed_out = true;
                let coverage = format!("{coverage}");
                recorded.log.warn(format!(
                    "⏲  Timeout reached during file processing. Recorded {coverage}."
                ));
                break;
            }
        }
        recorded.elapsed = (self.clock)() - started;
        match chunks.finish(self.keep_chunks)? {
            Ok(recording) => {
                recorded.complete = true;
                recorded.recording = recording;
                recorded.errors = recorder.into_errors();
            }
            Err(cause) => recorded.fail(format!("❌ Failed to write the recording: {cause}")),
        }
        Ok(recorded)
    }

    fn record_file<'a>(
        &mut self,
        file: &'a Path,
        recorder: &mut Recorder,
        chunks: &mut Chunks<'a>,
        recorded: &mut Recorded,
    ) -> Result<File, Error> {
        let unreadable = |cause| Error::file(file, "reading the training data", cause);
        let creature = self.creature.structure();
        let config = TrainingDataConfig::new(creature.input, creature.output);
        let mut reader = SeekingRecordReader::open(file, config).map_err(unreadable)?;

        let mut since_look = 0;
        for record in self.sample(reader.total_records() as usize) {
            if (self.is_stopped)() {
                recorded.fail("The recording was stopped.");
                return Ok(File::Failed);
            }
            // One sample is always recorded, however little time there is.
            if (self.clock)() >= self.deadline && recorded.coverage.records > 0 {
                break;
            }
            let sample = reader.read_record(record as u64).map_err(unreadable)?;
            let neurons = recorder.record(&sample)?;
            chunks.add(file, record, sample, neurons);
            recorded.coverage.records += 1;
            since_look += 1;
            if since_look == self.chunk.batch {
                since_look = 0;
                if let Err(cause) = write_if_full(chunks) {
                    recorded.fail(cause);
                    return Ok(File::Failed);
                }
            }
        }
        if since_look > 0
            && let Err(cause) = write_if_full(chunks)
        {
            recorded.fail(cause);
            return Ok(File::Failed);
        }
        Ok(File::Done)
    }

    /// Draws which of `total` records to take, in the order that they are in.
    fn sample(&mut self, total: usize) -> Vec<usize> {
        let mut records: Vec<_> = (0..total).collect();
        random::shuffle(&mut records, self.random);
        records.truncate((total as f64 * self.sample_rate).ceil() as usize);
        records.sort_unstable();
        records
    }

    /// Settles for fewer files if the time will not do for enough of them.
    /// Answers whether it did.
    fn narrow(&self, started: f64, recorded: &mut Recorded) -> bool {
        let now = (self.clock)();
        let (elapsed, remaining) = (now - started, self.deadline - now);
        let coverage = &mut recorded.coverage;
        let projection = coverage.project(elapsed, remaining, self.minimum_coverage);
        let Some(projection) = projection else {
            return false;
        };
        recorded.projected_fraction = Some(projection.fraction);
        if !projection.falls_short() {
            return false;
        }
        coverage.file_set = coverage.files_in_time(elapsed, remaining);
        let said = format!(
            "⏬ narrowing record set to {}/{} shuffled files: {projection}. Recorded so far {coverage}.",
            coverage.file_set, coverage.all_files
        );
        recorded.log.warn(said);
        true
    }
}

impl Recorded {
    /// Why an analysis would only waste its time on this, if so.
    #[must_use]
    pub fn too_little(&self, minimum: f64) -> Option<String> {
        let coverage = &self.coverage;
        coverage.is_too_little(minimum).then(|| {
            format!(
                "⏭️  skipping analysis: record phase timed out with insufficient coverage of its \
                 {}/{} file set ({coverage}, minimum {}%).",
                coverage.file_set,
                coverage.all_files,
                crate::js_text::to_fixed(minimum * 100.0, 0)
            )
        })
    }

    fn fail(&mut self, reason: impl Into<String>) {
        self.log.say(Level::Error, reason);
    }
}

fn write_if_full(chunks: &mut Chunks<'_>) -> Result<(), String> {
    if chunks.is_full() {
        chunks.write()
    } else {
        Ok(())
    }
}
