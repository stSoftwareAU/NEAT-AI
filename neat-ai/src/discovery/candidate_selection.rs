//! Which of the proposed changes to try.
//!
//! Trying one means scoring a creature on the whole dataset, so there are only
//! so many slots. Changes that failed before are left out, each kind of change
//! gets its minimum, and the slots left over are drawn by lot, weighted by what
//! each change is expected to gain. Removals have slots of their own.

use std::cmp::Ordering;
use std::collections::HashSet;

use neat_core::{JsonObject, JsonValue};

use super::cache_key::{change_type, removed_neuron};
use crate::Error;
use crate::js_text::to_exponential;

/// How little a removal matters when its description doesn't say.
const UNKNOWN_IMPACT: f64 = 1e-10;

/// The fewest removals to draw from, however few are wanted.
const SMALLEST_REMOVAL_POOL: usize = 10;

/// A change that discovery proposes.
#[derive(Debug, Clone, Copy)]
pub struct Proposal<'a> {
    /// What to change: `type`, `description`, `expectedErrorReduction` and the
    /// details of that type.
    pub change: &'a JsonObject,
    /// Whether the failure cache holds it.
    pub failed_before: bool,
}

impl Proposal<'_> {
    /// How much error the change is expected to remove. Zero when that is not
    /// known or not a finite number.
    fn expected(&self) -> f64 {
        let expected = self.change.get("expectedErrorReduction");
        let expected = expected.and_then(JsonValue::as_number);
        expected
            .filter(|expected| expected.is_finite())
            .unwrap_or(0.0)
    }

    /// How much the neuron to remove does, which only the description says.
    fn impact(&self) -> f64 {
        let description = self.change.get("description").and_then(JsonValue::as_str);
        description
            .and_then(described_impact)
            .unwrap_or(UNKNOWN_IMPACT)
    }

    fn removes_any_of(&self, neurons: &HashSet<String>) -> bool {
        let neuron = removed_neuron(self.change).and_then(JsonValue::as_str);
        neuron.is_some_and(|neuron| neurons.contains(neuron))
    }
}

/// How many changes to try, and which to prefer.
#[derive(Debug, Clone, Copy, Default)]
pub struct Rules<'a> {
    /// The threads that will score the creatures. There are two slots for each,
    /// or one for each kind of change if that is more.
    pub threads: usize,
    /// The fewest `add-neurons` changes to try, if there are that many.
    pub add_neurons: usize,
    /// The fewest `add-synapses` changes to try, if there are that many.
    pub add_synapses: usize,
    /// The fewest `change-squash` changes to try, if there are that many.
    pub change_squash: usize,
    /// How many removals to try, on top of the other slots.
    pub removals: usize,
    /// Whether to try the best of the changes that failed before again, one for
    /// each thread. For a creature that nothing new has improved for a while.
    pub retry_failures: bool,
    /// The neurons whose removal worked before, if that is known. The others
    /// are tried first.
    pub successful_removals: Option<&'a HashSet<String>>,
}

impl Rules<'_> {
    fn minimum(&self, change_type: &str) -> usize {
        match change_type {
            "add-neurons" => self.add_neurons,
            "add-synapses" => self.add_synapses,
            "change-squash" => self.change_squash,
            // Several edits that only work together. They are rare, and
            // promising when they come.
            "coordinated-structural" => 1,
            _ => 0,
        }
    }
}

/// What [`select`] decided. The numbers are places in the list it was given.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Selection {
    /// The changes to try, in order.
    pub selected: Vec<usize>,
    /// The changes there was no slot for. Those that failed before are not here.
    pub skipped: Vec<usize>,
    /// What to tell someone who reads the log.
    pub lines: Vec<String>,
}

/// Chooses which of `proposals` to try.
///
/// `random` answers the next random number, from 0 up to but not including 1.
/// It is asked at most once for each proposal.
pub fn select(
    proposals: &[Proposal],
    rules: &Rules,
    random: &mut dyn FnMut() -> f64,
) -> Result<Selection, Error> {
    let types = proposals
        .iter()
        .map(|proposal| change_type(proposal.change));
    let types = types.collect::<Result<Vec<_>, _>>()?;
    let mut selection = Selection::default();

    let retried = retried(proposals, rules);
    let is_new = |at: &usize| !proposals[*at].failed_before || retried.contains(at);
    let (new, failed): (Vec<_>, Vec<_>) = (0..proposals.len()).partition(is_new);
    let (removals, others): (Vec<_>, Vec<_>) =
        new.into_iter().partition(|&at| is_removal(types[at]));

    selection.lines.extend(failed_line(&failed, &types));
    if !retried.is_empty() {
        selection.lines.push(format!(
            "failure-cache bypass: {} candidates re-evaluated (drought escalation)",
            retried.len()
        ));
    }
    select_others(proposals, &types, &others, rules, random, &mut selection);
    select_removals(proposals, &removals, rules, random, &mut selection);
    Ok(selection)
}

