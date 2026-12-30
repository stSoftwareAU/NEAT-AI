//! Shares the work of one step out among threads.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::thread;
use std::time::Duration;

/// How long to wait for a thread before asking whether to go on.
const PATIENCE: Duration = Duration::from_millis(20);

/// What `work` makes of each of `items`, in their order. So many `threads` take the
/// next one each until none is left.
///
/// When the operating system refuses threads, the others do it all. When it gives
/// none, this one does.
///
/// The answer is `None` once `go_on` answered `false`. Work that takes long asks what
/// it is given whether to go on, and may then answer anything.
pub(super) fn in_lanes<Item: Sync, Made: Send>(
    threads: usize,
    items: &[Item],
    go_on: &dyn Fn() -> bool,
    work: impl Fn(&Item, &dyn Fn() -> bool) -> Made + Sync,
) -> Option<Vec<Made>> {
    in_lanes_of(thread::Builder::new, threads, items, go_on, work)
}

fn in_lanes_of<Item: Sync, Made: Send>(
    lane: fn() -> thread::Builder,
    threads: usize,
    items: &[Item],
    go_on: &dyn Fn() -> bool,
    work: impl Fn(&Item, &dyn Fn() -> bool) -> Made + Sync,
) -> Option<Vec<Made>> {
    let next = AtomicUsize::new(0);
    let stopped = AtomicBool::new(false);
    let goes_on = || !stopped.load(Ordering::Relaxed);
    // The next one, and its place.
    let take = || {
        let at = next.fetch_add(1, Ordering::Relaxed);
        items.get(at).map(|item| (at, item))
    };
    let (tell, heard) = channel();
    let mut made: Vec<_> = items.iter().map(|_| None).collect();
    thread::scope(|scope| {
        let mut lanes = 0;
        for _ in 0..threads.max(1).min(items.len()) {
            let tell = tell.clone();
            let started = lane().spawn_scoped(scope, || {
                let tell = tell;
                while goes_on()
                    && let Some((at, item)) = take()
                {
                    if tell.send((at, work(item, &goes_on))).is_err() {
                        return;
                    }
                }
            });
            if started.is_err() {
                break;
            }
            lanes += 1;
        }
        drop(tell);
        while lanes == 0
            && go_on()
            && let Some((at, item)) = take()
        {
            made[at] = Some(work(item, go_on));
        }
        loop {
            match heard.recv_timeout(PATIENCE) {
                Ok((at, one)) => made[at] = Some(one),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if !go_on() {
                stopped.store(true, Ordering::Relaxed);
                return;
            }
        }
    });
    if made.iter().any(Option::is_none) && !go_on() {
        return None;
    }
    goes_on().then(|| made.into_iter().flatten().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn everything_is_made_in_order() {
        let items: Vec<usize> = (0..50).collect();
        for threads in [0, 1, 4, 100] {
            let made = in_lanes(threads, &items, &|| true, |item, _| item * 2);
            let expected: Vec<_> = items.iter().map(|item| item * 2).collect();
            assert_eq!(made, Some(expected), "{threads} threads");
        }
        assert_eq!(in_lanes(2, &[], &|| true, |(), _| ()), Some(vec![]));
    }

    #[test]
    fn a_system_without_threads_gets_it_done_here() {
        // No system has this much memory for the stack of a thread.
        let refused = || thread::Builder::new().stack_size(usize::MAX / 4);
        assert!(refused().spawn(|| ()).is_err());
        let here = thread::current().id();
        let made = in_lanes_of(refused, 4, &[1, 2, 3], &|| true, |item, _| {
            assert_eq!(thread::current().id(), here);
            item * 2
        });
        assert_eq!(made, Some(vec![2, 4, 6]));
        let made = in_lanes_of(refused, 4, &[1, 2, 3], &|| false, |item, _| item * 2);
        assert_eq!(made, None);
    }

    #[test]
    fn a_long_piece_of_work_is_told_to_stop() {
        let made = in_lanes(2, &[(); 4], &|| false, |(), go_on| {
            while go_on() {
                thread::sleep(Duration::from_millis(1));
            }
        });
        assert_eq!(made, None);
    }
}
