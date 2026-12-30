//! Saves the population of a run, so that another run can start from it.
//!
//! A [`Save`] writes the population beside the folder that has the last one, and
//! takes its place only when all of it is on disk. Until then the last population
//! stays as it was: when a creature cannot be written, when the process ends half
//! way, and when the save was overtaken by a newer one.
//!
//! What a folder holds is the creatures of one generation, each in a file named
//! after its place in the population: neurons, synapses, tags such as its score,
//! memetic record, and how far the warm-up of a seed is. A run that starts from it
//! goes on from those creatures. It does not go on where the last run stopped. The
//! species and their history, the training under way, the random numbers, the time
//! used and the scores of earlier generations are not saved, so the two runs differ
//! from their first generation on.
//!
//! A folder belongs to one process at a time. Within that process the saves of a
//! folder never mix, whichever threads they are on.

use std::collections::HashMap;
use std::fmt;
use std::fs::{self, File};
use std::io::{self, ErrorKind, Write as _};
use std::panic::resume_unwind;
use std::path::{self, Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::thread;

use neat_core::{Creature, LoadOptions};

use crate::Error;
use crate::js_text::{number, parse_float};

/// The tag that says how many generations a seed has to warm up.
const WARMUP_GENERATIONS: &str = "warmupGenerations";
/// The tag that says how many generations it has had.
const CURRENT_GENERATION: &str = "currentGeneration";

/// How far the warm-up of a seed is. While it lasts, its creatures say so in the
/// tags `warmupGenerations` and `currentGeneration`, so that the next run goes on
/// with it.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Warmup {
    /// How many generations it takes. None at all when this is 0.
    pub generations: f64,
    /// The generation that the population is at, earlier runs included.
    pub current: f64,
}

impl Warmup {
    /// How far the warm-up is that `creature` was saved in the middle of.
    pub fn of(creature: &Creature) -> Self {
        let read = |name: &str| {
            let count = creature.tags().get(name).and_then(parse_float);
            count.map_or(0.0, |count| count.trunc().max(0.0))
        };
        Self {
            generations: read(WARMUP_GENERATIONS),
            current: read(CURRENT_GENERATION),
        }
    }

    /// Whether creatures must keep their structure as it is, or add to it.
    pub fn is_locked(&self) -> bool {
        self.generations > 0.0 && self.current <= self.generations
    }

    /// Whether creatures only grow.
    pub fn is_growing(&self) -> bool {
        self.current > 0.0 && self.is_locked()
    }

    /// Gives `creature` the tags of this warm-up. Takes them away when it is over.
    ///
    /// A creature that had more generations, on another machine or from a parent,
    /// keeps that number.
    pub fn mark(&self, creature: &mut Creature) {
        let tags = creature.tags_mut();
        if !self.is_locked() {
            tags.remove(WARMUP_GENERATIONS);
            tags.remove(CURRENT_GENERATION);
            return;
        }
        tags.set(WARMUP_GENERATIONS, &number(self.generations.floor()));
        if self.current > 0.0 {
            let had = tags.get(CURRENT_GENERATION).and_then(parse_float);
            let current = self.current.max(had.unwrap_or_default()).floor();
            tags.set(CURRENT_GENERATION, &number(current));
        }
    }
}

/// The save that each folder belongs to, by number. Whoever changes the folder or
/// what is beside it holds its lock.
static TURNS: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<u64>>>>> = LazyLock::new(Mutex::default);

/// A population on its way to a folder.
///
/// Dropping one that was not committed removes what it wrote.
#[derive(Debug)]
pub struct Save {
    places: Places,
    warmup: Warmup,
    turns: Arc<Mutex<u64>>,
    turn: u64,
    written: usize,
}

