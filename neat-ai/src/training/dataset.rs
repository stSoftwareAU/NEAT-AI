//! How much there is to train on.

use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use crate::Error;

/// The size of a training folder.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DatasetSize {
    /// How many `.bin` files there are.
    pub files: u64,
    /// How many whole records they hold together.
    pub records: u64,
}

impl DatasetSize {
    /// Draws consumed by the historical file shuffle, before native sampling.
    pub fn order_draws(self, disable_random_samples: bool) -> u64 {
        if disable_random_samples {
            0
        } else {
            self.files
        }
    }
}

/// What `survey` found in a training folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Survey {
    /// The folder is there; its `.bin` files and their records.
    Found(DatasetSize),
    /// The folder is not there.
    DirectoryMissing,
    /// A `.bin` file was listed, then had gone by the time it was sized.
    FileMissing(PathBuf),
}

/// Counts the `.bin` files directly in `data_dir` and their records of
/// `record_bytes` bytes. A symbolic link is not a file here. Any failure other
/// than a missing folder or a `.bin` file that vanished is an [`Error::File`].
pub fn survey(data_dir: &Path, record_bytes: u64) -> Result<Survey, Error> {
    let listing = match fs::read_dir(data_dir) {
        Ok(entries) => entries,
        Err(cause) if cause.kind() == ErrorKind::NotFound => return Ok(Survey::DirectoryMissing),
        Err(cause) => return Err(fault(data_dir, cause)),
    };
    let listed = listing.map(|entry| entry.map(|entry| entry.path()));
    size_listed(data_dir, listed, record_bytes)
}

/// Sizes the `.bin` paths that `data_dir` listed. A path that no longer exists
/// is `FileMissing`, and a `NotFound` while listing is `DirectoryMissing`.
fn size_listed(
    data_dir: &Path,
    listed: impl Iterator<Item = io::Result<PathBuf>>,
    record_bytes: u64,
) -> Result<Survey, Error> {
    let mut size = DatasetSize::default();
    for listing in listed {
        let path = match listing {
            Ok(path) => path,
            Err(cause) if cause.kind() == ErrorKind::NotFound => {
                return Ok(Survey::DirectoryMissing);
            }
            Err(cause) => return Err(fault(data_dir, cause)),
        };
        let is_bin = path
            .file_name()
            .is_some_and(|name| name.as_encoded_bytes().ends_with(b".bin"));
        if !is_bin {
            continue;
        }
        // Does not follow a symbolic link.
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(cause) if cause.kind() == ErrorKind::NotFound => {
                return Ok(Survey::FileMissing(path));
            }
            Err(cause) => return Err(fault(&path, cause)),
        };
        if metadata.is_file() {
            size.files += 1;
            // A partly written record at the end does not count.
            size.records += metadata.len().checked_div(record_bytes).unwrap_or(0);
        }
    }
    Ok(Survey::Found(size))
}

fn fault(path: &Path, cause: io::Error) -> Error {
    Error::file(path, "reading the training data", cause)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(files: &[(&str, usize)]) -> tempfile::TempDir {
        let folder = tempfile::tempdir().expect("a temporary folder");
        for &(name, bytes) in files {
            fs::write(folder.path().join(name), vec![0; bytes]).expect("a file");
        }
        folder
    }

    fn found(files: u64, records: u64) -> Result<Survey, Error> {
        Ok(Survey::Found(DatasetSize { files, records }))
    }

    #[test]
    fn only_bin_files_count_and_only_whole_records() {
        let folder = folder(&[("a.bin", 24), ("b.bin", 23), ("c.txt", 80), ("d.BIN", 80)]);
        fs::create_dir(folder.path().join("e.bin")).expect("a folder");
        fs::write(folder.path().join("e.bin/f.bin"), [0; 80]).expect("a file");
        // 24 / 8 = 3 and 23 / 8 = 2.
        assert_eq!(survey(folder.path(), 8), found(2, 5));
        assert_eq!(survey(folder.path(), 0), found(2, 0));
    }

    #[cfg(unix)]
    #[test]
    fn a_symbolic_link_does_not_count() {
        let folder = folder(&[("a.bin", 16)]);
        std::os::unix::fs::symlink(folder.path().join("a.bin"), folder.path().join("b.bin"))
            .expect("a link");
        assert_eq!(survey(folder.path(), 8), found(1, 2));
    }

    #[test]
    fn a_missing_folder_is_directory_missing() {
        let folder = folder(&[("a.bin", 8)]);
        assert_eq!(
            survey(&folder.path().join("none"), 8),
            Ok(Survey::DirectoryMissing)
        );
    }

    #[test]
    fn a_file_in_place_of_the_folder_is_a_file_error() {
        let folder = folder(&[("a.bin", 8)]);
        let file = folder.path().join("a.bin");
        let error = survey(&file, 8).expect_err("a file is not a folder");
        assert!(
            matches!(&error, Error::File { path, .. } if *path == file),
            "{error}"
        );
    }

    #[test]
    fn a_listed_file_that_has_gone_is_file_missing() {
        let folder = folder(&[("a.bin", 16)]);
        let present = folder.path().join("a.bin");
        let gone = folder.path().join("b.bin");
        // The present file beside it is sized, and only the gone one is named.
        let listing = [Ok(present.clone()), Ok(gone.clone())];
        assert_eq!(
            size_listed(folder.path(), listing.into_iter(), 8),
            Ok(Survey::FileMissing(gone))
        );
        assert_eq!(
            size_listed(folder.path(), [Ok(present)].into_iter(), 8),
            found(1, 2)
        );
    }

    #[test]
    fn a_listing_that_vanishes_is_directory_missing() {
        let folder = folder(&[("a.bin", 8)]);
        let listing = [
            Ok(folder.path().join("a.bin")),
            Err(io::Error::from(ErrorKind::NotFound)),
        ];
        assert_eq!(
            size_listed(folder.path(), listing.into_iter(), 8),
            Ok(Survey::DirectoryMissing)
        );
    }

    #[test]
    fn a_listing_failure_other_than_missing_is_a_file_error_on_the_folder() {
        let folder = folder(&[]);
        let listing = [Err(io::Error::from(ErrorKind::PermissionDenied))];
        let error = size_listed(folder.path(), listing.into_iter(), 8).expect_err("unreadable");
        assert!(
            matches!(&error, Error::File { path, .. } if path.as_path() == folder.path()),
            "{error}"
        );
    }

    #[test]
    fn a_file_that_cannot_be_sized_for_another_reason_is_a_file_error_on_it() {
        let folder = folder(&[("notes.txt", 8)]);
        // A path through a regular file fails with NotADirectory, not NotFound.
        let through = folder.path().join("notes.txt").join("a.bin");
        let listing = [Ok(through.clone())];
        let error = size_listed(folder.path(), listing.into_iter(), 8).expect_err("cannot size");
        assert!(
            matches!(&error, Error::File { path, .. } if *path == through),
            "{error}"
        );
    }
}
