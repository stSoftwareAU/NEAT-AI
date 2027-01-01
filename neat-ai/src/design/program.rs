//! The scorer that is a program of its own, for the creatures that are changed here.

use std::cell::RefCell;
use std::path::Path;
use std::time::Duration;

use neat_core::Creature;

use super::EvaluateTogether;
use crate::Error;
use crate::discovery::scoring::Evaluate;
use crate::evolve::scorer_program::{Batch, Program, Task};
use crate::options::RustScorer;

/// Measures creatures with `rust_scorer`.
///
/// It reads the training data once for all the creatures of a call, and gives one
/// creature the whole computer.
#[derive(Debug, Clone)]
pub struct ProgramScorer<'a> {
    program: Program,
    task: Task<'a>,
    temporary: &'a Path,
}

impl<'a> ProgramScorer<'a> {
    /// The program in `options`, for creatures like `creature`. It finds them in
    /// `temporary`.
    ///
    /// # Errors
    /// [`Error::Invalid`] when it is not there or cannot do the `task`. Nothing else
    /// scores in its place.
    pub fn find(
        options: &RustScorer,
        task: Task<'a>,
        temporary: &'a Path,
        creature: &Creature,
        feedback_loop: bool,
    ) -> Result<Self, Error> {
        let program = Program::find(options, task).map_err(Error::invalid)?;
        // The program forgets each record before the next.
        let takes_loops = program.takes_loops() && !feedback_loop;
        if !creature.structure().forward_only && !takes_loops {
            return Err(Error::invalid(format!(
                "the scorer at {} cannot score a creature with loops this way",
                options.binary_path
            )));
        }
        Ok(Self {
            program,
            task,
            temporary,
        })
    }
}

impl Evaluate for ProgramScorer<'_> {
    fn error(
        &self,
        creature: &Creature,
        go_on: &mut dyn FnMut() -> bool,
    ) -> Result<Option<f64>, Error> {
        let creature = creature.to_json();
        let creature = creature.map_err(|cause| Error::invalid(cause.message))?;
        let go_on = RefCell::new(go_on);
        let creatures = [("creature", creature)];
        let (task, folder) = (self.task, self.temporary);
        let go_on = || (go_on.borrow_mut())();
        let results = self.program.score(&creatures, task, None, folder, &go_on)?;
        Ok(results.map(|results| results[0].error))
    }
}

impl EvaluateTogether for ProgramScorer<'_> {
    fn limit(&self) -> Option<Duration> {
        self.program.limit()
    }

    fn measure(
        &self,
        creatures: &mut dyn Iterator<Item = String>,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Batch>, Error> {
        (self.program).score_cohort(creatures, self.task, self.temporary, go_on)
    }
}
