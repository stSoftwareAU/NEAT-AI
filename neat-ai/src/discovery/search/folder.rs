//! The folder that a search keeps its files in while it runs.

use std::fmt::Display;
use std::fs::{self, File, TryLockError};
use std::io::{ErrorKind, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::thread::sleep;
use std::time::{Duration, SystemTime};

use jiff::Timestamp;
use neat_core::{JsonObject, JsonValue};
use serde_json::json;

use super::journal::Journal;
use crate::Error;
use crate::discovery::log::Level::{Debug, Info, Warn};
use crate::discovery::recording::RECORDING;
use crate::js_text::{compact, to_fixed};

/// Marks a folder that is in use. The search holds a lock on this file, which the
/// system lifts when the process ends, however that happens.
const LOCK: &str = ".discovery.lock";

/// The file with the error of each neuron over the recording beside it.
const ERRORS: &str = "recorded_errors.json";

/// How often to try to remove the folder, and how long to wait in between.
const ATTEMPTS: usize = 3;
const PAUSE: Duration = Duration::from_millis(50);

/// How many of the files that are left behind an error names.
const NAMED: usize = 20;

/// The folder of one search.
#[derive(Debug, Clone)]
pub(super) struct Folder {
    path: PathBuf,
    lock: Arc<File>,
}

impl Folder {
    /// Makes the folder `id` in `base`. It is empty, unless its files are to be
    /// used again.
    pub(super) fn new(base: &Path, id: &str, reuse: bool) -> Result<Self, Error> {
        let mut parts = Path::new(id).components();
        let is_name = matches!(parts.next(), Some(Component::Normal(_))) && parts.next().is_none();
        if !is_name {
            return Err(Error::invalid(format!(
                "'{id}' cannot be the name of a folder"
            )));
        }
        let path = base.join(id);
        if !reuse {
            match fs::remove_dir_all(&path) {
                Err(cause) if cause.kind() != ErrorKind::NotFound => {
                    return Err(Error::file(&path, "emptying the folder", cause));
                }
                _ => {}
            }
        }
        fs::create_dir_all(&path)
            .map_err(|cause| Error::file(&path, "making the folder", cause))?;
        let lock = path.join(LOCK);
        let holder = json!({
            "pid": std::process::id(),
            "startedAt": Timestamp::now().to_string(),
        });
        let mark = || {
            let mut file = File::create(&lock)?;
            file.write_all(holder.to_string().as_bytes())?;
            // Where files cannot be locked, only its age protects the folder.
            let _ = file.try_lock();
            Ok(file)
        };
        let lock = mark().map_err(|cause: std::io::Error| {
            Error::file(&lock, "marking the folder as in use", cause)
        })?;
        Ok(Self {
            path,
            lock: Arc::new(lock),
        })
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    /// The recording that is already here, if there is one.
    pub(super) fn recording(&self) -> Option<PathBuf> {
        let recording = self.path.join(RECORDING);
        let found = fs::metadata(&recording).ok()?;
        (found.is_file() && found.len() > 0).then_some(recording)
    }

    /// Puts the `errors` of the neurons beside the recording, for a search that
    /// is to go by it later.
    pub(super) fn keep_errors(&self, errors: &[(String, f64)]) -> Result<(), Error> {
        let errors = errors.iter().cloned();
        let errors = errors.map(|(uuid, error)| (uuid, JsonValue::Number(error)));
        let errors = JsonValue::Object(JsonObject::from_pairs(errors));
        let path = self.path.join(ERRORS);
        fs::write(&path, compact(&errors)).map_err(|cause| Error::file(&path, "writing", cause))
    }

    /// The errors that [`Self::keep_errors`] put there, if it did.
    pub(super) fn errors(&self) -> Result<Option<Vec<(String, f64)>>, Error> {
        let path = self.path.join(ERRORS);
        let unusable = |cause: &dyn Display| Error::file(&path, "reading", cause);
        let text = match fs::read_to_string(&path) {
            Err(cause) if cause.kind() == ErrorKind::NotFound => return Ok(None),
            text => text.map_err(|cause| unusable(&cause))?,
        };
        let errors = JsonValue::parse(&text).map_err(|cause| unusable(&cause))?;
        let errors = errors.as_object();
        let errors = errors.ok_or_else(|| unusable(&"it is not a JSON object"))?;
        let errors = errors.iter().map(|(uuid, error)| {
            let error = error.as_number();
            let error = error.ok_or_else(|| unusable(&format!("no error for {uuid}")))?;
            Ok((uuid.to_string(), error))
        });
        errors.collect::<Result<_, _>>().map(Some)
    }

    /// Logs how much is in the folder at this `moment`.
    pub(super) fn log_size(&self, moment: &str, journal: &Journal) {
        let (files, bytes) = size(&self.path);
        let path = self.path.display();
        let usage = format!("[DiskSpace] Discovery directory usage at {moment}");
        if files == 0 {
            journal.say(Debug, format!("{usage}: empty or does not exist ({path})."));
            return;
        }
        let megabytes = to_fixed(bytes as f64 / (1024.0 * 1024.0), 2);
        let plural = if files == 1 { "" } else { "s" };
        journal.say(
            Info,
            format!("{usage}: {megabytes} MB across {files} file{plural} ({path})."),
        );
    }

    /// Says that the folder is no longer in use.
    pub(super) fn release(&self) {
        // What stays of it goes with the next clean-up of old folders.
        let _ = self.lock.unlock();
        let _ = fs::remove_file(self.path.join(LOCK));
    }

    /// Removes the folder with all that is in it. A step that was left behind may
    /// still write to it, so one attempt may not be enough.
    pub(super) fn remove(&self) -> Result<(), Error> {
        let mut last = None;
        for attempt in 0..ATTEMPTS {
            if attempt > 0 {
                sleep(PAUSE);
            }
            last = match fs::remove_dir_all(&self.path) {
                Ok(()) => return Ok(()),
                Err(cause) if cause.kind() == ErrorKind::NotFound => return Ok(()),
                Err(cause) => Some(cause),
            };
        }
        let cause = last.map_or_else(String::new, |cause| cause.to_string());
        Err(Error::file(
            &self.path,
            "removing the folder",
            format!("{cause}. Still in it: {}", self.left()),
        ))
    }

    fn left(&self) -> String {
        let entries = fs::read_dir(&self.path).into_iter().flatten().flatten();
        let names = entries.map(|entry| entry.file_name().to_string_lossy().into_owned());
        let mut names: Vec<_> = names.collect();
        names.sort_unstable();
        let more = names.len() > NAMED;
        names.truncate(NAMED);
        if more {
            names.push("…".to_string());
        }
        match names.as_slice() {
            [] => "nothing that can be read".to_string(),
            names => names.join(", "),
        }
    }
}

/// Which of the folders in a base to clear away.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Leftovers {
    /// Those that no search uses and that nothing was added to for so long.
    Unused(Duration),
    /// All of them, also those that are in use.
    All,
}

impl Leftovers {
    /// What a search clears away before it starts.
    pub(super) const OLD: Self = Self::Unused(Duration::from_secs(24 * 60 * 60));

    /// Removes these folders from `base`, and answers with their names. One that
    /// cannot be removed is no reason to fail.
    pub(crate) fn clear(self, base: &Path, journal: &Journal) -> Vec<String> {
        let mut removed = vec![];
        // Without a base, there is nothing to clear away.
        for entry in fs::read_dir(base).into_iter().flatten().flatten() {
            let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
            let path = entry.path();
            if !(is_folder && self.has(&path)) {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            match fs::remove_dir_all(&path) {
                Ok(()) => removed.push(name),
                // Another search was faster.
                Err(cause) if cause.kind() == ErrorKind::NotFound => {}
                Err(cause) => journal.say(
                    Warn,
                    format!("[DiscoveryCleanup] Failed to remove directory {name}: {cause}"),
                ),
            }
        }
        if !removed.is_empty() {
            journal.say(
                Info,
                format!(
                    "[DiscoveryCleanup] Removed {} left behind by earlier searches: {}.",
                    match removed.len() {
                        1 => "a folder".to_string(),
                        count => format!("{count} folders"),
                    },
                    removed.join(", ")
                ),
            );
        }
        removed
    }

    fn has(self, folder: &Path) -> bool {
        let Self::Unused(least) = self else {
            return true;
        };
        let changed = fs::metadata(folder).and_then(|found| found.modified());
        // A time that is still to come has no age.
        let age = changed
            .ok()
            .and_then(|at| SystemTime::now().duration_since(at).ok());
        age.is_some_and(|age| age >= least) && !is_in_use(folder)
    }
}

/// Whether a search that still runs, in any process, holds the lock of `folder`.
fn is_in_use(folder: &Path) -> bool {
    let lock = File::open(folder.join(LOCK));
    lock.is_ok_and(|lock| matches!(lock.try_lock(), Err(TryLockError::WouldBlock)))
}

/// How many files are in `folder`, at any depth, and how many bytes they have.
fn size(folder: &Path) -> (usize, u64) {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries.fold((0, 0), |(files, bytes), entry| match entry.metadata() {
        Ok(found) if found.is_dir() => {
            let (more, larger) = size(&entry.path());
            (files + more, bytes + larger)
        }
        Ok(found) if found.is_file() => (files + 1, bytes + found.len()),
        _ => (files, bytes),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_starts_empty_unless_its_files_are_used_again() {
        let base = tempfile::tempdir().expect("a folder");
        let folder = |reuse| Folder::new(base.path(), "run", reuse).expect("a folder");
        let first = folder(false);
        assert_eq!(first.recording(), None);
        let recording = first.path().join(RECORDING);
        fs::write(&recording, "").expect("an empty file");
        assert_eq!(first.recording(), None, "there is nothing in it");
        fs::write(&recording, "recorded").expect("a file");

        assert_eq!(folder(true).recording(), Some(recording));
        let last = folder(false);
        assert_eq!(last.recording(), None);
        assert_eq!(size(last.path()).0, 1, "only the mark that it is in use");
        last.release();
        assert_eq!(size(last.path()), (0, 0));
    }

    #[test]
    fn a_folder_says_which_process_uses_it() {
        let base = tempfile::tempdir().expect("a folder");
        let folder = Folder::new(base.path(), "run", false).expect("a folder");
        let lock = fs::read_to_string(folder.path().join(LOCK)).expect("the mark");
        let lock: serde_json::Value = serde_json::from_str(&lock).expect("JSON");
        assert_eq!(lock["pid"], std::process::id());
        let started = lock["startedAt"].as_str().expect("a time");
        started.parse::<Timestamp>().expect("a time");
    }

    #[test]
    fn a_folder_goes_with_all_that_is_in_it() {
        let base = tempfile::tempdir().expect("a folder");
        let folder = Folder::new(base.path(), "run", false).expect("a folder");
        fs::create_dir(folder.path().join("chunks")).expect("a folder in it");
        fs::write(folder.path().join("chunks/1"), "12345").expect("a file in that");
        assert_eq!(size(folder.path()).0, 2);
        folder.remove().expect("it goes");
        assert!(!folder.path().exists());
        folder.remove().expect("there is nothing left to do");
    }

    #[test]
    fn a_folder_that_does_not_go_is_an_error_that_names_it() {
        let base = tempfile::tempdir().expect("a folder");
        let folder = Folder::new(base.path(), "run", false).expect("a folder");
        folder.remove().expect("it goes");
        fs::write(folder.path(), "a file").expect("a file in its place");
        let error = folder.remove().expect_err("it is no folder").to_string();
        let path = folder.path().display().to_string();
        assert!(error.contains(&path), "{error}");
        assert!(error.contains("removing the folder"), "{error}");
        assert!(error.ends_with("nothing that can be read"), "{error}");
    }

    #[test]
    fn what_is_still_in_a_folder_is_named_up_to_a_point() {
        let base = tempfile::tempdir().expect("a folder");
        let folder = Folder::new(base.path(), "run", false).expect("a folder");
        folder.release();
        for name in ["b", "a"] {
            fs::write(folder.path().join(name), "").expect("a file");
        }
        assert_eq!(folder.left(), "a, b");
        for number in 0..NAMED {
            fs::write(folder.path().join(format!("c{number:02}")), "").expect("a file");
        }
        assert!(folder.left().starts_with("a, b, c00"), "{}", folder.left());
        assert!(folder.left().ends_with("c17, …"), "{}", folder.left());
    }

    #[test]
    fn old_folders_go_unless_a_search_still_uses_them() {
        let base = tempfile::tempdir().expect("a folder");
        let journal = Journal::default();
        let used = Folder::new(base.path(), "used", false).expect("a folder");
        let released = Folder::new(base.path(), "released", false).expect("a folder");
        released.release();
        let ended = Folder::new(base.path(), "ended", false).expect("a folder");
        assert!(is_in_use(ended.path()));
        // What the end of its process does.
        let path = ended.path().to_path_buf();
        drop(ended);
        assert!(path.join(LOCK).is_file());
        let unmarked = base.path().join("unmarked");
        fs::create_dir(&unmarked).expect("a folder");
        fs::write(base.path().join("a file"), "").expect("a file");

        let young = Leftovers::OLD.clear(base.path(), &journal);
        assert!(young.is_empty(), "{young:?}");
        assert!(journal.take().lines.is_empty());

        let day = Duration::from_secs(24 * 60 * 60);
        let yesterday = SystemTime::now() - day;
        for path in [used.path(), released.path(), &path, &unmarked] {
            let folder = File::open(path).expect("the folder");
            folder.set_modified(yesterday).expect("it is a day older");
        }
        let mut old = Leftovers::OLD.clear(base.path(), &journal);
        old.sort_unstable();
        assert_eq!(old, ["ended", "released", "unmarked"]);
        assert!(used.path().is_dir());
        assert!(base.path().join("a file").is_file());
        let lines = journal.take().lines;
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].level, Info);
        let start = "[DiscoveryCleanup] Removed 3 folders left behind by earlier searches: ";
        assert!(lines[0].text.starts_with(start), "{}", lines[0].text);

        assert_eq!(Leftovers::All.clear(base.path(), &journal), ["used"]);
        assert!(!used.path().exists());
        let nowhere = base.path().join("nowhere");
        assert!(Leftovers::All.clear(&nowhere, &journal).is_empty());
    }

    #[test]
    fn a_folder_stays_inside_its_base() {
        let base = tempfile::tempdir().expect("a folder");
        for id in ["..", "a/b", "/tmp", "", "."] {
            let refused = Folder::new(base.path(), id, false).expect_err(id);
            assert!(matches!(refused, Error::Invalid(_)), "{id}: {refused}");
        }
    }
}
