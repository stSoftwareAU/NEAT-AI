//! The environment variables that settle options the caller left out.

use std::collections::BTreeMap;

use super::value::parse_number;
use crate::js_text::trim;

/// The largest whole number that a JavaScript number holds exactly.
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// The environment variables of the process, or those of them that matter.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Environment(BTreeMap<String, String>);

impl Environment {
    /// The variables of this process.
    pub fn of_process() -> Self {
        std::env::vars().collect()
    }

    /// A variable that says something. Blank says nothing.
    pub(crate) fn text(&self, name: &str) -> Option<&str> {
        let text = self.0.get(name)?;
        (!trim(text).is_empty()).then_some(text.as_str())
    }

    /// A variable that holds a number. What is no number gives NaN.
    pub(crate) fn number(&self, name: &str) -> Option<f64> {
        let text = self.text(name)?;
        Some(parse_number(text).unwrap_or(f64::NAN))
    }

    /// A variable that holds a whole number above zero.
    fn megabytes(&self, name: &str) -> Option<f64> {
        let megabytes = self.text(name).and_then(parse_number)?;
        (megabytes.is_finite() && megabytes.fract() == 0.0 && megabytes > 0.0).then_some(megabytes)
    }

    /// The megabytes that all workers may use together, and that one takes.
    /// The second means nothing without the first.
    pub(super) fn worker_memory(&self) -> Option<(f64, Option<f64>)> {
        let all = self.megabytes("DISCOVERY_WORKER_ENVELOPE_MB")?;
        let one = self
            .megabytes("DISCOVERY_PER_WORKER_HEAP_CAP_MB")
            .or_else(|| self.megabytes("DISCOVERY_HEAP_SIZE_MB"));
        Some((all, one))
    }

    /// The megabytes that discovery's analysis may use, and a warning when the
    /// variable is set and makes no sense.
    pub(super) fn analysis_budget(&self) -> (Option<u64>, Option<String>) {
        const NAME: &str = "DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB";
        let Some(text) = self.text(NAME) else {
            return (None, None);
        };
        match self.megabytes(NAME) {
            Some(budget) if budget <= MAX_SAFE_INTEGER => (Some(budget as u64), None),
            _ => {
                let warning = format!(
                    "[NEAT-AI] Ignoring {NAME}=\"{text}\": expected a positive integer of \
                     megabytes — no analysis memory budget will be sent to Discovery."
                );
                (None, Some(warning))
            }
        }
    }
}

impl FromIterator<(String, String)> for Environment {
    fn from_iter<I: IntoIterator<Item = (String, String)>>(variables: I) -> Self {
        Self(variables.into_iter().collect())
    }
}
