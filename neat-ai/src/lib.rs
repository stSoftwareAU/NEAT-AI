//! NEAT-AI in Rust: the steps of evolution that need files, threads or a
//! clock.
//!
//! What lives here, and what lives in NEAT-AI-core instead, is settled in
//! `docs/RUST_LIBRARY.md`. Rust programs call the modules below. The TypeScript
//! package calls the same code through [`ffi`] until it is retired
//! (NEAT-AI#4449).

pub mod breeding;
pub mod budget;
pub mod checkpoint;
pub mod crispr;
pub mod design;
pub mod discovery;
pub mod episodes;
pub mod evolve;
pub mod ffi;
pub mod identity;
pub mod mutation;
pub mod options;
pub mod species;
pub mod threads;
pub mod training;
pub mod tuning;

mod calls;
mod colour;
mod error;
mod js_text;
mod random;

pub use error::Error;
/// The engine that records and analyses discovery's data, and works on the GPU.
///
/// `libneat_ai` exports its C functions beside its own, so that a program loads
/// one library and not one per engine.
pub use neat_ai_discovery;
