//! A run of evolution on a thread of its own, for a program that does other things
//! meanwhile.

use std::fmt;
use std::io::{IsTerminal, stderr};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use neat_core::training_data::write_dir;
use neat_core::{
    Creature, TrainingDataConfig, TrainingDataError, TrainingRecord, validate_output_weights,
};
use rust_scorer::cost::CostKind;
use tempfile::TempDir;

use super::corpus::Corpus;
use super::events::{Note, Notes};
use super::heavy::{Controls, Ends, Means};
use super::judge::{Hearing, Judge, Verdict};
use super::mutate::Operators;
use super::play::Episodes;
use super::run::{Outcome, Run};
use super::state::{Given, Piece};
use super::watchdog::Watchdog;
use crate::budget::Deadlines;
use crate::colour::Colours;
use crate::crispr::Dna;
use crate::discovery::gpu::Gpu;
use crate::discovery::log::{Level, Line};
use crate::discovery::search::{Usage, now};
use crate::episodes::Player;
use crate::error::{Error, Refusal};
use crate::ffi::panic_message;
use crate::mutation::operator;
use crate::options::{self, Environment, Host, Value};
use crate::random::Numbers;
use crate::training::refusal::{Ask, Candidacy, check};

#[cfg(test)]
mod tests;

/// What a run works with.
#[derive(Debug)]
pub struct Setup {
    /// The options, as somebody wrote them.
    pub options: Value,
    /// The machine that it runs on.
    pub host: Host,
    /// Who says how good its creatures are.
    pub judge: Judge,
    /// What it mutates with.
    pub operators: Operators,
    /// Pieces of DNA to try on the best creature.
    pub dna: Vec<Value>,
    /// Where its searches have their GPU from.
    pub gpu: Gpu,
    /// When it began, in milliseconds since the Unix epoch. Its time is counted from
    /// there.
    pub start: f64,
    /// How to colour what it says.
    pub colours: Colours,
    /// The option `creatures`, or what is wrong with the options that only
    /// [`Self::new`] reads. The run then doesn't start.
    pub(crate) creatures: Result<Vec<Creature>, Error>,
}

impl Setup {
    /// What a run that starts now works with in this process: all that the machine has,
    /// and what the options say.
    ///
    /// Three of them are lists that are read here. `mutation` has the names of the
    /// operators, and without it they are the usual ones. `CRISPRs` has the pieces of
    /// DNA, and `creatures` what is in the population besides those that [`evolve`]
    /// gets. When one is not right the run says so, and doesn't start.
    pub fn new(options: Value, judge: Judge) -> Self {
        let mut operators = Operators::usual();
        let mut dna = Vec::new();
        let creatures = read_lists(&options, &mut operators, &mut dna);
        Self {
            operators,
            dna,
            creatures,
            options,
            host: Host {
                cores: std::thread::available_parallelism().map_or(1, |cores| cores.get() as u64),
                env: Environment::of_process(),
                debug: false,
            },
            judge,
            gpu: std::env::current_exe().map_or_else(
                |cause| Gpu::Missing(format!("this program cannot be found: {cause}")),
                Gpu::Beside,
            ),
            start: now(),
            colours: Colours(stderr().is_terminal() && std::env::var_os("NO_COLOR").is_none()),
        }
    }
}

/// Takes the `operators` and the `dna` from the options, and answers with the creatures.
fn read_lists(
    options: &Value,
    operators: &mut Operators,
    dna: &mut Vec<Value>,
) -> Result<Vec<Creature>, Error> {
    if options.get("mutation") != &Value::Undefined {
        let names = list(options, "mutation")?.iter();
        let names = names.map(|name| operator(name.as_text().unwrap_or_default()));
        operators.operators = names.collect::<Result<_, _>>()?;
    }
    let budget = options.get("squashBudget");
    for name in ["allowedSquashes", "squashWeights"] {
        if budget.get(name) != &Value::Undefined {
            let why = format!("squashBudget.{name} is not supported in Rust yet");
            return Err(Error::option(Refusal::Other, why));
        }
    }
    dna.extend_from_slice(list(options, "CRISPRs")?);
    let creatures = list(options, "creatures")?.iter().map(|creature| {
        Creature::from_json(&creature.to_json().to_string())
            .map_err(|cause| Error::invalid(format!("one of 'creatures' cannot be read: {cause}")))
    });
    creatures.collect()
}

