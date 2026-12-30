use std::sync::mpsc::{Receiver, Sender, channel};

use super::*;

const LONG_ENOUGH: Duration = Duration::from_secs(20);
const SHORTLY: Duration = Duration::from_millis(30);

fn threads<T: Send + 'static>(threads: usize, long: usize, waiting: usize) -> Threads<T> {
    let limits = Limits {
        threads,
        long,
        waiting,
    };
    let (threads, started) = Threads::start("test", limits).unwrap();
    assert_eq!(started.threads, limits.threads);
    assert_eq!(started.refused, [""; 0]);
    threads
}

/// A job that says that it runs, then waits to be let go, whatever it is asked.
struct Held {
    ticket: Ticket,
    runs: Receiver<()>,
    let_go: Sender<()>,
}

fn hold(threads: &Threads<u32>, length: Length, deadline: Option<Instant>, result: u32) -> Held {
    let (say, runs) = channel();
    let (let_go, wait) = channel::<()>();
    let ticket = threads
        .submit(length, deadline, move |_| {
            say.send(()).unwrap();
            // An error says that the test is over.
            let _ = wait.recv();
            Ok(result)
        })
        .unwrap();
    Held {
        ticket,
        runs,
        let_go,
    }
}

impl Held {
    fn runs(self) -> Self {
        self.runs.recv_timeout(LONG_ENOUGH).unwrap();
        self
    }

    fn waits(&self) -> bool {
        self.runs.recv_timeout(SHORTLY).is_err()
    }
}

fn done(ticket: Ticket, result: u32) -> Option<Done<u32>> {
    let result = Ok(result);
    Some(Done { ticket, result })
}

#[test]
fn one_thread_does_its_jobs_in_order() {
    let threads = threads(1, 1, 8);
    let tickets: Vec<_> = (0..5)
        .map(|n| threads.submit(Length::Short, None, move |_| Ok(n)).unwrap())
        .collect();
    for (n, ticket) in (0..).zip(tickets) {
        assert_eq!(threads.next(LONG_ENOUGH), done(ticket, n));
    }
    assert_eq!(threads.next(LONG_ENOUGH), None);
}

#[test]
fn several_threads_work_side_by_side() {
    let threads = threads(3, 1, 8);
    let held = [1, 2, 3].map(|n| hold(&threads, Length::Short, None, n));
    let held = held.map(Held::runs);
    // The last to start is the first to end.
    for (held, n) in held.iter().zip([1, 2, 3]).rev() {
        held.let_go.send(()).unwrap();
        assert_eq!(threads.next(LONG_ENOUGH), done(held.ticket, n));
    }
}

#[test]
fn long_jobs_leave_threads_to_short_ones() {
    let threads = threads(3, 1, 8);
    let first = hold(&threads, Length::Long, None, 1).runs();
    let second = hold(&threads, Length::Long, None, 2);
    let short = [3, 4].map(|n| hold(&threads, Length::Short, None, n));
    let short = short.map(Held::runs);
    assert!(second.waits());

    // The long job gets the thread that is free, before a short one that waits.
    let third = hold(&threads, Length::Short, None, 5);
    first.let_go.send(()).unwrap();
    second.runs.recv_timeout(LONG_ENOUGH).unwrap();
    assert!(third.waits());
    short[0].let_go.send(()).unwrap();
    third.runs();
}

#[test]
fn no_more_wait_than_may() {
    let threads = threads(1, 1, 2);
    let held = hold(&threads, Length::Short, None, 1).runs();
    for n in [2, 3] {
        threads.submit(Length::Short, None, move |_| Ok(n)).unwrap();
    }
    let fourth = || threads.submit(Length::Short, None, |_| Ok(4));
    assert_eq!(fourth(), Err(Refused::Full));

    // A result that nobody took waits too.
    held.let_go.send(()).unwrap();
    assert_eq!(threads.next(LONG_ENOUGH), done(held.ticket, 1));
    while threads.shared.state().done.len() < 2 {
        thread::yield_now();
    }
    assert_eq!(fourth(), Err(Refused::Full));
    assert!(threads.next(LONG_ENOUGH).is_some());
    fourth().unwrap();
}

#[test]
fn the_rest_work_when_some_threads_do_not_start() {
    let limits = Limits {
        threads: 3,
        long: 2,
        waiting: 8,
    };
    let (threads, started) = Threads::start_by(limits, |number, run| {
        if number == 2 {
            return Err(io::Error::other("no memory for a stack"));
        }
        thread::Builder::new().spawn(run).map(drop)
    })
    .unwrap();
    assert_eq!(
        started,
        Started {
            threads: 2,
            refused: vec!["no memory for a stack".to_string()],
        }
    );
    let held = [1, 2].map(|n| hold(&threads, Length::Long, None, n));
    let held = held.map(Held::runs);
    held[1].let_go.send(()).unwrap();
    assert_eq!(threads.next(LONG_ENOUGH), done(held[1].ticket, 2));
}

