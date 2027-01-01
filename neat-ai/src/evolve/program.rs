//! `neat_ai evolve`, which runs an evolution from the command line.

use std::error::Error as AnyError;
use std::fs;
use std::path::{Path, PathBuf};

use neat_core::{Creature, JsonValue};

use super::events::Note;
use super::{Judge, Setup, evolve};
use crate::checkpoint;
use crate::discovery::log::Level;
use crate::error::Error;
use crate::options::Value;

#[cfg(test)]
mod tests;

const USAGE: &str = "\
Usage: neat_ai evolve --creature FILE --data FOLDER --result FILE [--options FILE]

Evolves the creature in the file on the training data in the folder, and writes the best
one to the result. The options are a JSON object with the names that evolveDir has in
TypeScript. 'mutation' is a list of names in it, and 'CRISPRs' and 'creatures' are lists
of what the files of those hold. A run goes on from what is in its 'creatureStore', so
one that was stopped can be started again with the same words.

What the run says goes to the standard error. When it is over, what it came to goes to
the standard output as JSON.";

/// What the command line asks for.
#[derive(Debug, PartialEq, Eq)]
struct Asked {
    creature: PathBuf,
    data: PathBuf,
    result: PathBuf,
    options: Option<PathBuf>,
}

impl Asked {
    fn read(mut words: impl Iterator<Item = String>) -> Result<Self, String> {
        let [mut creature, mut data, mut result, mut options] = [None, None, None, None];
        while let Some(name) = words.next() {
            let place = match &*name {
                "--creature" => &mut creature,
                "--data" => &mut data,
                "--result" => &mut result,
                "--options" => &mut options,
                _ => return Err(format!("neat_ai evolve has no '{name}'")),
            };
            let value = words.next().ok_or_else(|| format!("{name} needs a path"))?;
            *place = Some(PathBuf::from(value));
        }
        let needs = |place: Option<PathBuf>, name| place.ok_or(format!("{name} is missing"));
        Ok(Self {
            creature: needs(creature, "--creature")?,
            data: needs(data, "--data")?,
            result: needs(result, "--result")?,
            options,
        })
    }
}

/// Runs an evolution as the `words` after `neat_ai evolve` say.
///
/// # Errors
///
/// When it cannot start, or fails. The best creature so far is in the result then too.
pub fn run(words: impl Iterator<Item = String>) -> Result<(), Box<dyn AnyError + Send + Sync>> {
    let asked = Asked::read(words).map_err(|wrong| format!("{wrong}\n\n{USAGE}"))?;
    let options = match &asked.options {
        Some(file) => json(file)?,
        None => JsonValue::Object(neat_core::JsonObject::default()),
    };
    let options = Value::from_json(&options);
    let loudest = options.get("logLevel").as_text().unwrap_or("info");
    let least = [Level::Debug, Level::Info, Level::Warn, Level::Error]
        .iter()
        .position(|level| level.as_str() == loudest);
    let says = |level: Level| least.is_some_and(|least| level as usize >= least);

    let first = creature(&asked.creature)?;
    let mut others = Vec::new();
    let store = Path::new(options.get("creatureStore").as_text().unwrap_or_default());
    if !store.as_os_str().is_empty() && checkpoint::is_saved(store)? {
        let kept = checkpoint::load(store)?;
        for cause in kept.damaged {
            eprintln!("neat_ai: left out: {cause}");
        }
        others.extend(kept.creatures.into_iter().map(|(_, creature)| creature));
    }
    let setup = Setup::new(options, Judge::Data(asked.data));
    let ended = evolve(setup, first, others, |note| {
        if let Note::Line(line) = note
            && says(line.level)
        {
            eprintln!("{}", line.text);
        }
    })?;
    if let Some((best, _)) = ended.best {
        let best = best.to_json().map_err(|cause| cause.message)?;
        fs::write(&asked.result, best)
            .map_err(|cause| Error::file(&asked.result, "write", cause))?;
    }
    println!("{}", serde_json::to_string(&ended.result?)?);
    Ok(())
}

fn text(file: &Path) -> Result<String, Error> {
    fs::read_to_string(file).map_err(|cause| Error::file(file, "read", cause))
}

fn json(file: &Path) -> Result<JsonValue, Error> {
    let text = text(file)?;
    JsonValue::parse(&text).map_err(|cause| Error::file(file, "read", cause))
}

fn creature(file: &Path) -> Result<Creature, Error> {
    Creature::from_json(&text(file)?).map_err(|cause| Error::file(file, "read", cause))
}