/// The changes that failed before and are to be tried again all the same.
fn retried(proposals: &[Proposal], rules: &Rules) -> Vec<usize> {
    if !rules.retry_failures {
        return Vec::new();
    }
    let failed = (0..proposals.len()).filter(|&at| proposals[at].failed_before);
    let mut failed: Vec<usize> = failed.collect();
    failed.sort_by(|&a, &b| descending(proposals[a].expected(), proposals[b].expected()));
    failed.truncate(rules.threads.max(1));
    failed
}

fn is_removal(change_type: &str) -> bool {
    matches!(
        change_type,
        "remove-low-impact" | "remove-neuron" | "remove-synapse" | "cache-informed-removal"
    )
}

/// Fills the slots that are not for removals.
fn select_others(
    proposals: &[Proposal],
    types: &[&str],
    others: &[usize],
    rules: &Rules,
    random: &mut dyn FnMut() -> f64,
    selection: &mut Selection,
) {
    let mut kinds = by_type(others, types);
    let mut selected = Vec::new();
    let mut left = Vec::new();
    for (kind, list) in &mut kinds {
        // Ties keep their order: a combined change comes before its parts.
        list.sort_by(|&a, &b| descending(proposals[a].expected(), proposals[b].expected()));
        let (first, rest) = list.split_at(rules.minimum(kind).min(list.len()));
        selected.extend(first);
        left.extend(rest);
    }

    let slots = (2 * rules.threads).max(kinds.len());
    let weight = |at: usize| proposals[at].expected().max(0.0);
    let mut pool: Vec<_> = left.iter().map(|&at| (at, weight(at))).collect();
    pool.sort_by(|a, b| descending(a.1, b.1));
    for _ in selected.len()..slots {
        if pool.is_empty() {
            break;
        }
        selected.push(draw(&mut pool, random));
    }

    left.retain(|at| !selected.contains(at));
    selection.skipped.extend(left);
    if !kinds.is_empty() {
        let shares = kinds.iter().map(|(kind, list)| {
            let count = list.iter().filter(|at| selected.contains(at)).count();
            format!("{kind}: {count}/{}", list.len())
        });
        let shares = shares.collect::<Vec<_>>().join(", ");
        selection
            .lines
            .push(format!("Category diversity: {shares}"));
    }
    selection.selected.extend(selected);
}

/// Takes one out of `pool`, each as likely as its weight says, or all as likely
/// when none has a weight.
fn draw(pool: &mut Vec<(usize, f64)>, random: &mut dyn FnMut() -> f64) -> usize {
    let total: f64 = pool.iter().map(|(_, weight)| weight).sum();
    let chosen = if total > 0.0 {
        let drawn = random() * total;
        let mut running = 0.0;
        let weighted = pool.iter().take_while(|(_, weight)| *weight > 0.0);
        // Rounding can leave the sum just short of what was drawn.
        let last = weighted.clone().count() - 1;
        weighted
            .map(|(_, weight)| {
                running += weight;
                running
            })
            .position(|running| drawn <= running)
            .unwrap_or(last)
    } else {
        below(pool.len(), random)
    };
    pool.remove(chosen).0
}

/// Draws removals from those that matter least.
fn select_removals(
    proposals: &[Proposal],
    removals: &[usize],
    rules: &Rules,
    random: &mut dyn FnMut() -> f64,
    selection: &mut Selection,
) {
    let wanted = rules.removals.min(removals.len());
    if wanted == 0 {
        return;
    }
    let is_known = |at: usize| {
        let neurons = rules.successful_removals;
        neurons.is_some_and(|neurons| proposals[at].removes_any_of(neurons))
    };
    let (known, untried) = if wanted == removals.len() {
        selection.selected.extend(removals);
        removals.iter().partition(|&&at| is_known(at))
    } else {
        draw_removals(proposals, removals, wanted, is_known, random, selection)
    };
    if rules.successful_removals.is_some() {
        selection.lines.push(format!(
            "Removal candidates: {} novel, {} already-successful (deprioritised)",
            untried.len(),
            known.len()
        ));
    }
}

