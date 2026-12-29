//! The files that improved creatures are written to.

use std::path::{Path, PathBuf};

use neat_core::{Creature, JsonValue};

use crate::Error;
use crate::discovery::cache_entry::write_whole;
use crate::js_text::indented;

/// The longest part of a file name.
const LONGEST_PART: usize = 32;

/// How much of a UUID names a neuron.
const SHORT_ID: usize = 8;

/// The last characters of `uuid`.
pub(super) fn short(uuid: &str) -> &str {
    let from = uuid.char_indices().rev().nth(SHORT_ID - 1);
    &uuid[from.map_or(0, |(at, _)| at)..]
}

/// Where in `folder` the creature goes whose neuron `uuid` does better with
/// `squash`. Whatever those two hold, the file is in that folder.
pub(super) fn path(folder: &Path, squash: &str, uuid: &str) -> PathBuf {
    folder.join(format!("{}_{}.json", part(squash), part(short(uuid))))
}

fn part(text: &str) -> String {
    let harmless = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-');
    let kept = text.chars().take(LONGEST_PART);
    let kept: String = kept.map(|c| if harmless(c) { c } else { '_' }).collect();
    if kept.is_empty() { "_".into() } else { kept }
}

/// Writes `creature` to `path`. The file appears whole or not at all.
pub(super) fn write(path: &Path, creature: &Creature) -> Result<(), Error> {
    const DOING: &str = "write an improved creature";
    let text = creature.to_json();
    let text = text.map_err(|cause| Error::file(path, DOING, cause))?;
    let whole = JsonValue::parse(&text).map_err(|cause| Error::file(path, DOING, cause))?;
    write_whole(path, indented(&whole, 1).as_bytes(), DOING)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(squash: &str, uuid: &str) -> String {
        let path = path(Path::new("out"), squash, uuid);
        assert_eq!(path.parent(), Some(Path::new("out")));
        path.file_name().expect("a name").to_string_lossy().into()
    }

    #[test]
    fn a_file_is_named_by_the_squash_and_the_end_of_the_uuid() {
        assert_eq!(name("GELU", "0f12-3456789a"), "GELU_3456789a.json");
        assert_eq!(name("GELU", "short"), "GELU_short.json");
    }

    #[test]
    fn no_name_leads_out_of_the_folder() {
        assert_eq!(name("../../etc", "/../../x"), "______etc________x.json");
        assert_eq!(name("a/b\\c\0d", "x"), "a_b_c_d_x.json");
        assert_eq!(name("", ""), "___.json");
        assert_eq!(name("é", "ééééééééé"), "__________.json");
        assert_eq!(
            name(&"A".repeat(99), "x"),
            format!("{}_x.json", "A".repeat(32))
        );
    }
}
