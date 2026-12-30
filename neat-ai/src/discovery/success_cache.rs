//! The candidates that made a creature better, one small file each.
//!
//! Later runs try them again on the creature of the day. One that no longer
//! helps moves to a folder beside the cache, so that its history is kept.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use jiff::Timestamp;
use neat_core::{JsonObject, JsonValue};

use super::cache_entry::{
    Attempt, WRITING, files, folders, is_current, read, read_current, write, write_whole,
};
use super::cache_eviction::prune_obsolete;
use super::cache_key::cache_file_path;
use crate::Error;

/// The kinds of change that take one neuron out.
const REMOVALS: [&str; 2] = ["remove-low-impact", "remove-neuron"];

/// A neuron that a creature did better without.
#[derive(Debug, Clone, PartialEq)]
pub struct Removal {
    /// The neuron.
    pub neuron_uuid: String,
    /// By how much the score went up.
    pub score_delta: f64,
    /// The score without the neuron.
    pub candidate_score: f64,
    /// The score with the neuron.
    pub original_score: f64,
    /// When that was found, or nothing for an entry that does not say.
    pub timestamp: String,
}

impl Removal {
    fn from_entry(entry: &JsonObject) -> Option<Self> {
        let request = entry.get("rustRequest")?.as_object()?;
        let neuron_uuid = ["removalCandidate", "harmfulNeuronCandidate"]
            .iter()
            .filter_map(|&name| request.get(name)?.as_object()?.get("neuronUuid"))
            .find(|uuid| !matches!(uuid, JsonValue::Null))?
            .as_str()?;
        let score = |name| {
            entry
                .get(name)
                .and_then(JsonValue::as_number)
                .unwrap_or(0.0)
        };
        let timestamp = entry.get("timestamp").and_then(JsonValue::as_str);
        (!neuron_uuid.is_empty()).then(|| Self {
            neuron_uuid: neuron_uuid.to_string(),
            score_delta: score("scoreDelta"),
            candidate_score: score("candidateScore"),
            original_score: score("originalScore"),
            timestamp: timestamp.unwrap_or_default().to_string(),
        })
    }

    fn scores(&self) -> [f64; 2] {
        [self.score_delta, self.candidate_score]
    }
}

/// Writes `success` to the cache and returns what the file holds, or nothing
/// when an earlier success of the same name was at least as good and is kept.
///
/// The better one raised the score by more. After that, the higher score wins.
/// `metadata` has both, as `scoreDelta` and `candidateScore`. JSON has no word
/// for endless, so a null there is an endless gain: the original creature had
/// no score at all.
pub fn record(
    cache_dir: &Path,
    success: &Attempt,
    now: Timestamp,
) -> Result<Option<JsonObject>, Error> {
    let path = cache_file_path(cache_dir, &success.candidate)?;
    let scores = [
        score(success.metadata, "scoreDelta")?,
        score(success.metadata, "candidateScore")?,
    ];
    if let Some(existing) = read_current(&path)? {
        let score = |name| {
            let score = existing.get(name).and_then(JsonValue::as_number);
            score.unwrap_or(f64::NEG_INFINITY)
        };
        if scores <= [score("scoreDelta"), score("candidateScore")] {
            return Ok(None);
        }
    }
    let found_at = success
        .metadata
        .get("timestamp")
        .and_then(JsonValue::as_str);
    let entry = success.entry(&found_at.map_or_else(|| now.to_string(), str::to_string))?;
    write(&path, &entry)?;
    Ok(Some(entry))
}

fn score(metadata: &JsonObject, name: &str) -> Result<f64, Error> {
    match metadata.get(name) {
        Some(JsonValue::Number(score)) => Ok(*score),
        Some(JsonValue::Null) => Ok(f64::INFINITY),
        _ => Err(Error::invalid(format!(
            "a success needs a number named '{name}'"
        ))),
    }
}

