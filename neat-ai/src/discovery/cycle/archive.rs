//! The files that one cycle leaves for a person to read.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use jiff::Timestamp;
use neat_core::JsonValue;

use crate::js_text::indented;

/// A folder of its own for one cycle.
pub(super) struct Archive {
    folder: PathBuf,
    /// How often each name was used.
    names: HashMap<String, usize>,
}

impl Archive {
    /// Makes the folder, in `root`, for the discovery run `id`.
    pub(super) fn new(root: &Path, id: &str) -> io::Result<Self> {
        let id = if id.is_empty() { "discovery" } else { id };
        let time = Timestamp::now().to_string().replace([':', '.'], "-");
        let folder = root.join(file_name(id)).join(time);
        fs::create_dir_all(&folder)?;
        Ok(Self {
            folder: folder.canonicalize().unwrap_or(folder),
            names: HashMap::new(),
        })
    }

    /// The folder.
    pub(super) fn folder(&self) -> &Path {
        &self.folder
    }

    /// Writes `value` to a file that is named after `label`, with a number when
    /// that is taken, and answers with its path.
    pub(super) fn add(&mut self, label: &str, value: &JsonValue) -> io::Result<PathBuf> {
        let mut name = file_name(label);
        let used = self.names.entry(name.clone()).or_default();
        *used += 1;
        if *used > 1 {
            name.push_str(&format!("-{used}"));
        }
        let path = self.folder.join(format!("{name}.json"));
        fs::write(&path, indented(value, 1))?;
        Ok(path)
    }
}

/// `label` in lower case, with a hyphen for whatever may not be in a name.
fn file_name(label: &str) -> String {
    let mut name = String::new();
    for letter in label.to_lowercase().chars() {
        if letter.is_ascii_alphanumeric() || "._-".contains(letter) {
            name.push(letter);
        } else if !name.ends_with('\0') {
            // Several of them in a row become one hyphen.
            name.push('\0');
        }
    }
    let name = name.replace('\0', "-");
    match name.trim_matches('-') {
        "" => "entry".to_string(),
        name => name.to_string(),
    }
}
