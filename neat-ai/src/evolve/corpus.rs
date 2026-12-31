//! The training data that a run scores its creatures on.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use neat_core::training_data::find_bin_files;

use crate::Error;
use crate::error::DataFault;

/// The bytes of one number.
const NUMBER: u64 = 4;

/// The training data in a folder, which was found to be whole.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Corpus {
    /// The folder.
    pub folder: PathBuf,
    /// Its files, in order.
    pub files: Vec<PathBuf>,
    /// The records in all of them.
    pub records: u64,
}

impl Corpus {
    /// The data in `folder` for creatures with so many inputs and outputs.
    ///
    /// # Errors
    /// [`Error::Data`] when it is not there or a file holds a part of a record, and
    /// [`Error::File`] when it cannot be looked at.
    pub fn open(folder: &Path, inputs: usize, outputs: usize) -> Result<Self, Error> {
        let wrong = |why, path: &Path, message| Error::Data {
            why,
            path: path.to_path_buf(),
            message,
        };
        let name = folder.display();
        if !folder.is_dir() {
            let message = format!("training data directory {name} disappeared mid-run");
            return Err(wrong(DataFault::NoFolder, folder, message));
        }
        let files = find_bin_files(folder);
        let files = files.map_err(|cause| Error::file(folder, "read the folder", cause))?;
        if files.is_empty() {
            let message =
                format!("no .bin training data files found in {name} (dataset vanished?)");
            return Err(wrong(DataFault::NoFiles, folder, message));
        }
        let record = (inputs + outputs) as u64 * NUMBER;
        let mut records = 0;
        for file in &files {
            let name = file.display();
            let size = match fs::metadata(file) {
                Ok(metadata) => metadata.len(),
                Err(cause) if cause.kind() == ErrorKind::NotFound => {
                    let message = format!("training data file {name} disappeared mid-run");
                    return Err(wrong(DataFault::FileGone, file, message));
                }
                Err(cause) => return Err(Error::file(file, "look at the training data", cause)),
            };
            let left = size % record;
            if left != 0 {
                let message = format!(
                    "training data file {name} is not a whole number of records: holds {size} \
                     bytes at {record} bytes/record ({inputs} inputs + {outputs} outputs) — \
                     Trailing {left} bytes (incomplete record)"
                );
                return Err(wrong(DataFault::Damaged, file, message));
            }
            records += size / record;
        }
        Ok(Self {
            folder: folder.to_path_buf(),
            files,
            records,
        })
    }
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use super::*;

    fn folder(files: &[(&str, usize)]) -> TempDir {
        let folder = tempfile::tempdir().expect("a folder");
        for &(name, size) in files {
            fs::write(folder.path().join(name), vec![0; size]).expect("a file");
        }
        folder
    }

    fn why(folder: &Path) -> (DataFault, PathBuf, String) {
        match Corpus::open(folder, 2, 1) {
            Err(Error::Data { why, path, message }) => (why, path, message),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn whole_records_are_counted_over_all_files() {
        let folder = folder(&[("10.bin", 24), ("9.bin", 36), ("0.bin", 0), ("a.txt", 5)]);
        let corpus = Corpus::open(folder.path(), 2, 1).expect("whole");
        let files = ["0.bin", "9.bin", "10.bin"].map(|name| folder.path().join(name));
        assert_eq!((corpus.files, corpus.records), (files.to_vec(), 5));
        assert_eq!(corpus.folder, folder.path());
    }

    #[test]
    fn data_that_is_missing_is_named() {
        let empty = folder(&[("a.txt", 12)]);
        let gone = empty.path().join("gone");
        assert_eq!(why(empty.path()).0, DataFault::NoFiles);
        let (fault, path, message) = why(&gone);
        assert_eq!((fault, &path), (DataFault::NoFolder, &gone));
        assert!(message.contains(&*gone.to_string_lossy()), "{message}");
    }

    #[test]
    fn a_part_of_a_record_is_refused() {
        let folder = folder(&[("0.bin", 12), ("1.bin", 25)]);
        let (fault, path, message) = why(folder.path());
        assert_eq!(fault, DataFault::Damaged);
        assert_eq!(path, folder.path().join("1.bin"));
        let expected = "is not a whole number of records: holds 25 bytes at 12 bytes/record \
                        (2 inputs + 1 outputs) — Trailing 1 bytes (incomplete record)";
        assert!(message.ends_with(expected), "{message}");
    }
}