/// Every entry in the cache, by folder and then by file name.
///
/// Entries of another version are left out. An entry that cannot be read is an
/// error that names it.
pub fn list(cache_dir: &Path) -> Result<Vec<JsonObject>, Error> {
    let mut entries = Vec::new();
    for folder in folders(cache_dir)? {
        entries.append(&mut entries_in(&folder.path())?);
    }
    Ok(entries)
}

/// The neurons whose removal helped, each with its best result.
pub fn successful_removals(cache_dir: &Path) -> Result<Vec<Removal>, Error> {
    let mut best: Vec<Removal> = Vec::new();
    for change_type in REMOVALS {
        let entries = entries_in(&cache_dir.join(change_type))?;
        for removal in entries.iter().filter_map(Removal::from_entry) {
            let known = best
                .iter_mut()
                .find(|known| known.neuron_uuid == removal.neuron_uuid);
            match known {
                Some(known) if removal.scores() > known.scores() => *known = removal,
                Some(_) => {}
                None => best.push(removal),
            }
        }
    }
    Ok(best)
}

fn entries_in(folder: &Path) -> Result<Vec<JsonObject>, Error> {
    let mut entries = Vec::new();
    for file in files(folder, ".json")? {
        if is_left_behind(&file.file_name().to_string_lossy()) {
            continue;
        }
        let path = file.path();
        let Some(JsonValue::Object(entry)) = read(&path)? else {
            continue;
        };
        if !is_current(&entry) {
            continue;
        }
        for name in ["key", "changeType"] {
            if entry.get(name).and_then(JsonValue::as_str).is_none() {
                return Err(Error::file(
                    &path,
                    "the cache entry is damaged",
                    format!("it has no {name}"),
                ));
            }
        }
        entries.push(entry);
    }
    Ok(entries)
}

/// Whether the TypeScript cache left this file when it stopped half way: it
/// wrote to `<name>.tmp-<milliseconds>.json` first.
fn is_left_behind(file_name: &str) -> bool {
    let ending = file_name
        .strip_suffix(".json")
        .and_then(|name| name.rsplit_once(".tmp-"));
    ending.is_some_and(|(_, time)| !time.is_empty() && time.bytes().all(|b| b.is_ascii_digit()))
}

/// Moves the entry named `key` to the folder of old successes, over an older
/// copy if there is one. An entry that is not there is left at that: another
/// process moved it first.
pub fn archive(cache_dir: &Path, change_type: &str, key: &str) -> Result<(), Error> {
    let name = format!("{key}.json");
    for part in [change_type, &name] {
        // Anything else would reach a file outside the cache.
        if Path::new(part).file_name() != Some(part.as_ref()) {
            return Err(Error::invalid(format!("no cache entry is named '{part}'")));
        }
    }
    let source = cache_dir.join(change_type).join(&name);
    let folder = archive_dir(cache_dir).join(change_type);
    let target = folder.join(&name);
    let fail = |cause| Error::file(&source, "cannot archive the cache entry", cause);

    if !source.try_exists().map_err(fail)? {
        return Ok(());
    }
    fs::create_dir_all(&folder).map_err(fail)?;
    match fs::rename(&source, &target) {
        Err(cause) if cause.kind() == ErrorKind::NotFound => Ok(()),
        Err(cause) if cause.kind() == ErrorKind::CrossesDevices => {
            write_whole(&target, &fs::read(&source).map_err(fail)?, WRITING)?;
            fs::remove_file(&source).map_err(fail)
        }
        moved => moved.map_err(fail),
    }
}

/// Removes the archived entries older than `ttl` and returns how many there
/// were.
pub fn prune_archive(cache_dir: &Path, ttl: Duration, now: SystemTime) -> Result<usize, Error> {
    prune_obsolete(&archive_dir(cache_dir), ttl, now)
}

/// Where the entries of `cache_dir` go when they no longer help.
fn archive_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.with_file_name("obsolete")
}
