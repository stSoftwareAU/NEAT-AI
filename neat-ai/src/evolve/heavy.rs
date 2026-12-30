//! The work that goes on beside the generations.

mod minutes;
mod replaying;
mod searching;
mod training;

use std::sync::Arc;

use rust_scorer::cost::CostKind;

use crate::colour::Colours;
use crate::discovery::gpu::Gpu;
use crate::evolve::corpus::Corpus;
use crate::options::{Environment, EvolveConfig};

#[cfg(test)]
mod tests;

/// What the work is done with, which is the same for all of a run.
#[derive(Debug, Clone)]
pub(super) struct Means {
    pub config: Arc<EvolveConfig>,
    pub corpus: Arc<Corpus>,
    pub environment: Arc<Environment>,
    /// What the errors are measured by.
    pub cost: CostKind,
    /// What the searches have their GPU from.
    pub gpu: Gpu,
    pub colours: Colours,
}
