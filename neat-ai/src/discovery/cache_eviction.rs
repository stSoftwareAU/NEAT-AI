//! Keeps the discovery caches from growing without end.
//!
//! Files that are not entries of a cache are left alone.

use std::fs::{self, Metadata};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::cache_entry::{UNFINISHED, files, folders, still_there};
use crate::Error;

/// What a cache holds.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CacheStatistics {
    /// How many entries there are.
    pub entry_count: usize,
    /// Their size together, in bytes.
    pub total_bytes: u64,
    /// How many entries were just removed.
    pub evicted_count: usize,
}

struct CacheFile {
    path: PathBuf,
    modified: SystemTime,
    bytes: u64,
}

/// Removes the entries of `cache_dir` older than `ttl`, then the oldest ones
/// until `max_entries` are left.
pub fn prune_cache(
    cache_dir: &Path,
    max_entries: usize,
    ttl: Duration,
    now: SystemTime,
) -> Result<CacheStatistics, Error> {
    // Left behind by a process that stopped while it wrote an entry.
    remove_older_than(cache_files(cache_dir, UNFINISHED)?, ttl, now)?;

    let (mut kept, mut evicted_count) =
        remove_older_than(cache_files(cache_dir, ".json")?, ttl, now)?;
    if kept.len() > max_entries {
        kept.sort_by(|a, b| (a.modified, &a.path).cmp(&(b.modified, &b.path)));
        let excess = kept.len() - max_entries;
        for file in kept.drain(..excess) {
            evicted_count += usize::from(remove(&file.path)?);
        }
    }
    Ok(CacheStatistics {
        entry_count: kept.len(),
        total_bytes: kept.iter().map(|file| file.bytes).sum(),
        evicted_count,
    })
}

/// Removes the entries of `obsolete_dir` older than `ttl` and returns how many
/// there were.
pub fn prune_obsolete(obsolete_dir: &Path, ttl: Duration, now: SystemTime) -> Result<usize, Error> {
    let (_, evicted_count) = remove_older_than(cache_files(obsolete_dir, ".json")?, ttl, now)?;
    Ok(evicted_count)
}

/// Removes the files older than `ttl`. Returns the others, and how many were
/// removed.
fn remove_older_than(
    files: Vec<CacheFile>,
    ttl: Duration,
    now: SystemTime,
) -> Result<(Vec<CacheFile>, usize), Error> {
    let mut kept = Vec::new();
    let mut removed = 0;
    for file in files {
        // A file from the future has no age.
        let age = now.duration_since(file.modified).unwrap_or_default();
        if age > ttl {
            removed += usize::from(remove(&file.path)?);
        } else {
            kept.push(file);
        }
    }
    Ok((kept, removed))
}

/// The files one folder down from `cache_dir` whose names end in `suffix`.
fn cache_files(cache_dir: &Path, suffix: &str) -> Result<Vec<CacheFile>, Error> {
    let mut found = Vec::new();
    for folder in folders(cache_dir)? {
        for file in files(&folder.path(), suffix)? {
            let path = file.path();
            let read = file
                .metadata()
                .and_then(|details: Metadata| Ok((details.modified()?, details.len())));
            if let Some((modified, bytes)) = still_there(read, &path)? {
                found.push(CacheFile {
                    path,
                    modified,
                    bytes,
                });
            }
        }
    }
    Ok(found)
}

/// Removes `path`. Returns whether it was still there: other processes prune
/// the same cache.
fn remove(path: &Path) -> Result<bool, Error> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(cause) if cause.kind() == ErrorKind::NotFound => Ok(false),
        Err(cause) => Err(Error::file(
            path,
            "cannot remove the old cache entry",
            cause,
        )),
    }
}
