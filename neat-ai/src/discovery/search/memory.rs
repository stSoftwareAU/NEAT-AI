//! How much memory a search may use, and when there is too little left.

use neat_ai_discovery::ffi;

use super::journal::Journal;
use crate::discovery::log::Level::Warn;
use crate::js_text::to_fixed;

const MEGABYTE: f64 = 1024.0 * 1024.0;

/// What the memory of the process may come to. Sizes are in bytes.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Limits {
    /// Whether to stop when memory is short.
    pub enabled: bool,
    /// The part of the host's heap that is a reason to worry.
    pub warning: f64,
    /// The part of the host's heap that is too much.
    pub critical: f64,
    /// What the process may hold in all. 0 is no limit. With one, a full heap
    /// alone is no reason to stop.
    pub process: f64,
    /// What an analysis may use, in megabytes. 0 is no limit of its own.
    pub analysis_mb: f64,
}

/// What the process holds, as the program that hosts the search sees it. Sizes
/// are in bytes, and 0 when nobody knows.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Usage {
    /// The part of the heap that is in use.
    pub heap_used: f64,
    /// The heap.
    pub heap: f64,
    /// What the heap may grow to.
    pub heap_limit: f64,
    /// All that the process holds.
    pub resident: f64,
    /// What objects on the heap hold outside it.
    pub external: f64,
    /// The memory of the machine.
    pub machine: f64,
}

impl Usage {
    fn heap_part(&self) -> f64 {
        if self.heap_limit > 0.0 {
            self.heap_used / self.heap_limit
        } else {
            0.0
        }
    }

    /// How full the heap is, in percent, for the log.
    pub(super) fn heap_percent(&self) -> String {
        to_fixed(self.heap_part() * 100.0, 0)
    }
}

impl Limits {
    fn pressure(&self, usage: &Usage) -> &'static str {
        let part = usage.heap_part();
        if usage.heap_limit > 0.0 && part >= self.critical {
            "critical"
        } else if usage.heap_limit > 0.0 && part >= self.warning {
            "warning"
        } else {
            "normal"
        }
    }

    /// Whether to stop here. A full heap is fine as long as the process is known
    /// to hold no more than it may.
    pub(super) fn is_short(&self, usage: &Usage) -> bool {
        let within = self.process > 0.0 && usage.resident > 0.0 && usage.resident <= self.process;
        self.enabled && self.pressure(usage) == "critical" && !within
    }

    /// Whether to stop an analysis that is running. `child` is what the GPU
    /// process holds, which is not in `usage`.
    fn stops_analysis(&self, usage: &Usage, child: f64) -> bool {
        let over = |held: f64| self.process > 0.0 && held > self.process;
        self.enabled && (over(usage.resident) || over(child) || self.is_short(usage))
    }

    /// What an analysis may use, in whole megabytes. `None` is no limit.
    pub(super) fn for_analysis(&self, usage: &Usage, journal: &Journal) -> Option<f64> {
        let limits = [self.analysis_mb, self.process / MEGABYTE];
        let limits = limits.into_iter().filter(|&limit| limit > 0.0);
        let limit = limits.map(f64::floor).reduce(f64::min)?;
        let machine = (usage.machine / MEGABYTE).floor();
        if usage.machine > 0.0 && limit > machine {
            journal.say(
                Warn,
                format!(
                    "[DiscoveryMemory] Clamping analysis budget from {limit}MB to host-reported {machine}MB (never trust a budget larger than the host)"
                ),
            );
            return Some(machine).filter(|&machine| machine > 0.0);
        }
        Some(limit).filter(|&limit| limit > 0.0)
    }
}

/// Stops the analysis that is running if memory is short. Says whether it did.
pub(super) fn relieve(limits: &Limits, usage: Usage, journal: &Journal) -> bool {
    let child = ffi::discovery_gpu_child_memory_usage_bytes() as f64;
    let resident = if usage.resident > 0.0 {
        usage.resident + child
    } else {
        0.0
    };
    let usage = Usage { resident, ..usage };
    if !limits.stops_analysis(&usage, child) {
        return false;
    }
    journal.say(
        Warn,
        format!(
            "[DiscoveryMemory] Host memory pressure ({}) — cancelled in-flight discovery analysis [{} {}]",
            limits.pressure(&usage),
            heap(&usage),
            discovery(),
        ),
    );
    ffi::cancel_analysis_memory_pressure();
    true
}