/// Draws `wanted` of `removals`, and answers with what it drew from: the ones
/// that worked before, and the rest.
fn draw_removals(
    proposals: &[Proposal],
    removals: &[usize],
    wanted: usize,
    is_known: impl Fn(usize) -> bool,
    random: &mut dyn FnMut() -> f64,
    selection: &mut Selection,
) -> (Vec<usize>, Vec<usize>) {
    let impact = |at: usize| proposals[at].impact();
    let mut ranked = removals.to_vec();
    ranked.sort_by(|&a, &b| descending(impact(b), impact(a)));

    let size = SMALLEST_REMOVAL_POOL.max(3 * wanted).min(ranked.len());
    let pool = &ranked[..size];
    let (mut known, mut untried): (Vec<_>, Vec<_>) = pool.iter().partition(|&&at| is_known(at));
    shuffle(&mut untried, random);
    shuffle(&mut known, random);
    let chosen: Vec<_> = untried.iter().chain(&known).take(wanted).copied().collect();

    let impacts = |list: &[usize]| {
        let texts = list.iter().map(|&at| to_exponential(impact(at), 2));
        texts.collect::<Vec<_>>().join(", ")
    };
    selection.lines.extend([
        format!(
            "Top {size} lowest-impact removal candidates pool: [{}]",
            impacts(pool)
        ),
        format!(
            "✓ Selected {wanted} removal from top {size}: [{}]",
            impacts(&chosen)
        ),
    ]);
    ranked.retain(|at| !chosen.contains(at));
    selection.skipped.extend(ranked);
    selection.selected.extend(chosen);
    (known, untried)
}

/// Says how many changes were left out because they failed before.
fn failed_line(failed: &[usize], types: &[&str]) -> Option<String> {
    let (removals, others): (Vec<_>, Vec<_>) =
        failed.iter().partition(|&&at| is_removal(types[at]));
    let mut parts = Vec::new();
    if !removals.is_empty() {
        parts.push(format!("{} removal", removals.len()));
    }
    for (kind, list) in by_type(&others, types) {
        parts.push(format!("{} {kind} {}", list.len(), candidates(list.len())));
    }
    (!failed.is_empty()).then(|| {
        format!(
            "⏭️ Skipped {} {} due to previous failure: {}",
            failed.len(),
            candidates(failed.len()),
            parts.join(", ")
        )
    })
}

fn candidates(count: usize) -> &'static str {
    if count == 1 {
        "candidate"
    } else {
        "candidates"
    }
}

/// Groups `places` by the type of change there, in the order the types come in.
fn by_type<'a>(places: &[usize], types: &[&'a str]) -> Vec<(&'a str, Vec<usize>)> {
    let mut groups: Vec<(&str, Vec<usize>)> = Vec::new();
    for &at in places {
        match groups.iter_mut().find(|(kind, _)| *kind == types[at]) {
            Some((_, group)) => group.push(at),
            None => groups.push((types[at], vec![at])),
        }
    }
    groups
}

/// Orders the larger number first. Neither is ever NaN.
fn descending(a: f64, b: f64) -> Ordering {
    b.partial_cmp(&a).unwrap_or(Ordering::Equal)
}

fn shuffle(places: &mut [usize], random: &mut dyn FnMut() -> f64) {
    for last in (1..places.len()).rev() {
        places.swap(last, below(last + 1, random));
    }
}

/// Draws a whole number below `end`.
fn below(end: usize, random: &mut dyn FnMut() -> f64) -> usize {
    ((random() * end as f64) as usize).min(end - 1)
}

/// The number after `impact:` in `description`, if there is one.
fn described_impact(description: &str) -> Option<f64> {
    const LABEL: &str = "impact:";
    let description = description.to_ascii_lowercase();
    let number = description.match_indices(LABEL).find_map(|(at, _)| {
        let rest = description[at + LABEL.len()..].trim_start();
        let is_part = |c: char| c.is_ascii_digit() || ".e+-".contains(c);
        let end = rest.find(|c| !is_part(c)).unwrap_or(rest.len());
        (end > 0).then(|| &rest[..end])
    })?;
    // Only the start has to be a number, as in `1.5.`.
    let starts = (1..=number.len()).rev().map(|end| &number[..end]);
    let mut numbers = starts.filter_map(|start| start.parse().ok());
    numbers.find(|number: &f64| number.is_finite())
}
