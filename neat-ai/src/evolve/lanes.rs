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
/// The answer is `None` once `go_on` answered `false`. Work that takes long asks what
/// it is given whether to go on, and may then answer anything.
pub(super) fn in_lanes<Item: Sync, Made: Send>(
    threads: usize,
    items: &[Item],
    go_on: &dyn Fn() -> bool,
    work: impl Fn(&Item, &dyn Fn() -> bool) -> Made + Sync,
) -> Option<Vec<Made>> {
    let next = AtomicUsize::new(0);
    let stopped = AtomicBool::new(false);
    let goes_on = || !stopped.load(Ordering::Relaxed);
    let (tell, heard) = channel();
    let mut made: Vec<_> = items.iter().map(|_| None).collect();
    thread::scope(|scope| {
        for _ in 0..threads.max(1).min(items.len()) {
            let tell = tell.clone();
            scope.spawn(|| {
                let tell = tell;
                while goes_on()
                    && let at = next.fetch_add(1, Ordering::Relaxed)
                    && let Some(item) = items.get(at)
                {
                    if tell.send((at, work(item, &goes_on))).is_err() {
                        return;
                    }
                }
            });
        }
        drop(tell);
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
    fn a_long_piece_of_work_is_told_to_stop() {
        let made = in_lanes(2, &[(); 4], &|| false, |(), go_on| {
            while go_on() {
                thread::sleep(Duration::from_millis(1));
            }
        });
        assert_eq!(made, None);
    }
}
