//! Creatures scored by a script, and the files and lines that come of it.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use neat_ai::Error;
use neat_ai::discovery::scoring::Evaluate;
use neat_ai_discovery::get_library_version_internal;
use neat_core::{Creature, JsonObject, JsonValue};

use super::{fields, given, number, sorted};

pub type GoOn<'a> = &'a mut dyn FnMut() -> bool;

/// Scores creatures with a closure.
pub struct Scored<F>(pub F);

impl<F> Evaluate for Scored<F>
where
    F: Fn(&Creature, GoOn) -> Result<Option<f64>, Error> + Sync,
{
    fn error(&self, creature: &Creature, go_on: GoOn) -> Result<Option<f64>, Error> {
        self.0(creature, go_on)
    }
}

/// Gives each creature the error that was recorded for it.
pub fn scripted(case: &JsonObject, run: &JsonObject) -> impl Evaluate {
    let mut errors = HashMap::new();
    for (creature, error) in rows(run, "tasks").iter().zip(rows(case, "errors")) {
        errors
            .entry(sorted(&rounded(creature)))
            .or_insert(number(Some(error)));
    }
    Scored(move |creature: &Creature, _: GoOn| {
        let creature = as_text(creature);
        let error = errors.get(&creature);
        Ok(Some(*error.unwrap_or_else(|| {
            panic!("this creature was not scored before: {creature}")
        })))
    })
}

pub fn as_text(creature: &Creature) -> String {
    let creature = creature.to_json().expect("a creature can be written");
    let creature = JsonValue::parse(&creature).expect("a creature is JSON");
    sorted(&rounded(&creature))
}

/// `value` with its numbers to six figures. A weight that was fitted to an
/// activation has the rounding of the system's maths library in its last
/// figures, and that differs from one release of the library to the next.
pub fn rounded(value: &JsonValue) -> JsonValue {
    match value {
        JsonValue::Object(object) => {
            let fields = object.iter();
            let fields = fields.map(|(name, value)| (name.to_string(), rounded(value)));
            JsonValue::Object(JsonObject::from_pairs(fields))
        }
        JsonValue::Array(items) => JsonValue::Array(items.iter().map(rounded).collect()),
        JsonValue::Number(number) => {
            JsonValue::Number(format!("{number:.5e}").parse().expect("a number"))
        }
        _ => value.clone(),
    }
}

/// The recorded cases of `file`, one to a line.
pub fn lines_of(file: &str) -> Vec<JsonObject> {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/discovery");
    let text = fs::read_to_string(format!("{folder}/{file}"));
    let text = text.expect("the recorded cases are in the repository");
    let about = get_library_version_internal().expect("NEAT-AI-Discovery is linked");
    let about = JsonValue::parse(&about).expect("its answer is JSON");
    let version = fields(&about).get("version").and_then(JsonValue::as_str);
    let text = text.replace("<discovery>", version.expect("a version"));
    text.lines()
        .map(|line| fields(&JsonValue::parse(line).expect("a line is JSON")).clone())
        .collect()
}

pub fn rows<'a>(object: &'a JsonObject, name: &str) -> &'a [JsonValue] {
    let list = given(object, name).and_then(JsonValue::as_array);
    list.unwrap_or_default()
}

pub fn flag(case: &JsonObject, name: &str) -> bool {
    given(case, name).is_some_and(JsonValue::is_truthy)
}

/// Writes the files that a case starts with to `folder`.
pub fn write_files(case: &JsonObject, folder: &Path) {
    for (path, entry) in given(case, "files")
        .iter()
        .flat_map(|files| fields(files).iter())
    {
        let path = folder.join(path);
        fs::create_dir_all(path.parent().expect("it is in a folder")).expect("a new folder");
        fs::write(path, entry.to_string()).expect("a new entry");
    }
}

/// `text` without what differs from one run to the next.
pub fn steady(text: &str, folder: &Path) -> String {
    let text = text.replace(&*folder.to_string_lossy(), "<dir>");
    let is_digit = |letter: char| letter.is_ascii_digit() || letter == '.';
    let mut parts: Vec<_> = text.split(" ms").collect();
    let last = parts.pop().expect("a split has a part");
    let mut text: String = parts
        .iter()
        .map(|part| format!("{}# ms", part.trim_end_matches(is_digit)))
        .collect();
    text.push_str(last);
    if let Some((before, after)) = text.split_once("Re-scoring complete: ")
        && let Some((_, after)) = after.split_once(" total")
    {
        text = format!("{before}Re-scoring complete: # total{after}");
    }
    without_times(&text)
}

/// `text` with `<now>` for each time such as `2026-12-29T10:11:12.5Z` and
/// `20261229-101112-`.
fn without_times(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(letter) = rest.chars().next() {
        match after_time(rest) {
            Some(after) => {
                out.push_str("<now>");
                rest = after;
            }
            None => {
                out.push(letter);
                rest = &rest[letter.len_utf8()..];
            }
        }
    }
    out
}

/// What follows the time that `text` starts with.
fn after_time(text: &str) -> Option<&str> {
    let has_shape = |shape: &str| {
        let is_so = |(letter, wanted)| match wanted {
            b'0' => u8::is_ascii_digit(&letter),
            _ => letter == wanted,
        };
        text.len() >= shape.len() && text.bytes().zip(shape.bytes()).all(is_so)
    };
    if has_shape("0000-00-00T") {
        let is_time = |letter: char| letter.is_ascii_digit() || ":.-".contains(letter);
        text[11..].trim_start_matches(is_time).strip_prefix('Z')
    } else if has_shape("00000000-000000-") {
        Some(&text[15..])
    } else {
        None
    }
}

/// The files in `folder` and what is in them.
pub fn files(folder: &Path, root: &Path) -> BTreeMap<String, String> {
    fn add(folder: &Path, paths: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(folder).into_iter().flatten() {
            let path = entry.expect("an entry").path();
            if path.is_dir() {
                add(&path, paths);
            } else {
                paths.push(path);
            }
        }
    }
    let mut paths = Vec::new();
    add(folder, &mut paths);
    let read = |path: PathBuf| {
        let text = steady(&fs::read_to_string(&path).expect("a text"), root);
        let name = path.strip_prefix(folder).expect("a file in the folder");
        let name = without_times(&name.to_string_lossy());
        (
            name,
            JsonValue::parse(&text).map_or(text, |value| sorted(&value)),
        )
    };
    paths.into_iter().map(read).collect()
}

pub fn recorded_files(run: &JsonObject, name: &str) -> BTreeMap<String, String> {
    let files = fields(run.get(name).expect("the recorded files"));
    let files = files.iter();
    files
        .map(|(name, content)| {
            let content = match content {
                JsonValue::String(text) => text.clone(),
                value => sorted(value),
            };
            (name.to_string(), content)
        })
        .collect()
}

pub fn recorded_lines(run: &JsonObject) -> impl Iterator<Item = (String, String)> {
    rows(run, "lines").iter().map(|line| {
        let line = line.as_array().expect("a level and a text");
        let part = |at: usize| line[at].as_str().expect("a text").to_string();
        (part(0), part(1))
    })
}