/// The items of the option called `name`: none when it is left out.
fn list<'a>(options: &'a Value, name: &str) -> Result<&'a [Value], Error> {
    match options.get(name) {
        Value::Undefined | Value::Null => Ok(&[]),
        Value::List(items) => Ok(items),
        _ => Err(Error::option(
            Refusal::InvalidType,
            format!("{name} must be a list"),
        )),
    }
}

/// How a run ended.
#[derive(Debug)]
pub struct Ended {
    /// What it came to, or what went wrong.
    pub result: Result<Outcome, Failure>,
    /// The best creature of the generations that were complete, with its score. A run
    /// that failed has it too.
    pub best: Option<(Arc<Creature>, f64)>,
}

/// That, and what watched the run, which goes on until somebody has heard it.
type End = (Ended, Option<Watchdog>);

/// What went wrong in a run.
#[derive(Debug, Clone, PartialEq)]
pub enum Failure {
    /// Something that can.
    Error(Error),
    /// Something that never should, in the words of the panic.
    Panic(String),
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Error(error) => error.fmt(f),
            Self::Panic(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for Failure {}

/// A run that goes on by itself, or has ended.
#[derive(Debug)]
pub struct Evolution {
    notes: Arc<Notes>,
    controls: Arc<Controls>,
    hearing: Arc<Hearing>,
    stop: Arc<AtomicBool>,
    ended: Arc<Mutex<Option<End>>>,
    warnings: Vec<String>,
}

/// Why the trainer cannot take a run that trains `per_generation` creatures and
/// measures with this `cost`: a short name, and the words a person reads.
pub fn training_refusal(per_generation: u64, cost: &str) -> Option<(&'static str, String)> {
    if per_generation == 0 {
        return None;
    }
    let ask = Ask {
        cost,
        trainer: None,
        candidacy: Candidacy {
            forward_only: true,
            ..Candidacy::default()
        },
    };
    let (reason, message) = check(&ask)?;
    let message = format!(
        "trainPerGen is {per_generation}, so every generation trains on the Rust trainer, which cannot take this \
         run: {message}. Use one of those costs, or set trainPerGen: 0 to evolve without backprop."
    );
    Some((reason, message))
}

/// The cost function called `name`.
pub(crate) fn cost(name: &str) -> Result<CostKind, Error> {
    CostKind::from_name(name).ok_or_else(|| {
        let known: Vec<_> = CostKind::ALL.iter().map(|kind| kind.as_str()).collect();
        let known = known.join(", ");
        Error::invalid(format!(
            "there is no cost named '{name}'. There are {known}"
        ))
    })
}

/// Writes `records` for creatures like `first` to a folder that goes when it is dropped,
/// with so many in each file.
fn written(records: &[TrainingRecord], first: &Creature, per_file: u64) -> Result<TempDir, Error> {
    let folder = tempfile::Builder::new()
        .prefix("neat-ai-records-")
        .tempdir()
        .map_err(|cause| Error::file(&std::env::temp_dir(), "make a folder in", cause))?;
    let of = first.structure();
    let config = TrainingDataConfig::new(of.input, of.output);
    let per_file = usize::try_from(per_file).unwrap_or(usize::MAX);
    write_dir(folder.path(), &config, records, per_file).map_err(|cause| match cause {
        TrainingDataError::InvalidConfig { message } => Error::invalid(message),
        cause => Error::file(folder.path(), "write the training data to", cause),
    })?;
    Ok(folder)
}

/// What a run is given, the warnings on its options, and the folder with its training
/// data if that was in memory.
type Prepared = (Given, Vec<String>, Option<TempDir>);

fn prepared(
    setup: Setup,
    first: &Creature,
    controls: Arc<Controls>,
    hearing: Arc<Hearing>,
) -> Result<Prepared, Error> {
    let Setup {
        options,
        host,
        operators,
        ..
    } = setup;
    let asked = options::seed(&options)?;
    let seed = asked.map(|seed| seed as u32);
    let numbers = Numbers::new(seed);
    let options::Resolved { config, warnings } =
        options::resolve(&options, &host, &mut || numbers.next())?;
    let outputs = first.structure().output;
    if let Some(weights) = &config.output_weights {
        let weights: Vec<_> = weights.iter().map(|&weight| weight as f32).collect();
        validate_output_weights(&weights, outputs).map_err(|cause| {
            Error::option(Refusal::OutOfRange, format!("outputWeights: {cause}"))
        })?;
    }
    let own = match &setup.judge {
        Judge::Records(records) => {
            let per_file = config.data_set_partition_break;
            Some(written(records, first, per_file)?)
        }
        _ => None,
    };
    let folder = match &setup.judge {
        Judge::Data(folder) => Some(folder.as_path()),
        _ => own.as_ref().map(TempDir::path),
    };
    let corpus = match folder {
        Some(folder) => {
            if let Some((_, message)) = training_refusal(config.train_per_gen, &config.cost_name) {
                return Err(Error::Training(message));
            }
            let corpus = Corpus::open(folder, first.structure().input, outputs)?;
            Some(Arc::new(corpus))
        }
        None if config.output_weights.is_some() => {
            let message = "outputWeights applies to dataset scoring and training only; a run \
                           without data cannot apply it. Remove outputWeights from the options.";
            return Err(Error::option(Refusal::CrossField, message));
        }
        None => None,
    };
    let episodes = match setup.judge {
        Judge::Data(_) | Judge::Records(_) | Judge::Caller => None,
        Judge::Episodes(player) => {
            // Without a seed two runs play other episodes.
            let base = asked.unwrap_or(setup.start) as u64 as u32;
            Some(Episodes::new(player, &options, base, first)?)
        }
    };
    let dna = setup.dna.iter().map(|dna| Piece {
        name: dna.get("id").as_text().unwrap_or("undefined").to_owned(),
        dna: Dna::read(dna),
    });
    let given = Given {
        means: Means {
            corpus,
            environment: Arc::new(host.env),
            cost: cost(&config.cost_name)?,
            gpu: setup.gpu,
            colours: setup.colours,
            config: Arc::new(config),
        },
        ends: Ends::default(),
        controls,
        hearing,
        episodes,
        operators,
        dna: dna.collect(),
        seed,
        numbers,
    };
    Ok((given, warnings, own))
}

/// How often [`evolve`] looks after the searches of a run that says nothing.
const LOOK: Duration = Duration::from_secs(1);

/// Evolves the creature `first`, with the `others` in its population, and waits for the
/// end. `tell` gets what the run says meanwhile. The warnings on its options come first,
/// as lines of the log.
///
/// A program that does other things meanwhile, or scores the creatures itself, uses
/// [`Evolution`].
///
/// # Errors
///
/// When the run cannot start. How it went after that is in [`Ended`].
pub fn evolve(
    setup: Setup,
    first: Creature,
    others: Vec<Creature>,
    mut tell: impl FnMut(Note),
) -> Result<Ended, Error> {
    if let Judge::Caller | Judge::Episodes(Player::Caller) = setup.judge {
        let message = "nobody would score the creatures while this waits for the end";
        return Err(Error::invalid(message));
    }
    let evolution = Evolution::start(setup, first, others)?;
    for warning in evolution.warnings() {
        tell(Note::Line(Line {
            level: Level::Warn,
            text: warning.clone(),
        }));
    }
    loop {
        let (notes, ended) = evolution.next(LOOK, None);
        notes.into_iter().for_each(&mut tell);
        if let Some(ended) = ended {
            return Ok(ended);
        }
    }
}

impl Evolution {
    /// Starts to evolve the creature `first`, with the `others` in its population.
    ///
    /// # Errors
    ///
    /// When the options or the training data cannot be used, or the operating system
    /// gives no thread.
    pub fn start(mut setup: Setup, first: Creature, others: Vec<Creature>) -> Result<Self, Error> {
        let (start, colours) = (setup.start, setup.colours);
        let mut population = std::mem::replace(&mut setup.creatures, Ok(Vec::new()))?;
        population.extend(others);
        let controls = Arc::default();
        let hearing = Arc::<Hearing>::default();
        let (given, warnings, own) =
            prepared(setup, &first, Arc::clone(&controls), Arc::clone(&hearing))?;
        let config = &given.means.config;
        let evolution = Self {
            notes: Arc::new(Notes::new(config.verbose, colours)),
            controls,
            hearing,
            stop: Arc::default(),
            ended: Arc::default(),
            warnings,
        };
        let deadlines = Deadlines::of(start, config.timeout_minutes as f64, 1.0);
        let (notes, stop) = (Arc::clone(&evolution.notes), Arc::clone(&evolution.stop));
        let ended = Arc::clone(&evolution.ended);
        let work = move || {
            let mut run = Run::new(Arc::clone(&notes), start, deadlines, stop);
            // Whatever happens in there, the best creature is only ever replaced as a
            // whole.
            let went = catch_unwind(AssertUnwindSafe(|| run.go(given, first, population)));
            let result = match went {
                Ok(result) => result.map_err(Failure::Error),
                Err(panic) => Err(Failure::Panic(panic_message(panic.as_ref()).to_owned())),
            };
            drop(own);
            let best = run.best().map(|best| (best.shared(), best.rank()));
            *ended.lock().unwrap_or_else(PoisonError::into_inner) =
                Some((Ended { result, best }, run.take_watchdog()));
            notes.close();
        };
        let thread = std::thread::Builder::new().name("neat-ai-evolve".to_owned());
        thread
            .spawn(work)
            .map_err(|cause| Error::Threads(format!("a run gets no thread: {cause}")))?;
        Ok(evolution)
    }

    /// What was changed or passed over in the options, a sentence each.
    pub fn warnings(&self) -> &[String] {
        &self.warnings
    }

    /// What it has said and what has happened since the last time somebody asked, and
    /// how it ended once it has. Only the first one to ask is told that. Waits until
    /// there is something, but no longer than `wait`.
    ///
    /// `usage` is what the process holds, if the caller knows. The searches of the run
    /// hold back when that is much.
    pub fn next(&self, wait: Duration, usage: Option<Usage>) -> (Vec<Note>, Option<Ended>) {
        self.controls.look_after(usage, &self.notes);
        let mut notes = self.notes.read(wait);
        let ended = self
            .ended
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if ended.is_some() {
            // Whatever came between those two.
            notes.extend(self.notes.read(Duration::ZERO));
        }
        // Whoever scores the creatures is watched until here.
        (notes, ended.map(|(ended, _)| ended))
    }

    /// Answers the [`Ask`](super::Ask) of a `generation` with a verdict for each of its
    /// creatures, in the same order. Says whether the run still waited for that.
    ///
    /// # Errors
    ///
    /// When there are more or fewer verdicts than creatures.
    pub fn scored(&self, generation: u32, verdicts: Vec<Verdict>) -> Result<bool, Error> {
        self.hearing.answer(generation, verdicts)
    }

    /// Ends the run as failed, because its creatures cannot be scored any more, and
    /// `why`.
    pub fn fail(&self, why: &str) {
        self.hearing.fail(why);
    }

    /// Asks it to end after this generation. It still waits for what goes on beside it.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}
