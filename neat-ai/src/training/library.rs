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

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: Request<'static> = Request {
        cost: "MSE",
        frozen: None,
        frozen_min_version: "0.1.70",
        trainer: None,
        output_weights: false,
    };

    const BARE: Capabilities<'static> = Capabilities {
        costs: &[],
        weighted_costs: &[],
        frozen: false,
        ordinary: false,
        output_weights: false,
    };

    const CAPABLE: Capabilities<'static> = Capabilities {
        costs: &["MSE", "MAE", "RMSE"],
        weighted_costs: &["MSE", "RMSE"],
        frozen: true,
        ordinary: true,
        output_weights: true,
    };

    fn check(request: Request<'_>, library: Capabilities<'_>, reason: &str, message: &str) {
        let expected = Some((reason, message.to_string()));
        let found = refusal(request, library);
        let found = found
            .as_ref()
            .map(|(reason, message)| (*reason, message.clone()));
        assert_eq!(found, expected, "{request:?} {library:?}");
    }

    #[test]
    fn a_frozen_part_needs_a_library_that_keeps_it() {
        for (part, message) in [
            (
                "neuron",
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library would move the values of a frozen neuron. Update NEAT-AI-Backpropagation to 0.1.70 or later.",
            ),
            (
                "synapse",
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library would move the values of a frozen synapse. Update NEAT-AI-Backpropagation to 0.1.70 or later.",
            ),
        ] {
            let request = Request {
                frozen: Some(part),
                ..PLAIN
            };
            check(request, BARE, "FROZEN", message);
        }
    }

    #[test]
    fn a_cost_the_library_does_not_advertise_is_refused() {
        let none: &[&str] = &[];
        let some: &[&str] = &["MSE", "MAE"];
        for (cost, costs, message) in [
            (
                "MAE",
                none,
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library cannot measure cost MAE (it advertises no cost capability). Update NEAT-AI-Backpropagation to a release with the cost capability.",
            ),
            (
                "RMSE",
                some,
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library cannot measure cost RMSE (it advertises MSE, MAE). Update NEAT-AI-Backpropagation to a release with the cost capability.",
            ),
        ] {
            let request = Request { cost, ..PLAIN };
            let library = Capabilities { costs, ..BARE };
            check(request, library, "COST", message);
        }
    }

    #[test]
    fn only_the_ordinary_trainer_can_be_asked_for_by_name() {
        for (trainer, ordinary) in [("ordinary", false), ("variational", true)] {
            let request = Request {
                trainer: Some(trainer),
                ..PLAIN
            };
            let library = Capabilities { ordinary, ..BARE };
            check(
                request,
                library,
                "VARIATIONAL",
                "trainDir trainer must be ordinary and requires the variational capability listing ordinary; update NEAT-AI-Backpropagation.",
            );
        }
    }

    #[test]
    fn output_weights_need_a_cost_that_takes_them() {
        let none: &[&str] = &[];
        let mse: &[&str] = &["MSE"];
        for (cost, output_weights, weighted_costs, message) in [
            (
                "MSE",
                false,
                none,
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library cannot apply outputWeights with cost MSE (it advertises no outputWeights capability). Update NEAT-AI-Backpropagation to a release with the outputWeights capability.",
            ),
            (
                "MSE",
                true,
                none,
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library cannot apply outputWeights with cost MSE (it weights only no cost). Update NEAT-AI-Backpropagation to a release with the outputWeights capability.",
            ),
            (
                "RMSE",
                true,
                mse,
                "trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library cannot apply outputWeights with cost RMSE (it weights only MSE). Update NEAT-AI-Backpropagation to a release with the outputWeights capability.",
            ),
        ] {
            let request = Request {
                cost,
                output_weights: true,
                ..PLAIN
            };
            let library = Capabilities {
                costs: &["RMSE"],
                weighted_costs,
                output_weights,
                ..BARE
            };
            check(request, library, "OUTPUT_WEIGHTS", message);
        }
    }

    #[test]
    fn the_first_refusal_wins() {
        let mut request = Request {
            cost: "MAE",
            frozen: Some("neuron"),
            trainer: Some("other"),
            output_weights: true,
            ..PLAIN
        };
        let mut library = BARE;
        let reason = |request, library| refusal(request, library).map(|(reason, _)| reason);
        assert_eq!(reason(request, library), Some("FROZEN"));
        request.frozen = None;
        assert_eq!(reason(request, library), Some("COST"));
        library.costs = &["MAE"];
        assert_eq!(reason(request, library), Some("VARIATIONAL"));
        request.trainer = None;
        assert_eq!(reason(request, library), Some("OUTPUT_WEIGHTS"));
        request.output_weights = false;
        assert_eq!(reason(request, library), None);
    }

    #[test]
    fn what_the_library_can_do_is_accepted() {
        let everything = Request {
            cost: "RMSE",
            frozen: Some("synapse"),
            trainer: Some("ordinary"),
            output_weights: true,
            ..PLAIN
        };
        let frozen = Request {
            frozen: Some("neuron"),
            ..PLAIN
        };
        let keeps = Capabilities {
            frozen: true,
            ..BARE
        };
        for (request, library) in [(everything, CAPABLE), (PLAIN, BARE), (frozen, keeps)] {
            assert_eq!(refusal(request, library), None, "{request:?} {library:?}");
        }
    }
}
