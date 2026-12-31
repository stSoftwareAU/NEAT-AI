//! The calls that run other calls side by side.
//!
//! A pool is started with a number of threads and given jobs. Each job is a
//! request like any other, on the lines after the one that submits it, and
//! `threads.next` waits for the answer of whichever is done first. So the caller
//! needs one waiting call for all of them, whatever they do.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use neat_core::JsonValue;

use super::{Answer, Request, answer_while, no_such_call, object};
use crate::Error;
use crate::ffi::{describe, failure};
use crate::js_text::compact;
use crate::threads::{Failure, Length, Limits, Place, Refused, Threads, Ticket};

type Pool = Threads<String>;

/// The number of the last pool, and the pools that are open by their number.
static POOLS: Mutex<(u64, BTreeMap<u64, Arc<Pool>>)> = Mutex::new((0, BTreeMap::new()));

fn pools<A>(look: impl FnOnce(&mut (u64, BTreeMap<u64, Arc<Pool>>)) -> A) -> A {
    look(&mut POOLS.lock().unwrap_or_else(PoisonError::into_inner))
}

/// The pool that `request` names.
fn pool(request: &Request) -> Result<Arc<Pool>, Error> {
    let number = request.count("pool")? as u64;
    let pool = pools(|pools| pools.1.get(&number).cloned());
    pool.ok_or_else(|| Error::invalid(format!("there is no pool {number}")))
}

/// Starts `threads` of them, of which `long` may do long jobs at a time. As many as
/// `waiting` jobs may wait, results that nobody took included.
///
/// Answers with the number of the `pool`, how many `threads` it has and why the
/// others were `refused`. It fails only when there is none.
fn start(request: &Request) -> Answer {
    let limits = Limits {
        threads: request.count("threads")?,
        long: request.count("long")?,
        waiting: request.count("waiting")?,
    };
    let (pool, started) = Pool::start("neat-ai", limits)?;
    let number = pools(|pools| {
        pools.0 += 1;
        pools.1.insert(pools.0, Arc::new(pool));
        pools.0
    });
    let refused = started.refused.into_iter().map(JsonValue::String);
    Ok(vec![
        ("pool", JsonValue::Number(number as f64)),
        ("threads", JsonValue::Number(started.threads as f64)),
        ("refused", JsonValue::Array(refused.collect())),
    ])
}

/// Whether [`answer`] is for this call. Those read their text themselves, for it
/// holds the text of another call.
pub(super) fn is(call: &str) -> bool {
    call.starts_with("threads.")
}

/// Answers `request`, with the `rest` of its lines.
pub(super) fn answer(request: &Request, rest: &str) -> Result<String, Error> {
    let answer = match request.text("call")? {
        "threads.start" => start(request)?,
        "threads.submit" => submit(request, rest)?,
        "threads.next" => return next(request),
        "threads.cancel" => cancel(request)?,
        "threads.place" => place(request)?,
        "threads.stop" => stop(request)?,
        other => return Err(no_such_call(other)),
    };
    Ok(compact(&object(answer)))
}

/// Gives the pool the request in `job`, which is `long` or not. Nobody hears of it
/// once `timeMs` have passed, when the request says.
///
/// Answers with the number of the `job`, or with why it was `refused`: `full` until
/// a result is taken, `stuck` until a job that was given up comes back, or `closed`.
fn submit(request: &Request, job: &str) -> Answer {
    let length = if request.truthy("long") {
        Length::Long
    } else {
        Length::Short
    };
    let time = request.optional("timeMs");
    let time = time.map(|_| request.milliseconds("timeMs")).transpose()?;
    let deadline = time.and_then(|time| Instant::now().checked_add(time));
    let job = job.to_string();
    let submitted = pool(request)?.submit(length, deadline, move |stop| {
        answer_while(&job, &|| !stop.asked())
    });
    Ok(match submitted {
        Ok(Ticket(job)) => vec![("job", JsonValue::Number(job as f64))],
        Err(refused) => {
            let reason = match refused {
                Refused::Full => "full",
                Refused::Stuck => "stuck",
                Refused::Closed => "closed",
            };
            vec![("refused", JsonValue::String(reason.to_string()))]
        }
    })
}

/// Waits as long as `waitMs` for a job to be done.
///
/// The first line of the answer has the number of the `job`, and how it went: its
/// own answer is on the lines after that, unless there is a `failure`. An empty
/// object says that nothing was done in time.
fn next(request: &Request) -> Result<String, Error> {
    let done = pool(request)?.next(request.milliseconds("waitMs")?);
    let Some(done) = done else {
        return Ok("{}".to_string());
    };
    let Ticket(job) = done.ticket;
    let failed = match done.result {
        Ok(answer) => return Ok(format!("{{\"job\":{job}}}\n{answer}")),
        Err(Failure::Error(error)) => describe(&error),
        Err(Failure::Panic(message)) => failure("panic", &message, vec![]),
        Err(Failure::Overdue) => failure("overdue", "the job took longer than it may", vec![]),
    };
    Ok(format!("{{\"job\":{job},\"failure\":{failed}}}"))
}

/// Gives up a `job`, and says where it `was`. One that runs is asked to stop, and
/// nobody hears of it any more.
fn cancel(request: &Request) -> Answer {
    let was = pool(request)?.cancel(ticket(request)?);
    Ok(vec![("was", name(was))])
}

/// Says where a `job` `is`: `waiting`, `running`, `done` or `unknown`. One that was
/// given up is `running` until it has stopped.
fn place(request: &Request) -> Answer {
    let is = pool(request)?.place(ticket(request)?);
    Ok(vec![("is", name(is))])
}

fn ticket(request: &Request) -> Result<Ticket, Error> {
    Ok(Ticket(request.count("job")? as u64))
}

fn name(place: Place) -> JsonValue {
    let name = match place {
        Place::Waiting => "waiting",
        Place::Running => "running",
        Place::Done => "done",
        Place::Unknown => "unknown",
    };
    JsonValue::String(name.to_string())
}

/// Ends the pool: no job starts any more, and those that run are asked to stop.
/// Answers after `waitMs` at the most, with how many are `running` still. They go on
/// by themselves, and what they work on is theirs alone.
fn stop(request: &Request) -> Answer {
    let number = request.count("pool")? as u64;
    let wait = request.milliseconds("waitMs")?;
    let pool = pools(|pools| pools.1.remove(&number));
    let running = pool.map_or(0, |pool| pool.stop(wait));
    Ok(vec![("running", JsonValue::Number(running as f64))])
}

#[cfg(test)]
mod tests;
