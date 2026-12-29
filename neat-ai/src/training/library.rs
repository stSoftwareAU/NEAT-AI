//! Negotiation against a loaded trainer's advertised capabilities.

/// The library facts supplied by the host that loaded it.
#[derive(Debug, Clone, Copy)]
pub struct Capabilities<'a> {
    /// Cost names advertised by the engine.
    pub costs: &'a [&'a str],
    /// Costs that support output weights.
    pub weighted_costs: &'a [&'a str],
    /// Whether frozen parameters remain bit-identical.
    pub frozen: bool,
    /// Whether variational v1 supports ordinary training.
    pub ordinary: bool,
    /// Whether outputWeights is advertised at all.
    pub output_weights: bool,
}

/// The requested behaviour that depends on library capabilities.
#[derive(Debug, Clone, Copy)]
pub struct Request<'a> {
    /// The cost name, already checked against the supported built-in costs.
    pub cost: &'a str,
    /// The first frozen part, when present.
    pub frozen: Option<&'a str>,
    /// The minimum engine version for frozen values, for the diagnostic.
    pub frozen_min_version: &'a str,
    /// An explicitly requested trainer mode.
    pub trainer: Option<&'a str>,
    /// Whether output weights were supplied.
    pub output_weights: bool,
}

/// The first capability refusal, with its stable reason and diagnostic.
pub fn refusal(request: Request<'_>, library: Capabilities<'_>) -> Option<(&'static str, String)> {
    let cost = request.cost;
    let costs = library.costs;
    let weighted = library.weighted_costs;
    let frozen_supported = library.frozen;
    let ordinary = library.ordinary;
    let frozen = request.frozen;
    if let Some(part) = frozen.filter(|_| !frozen_supported) {
        Some((
            "FROZEN",
            format!(
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library would move the values of a frozen {part}. Update NEAT-AI-Backpropagation to {} or later.",
                request.frozen_min_version
            ),
        ))
    } else if cost != "MSE" && !costs.contains(&cost) {
        let advertised = if costs.is_empty() {
            "no cost capability".to_string()
        } else {
            costs.join(", ")
        };
        Some((
            "COST",
            format!(
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library cannot measure cost {cost} (it advertises {advertised}). Update NEAT-AI-Backpropagation to a release with the cost capability."
            ),
        ))
    } else if request
        .trainer
        .is_some_and(|t| t != "ordinary" || !ordinary)
    {
        Some(("VARIATIONAL", "trainDir trainer must be ordinary and requires the variational capability listing ordinary; update NEAT-AI-Backpropagation.".to_string()))
    } else if request.output_weights && !weighted.contains(&cost) {
        let advertised = if !library.output_weights {
            "it advertises no outputWeights capability".to_string()
        } else {
            format!(
                "it weights only {}",
                if weighted.is_empty() {
                    "no cost".to_string()
                } else {
                    weighted.join(", ")
                }
            )
        };
        Some((
            "OUTPUT_WEIGHTS",
            format!(
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library cannot apply outputWeights with cost {cost} ({advertised}). Update NEAT-AI-Backpropagation to a release with the outputWeights capability."
            ),
        ))
    } else {
        None
    }
}
