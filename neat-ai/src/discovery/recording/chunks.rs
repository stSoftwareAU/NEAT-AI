//! The samples on their way to disk. They go there in chunks, so that they never
//! fill the memory, and become one file at the end.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use neat_ai_discovery::{
    CreatureJson, MergeParquetInput, RecordDiscoveryInput, TrainingRecord as DiscoverySample,
    merge_discovery_parquet_typed, record_discovery_typed,
};
use neat_core::training_data::TrainingRecord;
use neat_core::{Creature, JsonObject, JsonValue};

use super::recorder::Recorded;
use super::{ChunkSize, RECORDING};
use crate::Error;
use crate::discovery::engine;
use crate::js_text::{compact, to_fixed};

/// No chunk is written with less room on the disk than this, in megabytes.
const ROOM: f64 = 100.0;

/// Why the samples did not get to disk, for the log.
pub(super) type Written<T> = Result<T, String>;

pub(super) struct Chunks<'a> {
    folder: &'a Path,
    creature: CreatureJson,
    size: ChunkSize,
    /// What one sample takes in memory, more or less.
    sample_bytes: usize,
    samples: Vec<DiscoverySample>,
    /// The number that each of the samples goes by.
    numbers: Vec<usize>,
    /// The number that the file's record 0 goes by. Another file counts on from
    /// the last sample, so that no two samples have the same number.
    first: usize,
    /// The neurons that no error got to: the sample, and the neuron in it.
    unreached: Vec<(usize, usize)>,
    /// Which records came from each file, in the order they were read.
    sources: Vec<(&'a Path, Vec<usize>)>,
    written: Vec<PathBuf>,
}

impl<'a> Chunks<'a> {
    pub(super) fn new(folder: &'a Path, creature: &Creature, size: ChunkSize) -> Self {
        let creature = engine::creature(creature);
        let sample_bytes = 200 * creature.neurons.len() + 4 * (creature.input + creature.output);
        Self {
            folder,
            creature,
            size,
            sample_bytes,
            samples: Vec::new(),
            numbers: Vec::new(),
            first: 0,
            unreached: Vec::new(),
            sources: Vec::new(),
            written: Vec::new(),
        }
    }

    /// Takes in what became of record number `record` of `file`.
    pub(super) fn add(
        &mut self,
        file: &'a Path,
        record: usize,
        sample: TrainingRecord,
        recorded: Recorded,
    ) {
        match self.sources.last_mut() {
            Some((last, records)) if *last == file => records.push(record),
            last => {
                if let Some((_, records)) = last {
                    self.first += records.last().map_or(0, |last| last + 1);
                }
                self.sources.push((file, vec![record]));
            }
        }
        self.numbers.push(self.first + record);
        let at = self.samples.len();
        let unreached = recorded.unreached.into_iter().map(|neuron| (at, neuron));
        self.unreached.extend(unreached);
        self.samples.push(DiscoverySample {
            input: sample.inputs,
            output: sample.outputs,
            neuron_data: Some(recorded.neurons),
        });
    }

    pub(super) fn is_full(&self) -> bool {
        let samples = self.samples.len();
        samples >= self.size.records || samples * self.sample_bytes >= self.size.bytes
    }

    /// Writes the samples so far as one chunk.
    pub(super) fn write(&mut self) -> Written<()> {
        if self.samples.is_empty() {
            return Ok(());
        }
        if let Some(room) = room(self.folder).filter(|&room| room < ROOM) {
            return Err(format!(
                "Insufficient disk space: {} MB available, {ROOM} MB required.",
                to_fixed(room, 1)
            ));
        }
        self.settle_unreached();
        let name = format!("chunks/chunk-{:05}", self.written.len() + 1);
        let folder = self.folder.join(name);
        let recorded = record_discovery_typed(RecordDiscoveryInput {
            creature: self.creature.clone(),
            record_indices: Some(std::mem::take(&mut self.numbers)),
            training_data: std::mem::take(&mut self.samples),
            temp_dir: text(&folder)?,
            binary_file_path: None,
            timeout_seconds: None,
            task_descriptor: None,
        });
        match (recorded.file, recorded.error) {
            (Some(file), None) => self.written.push(folder.join(file)),
            (_, cause) => return Err(cause.unwrap_or_else(|| "no file was written".to_string())),
        }
        Ok(())
    }

    /// A neuron that no error got to is written down with what it gave for the
    /// chunk's last sample, whichever sample it is about.
    fn settle_unreached(&mut self) {
        let last = self.samples.last().and_then(|one| one.neuron_data.as_ref());
        let last = last.into_iter().flatten().map(|neuron| neuron.activation);
        let last: Vec<_> = last.collect();
        for (sample, neuron) in self.unreached.drain(..) {
            if let Some(neurons) = &mut self.samples[sample].neuron_data {
                neurons[neuron].activation = last[neuron];
            }
        }
    }

    /// Makes one file of the chunks. `None` when there was nothing to record.
    pub(super) fn finish(mut self, keep_chunks: bool) -> Result<Written<Option<PathBuf>>, Error> {
        if let Err(cause) = self.write() {
            return Ok(Err(cause));
        }
        if self.written.is_empty() {
            return Ok(Ok(None));
        }
        self.write_sources()?;
        let recording = self.folder.join(RECORDING);
        if let Err(cause) = self.merge(&recording) {
            return Ok(Err(cause));
        }
        if !keep_chunks {
            // The caller deletes the whole folder in the end.
            drop(fs::remove_dir_all(self.folder.join("chunks")));
        }
        Ok(Ok(Some(recording)))
    }

    fn merge(&self, recording: &Path) -> Written<()> {
        let chunks = self.written.iter().map(|chunk| text(chunk));
        let merged = merge_discovery_parquet_typed(MergeParquetInput {
            output_file: text(recording)?,
            input_files: chunks.collect::<Written<_>>()?,
        });
        merged.error.map_or(Ok(()), Err)
    }

    /// Writes down which records were taken from each file. The analysis reads
    /// the inputs from there.
    fn write_sources(&self) -> Result<(), Error> {
        let sources = self.sources.iter().map(|(file, records)| {
            let records = records
                .iter()
                .map(|&record| JsonValue::Number(record as f64));
            let file = file.to_string_lossy().into_owned();
            (file, JsonValue::Array(records.collect()))
        });
        let sources = JsonValue::Object(JsonObject::from_pairs(sources));
        let path = self.folder.join("selected_indices.json");
        fs::write(&path, compact(&sources)).map_err(|cause| Error::file(&path, "writing", cause))
    }
}

/// `path` as NEAT-AI-Discovery takes it.
fn text(path: &Path) -> Written<String> {
    let text = path.to_str().map(str::to_string);
    text.ok_or_else(|| format!("'{}' is not Unicode", path.display()))
}

/// How many megabytes are free where `folder` is. `None` if there is no telling.
fn room(folder: &Path) -> Option<f64> {
    let answer = Command::new("df").arg("-k").arg(folder).output().ok()?;
    let answer = String::from_utf8(answer.stdout).ok()?;
    let mut disk = answer.lines().skip(1).last()?.split_whitespace();
    let kilobytes: f64 = disk.nth(3)?.parse().ok()?;
    Some(kilobytes / 1024.0)
}
