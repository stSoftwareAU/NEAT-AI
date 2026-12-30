use std::fs;

use tempfile::TempDir;

use super::*;
use crate::evolve::recorded::config;

/// Data in which the output is twice the input, and the means to work with it.
pub(super) fn means(folder: &TempDir, options: &str, environment: Environment) -> Means {
    let records = (0..64).flat_map(|at| {
        let input = f64::from(at) / 32.0 - 1.0;
        [input as f32, 2.0 * input as f32]
    });
    let bytes: Vec<u8> = records.flat_map(f32::to_le_bytes).collect();
    fs::write(folder.path().join("0.bin"), bytes).unwrap();
    Means {
        config: Arc::new(config(options)),
        corpus: Arc::new(Corpus::open(folder.path(), 1, 1).unwrap()),
        environment: Arc::new(environment),
        cost: CostKind::Mse,
        gpu: Gpu::Missing("none in a test".to_owned()),
        colours: Colours(false),
    }
}
