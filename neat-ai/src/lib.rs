//! NEAT-AI in Rust: the steps of evolution that need files, threads or a
//! clock.
//!
//! What lives here, and what lives in NEAT-AI-core instead, is settled in
//! `docs/RUST_LIBRARY.md`. Rust programs call the modules below. The TypeScript
//! package calls the same code through [`ffi`] until it is retired
//! (NEAT-AI#4449).

pub mod discovery;
pub mod ffi;
pub mod training;

mod calls;
mod error;
mod js_text;
mod random;

pub use error::Error;