impl Save {
    /// Starts to save a population to `folder`, which need not be there yet.
    ///
    /// The folder belongs to this save from now on: one that began earlier can no
    /// longer change it.
    ///
    /// # Errors
    /// The disk refuses.
    pub fn begin(folder: &Path, warmup: Warmup) -> Result<Self, Error> {
        let places = Places::of(folder)?;
        let turns = {
            let mut all = lock(&TURNS);
            Arc::clone(all.entry(places.folder.clone()).or_default())
        };
        let turn = {
            let mut newest = lock(&turns);
            *newest += 1;
            places.recover()?;
            places.clear(&places.unfinished)?;
            let made = fs::create_dir_all(&places.unfinished);
            made.map_err(|cause| places.failed(cause))?;
            *newest
        };
        Ok(Self {
            places,
            warmup,
            turns,
            turn,
            written: 0,
        })
    }

    /// Writes `creatures`, each with its place in the population, the first being 1.
    ///
    /// They are written side by side, so give a few at a time: that many are in
    /// memory at once as text.
    ///
    /// A creature that could not be read again, because a weight is not a number for
    /// example, is left out. The answer has the place of each, and why.
    ///
    /// # Errors
    /// The disk refuses, or a newer save has the folder. The save is of no use then.
    pub fn add(&mut self, creatures: Vec<(usize, Creature)>) -> Result<Vec<(usize, Error)>, Error> {
        let turn = self.take_turn()?;
        let count = creatures.len();
        let left_out = side_by_side(creatures, |(place, mut creature)| {
            self.warmup.mark(&mut creature);
            let text = match text(&creature) {
                Ok(text) => text,
                Err(cause) => return Ok(Some((place, cause))),
            };
            let path = self.places.unfinished.join(format!("{place}.json"));
            let mut file = File::create(&path).map_err(|cause| self.places.failed(cause))?;
            let wrote = file.write_all(text.as_bytes());
            wrote
                .and_then(|()| file.sync_all())
                .map_err(|cause| self.places.failed(cause))?;
            Ok(None)
        })?;
        drop(turn);
        let left_out: Vec<_> = left_out.into_iter().flatten().collect();
        self.written += count - left_out.len();
        Ok(left_out)
    }

    /// Puts what was written in the place of the last population, of which nothing
    /// stays. `left_out` creatures of the population could not be saved, those
    /// that [`Save::add`] named included.
    ///
    /// # Errors
    /// The disk refuses, a newer save has the folder, or every creature was left
    /// out. The last population is still there then.
    pub fn commit(self, left_out: usize) -> Result<(), Error> {
        let _turn = self.take_turn()?;
        let Places {
            folder,
            unfinished,
            last,
        } = &self.places;
        if self.written == 0 && left_out > 0 {
            return Err(self.places.failed(format!(
                "none of the {left_out} creatures can be saved, so the last population stays"
            )));
        }
        let failed = |cause: io::Error| self.places.failed(cause);
        sync(unfinished).map_err(failed)?;
        // A process that ends between the two leaves the last population under its
        // other name, from which `recover` and `load` get it.
        let had_one = moved(folder, last).map_err(failed)?;
        if let Err(cause) = fs::rename(unfinished, folder) {
            if had_one {
                fs::rename(last, folder).map_err(failed)?;
            }
            return Err(failed(cause));
        }
        let parent = folder
            .parent()
            .expect("it has a name, so it is in a folder");
        sync(parent).map_err(failed)?;
        // The population is saved. What is left of the last one goes with the next
        // save, which stops when it cannot remove it.
        let _ = self.places.clear(last);
        Ok(())
    }

    /// Keeps other saves away from the folder, if it still belongs to this one.
    fn take_turn(&self) -> Result<MutexGuard<'_, u64>, Error> {
        let newest = lock(&self.turns);
        if *newest == self.turn {
            Ok(newest)
        } else {
            Err(self
                .places
                .failed("a newer save of this folder began, so this one stops"))
        }
    }
}

impl Drop for Save {
    fn drop(&mut self) {
        if let Ok(_turn) = self.take_turn() {
            // After a commit there is nothing. The next save removes what cannot be
            // removed now.
            let _ = self.places.clear(&self.places.unfinished);
        }
    }
}

