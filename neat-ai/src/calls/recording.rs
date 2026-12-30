//! The calls that record what a creature does with the training data.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex, PoisonError};

use jiff::Timestamp;
use neat_core::JsonValue;

use super::{Answer, Request, lines, object};
use crate::Error;
use crate::discovery::recording::{ChunkSize, Recorded, Recording};

/// The folders of the recordings that were told to stop. The call to stop comes
/// in on another thread than the recording's own.
static STOPPED: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Mutex::default);

fn stopped<T>(look: impl FnOnce(&mut HashSet<PathBuf>) -> T) -> T {
    look(&mut STOPPED.lock().unwrap_or_else(PoisonError::into_inner))
}

/// Records `files` in `folder`. They are gone through in the order given, so
/// that has to be a random one.
///
/// `deadline` is in milliseconds since 1970. Without one there is all the time
/// in the world. `complete` is false when the recording failed, and `lines` then
/// has why. `tooLittle` is there when an analysis would only waste its time on
/// the recording, and says why.
pub(super) fn record(request: &Request) -> Answer {
    let files = request.array("files")?.iter().map(|file| {
        let file = file.as_str().map(PathBuf::from);
        file.ok_or_else(|| Error::invalid("'files' holds something that is not text"))
    });
    let files = files.collect::<Result<Vec<_>, _>>()?;
    let folder = request.path("folder")?;
    // A call to stop that came in too late may have been for an earlier one.
    stopped(|folders| folders.remove(folder));
    let minimum_coverage = request.number("minimumCoverage")?;
    let recorded = Recording {
        creature: &request.creature()?,
        files: &files,
        sample_rate: request.number("sampleRate")?,
        folder,
        chunk: ChunkSize {
            batch: request.count("batchSize")?,
            records: request.count("recordsPerChunk")?,
            bytes: request.count("bytesPerChunk")?,
        },
        keep_chunks: request.truthy("keepChunks"),
        deadline: request.deadline()?,
        minimum_coverage,
        clock: &|| Timestamp::now().as_millisecond() as f64,
        is_stopped: &|| stopped(|folders| folders.contains(folder)),
        random: &mut request.draws(),
    }
    .run();
    stopped(|folders| folders.remove(folder));
    Ok(answer(recorded?, minimum_coverage))
}

/// Stops the recording in `folder` before its next sample.
pub(super) fn stop(request: &Request) -> Answer {
    let folder = request.path("folder")?.to_path_buf();
    stopped(|folders| folders.insert(folder));
    Ok(vec![])
}

fn answer(recorded: Recorded, minimum_coverage: f64) -> Vec<(&'static str, JsonValue)> {
    let coverage = recorded.coverage;
    let too_little = recorded.too_little(minimum_coverage);
    let count = |count: usize| JsonValue::Number(count as f64);
    let text = |text: Option<String>| text.map_or(JsonValue::Null, JsonValue::String);
    let recording = recorded.recording;
    let recording = recording.map(|path| path.to_string_lossy().into_owned());
    let errors = recorded.errors.into_iter().map(|(uuid, error)| {
        object([
            ("uuid", JsonValue::String(uuid)),
            ("error", JsonValue::Number(error)),
        ])
    });
    vec![
        ("complete", JsonValue::Bool(recorded.complete)),
        ("recording", text(recording)),
        ("errors", JsonValue::Array(errors.collect())),
        ("records", count(coverage.records)),
        ("files", count(coverage.files)),
        ("fileSet", count(coverage.file_set)),
        ("timedOut", JsonValue::Bool(coverage.timed_out)),
        ("coverage", JsonValue::Number(coverage.fraction())),
        (
            "projectedCoverage",
            recorded
                .projected_fraction
                .map_or(JsonValue::Null, JsonValue::Number),
        ),
        ("elapsed", JsonValue::Number(recorded.elapsed)),
        ("tooLittle", text(too_little)),
        ("lines", lines(recorded.log)),
    ]
}
