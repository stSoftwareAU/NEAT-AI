//! Discovery: the search for structural improvements. Here are the choice of
//! what to try, and what is remembered between runs.

pub mod analysis;
pub mod cache_entry;
pub mod cache_eviction;
pub mod cache_key;
pub mod candidate_selection;
pub mod construction;
pub mod cycle;
mod engine;
pub mod failure_cache;
pub mod focus;
pub mod focus_trace;
pub mod gpu;
pub mod log;
pub mod neuron_impact;
pub mod prediction_trace;
pub(crate) mod proposals;
pub mod recording;
pub mod replay;
pub mod scoring;
pub mod search;
pub mod squash_analysis;
pub mod subnetwork_index;
pub mod success_cache;
pub mod weight_exponent;