/// What the file of `creature` holds, if it can be read again.
fn text(creature: &Creature) -> Result<String, Error> {
    let structure = creature.structure();
    let biases = structure.neurons.iter().map(|neuron| neuron.bias);
    let weights = structure.synapses.iter().map(|synapse| synapse.weight);
    if !biases.chain(weights).all(f64::is_finite) {
        return Err(Error::invalid("a bias or a weight is not a number"));
    }
    let text = creature.to_json();
    text.map_err(|cause| Error::invalid(cause.to_string()))
}

/// A saved population, as [`load`] reads it.
#[derive(Debug, Default)]
pub struct Population {
    /// The creatures that can be used, each with its place in the population.
    pub creatures: Vec<(usize, Creature)>,
    /// Why each of the other files cannot be read.
    pub damaged: Vec<Error>,
}

impl Population {
    /// The creature that did best, by the score in its tags. The first of those that
    /// did equally well.
    pub fn champion(&self) -> Option<&Creature> {
        let score = |creature: &Creature| creature.tags().get("score")?.parse::<f64>().ok();
        let scored = self.creatures.iter();
        let scored = scored.filter_map(|(_, creature)| Some((score(creature)?, creature)));
        let scored = scored.filter(|(score, _)| !score.is_nan());
        let best = scored.reduce(|best, next| if next.0 > best.0 { next } else { best });
        best.map(|(_, creature)| creature)
    }
}

/// Whether a population was ever saved to `folder`.
///
/// # Errors
/// It is not the name of a folder.
pub fn is_saved(folder: &Path) -> Result<bool, Error> {
    let places = Places::of(folder)?;
    Ok(places.folder.exists() || places.last.exists())
}

/// Reads the population that was last saved to `folder`. Changes nothing on disk,
/// also when a process ended before it had put the population in its place.
///
/// # Errors
/// There is no saved population, the disk refuses, or none of its creatures can be
/// used.
pub fn load(folder: &Path) -> Result<Population, Error> {
    let places = Places::of(folder)?;
    let turns = lock(&TURNS).get(&places.folder).map(Arc::clone);
    let _turn = turns.as_deref().map(lock);
    let entries = match fs::read_dir(&places.folder) {
        Err(cause) if cause.kind() == ErrorKind::NotFound => fs::read_dir(&places.last),
        found => found,
    };
    let failed = |cause| Error::file(folder, "reading the saved population", cause);
    let mut files = Vec::new();
    for entry in entries.map_err(failed)? {
        let path = entry.map_err(failed)?.path();
        if let Some(place) = place(&path) {
            files.push((place, path));
        }
    }
    files.sort_unstable();
    let mut population = Population::default();
    for (place, path) in files {
        match read(&path) {
            Ok(creature) => population.creatures.push((place, creature)),
            Err(cause) => population.damaged.push(cause),
        }
    }
    match population.damaged.first() {
        Some(cause) if population.creatures.is_empty() => Err(cause.clone()),
        _ => Ok(population),
    }
}

/// The place in the population that the file at `path` is named after.
fn place(path: &Path) -> Option<usize> {
    let name = path.file_name()?.to_str()?.strip_suffix(".json")?;
    name.parse().ok()
}

fn read(path: &Path) -> Result<Creature, Error> {
    const READING: &str = "reading a saved creature";
    let text = fs::read_to_string(path).map_err(|cause| Error::file(path, READING, cause))?;
    let options = LoadOptions {
        source: "a saved population",
        validate: true,
        ..LoadOptions::default()
    };
    let read = Creature::load(&text, &options);
    let (creature, _) = read.map_err(|cause| Error::file(path, READING, cause))?;
    Ok(creature)
}

/// Where the files of a folder are.
#[derive(Debug)]
struct Places {
    /// The population that was saved last.
    folder: PathBuf,
    /// The population that is being saved.
    unfinished: PathBuf,
    /// The population that `folder` had, while the new one takes its place.
    last: PathBuf,
}

