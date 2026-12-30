//! A species that has stopped improving gives its places to the others.

use std::cmp::Reverse;
use std::collections::HashMap;

use super::Genus;
use crate::options::SpeciesStagnation;

/// What a species may still do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    /// It keeps its places.
    Active,
    /// It keeps half of them.
    Halted,
    /// It gets none.
    Extinct,
}

/// How each species has done over the generations of a run.
#[derive(Debug, Default)]
pub struct History(HashMap<String, Record>);

#[derive(Debug, Clone, Copy)]
struct Record {
    best: f64,
    /// Generations since it was reached.
    since: u64,
}

impl History {
    /// Takes in a generation, measured. A species that is no longer there is
    /// forgotten. One with no finite score stays as it was.
    pub fn follow(&mut self, genus: &Genus) {
        let before = std::mem::take(&mut self.0);
        for species in genus.species() {
            let best = species.statistics.best;
            let record = match before.get(&species.key).copied() {
                record if !best.is_finite() => record,
                Some(record) if best <= record.best => Some(Record {
                    since: record.since + 1,
                    ..record
                }),
                _ => Some(Record { best, since: 0 }),
            };
            if let Some(record) = record {
                self.0.insert(species.key.clone(), record);
            }
        }
    }

    /// Where the species `key` stands.
    pub fn standing(&self, key: &str, windows: &SpeciesStagnation) -> Standing {
        let since = self.0.get(key).map_or(0, |record| record.since);
        if !windows.enabled {
            Standing::Active
        } else if since >= windows.extinction_window {
            Standing::Extinct
        } else if since >= windows.halt_window {
            Standing::Halted
        } else {
            Standing::Active
        }
    }

    /// The `places` of each species, by its key, once those that no longer improve
    /// have given theirs up. The others share them by what they have. When every
    /// species has halted they share among themselves, and when all are extinct
    /// the largest gets everything. The number of places stays the same.
    pub fn share(&self, places: &mut [(String, u64)], windows: &SpeciesStagnation) {
        let standings: Vec<_> = places
            .iter()
            .map(|(key, _)| self.standing(key, windows))
            .collect();
        let largest = (0..places.len()).min_by_key(|&at| Reverse(places[at].1));
        let mut freed = 0;
        for ((_, places), standing) in places.iter_mut().zip(&standings) {
            let kept = match standing {
                Standing::Active => *places,
                Standing::Halted => *places / 2,
                Standing::Extinct => 0,
            };
            freed += *places - kept;
            *places = kept;
        }
        let those = |standing| -> Vec<_> {
            let all = 0..places.len();
            all.filter(|&at| standings[at] == standing).collect()
        };
        let mut heirs = those(Standing::Active);
        if heirs.is_empty() {
            heirs = those(Standing::Halted);
        }
        if heirs.is_empty() {
            heirs.extend(largest);
        }
        if freed == 0 || heirs.is_empty() {
            return;
        }
        let held: u64 = heirs.iter().map(|&at| places[at].1).sum();
        // The part of the freed places that each heir is due.
        let due = |at: usize| match held {
            0 => (freed / heirs.len() as u64) as f64,
            _ => places[at].1 as f64 / held as f64 * freed as f64,
        };
        let mut shares: Vec<_> = heirs.iter().map(|&at| (at, due(at))).collect();
        let whole: u64 = shares.iter().map(|&(_, due)| due as u64).sum();
        // What is left over goes to those who miss the most, one each.
        shares.sort_by(|&(a, x), &(b, y)| {
            let missed = y.fract().total_cmp(&x.fract());
            missed.then_with(|| places[a].0.cmp(&places[b].0))
        });
        let mut left = freed.saturating_sub(whole);
        for (at, due) in shares {
            let extra = left.min(1);
            left -= extra;
            places[at].1 += due as u64 + extra;
        }
    }
}

#[cfg(test)]
mod tests;