#[test]
fn it_is_an_error_when_no_thread_starts() {
    let limits = Limits {
        threads: 2,
        long: 1,
        waiting: 8,
    };
    let refusal = Threads::<u32>::start_by(limits, |_, _| Err(io::Error::other("no memory")));
    assert_eq!(
        refusal.err(),
        Some(Error::Threads(
            "none of 2 threads could be started: no memory; no memory".to_string()
        ))
    );
}

#[test]
fn a_limit_of_nothing_is_an_error() {
    for (threads, long, waiting) in [(0, 1, 1), (1, 0, 1), (1, 1, 0)] {
        let limits = Limits {
            threads,
            long,
            waiting,
        };
        let refusal = Threads::<u32>::start("test", limits).err();
        assert!(matches!(refusal, Some(Error::Invalid(_))), "{limits:?}");
    }
}

#[test]
fn a_panic_ends_its_job_and_not_its_thread() {
    let threads = threads(1, 1, 8);
    let panics = threads.submit(Length::Short, None, |_| panic!("out of range"));
    let fails = threads.submit(Length::Short, None, |_| Err(Error::invalid("no such cost")));
    let works = threads.submit(Length::Short, None, |_| Ok(7));

    let failed = |ticket: Result<Ticket, Refused>, failure| {
        Some(Done {
            ticket: ticket.unwrap(),
            result: Err(failure),
        })
    };
    assert_eq!(
        threads.next(LONG_ENOUGH),
        failed(panics, Failure::Panic("out of range".to_string()))
    );
    assert_eq!(
        threads.next(LONG_ENOUGH),
        failed(fails, Failure::Error(Error::invalid("no such cost")))
    );
    assert_eq!(threads.next(LONG_ENOUGH), done(works.unwrap(), 7));
}

#[test]
fn a_cancelled_job_that_waits_never_starts() {
    let threads = threads(1, 1, 8);
    let held = hold(&threads, Length::Short, None, 1).runs();
    let waiting = hold(&threads, Length::Short, None, 2);
    assert_eq!(threads.place(waiting.ticket), Place::Waiting);
    assert_eq!(threads.cancel(waiting.ticket), Place::Waiting);
    assert_eq!(threads.place(waiting.ticket), Place::Unknown);
    held.let_go.send(()).unwrap();
    assert_eq!(threads.next(LONG_ENOUGH), done(held.ticket, 1));
    assert_eq!(threads.next(LONG_ENOUGH), None);
    // Its end of the channel went with it.
    assert!(waiting.runs.recv().is_err());
}

#[test]
fn a_cancelled_job_that_runs_is_asked_to_stop() {
    let threads = threads::<u32>(1, 1, 8);
    let (say, runs) = channel();
    let ticket = threads
        .submit(Length::Long, None, move |stop| {
            say.send(()).unwrap();
            while !stop.asked() {
                thread::yield_now();
            }
            Ok(1)
        })
        .unwrap();
    runs.recv_timeout(LONG_ENOUGH).unwrap();
    assert_eq!(threads.cancel(ticket), Place::Running);
    assert_eq!(threads.stop(LONG_ENOUGH), 0);
}

#[test]
fn a_long_job_starts_when_the_one_before_it_is_cancelled() {
    let threads = threads(4, 1, 8);
    let first = hold(&threads, Length::Long, None, 1).runs();
    let second = hold(&threads, Length::Long, None, 2);
    assert!(second.waits());
    assert_eq!(threads.cancel(first.ticket), Place::Running);
    second.runs();
}

#[test]
fn a_long_job_starts_when_the_one_before_it_is_overdue() {
    let threads = threads(4, 1, 8);
    // Late enough for the first job to have started on a busy machine.
    let soon = Some(Instant::now() + Duration::from_millis(500));
    let first = hold(&threads, Length::Long, soon, 1).runs();
    let second = hold(&threads, Length::Long, None, 2);
    assert!(second.waits());
    let done = threads.next(LONG_ENOUGH).map(|done| done.ticket);
    assert_eq!(done, Some(first.ticket));
    second.runs();
}

#[test]
fn a_result_that_comes_after_a_cancel_is_dropped() {
    let threads = threads(2, 1, 8);
    let late = hold(&threads, Length::Short, None, 1).runs();
    assert_eq!(threads.cancel(late.ticket), Place::Running);
    // For as long as it runs.
    assert_eq!(threads.place(late.ticket), Place::Running);
    assert_eq!(threads.next(LONG_ENOUGH), None);

    let next = hold(&threads, Length::Short, None, 2).runs();
    late.let_go.send(()).unwrap();
    while threads.shared.state().running.contains_key(&late.ticket) {
        thread::yield_now();
    }
    assert_eq!(threads.place(late.ticket), Place::Unknown);
    next.let_go.send(()).unwrap();
    assert_eq!(threads.next(LONG_ENOUGH), done(next.ticket, 2));
    assert_eq!(threads.next(LONG_ENOUGH), None);
}

