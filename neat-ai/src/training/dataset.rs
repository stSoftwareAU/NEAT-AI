//! How much there is to train on.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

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

/// Counts the `.bin` files directly in `data_dir` and their records of
/// `record_bytes` bytes. A symbolic link is not a file here. `None` when the
/// folder is not there.
pub fn survey(data_dir: &Path, record_bytes: u64) -> Result<Option<DatasetSize>, Error> {
    let fault = |path: &Path, cause| Error::file(path, "reading the training data", cause);
    let entries = match fs::read_dir(data_dir) {
        Ok(entries) => entries,
        Err(cause) if cause.kind() == ErrorKind::NotFound => return Ok(None),
        Err(cause) => return Err(fault(data_dir, cause)),
    };
    let mut size = DatasetSize::default();
    for entry in entries {
        let entry = entry.map_err(|cause| fault(data_dir, cause))?;
        if !entry.file_name().as_encoded_bytes().ends_with(b".bin") {
            continue;
        }
        // Neither of these follows a symbolic link.
        let metadata = entry
            .metadata()
            .map_err(|cause| fault(&entry.path(), cause))?;
        if metadata.is_file() {
            size.files += 1;
            // A partly written record at the end does not count.
            size.records += metadata.len().checked_div(record_bytes).unwrap_or(0);
        }
    }
    Ok(Some(size))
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

    fn size(files: u64, records: u64) -> Option<DatasetSize> {
        Some(DatasetSize { files, records })
    }

    #[test]
    fn only_bin_files_count_and_only_whole_records() {
        let folder = folder(&[("a.bin", 24), ("b.bin", 23), ("c.txt", 80), ("d.BIN", 80)]);
        fs::create_dir(folder.path().join("e.bin")).expect("a folder");
        fs::write(folder.path().join("e.bin/f.bin"), [0; 80]).expect("a file");
        // 24 / 8 = 3 and 23 / 8 = 2.
        assert_eq!(survey(folder.path(), 8), Ok(size(2, 5)));
        assert_eq!(survey(folder.path(), 0), Ok(size(2, 0)));
    }

    #[cfg(unix)]
    #[test]
    fn a_symbolic_link_does_not_count() {
        let folder = folder(&[("a.bin", 16)]);
        std::os::unix::fs::symlink(folder.path().join("a.bin"), folder.path().join("b.bin"))
            .expect("a link");
        assert_eq!(survey(folder.path(), 8), Ok(size(1, 2)));
    }

    #[test]
    fn a_missing_folder_is_not_an_error_but_a_file_is() {
        let folder = folder(&[("a.bin", 8)]);
        assert_eq!(survey(&folder.path().join("none"), 8), Ok(None));

        let file = folder.path().join("a.bin");
        let error = survey(&file, 8).expect_err("a file is not a folder");
        assert!(
            matches!(&error, Error::File { path, .. } if *path == file),
            "{error}"
        );
    }
}