impl Places {
    fn of(folder: &Path) -> Result<Self, Error> {
        let whole = path::absolute(folder);
        let whole = whole.map_err(|cause| Error::file(folder, SAVING, cause))?;
        // Without the separator that may be at its end.
        let folder: PathBuf = whole.components().collect();
        let beside = |ending| {
            let mut name = folder.file_name()?.to_os_string();
            name.push(ending);
            Some(folder.with_file_name(name))
        };
        let (Some(unfinished), Some(last)) = (beside(".tmp"), beside(".old")) else {
            return Err(Error::file(&folder, SAVING, "the folder has no name"));
        };
        Ok(Self {
            folder,
            unfinished,
            last,
        })
    }

    /// Puts the last population back, if a process ended while the new one took its
    /// place. Removes it if the new one is there.
    fn recover(&self) -> Result<(), Error> {
        let there = self.folder.try_exists();
        if there.map_err(|cause| self.failed(cause))? {
            self.clear(&self.last)
        } else {
            let back = moved(&self.last, &self.folder);
            back.map(drop).map_err(|cause| self.failed(cause))
        }
    }

    /// Removes the folder at `path` and all in it, if it is there. A file that has
    /// its name goes too.
    fn clear(&self, path: &Path) -> Result<(), Error> {
        let removed = match fs::remove_dir_all(path) {
            Err(cause) if cause.kind() == ErrorKind::NotADirectory => fs::remove_file(path),
            removed => removed,
        };
        match removed {
            Err(cause) if cause.kind() != ErrorKind::NotFound => {
                Err(Error::file(path, "removing an unfinished save", cause))
            }
            _ => Ok(()),
        }
    }

    fn failed(&self, cause: impl fmt::Display) -> Error {
        Error::file(&self.folder, SAVING, cause)
    }
}

const SAVING: &str = "saving the population";

/// Gives `from` the name `to`. False when there is no `from`.
fn moved(from: &Path, to: &Path) -> io::Result<bool> {
    match fs::rename(from, to) {
        Ok(()) => Ok(true),
        Err(cause) if cause.kind() == ErrorKind::NotFound => Ok(false),
        Err(cause) => Err(cause),
    }
}

/// Waits until the names in `folder` are on disk. Windows has no such wait.
fn sync(folder: &Path) -> io::Result<()> {
    if cfg!(windows) {
        return Ok(());
    }
    waited(File::open(folder)?.sync_all())
}

/// The same, but for the answer of a filesystem that has no such wait for folders.
/// Some of those on a network do not. The files in the folder are on disk by then.
fn waited(answer: io::Result<()>) -> io::Result<()> {
    use ErrorKind::{InvalidInput, Unsupported};
    match answer {
        Err(cause) if matches!(cause.kind(), InvalidInput | Unsupported) => Ok(()),
        answer => answer,
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What `work` makes of each of `items`, each on a thread of its own, or the first
/// of its mistakes. All have ended by then.
pub(crate) fn side_by_side<T: Send, A: Send>(
    items: Vec<T>,
    work: impl Fn(T) -> Result<A, Error> + Sync,
) -> Result<Vec<A>, Error> {
    let work = &work;
    let done: Vec<_> = thread::scope(|scope| {
        let threads: Vec<_> = items
            .into_iter()
            .map(|item| scope.spawn(move || work(item)))
            .collect();
        let ended = threads.into_iter().map(thread::ScopedJoinHandle::join);
        ended.collect()
    });
    let done = done.into_iter();
    done.map(|answer| answer.unwrap_or_else(|panic| resume_unwind(panic)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_that_cannot_be_waited_for_is_as_good_as_saved() {
        for kind in [ErrorKind::InvalidInput, ErrorKind::Unsupported] {
            waited(Err(kind.into())).expect("the save goes on");
        }
        waited(Err(ErrorKind::StorageFull.into())).expect_err("the disk is full");
        waited(Ok(())).expect("it is on disk");
    }
}
