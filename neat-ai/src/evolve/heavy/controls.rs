//! The lines to the searches of a run, so that another thread than the run's own can
//! look after them.

use std::sync::{Arc, Mutex, PoisonError};

use crate::discovery::search::{Control, Usage};
use crate::evolve::events::Notes;

/// The controls of the searches and replays that still run.
#[derive(Debug, Default)]
pub(in crate::evolve) struct Controls(Mutex<Vec<Arc<Control>>>);

impl Controls {
    /// The control for a search that is about to start.
    pub(super) fn open(&self) -> Arc<Control> {
        let control = Arc::new(Control::default());
        let mut all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        all.push(Arc::clone(&control));
        drop(all);
        control
    }

    /// Passes on what the searches said, and tells them what the process holds when
    /// that is known. What a search says once it was given up is left out.
    pub(in crate::evolve) fn look_after(&self, usage: Option<Usage>, notes: &Notes) {
        let mut all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        all.retain(|control| {
            // Asked first, so that nothing said in between is missed.
            let is_over = Arc::strong_count(control) == 1;
            if let Some(usage) = usage {
                control.report(usage);
            }
            let is_left = control.is_still_running();
            let log = control.take_log();
            if !control.is_stopped() {
                notes.add(log);
            }
            is_left || !is_over
        });
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::colour::Colours;
    use crate::evolve::events::Note;

    #[test]
    fn a_search_is_looked_after_until_it_ends() {
        let (controls, notes) = (Controls::default(), Notes::new(false, Colours(false)));
        let (first, given_up) = (controls.open(), controls.open());
        let said = || -> Vec<String> {
            let lines = notes.read(Duration::ZERO).into_iter();
            lines
                .map(|note| match note {
                    Note::Line(line) => line.text,
                    Note::Event(event) => panic!("{event:?}"),
                })
                .collect()
        };
        first.say("one");
        given_up.say("two");
        given_up.stop("the run is over");
        controls.look_after(None, &notes);
        assert_eq!(said(), ["one"]);

        first.say("three");
        drop((first, given_up));
        controls.look_after(Some(Usage::default()), &notes);
        assert_eq!(said(), ["three"]);
        assert!(controls.0.lock().unwrap().is_empty());
    }
}
