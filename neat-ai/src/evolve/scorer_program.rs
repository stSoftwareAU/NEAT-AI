//! NEAT-AI-scorer as a program of its own, `rust_scorer`, which scores a folder of
//! creatures at once and can use the GPU.
//!
//! It takes the folder of creatures and the folder of training data, and prints a
//! JSON object with a result for each creature. With `--race-stdio` it also prints
//! a line after each part of the records with every creature's error so far, and
//! waits for a line that says which creatures to give up. With `--cohort` it works out
//! only once what creatures that are nearly the same have in common, and says on a line
//! of its own whether it could.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::sync::{LazyLock, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use neat_core::{JsonObject, JsonValue};
use rust_scorer::cost::CostKind;
use tempfile::TempDir;

use super::racing::{Partial, Race};
use crate::Error;
use crate::error::ScorerFault;
use crate::js_text::compact;
use crate::options::RustScorer;

/// How long to wait for the program before asking whether to go on.
const PATIENCE: Duration = Duration::from_millis(20);

/// The name of a folder with creatures for the program starts with this.
const FOLDER: &str = "neat-rust-scorer-batch-";

/// How the program ends when it scored the creatures but for some that it names.
const SOME_REFUSED: i32 = 3;

/// The line about a cohort starts with this.
const COHORT: &str = "[cohort] ";

/// The options that a program knows, or why it cannot be used.
type Options = Result<Known, String>;

/// The options that a program knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Known {
    cost: bool,
    output_weights: bool,
    racing: bool,
    cohort: bool,
}

/// What each program is known to be able to do, by its path and environment.
static KNOWN: LazyLock<Mutex<HashMap<Setup, Options>>> = LazyLock::new(Mutex::default);

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Setup {
    path: String,
    env: BTreeMap<String, String>,
}

/// The program, which was asked what it can do.
#[derive(Debug, Clone)]
pub struct Program {
    setup: Setup,
    /// The longest that one call may take.
    limit: Option<Duration>,
    known: Known,
}

/// What the creatures are scored on.
#[derive(Debug, Clone, Copy)]
pub struct Task<'a> {
    /// The folder with the training data.
    pub data: &'a Path,
    /// The cost function.
    pub cost: CostKind,
    /// How much each output counts, when they differ.
    pub output_weights: Option<&'a [f32]>,
}

/// What the program says about one creature.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Measured {
    /// Its mean error.
    pub error: f64,
    /// The records it was scored on.
    pub records: u64,
}

/// What came of creatures that are nearly the same.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Cohort {
    /// What they have in common was worked out only once.
    Hosted,
    /// They were scored like any others, for this reason.
    FellBack(String),
    /// The program did not say.
    Unreported,
}

/// What a call came to that puts up with creatures that cannot be scored.
#[derive(Debug, Clone, PartialEq)]
pub enum Batch {
    /// The result of each creature, or why it has none, in the order they were given.
    Scored(Vec<Result<Measured, String>>, Cohort),
    /// It took longer than the options allow. None of the creatures has a result.
    Late,
}

/// How a call came to its end.
enum Way {
    Ended(Ended),
    /// It took longer than it may.
    Late(Duration),
    /// The caller stopped it.
    Stopped,
}

/// How a call ended by itself.
struct Ended {
    status: ExitStatus,
    out: String,
    complaint: String,
}

/// What a call says as it goes.
enum Said {
    Line(String),
    /// The end of its answer.
    End,
    Complaint(String),
}

/// Answers a line of the program's, or takes no notice of it.
type Reply<'a> = &'a mut dyn FnMut(&str) -> Result<Option<String>, Error>;

impl Program {
    /// The program in `options`, or why it cannot do `task`. Each program is asked
    /// only once what it can do.
    pub fn find(options: &RustScorer, task: Task) -> Result<Self, String> {
        let setup = Setup {
            path: options.binary_path.clone(),
            env: options.env.clone(),
        };
        let limit = (options.timeout_ms > 0).then(|| Duration::from_millis(options.timeout_ms));
        let known = known(&setup, limit)?;
        let program = Self {
            setup,
            limit,
            known,
        };
        if task.cost != CostKind::Mse && !known.cost {
            return Err(program.lacks("--cost"));
        }
        if task.output_weights.is_some() && !known.output_weights {
            return Err(program.lacks("--output-weights"));
        }
        Ok(program)
    }