#[test]
fn a_result_that_nobody_took_can_be_cancelled() {
    let threads = threads(1, 1, 8);
    let first = threads.submit(Length::Short, None, |_| Ok(1)).unwrap();
    let second = threads.submit(Length::Short, None, |_| Ok(2)).unwrap();
    while threads.shared.state().done.len() < 2 {
        thread::yield_now();
    }
    assert_eq!(threads.place(first), Place::Done);
    assert_eq!(threads.cancel(first), Place::Done);
    assert_eq!(threads.next(LONG_ENOUGH), done(second, 2));
    assert_eq!(threads.next(LONG_ENOUGH), None);
}

#[test]
fn a_job_is_overdue_at_its_deadline() {
    let threads = threads(1, 1, 8);
    // Late enough for the first job to have started on a busy machine.
    let soon = Some(Instant::now() + Duration::from_millis(500));
    let overdue = |ticket| {
        Some(Done {
            ticket,
            result: Err(Failure::Overdue),
        })
    };
    let runs = hold(&threads, Length::Short, soon, 1).runs();
    let waits = hold(&threads, Length::Long, soon, 2);
    assert_eq!(threads.next(LONG_ENOUGH), overdue(runs.ticket));
    assert_eq!(threads.next(LONG_ENOUGH), overdue(waits.ticket));
    assert!(threads.shared.state().running[&runs.ticket].stop.asked());

    runs.let_go.send(()).unwrap();
    while !threads.shared.state().running.is_empty() {
        thread::yield_now();
    }
    assert_eq!(threads.next(LONG_ENOUGH), None);
    let works = threads.submit(Length::Short, None, |_| Ok(3)).unwrap();
    assert_eq!(threads.next(LONG_ENOUGH), done(works, 3));
}

#[test]
fn a_job_that_does_not_come_back_keeps_its_thread() {
    let threads = threads(3, 1, 8);
    // Each takes a thread for good, and the next long job another.
    let held = [1, 2].map(|n| {
        let held = hold(&threads, Length::Long, None, n).runs();
        assert_eq!(threads.cancel(held.ticket), Place::Running);
        held
    });
    // The last thread is for short jobs.
    let long = |n| threads.submit(Length::Long, None, move |_| Ok(n));
    let short = |n| threads.submit(Length::Short, None, move |_| Ok(n));
    assert_eq!(long(3), Err(Refused::Stuck));
    let ticket = short(4).unwrap();
    assert_eq!(threads.next(LONG_ENOUGH), done(ticket, 4));

    let last = hold(&threads, Length::Short, None, 5).runs();
    assert_eq!(threads.cancel(last.ticket), Place::Running);
    assert_eq!(short(6), Err(Refused::Stuck));

    held[0].let_go.send(()).unwrap();
    while threads.shared.state().running.len() > 2 {
        thread::yield_now();
    }
    let ticket = short(7).unwrap();
    assert_eq!(threads.next(LONG_ENOUGH), done(ticket, 7));
}

#[test]
fn next_waits_no_longer_than_it_is_told() {
    let threads = threads(1, 1, 8);
    let _held = hold(&threads, Length::Short, None, 1).runs();
    let start = Instant::now();
    assert_eq!(threads.next(SHORTLY), None);
    assert!(start.elapsed() >= SHORTLY);
    assert_eq!(threads.next(Duration::ZERO), None);
}

#[test]
fn a_job_that_does_not_stop_keeps_nobody_from_saving() {
    let folder = tempfile::tempdir().unwrap();
    let champion = folder.path().join("champion.json");
    std::fs::write(&champion, "from before").unwrap();
    let threads = threads(1, 1, 8);
    let held = hold(&threads, Length::Long, None, 1).runs();
    let waiting = hold(&threads, Length::Short, None, 2);

    threads.close();
    std::fs::write(&champion, "the best").unwrap();
    let refused = threads.submit(Length::Short, None, |_| Ok(3));
    assert_eq!(refused, Err(Refused::Closed));
    assert_eq!(threads.next(LONG_ENOUGH), None);
    assert!(waiting.runs.recv().is_err());

    let shared = Arc::clone(&threads.shared);
    let start = Instant::now();
    assert_eq!(threads.stop(SHORTLY), 1);
    assert!(start.elapsed() >= SHORTLY);
    drop(threads);

    // It comes back, finds nobody and ends its thread.
    held.let_go.send(()).unwrap();
    while Arc::strong_count(&shared) > 1 {
        thread::yield_now();
    }
    assert!(shared.state().done.is_empty());
    assert_eq!(std::fs::read_to_string(champion).unwrap(), "the best");
}

#[test]
fn what_ended_before_the_close_can_be_taken() {
    let threads = threads(1, 1, 8);
    let ticket = threads.submit(Length::Short, None, |_| Ok(1)).unwrap();
    while threads.shared.state().done.is_empty() {
        thread::yield_now();
    }
    threads.close();
    assert_eq!(threads.next(LONG_ENOUGH), done(ticket, 1));
    assert_eq!(threads.stop(LONG_ENOUGH), 0);
}

#[test]
fn threads_end_when_nobody_has_them() {
    let threads = threads::<u32>(4, 2, 8);
    let shared = Arc::clone(&threads.shared);
    drop(threads);
    while Arc::strong_count(&shared) > 1 {
        thread::yield_now();
    }
}
