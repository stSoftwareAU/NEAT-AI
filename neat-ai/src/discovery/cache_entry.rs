//! The files of the failure cache and the success cache: what one holds, and
//! how it is read and written.
//!
//! Both caches are laid out as `<cache>/<change type>/<name>.json`.

use std::fs::{self, DirEntry};
use std::io::{self, ErrorKind, Write as _};
use std::path::Path;

use neat_core::{JsonObject, JsonValue};

use super::cache_key::{Candidate, WIRE_SCHEMA_VERSION, build_cache_key};
use crate::Error;
use crate::js_text::{compact, pretty};

/// How the name of a file ends while it is still being written.
pub(super) const UNFINISHED: &str = ".tmp";

/// What an error says a cache was doing when an entry could not be written.
pub(super) const WRITING: &str = "cannot write the cache entry";

/// A candidate that was tried, with what is worth writing down about it.
#[derive(Debug, Clone, Copy)]
pub struct Attempt<'a> {
    /// The candidate.
    pub candidate: Candidate<'a>,
    /// The creature it started from, in the export format.
    pub base: Option<&'a JsonObject>,
    /// The scores and errors. Fields added here are written as they are.
    pub metadata: &'a JsonObject,
    /// The version of the NEAT-AI-Discovery library that proposed it.
    pub discovery_version: Option<&'a str>,
    /// The candidate as that library is told about it.
    pub rust_request: Option<&'a JsonValue>,
}

impl Attempt<'_> {
    /// What both caches write down.
    pub(super) fn entry(&self, timestamp: &str) -> Result<JsonObject, Error> {
        let change = self.candidate.change;
        let mut entry = JsonObject::default();
        entry.insert("wireSchemaVersion", number(f64::from(WIRE_SCHEMA_VERSION)));
        entry.insert("key", string(&build_cache_key(&self.candidate)?));
        copy(change, "type", &mut entry, "changeType");
        copy(change, "description", &mut entry, "description");
        for (name, value) in self.metadata.iter() {
            entry.insert(name, value.clone());
        }
        entry.insert("timestamp", string(timestamp));
        if let Some(version) = self.discovery_version.filter(|text| !text.is_empty()) {
            entry.insert("discoveryVersion", string(version));
        }
        if let Some(request) = self.rust_request {
            entry.insert("rustRequest", request.clone());
        }
        Ok(entry)
    }
}

/// The entry at `path`, or nothing when there is no such file.
///
/// A file that is there but cannot be read, or is not JSON, is an error. It
/// may still be of another version: see [`read_current`].
pub(super) fn read(path: &Path) -> Result<Option<JsonValue>, Error> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(cause) if cause.kind() == ErrorKind::NotFound => return Ok(None),
        Err(cause) => return Err(Error::file(path, "cannot read the cache entry", cause)),
    };
    JsonValue::parse(&text)
        .map(Some)
        .map_err(|cause| Error::file(path, "the cache entry is not JSON", cause))
}

/// The entry at `path`, which has to be of this version.
pub(super) fn read_current(path: &Path) -> Result<Option<JsonObject>, Error> {
    match read(path)? {
        None => Ok(None),
        Some(JsonValue::Object(entry)) if is_current(&entry) => Ok(Some(entry)),
        Some(other) => {
            let version = other
                .as_object()
                .and_then(|fields| fields.get("wireSchemaVersion"));
            let found = version.map_or_else(|| "none".into(), compact);
            Err(Error::file(
                path,
                "the cache entry has the wrong wireSchemaVersion",
                format!("expected {WIRE_SCHEMA_VERSION}, found {found}"),
            ))
        }
    }
}

pub(super) fn is_current(entry: &JsonObject) -> bool {
    let version = entry
        .get("wireSchemaVersion")
        .and_then(JsonValue::as_number);
    version == Some(f64::from(WIRE_SCHEMA_VERSION))
}

/// Writes `entry` to `path`. The file appears whole or not at all, also when
/// two processes write it at once.
pub(super) fn write(path: &Path, entry: &JsonObject) -> Result<(), Error> {
    let text = pretty(&JsonValue::Object(entry.clone()));
    write_whole(path, text.as_bytes(), WRITING)
}

/// Writes `bytes` beside `path` under another name, then gives it its own. An
/// error says that it was `doing` something.
pub(crate) fn write_whole(path: &Path, bytes: &[u8], doing: &str) -> Result<(), Error> {
    let fail = |cause| Error::file(path, doing, cause);
    let folder = path.parent().expect("a file is in a folder");
    fs::create_dir_all(folder).map_err(fail)?;

    let mut builder = tempfile::Builder::new();
    builder.prefix(".").suffix(UNFINISHED);
    // The other processes that share the cache have to be able to read it. The
    // umask still applies.
    #[cfg(unix)]
    builder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o666));
    let mut file = builder.tempfile_in(folder).map_err(fail)?;
    file.write_all(bytes).map_err(fail)?;
    file.persist(path)
        .map_err(|unfinished| fail(unfinished.error))?;
    Ok(())
}

/// The folders in `cache_dir`, by name. None when it is not there.
pub(super) fn folders(cache_dir: &Path) -> Result<Vec<DirEntry>, Error> {
    list(cache_dir, |entry| Ok(entry.file_type()?.is_dir()))
}

/// The files in `folder` whose names end in `suffix`, by name. None when it is
/// not there.
pub(super) fn files(folder: &Path, suffix: &str) -> Result<Vec<DirEntry>, Error> {
    list(folder, |entry| {
        let name = entry.file_name();
        Ok(name.to_string_lossy().ends_with(suffix) && entry.file_type()?.is_file())
    })
}

fn list(
    folder: &Path,
    is_wanted: impl Fn(&DirEntry) -> io::Result<bool>,
) -> Result<Vec<DirEntry>, Error> {
    let entries = fs::read_dir(folder).and_then(Iterator::collect::<io::Result<Vec<_>>>);
    let mut wanted = Vec::new();
    for entry in still_there(entries, folder)?.unwrap_or_default() {
        if still_there(is_wanted(&entry), &entry.path())? == Some(true) {
            wanted.push(entry);
        }
    }
    wanted.sort_by_key(DirEntry::file_name);
    Ok(wanted)
}

/// `result`, or nothing when another process removed `path` first.
pub(super) fn still_there<T>(result: io::Result<T>, path: &Path) -> Result<Option<T>, Error> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(cause) if cause.kind() == ErrorKind::NotFound => Ok(None),
        Err(cause) => Err(Error::file(path, "cannot read the discovery cache", cause)),
    }
}

pub(super) fn copy(from: &JsonObject, name: &str, to: &mut JsonObject, new_name: &str) {
    if let Some(value) = from.get(name) {
        to.insert(new_name, value.clone());
    }
}

pub(super) fn number(value: f64) -> JsonValue {
    JsonValue::Number(value)
}

pub(super) fn string(value: &str) -> JsonValue {
    JsonValue::String(value.to_string())
}