    fn lacks(&self, option: &str) -> String {
        format!("the scorer at {} has no {option}", self.setup.path)
    }

    /// Why this program cannot race, if it cannot.
    pub fn cannot_race(&self) -> Option<String> {
        (!self.known.racing).then(|| self.lacks("--race-stdio"))
    }

    /// Whether this program also scores folders with creatures that have loops,
    /// which it does since before it had `--output-weights`.
    pub fn takes_loops(&self) -> bool {
        self.known.output_weights
    }

    /// Scores `creatures`, each with its name and JSON, in a folder in `temporary`.
    /// The answers are in the same order. It answers `None` once `go_on` answered
    /// `false`.
    pub fn score(
        &self,
        creatures: &[(&str, String)],
        task: Task,
        race: Option<&mut Race>,
        temporary: &Path,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Vec<Measured>>, Error> {
        let named = creatures.iter().map(|(name, creature)| (*name, creature));
        let folder = folder_of(named, temporary)?;
        let mut arguments = self.arguments(task);
        if race.is_some() {
            arguments.push("--race-stdio".into());
        }
        arguments.extend([absolute(folder.path()).into(), absolute(task.data).into()]);

        let mut verdict = race.map(|race| |line: &str| verdict(race, line));
        let reply = verdict.as_mut().map(|verdict| verdict as Reply);
        let ended = match run(&self.setup, &arguments, self.limit, reply, go_on)? {
            Way::Ended(ended) => ended,
            Way::Late(limit) => return Err(late(&self.setup, limit)),
            Way::Stopped => return Ok(None),
        };
        if !ended.status.success() {
            return Err(failed(ended, creatures.len(), task));
        }
        let names: Vec<_> = creatures.iter().map(|(name, _)| *name).collect();
        let results = results(&ended.out, &names);
        results.map(Some).map_err(|message| Error::Scorer {
            why: ScorerFault::Answer,
            message,
            exit_code: None,
            complaint: ended.complaint,
        })
    }

    /// The longest that one call may take.
    pub fn limit(&self) -> Option<Duration> {
        self.limit
    }

    /// Scores `creatures` that are nearly the same. A creature that the program refuses
    /// has no result, and the others have theirs. `creatures` are given one at a time,
    /// so that they need not all be in memory. It answers `None` once `go_on` answered
    /// `false`.
    ///
    /// # Errors
    /// [`Error::Scorer`] when the program fails as a whole.
    pub fn score_cohort(
        &self,
        creatures: impl Iterator<Item = String>,
        task: Task,
        temporary: &Path,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Batch>, Error> {
        let mut names = Vec::new();
        let named = creatures.enumerate().map(|(at, creature)| {
            names.push(at.to_string());
            (at.to_string(), creature)
        });
        let folder = folder_of(named, temporary)?;
        if names.is_empty() {
            return Ok(Some(Batch::Scored(Vec::new(), Cohort::Unreported)));
        }
        let mut arguments = self.arguments(task);
        if self.known.cohort {
            arguments.push("--cohort".into());
        }
        arguments.extend([absolute(folder.path()).into(), absolute(task.data).into()]);
        let ended = match run(&self.setup, &arguments, self.limit, None, go_on)? {
            Way::Ended(ended) => ended,
            Way::Late(_) => return Ok(Some(Batch::Late)),
            Way::Stopped => return Ok(None),
        };
        let some_refused = ended.status.code() == Some(SOME_REFUSED);
        // Without an answer it was not about some of the creatures, but all of them.
        if !ended.status.success() && !(some_refused && !ended.out.trim().is_empty()) {
            return Err(failed(ended, names.len(), task));
        }
        let cohort = cohort(&ended.complaint);
        let names: Vec<_> = names.iter().map(String::as_str).collect();
        match each_result(&ended.out, &names) {
            Ok(results) => Ok(Some(Batch::Scored(results, cohort))),
            Err(message) => Err(Error::Scorer {
                why: ScorerFault::Answer,
                message,
                exit_code: None,
                complaint: ended.complaint,
            }),
        }
    }

    /// The words that tell the program about `task`, but for the folders.
    fn arguments(&self, task: Task) -> Vec<OsString> {
        let mut arguments: Vec<OsString> = Vec::new();
        if self.known.cost {
            arguments.extend(["--cost".into(), task.cost.as_str().into()]);
        }
        if let Some(weights) = task.output_weights {
            let weights: Vec<_> = weights.iter().map(|&weight| weight.to_string()).collect();
            arguments.extend(["--output-weights".into(), weights.join(",").into()]);
        }
        arguments
    }
}

/// A folder in `temporary` with the JSON of each of the `creatures` under its name. It
/// goes when it is dropped.
fn folder_of<N: AsRef<str>, C: AsRef<str>>(
    creatures: impl Iterator<Item = (N, C)>,
    temporary: &Path,
) -> Result<TempDir, Error> {
    let failed = |doing: &str, cause: std::io::Error| {
        let folder = temporary.display();
        fault(format!("cannot {doing} in {folder}: {cause}"))
    };
    let folder = tempfile::Builder::new()
        .prefix(FOLDER)
        .tempdir_in(temporary);
    let folder = folder.map_err(|cause| failed("make a folder for the creatures", cause))?;
    for (name, creature) in creatures {
        let file = folder.path().join(format!("{}.json", name.as_ref()));
        let written = fs::write(file, creature.as_ref());
        written.map_err(|cause| failed("write a creature", cause))?;
    }
    Ok(folder)
}

/// What the program said about the cohort.
fn cohort(complaint: &str) -> Cohort {
    let about = complaint.lines().find_map(|line| line.strip_prefix(COHORT));
    match about {
        Some(about) if about.starts_with("hosted ") => Cohort::Hosted,
        Some(about) => {
            let why = about.strip_prefix("fallback to directory mode: ");
            Cohort::FellBack(why.unwrap_or(about).trim().to_string())
        }
        None => Cohort::Unreported,
    }
}

/// A call about `creatures` that failed.
fn failed(ended: Ended, creatures: usize, task: Task) -> Error {
    Error::Scorer {
        why: ScorerFault::Failed,
        message: format!(
            "the scorer failed ({}) for {creatures} creature(s) with the training data in {}",
            ended.status,
            task.data.display()
        ),
        exit_code: exit_code(ended.status),
        complaint: ended.complaint,
    }
}

fn late(setup: &Setup, limit: Duration) -> Error {
    fault(format!(
        "the scorer {} took longer than {} ms",
        setup.path,
        limit.as_millis()
    ))
}

/// The folder's whole path, so that it can't be taken for an option.
fn absolute(folder: &Path) -> PathBuf {
    std::path::absolute(folder).unwrap_or_else(|_| folder.to_path_buf())
}

fn fault(message: String) -> Error {
    Error::Scorer {
        why: ScorerFault::Failed,
        message,
        exit_code: None,
        complaint: String::new(),
    }
}

fn unusable(message: String) -> Error {
    Error::Scorer {
        why: ScorerFault::Answer,
        message,
        exit_code: None,
        complaint: String::new(),
    }
}

/// What the program can do. It is asked only the first time.
fn known(setup: &Setup, limit: Option<Duration>) -> Options {
    let all = || KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(known) = all().get(setup) {
        return known.clone();
    }
    let known = ask(setup, limit);
    all().insert(setup.clone(), known.clone());
    known
}

fn ask(setup: &Setup, limit: Option<Duration>) -> Options {
    let ended = run(setup, &["--help".into()], limit, None, &|| true);
    let ended = ended.map_err(|cause| cause.to_string())?;
    let ended = match ended {
        Way::Ended(ended) => ended,
        Way::Late(limit) => return Err(late(setup, limit).to_string()),
        Way::Stopped => unreachable!("nothing stops it"),
    };
    // Some programs count a call for help as a mistake.
    if !matches!(ended.status.code(), Some(0 | 1)) {
        return Err(format!(
            "the scorer at {} does not work ({})",
            setup.path, ended.status
        ));
    }
    let help = [ended.out, ended.complaint].join("\n");
    let has = |option: &str| {
        let mut words = help.split(|c: char| !(c.is_alphanumeric() || c == '-'));
        words.any(|word| word == option)
    };
    Ok(Known {
        cost: has("--cost"),
        output_weights: has("--output-weights"),
        racing: has("--race-stdio"),
        cohort: has("--cohort"),
    })
}

/// A program that runs, and that ends when nobody waits for it any more.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        // It fails only for a program that has ended.
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Calls the program and waits until it ends. `reply` hears each line it prints, if
/// it listens to any. The program is stopped once `go_on` answered `false`, and when it
/// takes longer than `limit`.
fn run(
    setup: &Setup,
    arguments: &[OsString],
    limit: Option<Duration>,
    mut reply: Option<Reply>,
    go_on: &dyn Fn() -> bool,
) -> Result<Way, Error> {
    let from = Instant::now();
    let input = match reply {
        Some(_) => Stdio::piped(),
        None => Stdio::null(),
    };
    let child = Command::new(&setup.path)
        .args(arguments)
        .envs(&setup.env)
        .stdin(input)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let child =
        child.map_err(|cause| fault(format!("cannot start the scorer {}: {cause}", setup.path)))?;
    let mut running = Running(child);
    let mut replies = running.0.stdin.take();
    let said = listen(&mut running.0);

    let given_up = || match limit {
        _ if !go_on() => Some(Way::Stopped),
        Some(limit) if from.elapsed() >= limit => Some(Way::Late(limit)),
        _ => None,
    };
    let mut out = String::new();
    let mut complaint = String::new();
    loop {
        match said.recv_timeout(PATIENCE) {
            Ok(Said::Line(line)) => {
                let answer = match &mut reply {
                    Some(reply) => reply(&line)?,
                    None => None,
                };
                match (answer, &mut replies) {
                    // A program that no longer listens has ended, and says why.
                    (Some(answer), Some(replies)) => drop(writeln!(replies, "{answer}")),
                    _ => out.push_str(&line),
                }
            }
            Ok(Said::End) => replies = None,
            Ok(Said::Complaint(text)) => complaint = text,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        if let Some(way) = given_up() {
            return Ok(way);
        }
    }
    loop {
        let status = running.0.try_wait();
        let status =
            status.map_err(|cause| fault(format!("cannot wait for the scorer: {cause}")))?;
        if let Some(status) = status {
            return Ok(Way::Ended(Ended {
                status,
                out,
                complaint,
            }));
        }
        if let Some(way) = given_up() {
            return Ok(way);
        }
        thread::sleep(Duration::from_millis(1));
    }
}

/// Hears what `child` says until it closes both its outputs. The threads that listen
/// are not waited for, because something that the program started may keep the
/// outputs open after it.
fn listen(child: &mut Child) -> Receiver<Said> {
    let (tell, said) = channel();
    if let Some(out) = child.stdout.take() {
        let tell = tell.clone();
        thread::spawn(move || {
            let mut out = BufReader::new(out);
            let mut line = Vec::new();
            while out.read_until(b'\n', &mut line).is_ok_and(|read| read > 0) {
                let text = String::from_utf8_lossy(&line).into_owned();
                if tell.send(Said::Line(text)).is_err() {
                    return;
                }
                line.clear();
            }
            // Nobody listens to a program that was given up.
            let _ = tell.send(Said::End);
        });
    }
    if let Some(mut complaints) = child.stderr.take() {
        thread::spawn(move || {
            let mut text = Vec::new();
            let _ = complaints.read_to_end(&mut text);
            let text = String::from_utf8_lossy(&text).into_owned();
            let _ = tell.send(Said::Complaint(text));
        });
    }
    said
}

/// The code that the program ended with. A signal counts as in a shell.
fn exit_code(status: ExitStatus) -> Option<i32> {
    #[cfg(unix)]
    let signal = std::os::unix::process::ExitStatusExt::signal(&status);
    #[cfg(not(unix))]
    let signal: Option<i32> = None;
    status.code().or(signal.map(|signal| 128 + signal))
}

/// What to answer to `line`, if it is about the race.
fn verdict(race: &mut Race, line: &str) -> Result<Option<String>, Error> {
    let line = line.trim();
    if !line.starts_with("{\"racing\"") {
        return Ok(None);
    }
    let refuse = || unusable(format!("the scorer's race cannot be followed: {line}"));
    let event = JsonValue::parse(line).map_err(|_| refuse())?;
    let partials = event.as_object().and_then(partials).ok_or_else(refuse)?;
    let given_up = race.give_up(&partials);
    if given_up.is_empty() {
        return Ok(Some(r#"{"verdict":"continue"}"#.to_string()));
    }
    let given_up = given_up.into_iter();
    let given_up = given_up
        .map(|index| JsonValue::Number(index as f64))
        .collect();
    let given_up = compact(&JsonValue::Array(given_up));
    Ok(Some(format!(
        r#"{{"verdict":"abort","creatures":{given_up}}}"#
    )))
}

/// How the creatures do, as a line about the race says.
fn partials(event: &JsonObject) -> Option<Vec<Partial>> {
    if event.get("racing")?.as_str()? != "chunk" {
        return None;
    }
    let partials = event.get("partials")?.as_array()?.iter();
    let partials = partials.map(|partial| {
        let partial = partial.as_object()?;
        Some(Partial {
            index: whole(partial.get("index")?)? as usize,
            key: partial.get("key")?.as_str()?.to_string(),
            error: match partial.get("partialError")? {
                // JSON has no word for an error that is not finite.
                JsonValue::Null => f64::NAN,
                error => error.as_number()?,
            },
            records: whole(partial.get("recordsScored")?)? as f64,
        })
    });
    partials.collect()
}

fn whole(value: &JsonValue) -> Option<u64> {
    let value = value.as_number()?;
    let is_whole = value >= 0.0 && value.fract() == 0.0;
    is_whole.then_some(value as u64)
}

/// The results in `answer`, in the order of `names`, or what is wrong with it. It has
/// to be about each creature and no other.
fn results(answer: &str, names: &[&str]) -> Result<Vec<Measured>, String> {
    let results = each_result(answer, names)?.into_iter().zip(names);
    let results = results.map(|(result, name)| {
        result.map_err(|why| format!("the scorer's result for {name} cannot be used: {why}"))
    });
    results.collect()
}

/// The same, with what is wrong with each creature that has no result of its own.
fn each_result(answer: &str, names: &[&str]) -> Result<Vec<Result<Measured, String>>, String> {
    let answer = JsonValue::parse(answer)
        .map_err(|cause| format!("the scorer's answer is not JSON: {cause}"))?;
    let answer = answer
        .as_object()
        .ok_or("the scorer's answer is not a JSON object with a result for each creature")?;
    let missing = names.iter().filter(|name| answer.get(name).is_none());
    let missing: Vec<_> = missing.copied().collect();
    if !missing.is_empty() {
        let missing = missing.join(", ");
        return Err(format!("the scorer has no result for: {missing}"));
    }
    if answer.len() > names.len() {
        let others = answer.iter().map(|(name, _)| name);
        let others: Vec<_> = others.filter(|name| !names.contains(name)).collect();
        let others = others.join(", ");
        return Err(format!(
            "the scorer has results for creatures it was not asked about: {others}"
        ));
    }
    let results = names.iter().map(|name| {
        let result = answer.get(name).expect("none is missing");
        read(result).ok_or_else(|| complaint_in(result).unwrap_or_else(|| compact(result)))
    });
    Ok(results.collect())
}

/// What the program says of a creature that it refused.
fn complaint_in(result: &JsonValue) -> Option<String> {
    let result = result.as_object()?;
    if result.get("failed") != Some(&JsonValue::Bool(true)) {
        return None;
    }
    let (reason, message) = (result.get("reason")?, result.get("message")?);
    Some(format!("{}: {}", reason.as_str()?, message.as_str()?))
}

fn read(result: &JsonValue) -> Option<Measured> {
    let result = result.as_object()?;
    Some(Measured {
        error: result.get("error")?.as_number()?,
        records: whole(result.get("recordCount")?)?,
    })
}

#[cfg(all(test, unix))]
mod tests;