/// What is in use, for the log.
pub(super) fn describe(usage: &Usage) -> String {
    let external = megabytes(usage.external);
    format!("{} external={external} {}", heap(usage), discovery())
}

fn heap(usage: &Usage) -> String {
    let [used, heap, resident] = [usage.heap_used, usage.heap, usage.resident].map(megabytes);
    format!("heap={used}/{heap} rss={resident}")
}

fn discovery() -> String {
    let bytes = ffi::discovery_memory_usage_bytes() as f64;
    format!("discovery={}", megabytes(bytes))
}

fn megabytes(bytes: f64) -> String {
    format!("{}MB", to_fixed(bytes / MEGABYTE, 0))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: Limits = Limits {
        enabled: true,
        warning: 0.7,
        critical: 0.85,
        process: 0.0,
        analysis_mb: 0.0,
    };

    fn usage(heap_used: f64, resident: f64) -> Usage {
        Usage {
            heap_used,
            heap: 100.0,
            heap_limit: 100.0,
            resident,
            ..Usage::default()
        }
    }

    #[test]
    fn a_heap_is_too_full_from_the_critical_part_on() {
        assert!(!LIMITS.is_short(&usage(84.9, 0.0)));
        assert!(LIMITS.is_short(&usage(85.0, 0.0)));
        assert!(!LIMITS.is_short(&Usage::default()));
        let pressure = |used| LIMITS.pressure(&usage(used, 0.0));
        assert_eq!(
            [69.0, 70.0, 85.0].map(pressure),
            ["normal", "warning", "critical"]
        );
        let limits = Limits {
            enabled: false,
            ..LIMITS
        };
        assert!(!limits.is_short(&usage(100.0, 0.0)));
    }

    #[test]
    fn a_full_heap_is_fine_in_a_process_that_holds_no_more_than_it_may() {
        let limits = Limits {
            process: 500.0,
            ..LIMITS
        };
        assert!(!limits.is_short(&usage(90.0, 500.0)));
        assert!(limits.is_short(&usage(90.0, 501.0)));
        assert!(
            limits.is_short(&usage(90.0, 0.0)),
            "nobody knows what it holds"
        );
        assert!(
            !limits.is_short(&usage(10.0, 501.0)),
            "that takes a full heap"
        );
    }

    #[test]
    fn an_analysis_stops_when_the_process_or_its_child_holds_too_much() {
        let limits = Limits {
            process: 500.0,
            ..LIMITS
        };
        assert!(!limits.stops_analysis(&usage(10.0, 500.0), 500.0));
        assert!(limits.stops_analysis(&usage(10.0, 501.0), 0.0));
        assert!(limits.stops_analysis(&usage(10.0, 0.0), 501.0));
        assert!(LIMITS.stops_analysis(&usage(90.0, 0.0), 0.0));
        assert!(!LIMITS.stops_analysis(&usage(10.0, 1e12), 1e12));
        let limits = Limits {
            enabled: false,
            ..limits
        };
        assert!(!limits.stops_analysis(&usage(90.0, 501.0), 501.0));
    }

    #[test]
    fn an_analysis_gets_the_least_of_what_is_allowed() {
        let journal = Journal::default();
        let given = |analysis_mb, process, machine| {
            let limits = Limits {
                process: process * MEGABYTE,
                analysis_mb,
                ..LIMITS
            };
            let machine = machine * MEGABYTE;
            limits.for_analysis(
                &Usage {
                    machine,
                    ..Usage::default()
                },
                &journal,
            )
        };
        assert_eq!(given(0.0, 0.0, 100.0), None);
        assert_eq!(given(50.9, 0.0, 100.0), Some(50.0));
        assert_eq!(given(50.0, 20.5, 100.0), Some(20.0));
        assert_eq!(given(0.5, 0.0, 100.0), None);
        assert_eq!(given(500.0, 0.0, 0.0), Some(500.0));
        assert!(journal.take().lines.is_empty());
        assert_eq!(given(500.0, 0.0, 100.0), Some(100.0));
        assert_eq!(
            journal.take().lines[0].text,
            "[DiscoveryMemory] Clamping analysis budget from 500MB to host-reported 100MB (never trust a budget larger than the host)"
        );
    }
}
