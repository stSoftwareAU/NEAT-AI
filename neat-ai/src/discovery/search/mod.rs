//! One search for structural improvements of one creature: record what it does
//! with the training data, analyse the recording, and say what might help.

use std::path::PathBuf;
use std::sync::Arc;

use jiff::Timestamp;
use neat_core::Creature;

use super::recording::ChunkSize;
use super::recording::coverage::Coverage;

mod budget;
mod control;
pub(super) mod duration;
mod folder;
mod forced;
mod journal;
mod live;
mod memory;
mod passes;
mod run;
mod summary;
mod voice;
mod waiting;

pub use control::Control;
pub use memory::{Limits, Usage};
pub use passes::{Effort, Found};

/// What to search for, and how. Times are in milliseconds.
#[derive(Debug, Clone)]
pub struct Search {
    /// The creature to improve.
    pub creature: Arc<Creature>,
    /// The name of the search in the log, and of its own folder.
    pub id: String,
    /// The folder with the training data, in files that end in `.bin`.
    pub data: PathBuf,
    /// Where the search makes its own folder.
    pub folder: PathBuf,
    /// Whether to leave that folder there afterwards.
    pub keep_files: bool,
    /// Whether to go by the recording that is already in that folder, if there is
    /// one. Its errors are not known, so only `neurons_first` get a turn then.
    pub reuse_recording: bool,
    /// Which part of each file to record, from 0 to 1.
    pub sample_rate: f64,
    /// When the samples go to disk.
    pub chunk: ChunkSize,
    /// Which part of the samples an analysis needs.
    pub minimum_coverage: f64,
    /// How long to record.
    pub recording_time: f64,
    /// How long to analyse.
    pub analysis_time: f64,
    /// When all has to end, since 1970.
    pub hard_deadline: Option<f64>,
    /// How many neurons to look at in one pass.
    pub neurons: usize,
    /// How many of those to analyse at a time. 0 is all of them.
    pub neurons_at_a_time: usize,
    /// How long that may take, on average. 0 is as long as it needs.
    pub time_per_analysis: f64,
    /// The UUIDs of the neurons to look at before any others.
    pub neurons_first: Vec<String>,
    /// What a new neuron or synapse has to earn.
    pub cost_of_growth: f64,
    /// The name of the cost function.
    pub cost_name: String,
    /// How much memory it may use.
    pub memory: Limits,
    /// The lifecycle of the process that has the GPU, or why there is none.
    /// Without one, the search only looks for other activation functions.
    pub gpu: Result<u64, String>,
    /// Whether to log what goes to plan.
    pub verbose: bool,
    /// Where the random choices start. With the same seed they are the same.
    pub seed: Option<u32>,
}

/// How far a recording got that was too short to analyse.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Reached {
    /// What it covers.
    pub coverage: Coverage,
    /// Which part of the samples it was last expected to get to.
    pub projected: Option<f64>,
    /// How long it took, in milliseconds.
    pub elapsed: f64,
}

impl Search {
    /// The end of a phase that starts at `from` and takes `time`.
    fn until(&self, from: f64, time: f64) -> f64 {
        self.hard_deadline.unwrap_or(f64::INFINITY).min(from + time)
    }
}

/// The time in milliseconds since 1970.
pub(super) fn now() -> f64 {
    Timestamp::now().as_millisecond() as f64
}

/// How a search ended.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Outcome {
    /// Every chosen neuron was analysed at least once, so finding nothing means
    /// that there is nothing to find.
    #[default]
    Completed,
    /// The recording failed.
    SkippedRecordingFailed,
    /// Too little of the training data was read in time.
    SkippedRecordCoverage,
    /// The options allow no neurons.
    SkippedMaxNeurons,
    /// The time ran out during the first pass.
    AnalysisTimeout,
    /// Memory was short.
    HeapAborted,
    /// A step took much longer than it may.
    Stalled,
    /// No analysis gave an answer.
    NativeAnalysisUnavailable,
    /// Part of the first pass gave no answer.
    NativeAnalysisPartial,
}

impl Outcome {
    /// The outcome's name in the answer and in the log.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::SkippedRecordingFailed => "skipped-recording-failed",
            Self::SkippedRecordCoverage => "skipped-record-coverage",
            Self::SkippedMaxNeurons => "skipped-max-neurons",
            Self::AnalysisTimeout => "analysis-timeout",
            Self::HeapAborted => "heap-aborted",
            Self::Stalled => "stalled",
            Self::NativeAnalysisUnavailable => "native-analysis-unavailable",
            Self::NativeAnalysisPartial => "native-analysis-partial",
        }
    }

    /// Whether the search ended before the analysis.
    const fn is_skipped_early(self) -> bool {
        matches!(
            self,
            Self::SkippedRecordingFailed | Self::SkippedRecordCoverage
        )
    }
}
