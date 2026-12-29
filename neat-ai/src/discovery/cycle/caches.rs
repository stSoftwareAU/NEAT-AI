//! Remembering what was tried.

use std::path::Path;
use std::time::{Duration, SystemTime};

use jiff::Timestamp;
use neat_core::{JsonObject, JsonValue};

use super::wire::rust_request;
use super::{Evaluated, Proposed, Run, count, object};
use crate::Error;
use crate::discovery::cache_entry::Attempt;
use crate::discovery::cache_eviction::{CacheStatistics, prune_cache};
use crate::discovery::log::Level;
use crate::discovery::{engine, failure_cache, prediction_trace, success_cache};
use crate::js_text::to_fixed;

/// How much the caches may hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// The most changes that helped.
    pub successes: usize,
    /// The most changes that did not help.
    pub failures: usize,
    /// How long an entry stays.
    pub ttl: Duration,
    /// How long an entry stays that was moved to the archive.
    pub archive_ttl: Duration,
}

/// What writes an entry to one of the caches.
type Record = fn(&Path, &Attempt, Timestamp) -> Result<Option<JsonObject>, Error>;

impl Run<'_> {
    /// Puts each change in the cache where it belongs, and what is too much or
    /// too old out of them.
    pub(super) fn remember(&self, evaluated: &[Evaluated]) -> Result<(), Error> {
        let original = &evaluated[0];
        let tried = evaluated.iter().filter_map(|one| {
            let proposed = one.proposed.as_ref()?;
            Some((one, proposed, one.score > original.score))
        });
        if let Some(cache) = &self.cycle.success_cache {
            let mut helped = 0;
            for (one, proposed, _) in tried.clone().filter(|&(_, proposed, better)| {
                better && !proposed.change_type().starts_with("combo-")
            }) {
                self.record(success_cache::record, cache, original, one, proposed)?;
                helped += 1;
            }
            if helped > 0 {
                let what = count(helped, "successful candidate");
                self.detail(format!("Cached {what} to success cache."));
            }
        }
        if let Some(cache) = &self.cycle.failure_cache {
            let mut failed = 0;
            for (one, proposed, _) in tried.filter(|&(.., better)| !better) {
                let entry = self.record(failure_cache::record, cache, original, one, proposed)?;
                if self.cycle.trace_failures
                    && let Some(entry) = entry
                {
                    for line in prediction_trace::lines(&entry) {
                        self.control.journal.say(Level::Info, line);
                    }
                }
                failed += 1;
            }
            if failed > 0 {
                let what = count(failed, "failed candidate");
                self.detail(format!("Cached {what} to failure cache."));
            }
        }
        self.prune()
    }

    fn record(
        &self,
        record: Record,
        cache: &Path,
        original: &Evaluated,
        one: &Evaluated,
        proposed: &Proposed,
    ) -> Result<Option<JsonObject>, Error> {
        let change = &proposed.built.change;
        let scores = [
            ("originalScore", original.score),
            ("candidateScore", one.score),
            ("scoreDelta", one.score - original.score),
            ("originalError", original.error),
            ("error", one.error),
        ];
        let attempt = Attempt {
            candidate: proposed.candidate(),
            base: Some(&self.base),
            metadata: &object(scores.map(|(name, value)| (name, Some(JsonValue::Number(value))))),
            discovery_version: engine::version(),
            rust_request: Some(&JsonValue::Object(rust_request(change)?)),
        };
        let entry = record(cache, &attempt, Timestamp::now())?;
        if let Some(entry) = &entry {
            let Self { cycle, base, .. } = self;
            cycle.index.file(cycle.index_size, base, change, entry)?;
        }
        Ok(entry)
    }

    fn prune(&self) -> Result<(), Error> {
        let Some(limits) = &self.cycle.cache_limits else {
            return Ok(());
        };
        let now = SystemTime::now();
        if let Some(cache) = &self.cycle.success_cache {
            let left = prune_cache(cache, limits.successes, limits.ttl, now)?;
            self.log_cache("Success cache", &left);
            let evicted = success_cache::prune_archive(cache, limits.archive_ttl, now)?;
            if evicted > 0 {
                self.say_of_cache(format!("Obsolete: evicted {evicted} archived entries"));
            }
        }
        if let Some(cache) = &self.cycle.failure_cache {
            let left = prune_cache(cache, limits.failures, limits.ttl, now)?;
            self.log_cache("Failure cache", &left);
        }
        Ok(())
    }

    fn log_cache(&self, name: &str, left: &CacheStatistics) {
        if left.entry_count == 0 && left.evicted_count == 0 {
            return;
        }
        let megabytes = to_fixed(left.total_bytes as f64 / (1024.0 * 1024.0), 2);
        let evicted = match left.evicted_count {
            0 => String::new(),
            evicted => format!(", evicted {evicted}"),
        };
        let entries = left.entry_count;
        self.say_of_cache(format!(
            "{name}: {entries} entries ({megabytes} MB){evicted}"
        ));
    }

    fn say_of_cache(&self, text: String) {
        let text = format!("[DiscoveryCache] {text}");
        self.control.journal.say(Level::Info, text);
    }
}
