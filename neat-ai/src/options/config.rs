//! Every setting of an evolution run, with its default and its limits.
//!
//! `docs/EVOLVE_OPTIONS.md` is the same list as a table.

use std::collections::BTreeMap;

use neat_core::cost::OTHER_COST_NAME;
use neat_core::js_json::JsonValue;
use neat_core::{CostKind, OutputWeightsError, TaskDescriptor, validate_output_weights};

use super::Host;
use super::rules::{
    Rule, ToJson, count, fraction, list, number, options, sample_rate, settled, switch, text,
    truthy, truthy_or_null, unless_false,
};
use super::scorer::RustScorer;
use super::value::Value;
use crate::Error;
use crate::error::Refusal;
use crate::js_text::trim;

/// What is worked out before the table is read, because other settings hang on
/// it.
pub(super) struct Settled<'a> {
    /// Everything the caller gave.
    pub given: &'a Value,
    pub host: &'a Host,
    pub selection: String,
    pub squash_budget: SquashBudget,
    pub threads: u64,
    pub worker_thread_cap: WorkerThreadCap,
    pub population_size: u64,
    pub cost_name: String,
    /// Where `globalBreedingRate` lands when nothing is asked for.
    pub breeding_draw: f64,
    /// Megabytes that the environment allows discovery's analysis.
    pub analysis_budget: Option<u64>,
}

impl Settled<'_> {
    /// One training session for every five creatures. A cost that nobody knows
    /// has no trainer, so it gets one session to find that out.
    fn train_per_gen(&self) -> u64 {
        if TaskDescriptor::from_cost_name(&self.cost_name).cost_name == OTHER_COST_NAME {
            return 1;
        }
        let fifth = (self.population_size as f64 * 0.2 + 0.5).floor() as u64;
        fifth.max(1).min(self.population_size)
    }

    /// Where a cache called `name` lives when it has no folder of its own.
    fn cache_folder(&self, option: &'static str, name: &str) -> Result<Option<String>, Error> {
        let own = text(option)(self.given.get(option))?;
        if let Some(own) = own.filter(|own| !own.is_empty()) {
            return Ok(Some(own));
        }
        let base = folder("discoveryCacheDir")(self.given.get("discoveryCacheDir"))?;
        Ok(base.map(|base| format!("{base}/{name}")))
    }
}

/// The path of a folder, without the spaces around it. Blank is left out.
fn folder(name: &'static str) -> impl Fn(&Value) -> Result<Option<String>, Error> {
    move |value| {
        let path = text(name)(value)?;
        Ok(path
            .map(|path| trim(&path).to_string())
            .filter(|path| !path.is_empty()))
    }
}

options! {
    /// The settings of an evolution run, checked and with every default filled
    /// in.
    pub struct EvolveConfig(first: &Settled<'_>) {
        /// Links added in one round of creative thinking.
        creative_thinking_connection_count: u64 = "creativeThinkingConnectionCount",
            count("Creative thinking connection count", 1, 0);
        /// The folder to keep creatures in.
        creature_store: Option<String> = "creatureStore", text("creatureStore");
        /// The folder to keep experiments in.
        experiment_store: Option<String> = "experimentStore", text("experimentStore");
        /// The cost that evolution lowers.
        cost_name: String = "costName", settled(&first.cost_name);
        /// Records in one dataset file.
        data_set_partition_break: u64 = "dataSetPartitionBreak",
            count("Data Set Partition Break", 2000, 1);
        /// The fraction of records that training sees.
        training_sample_rate: f64 = "trainingSampleRate",
            number("Training Sample Rate", 1.0).min(0.0001).max(1.0);
        /// Runs the slow extra checks.
        debug: bool = "debug",
            settled(&(*first.given.get("debug") == Value::Bool(true) || first.host.debug));
        /// Feeds each result back into the next one.
        feedback_loop: bool = "feedbackLoop", truthy(false);
        /// Keeps the records in order, which a feedback loop needs.
        disable_random_samples: bool = "disableRandomSamples",
            truthy(first.given.get("feedbackLoop").is_truthy());
        /// The observations to attend to more than the rest.
        focus_list: Vec<f64> = "focusList", focus_list;
        /// How much more attention the focus list gets.
        focus_rate: f64 = "focusRate", fraction("Focus rate", 0.25);
        /// Evolution stops at this error.
        target_error: f64 = "targetError", fraction("Target error", 0.05);
        /// What each added synapse costs a creature's score.
        cost_of_growth: f64 = "costOfGrowth", number("Cost of growth", 0.000_000_1).min(0.0);
        /// Evolution stops after this many generations.
        iterations: f64 = "iterations", number("Iterations", 9_007_199_254_740_991.0).min(0.0);
        /// Creatures in each generation.
        population_size: u64 = "populationSize", settled(&first.population_size);
        /// The best creatures, which pass to the next generation unchanged.
        elitism: u64 = "elitism", count("Elitism", 1, 1);
        /// How likely a gene is to mutate.
        mutation_rate: f64 = "mutationRate", number("Mutation Rate", 0.3).above(0.001).max(1.0);
        /// Changes made to a gene that mutates.
        mutation_amount: u64 = "mutationAmount", count("Mutation Amount", 1, 1);
        /// How parents are chosen: `POWER`, `TOURNAMENT` or
        /// `FITNESS_PROPORTIONATE`.
        selection: String = "selection", settled(&first.selection);
        /// Evolution stops after this many minutes. 0 is no limit.
        timeout_minutes: u64 = "timeoutMinutes", count("Timeout Minutes", 0, 0);
        /// Ends the process when a worker cannot be stopped at the end of a run.
        exit_on_unreclaimable_workers: bool = "exitOnUnreclaimableWorkers", truthy(false);
        /// The folder to keep training traces in.
        trace_store: Option<String> = "traceStore", text("traceStore");
        /// Training sessions in each generation.
        train_per_gen: u64 = "trainPerGen",
            count("Training per generation", first.train_per_gen(), 0);
        /// The longest that one training session may take. 0 is no limit.
        training_task_timeout_minutes: f64 = "trainingTaskTimeoutMinutes",
            number("Training Task Timeout Minutes", 5.0).min(0.0);
        /// Logs the training status every this many generations.
        log: u64 = "log",
            count("Log", u64::from(first.given.get("verbose").is_truthy()), 0);
        /// Logs more.
        verbose: bool = "verbose", truthy(false);
        /// Stops training a creature that got worse this many times running. 0
        /// never stops.
        skip_training_after_consecutive_regressions: u64 =
            "skipTrainingAfterConsecutiveRegressions",
            count("Skip Training After Consecutive Regressions", 2, 0);
        /// Stops all training after this many sessions running without
        /// progress. 0 never stops.
        skip_training_after_population_no_progress: u64 = "skipTrainingAfterPopulationNoProgress",
            count("Skip Training After Population No Progress", 0, 0);
        /// Stops all training after this many sessions running that made things
        /// worse. 0 never stops.
        skip_training_after_population_regressions: u64 = "skipTrainingAfterPopulationRegressions",
            count("Skip Training After Population Regressions", 0, 0);
        /// The most subnetworks that the success cache's index holds.
        subnetwork_index_size: u64 = "subnetworkIndexSize",
            count("Subnetwork Index Size", 50_000, 0);
        /// Workers that run at once. Unless given, one for each core and two
        /// for heavy tasks.
        threads: u64 = "threads", settled(&first.threads);
        /// Workers kept for discovery, training and recording.
        heavy_task_worker_count: u64 = "heavyTaskWorkerCount",
            count("Heavy Task Worker Count", 2, 1);
        /// The most that one training step may move a bias.
        maximum_bias_adjustment_scale: f64 = "maximumBiasAdjustmentScale",
            number("Maximum Bias Adjustment Scale", 1.0).min(0.0);
        /// The most that one training step may move a weight.
        maximum_weight_adjustment_scale: f64 = "maximumWeightAdjustmentScale",
            number("Maximum Weight Adjustment Scale", 1.0).min(0.0);
        /// Scales the random weight of a new synapse.
        structural_weight_scale: f64 = "structuralWeightScale",
            number("Structural weight scale", 1.0).min(0.0);
        /// Rounds of compaction that a new neuron is safe from.
        structural_newborn_grace_rounds: u64 = "structuralNewbornGraceRounds",
            count("Structural newborn grace rounds", 0, 0);
        /// How often a mutation adds a connection that skips a run of neurons.
        skip_connection_rate: f64 = "skipConnectionRate", fraction("Skip connection rate", 0.0);
        /// The shortest run of neurons worth skipping.
        skip_min_run_length: u64 = "skipMinRunLength", count("Skip minimum run length", 4, 2);
        /// How strongly deep chains avoid activations that block gradients.
        deep_chain_squash_bias: f64 = "deepChainSquashBias",
            fraction("Deep chain squash bias", 0.0);
        /// The length at which a run of neurons counts as a deep chain.
        deep_chain_min_length: u64 = "deepChainMinLength",
            count("Deep chain minimum length", 4, 2);
        /// How often parents come from the whole population and not from one
        /// species. Unless given, it is drawn at random for each run.
        global_breeding_rate: f64 = "globalBreedingRate",
            fraction("Global breeding rate", first.breeding_draw);
        /// How often the father is chosen for being unlike the mother.
        diversity_breeding_rate: f64 = "diversityBreedingRate",
            fraction("Diversity breeding rate", 0.0);
        /// Tries at replacing a duplicate creature before it is kept.
        max_dedup_retries: u64 = "maxDedupRetries", count("Max dedup retries", 16, 1);
        /// CRISPRs tried in each generation.
        max_crisprs_per_generation: u64 = "maxCRISPRsPerGeneration",
            count("Max CRISPRs per generation", 1, 1);
        /// How alike two parents must be to breed as one species.
        genetic_compatibility_threshold: f64 = "geneticCompatibilityThreshold",
            fraction("Genetic Compatibility Threshold", 0.3);
        /// Below this likeness, a child takes the mother's shape and the
        /// father's input weights.
        inter_species_crossover_threshold: f64 = "interSpeciesCrossoverThreshold",
            fraction("Inter-species Crossover Threshold", 0.1);
        /// Below this likeness, neurons are paired by where they sit.
        synthetic_alignment_threshold: f64 = "syntheticAlignmentThreshold",
            fraction("Synthetic Alignment Threshold", 0.2);
        /// The fraction of records that discovery samples. -1 turns discovery
        /// off.
        discovery_sample_rate: f64 = "discoverySampleRate", sample_rate;
        /// The longest that discovery may record. `discoveryTimeOutMinutes` is
        /// its old name.
        discovery_record_time_out_minutes: f64 = "discoveryRecordTimeOutMinutes",
            |value: &Value| {
                let old_name = first.given.get("discoveryTimeOutMinutes");
                let value = if value.is_nullish() { old_name } else { value };
                number("Discovery record timeout minutes", 5.0).min(0.0).read(value)
            };
        /// The fraction of records needed before discovery analyses them.
        discovery_min_record_coverage: f64 = "discoveryMinRecordCoverage",
            fraction("Discovery minimum record coverage", 0.5);
        /// The longest that discovery may analyse.
        discovery_analysis_timeout_minutes: f64 = "discoveryAnalysisTimeoutMinutes",
            number("Discovery Analysis Timeout Minutes", 10.0).min(0.05).max(60.0);
        /// Records that discovery reads at once.
        discovery_batch_size: u64 = "discoveryBatchSize", count("Discovery batch size", 128, 1);
        /// The read buffer in bytes. 0 leaves its size to the reader.
        discovery_buffer_size: f64 = "discoveryBufferSize",
            number("Discovery buffer size", 0.0).min(0.0);
        /// Records held before they go to the recorder.
        discovery_rust_flush_records: u64 = "discoveryRustFlushRecords",
            count("Discovery Rust Flush Records", 4096, 1);
        /// Bytes held before they go to the recorder.
        discovery_rust_flush_bytes: f64 = "discoveryRustFlushBytes",
            number("Discovery Rust Flush Bytes", 52_428_800.0).min(1.0);
        /// Neurons analysed in one round of discovery.
        discovery_max_neurons: u64 = "discoveryMaxNeurons", count("Discovery max neurons", 6, 0);
        /// Neurons analysed in one call. 0 takes them all at once.
        discovery_analysis_chunk_size: u64 = "discoveryAnalysisChunkSize",
            count("Discovery analysis chunk size", 2, 0);
        /// No further call starts after one that took this long.
        discovery_analysis_per_chunk_max_ms: f64 = "discoveryAnalysisPerChunkMaxMs",
            number("Discovery analysis per-chunk max milliseconds", 120_000.0).min(0.0);
        /// Batches recorded before waiting for them all to finish.
        discovery_drain_every_n_batches: u64 = "discoveryDrainEveryNBatches",
            count("Discovery drain every N batches", 10, 1);
        /// The neurons to analyse first, in order.
        discovery_focus_neuron_uuids: Vec<FocusNeuron> = "discoveryFocusNeuronUUIDs",
            focus_neurons;
        /// Leaves the summary of an evaluation out of the log.
        discovery_disable_evaluation_summary_logging: bool =
            "discoveryDisableEvaluationSummaryLogging", truthy(false);
        /// How much each output counts, for the costs that take weights.
        output_weights: Option<Vec<f64>> = "outputWeights",
            |value: &Value| output_weights(value, &first.cost_name);
        /// Keeps the population in the creature store after every generation.
        checkpoint_every_generation: bool = "checkpointEveryGeneration", truthy(false);
        /// Leaves discovery's temporary files behind.
        discovery_disable_cleanup: bool = "discoveryDisableCleanup", truthy(false);
        /// The folder for discovery's temporary files.
        discovery_base_directory: Option<String> = "discoveryBaseDirectory",
            text("discoveryBaseDirectory");
        /// Analyses records that are already there.
        discovery_skip_record_phase: bool = "discoverySkipRecordPhase", truthy(false);
        /// The folder that holds both of discovery's caches.
        discovery_cache_dir: Option<String> = "discoveryCacheDir", folder("discoveryCacheDir");
        /// The folder of what did not work, `failure` in the cache folder
        /// unless given.
        discovery_failure_cache_dir: Option<String> = "discoveryFailureCacheDir",
            |_: &Value| first.cache_folder("discoveryFailureCacheDir", "failure");
        /// The folder of what worked, `success` in the cache folder unless
        /// given.
        discovery_success_cache_dir: Option<String> = "discoverySuccessCacheDir",
            |_: &Value| first.cache_folder("discoverySuccessCacheDir", "success");
        /// Tries old failures again when nothing new has worked for a while.
        discovery_failure_cache_bypass_on_drought: bool = "discoveryFailureCacheBypassOnDrought",
            truthy(true);
        /// Old successes tried again, one at a time. Unless given, two for each
        /// thread and at least ten.
        discovery_replay_max_singles: u64 = "discoveryReplayMaxSingles",
            count(
                "Discovery replay max singles",
                first.threads.saturating_mul(2).max(10),
                0,
            );
        /// Old successes tried again in pairs.
        discovery_replay_max_pairwise: u64 = "discoveryReplayMaxPairwise",
            count("Discovery replay max pairwise", 10, 0);
        /// Old successes tried again in threes.
        discovery_replay_max_triples: u64 = "discoveryReplayMaxTriples",
            count("Discovery replay max triples", 8, 0);
        /// Scores a replay against today's data before believing it.
        discovery_replay_verify_scores: bool = "discoveryReplayVerifyScores", truthy(false);
        /// Replays scored at once. Unless given, one for each thread, or for
        /// each core and at least eight when scores are verified.
        discovery_replay_concurrency: u64 = "discoveryReplayConcurrency",
            |value: &Value| {
                let verify = first.given.get("discoveryReplayVerifyScores").is_truthy();
                let usual = if verify { first.host.cores.max(8) } else { first.threads };
                let rule = number("Discovery Replay Concurrency", usual as f64).min(1.0);
                // A part of a replay is dropped.
                Rule::<u64>::read(&rule, value)
            };
        /// Reports how far the creature's own score has drifted. Unless given,
        /// on when scores are verified.
        discovery_replay_rescore_baseline: bool = "discoveryReplayRescoreBaseline",
            switch(first.given.get("discoveryReplayVerifyScores").is_truthy());
        /// The longest that a replay may take when the run has no limit.
        discovery_replay_timeout_minutes: f64 = "discoveryReplayTimeoutMinutes",
            number("Discovery replay timeout minutes", 5.0).min(0.0);
        /// No replay starts with less time left than this.
        discovery_replay_min_time_minutes: f64 = "discoveryReplayMinTimeMinutes",
            number("Discovery replay min time minutes", 1.0).min(0.0);
        /// The fewest candidates to evaluate of each kind.
        discovery_min_candidates_per_category: MinCandidates =
            "discoveryMinCandidatesPerCategory", MinCandidates::read;
        /// When a creature counts as large, and how it then mutates.
        adaptive_mutation_thresholds: AdaptiveMutationThresholds = "adaptiveMutationThresholds",
            AdaptiveMutationThresholds::read;
        /// How a run that has stopped improving is noticed.
        plateau_detection: PlateauDetection = "plateauDetection", PlateauDetection::read;
        /// How weights are kept small.
        weight_regularisation: WeightRegularisation = "weightRegularisation",
            WeightRegularisation::read;
        /// How biases are kept small.
        bias_regularisation: BiasRegularisation = "biasRegularisation", BiasRegularisation::read;
        /// How long discovery's caches keep things.
        discovery_cache: DiscoveryCache = "discoveryCache", DiscoveryCache::read;
        /// How much disk discovery leaves free.
        discovery_disk_space: DiskSpace = "discoveryDiskSpace", DiskSpace::read;
        /// How many compiled networks are kept.
        wasm_cache: WasmCache = "wasmCache",
            |value: &Value| WasmCache::read(value, first.population_size);
        /// The scorer that runs as a program of its own.
        rust_scorer: RustScorer = "rustScorer", |value: &Value| RustScorer::resolve(value, &first.host.env);
        /// Stops scoring a creature that cannot win.
        racing: Racing = "racing", Racing::read;
        /// What happens as memory runs out.
        memory: Memory = "memory",
            |value: &Value| Memory::read(value, first.analysis_budget.unwrap_or(0));
        /// Fewer workers when memory is short.
        worker_thread_cap: WorkerThreadCap = "workerThreadCap",
            settled(&first.worker_thread_cap);
        /// How far fine-tuning moves weights.
        quantum_step: QuantumStep = "quantumStep", QuantumStep::read;
        /// How much of the population fine-tuning fills.
        fine_tune_population: FineTunePopulation = "fineTunePopulation", FineTunePopulation::read;
        /// Discoveries that run at once.
        max_concurrent_discoveries: u64 = "maxConcurrentDiscoveries",
            count("Max Concurrent Discoveries", 1, 1);
        /// Lets idle workers of one kind do the other kind's work.
        allow_pool_borrowing: bool = "allowPoolBorrowing", unless_false;
        /// Accepts some mutations that score worse.
        mcmc: Mcmc = "mcmc", Mcmc::read;
        /// How creatures are scored side by side.
        parallel_evaluation: ParallelEvaluation = "parallelEvaluation", ParallelEvaluation::read;
        /// Favours the activations that have worked.
        squash_effectiveness: SquashEffectiveness = "squashEffectiveness",
            SquashEffectiveness::read;
        /// Which activations may be used.
        squash_budget: SquashBudget = "squashBudget", settled(&first.squash_budget);
        /// Shares the places in a generation among species.
        fitness_sharing: FitnessSharing = "fitnessSharing", FitnessSharing::read;
        /// What happens to a species that has stopped improving.
        species_stagnation: SpeciesStagnation = "speciesStagnation", SpeciesStagnation::read;
        /// Favours fathers that are like the mother.
        compatibility_gating: CompatibilityGating = "compatibilityGating",
            CompatibilityGating::read;
        /// How strongly good scores are favoured as parents.
        selection_pressure: SelectionPressure = "selectionPressure", SelectionPressure::read;
        /// Passes over a parent that cannot be read, and carries on.
        tolerate_corrupt_parents: bool = "tolerateCorruptParents", unless_false;
        /// What each output may be before the score suffers.
        output_ranges: Vec<OutputRange> = "outputRanges", output_ranges;
    }
}

options! {
    /// The fewest candidates of each kind that discovery evaluates.
    pub struct MinCandidates {
        /// New neurons.
        add_neurons: u64 = "addNeurons", count("Discovery min candidates addNeurons", 1, 0);
        /// New synapses.
        add_synapses: u64 = "addSynapses", count("Discovery min candidates addSynapses", 1, 0);
        /// Other activations.
        change_squash: u64 = "changeSquash", count("Discovery min candidates changeSquash", 1, 0);
        /// Removals of what matters little.
        remove_low_impact: u64 = "removeLowImpact",
            count("Discovery min candidates removeLowImpact", 3, 0);
    }
}

options! {
    /// When a creature counts as large, and how it then mutates.
    pub struct AdaptiveMutationThresholds {
        /// Neurons at which a creature grows less often.
        medium: u64 = "medium", count("Adaptive mutation medium threshold", 100, 1);
        /// Neurons at which it mostly changes weights and biases.
        large: u64 = "large", count("Adaptive mutation large threshold", 300, 1);
        /// How often a large creature still changes shape.
        large_topology_weight: f64 = "largeTopologyWeight",
            fraction("Adaptive mutation largeTopologyWeight", 0.1);
    }
}

options! {
    /// How a run that has stopped improving is noticed, and what follows.
    pub struct PlateauDetection {
        /// Generations looked back over.
        window_size: u64 = "windowSize", count("Plateau detection windowSize", 10, 1);
        /// Less improvement than this is a plateau.
        min_improvement_rate: f64 = "minImprovementRate",
            fraction("Plateau detection minImprovementRate", 0.001);
        /// More improvement than this is rapid.
        rapid_improvement_rate: f64 = "rapidImprovementRate",
            fraction("Plateau detection rapidImprovementRate", 0.01);
        /// Multiplies the mutation rate on a plateau.
        response_mutation_multiplier: f64 = "responseMutationMultiplier",
            number("Plateau detection responseMutationMultiplier", 2.0).min(1.0);
        /// Multiplies the mutation rate while improvement is rapid.
        response_improvement_multiplier: f64 = "responseImprovementMultiplier",
            fraction("Plateau detection responseImprovementMultiplier", 0.8);
        /// Whether any of this happens.
        enabled: bool = "enabled", switch(false);
    }
}

options! {
    /// How weights are kept small.
    pub struct WeightRegularisation {
        /// Whether they are.
        enabled: bool = "enabled", switch(true);
        /// The largest weight, either side of zero.
        max_absolute_weight: f64 = "maxAbsoluteWeight",
            number("Weight regularisation maxAbsoluteWeight", 100.0).min(0.001);
        /// The most that one mutation may move a weight.
        max_weight_change: f64 = "maxWeightChange",
            number("Weight regularisation maxWeightChange", 10.0).min(0.001);
        /// How strongly mutation leans to small weights.
        l2_strength: f64 = "l2Strength", fraction("Weight regularisation l2Strength", 0.1);
        /// Whether small changes are more likely than large ones.
        prefer_small_changes: bool = "preferSmallChanges", switch(true);
        /// How small. Less leans harder.
        small_change_scale: f64 = "smallChangeScale",
            fraction("Weight regularisation smallChangeScale", 0.5);
    }
}

options! {
    /// How biases are kept small.
    pub struct BiasRegularisation {
        /// Whether they are.
        enabled: bool = "enabled", switch(true);
        /// The largest bias, either side of zero.
        max_absolute_bias: f64 = "maxAbsoluteBias",
            number("Bias regularisation maxAbsoluteBias", 100.0).min(0.001);
        /// The most that one mutation may move a bias.
        max_bias_change: f64 = "maxBiasChange",
            number("Bias regularisation maxBiasChange", 10.0).min(0.001);
        /// How strongly mutation leans to small biases.
        l2_strength: f64 = "l2Strength", fraction("Bias regularisation l2Strength", 0.1);
        /// Whether small changes are more likely than large ones.
        prefer_small_changes: bool = "preferSmallChanges", switch(true);
        /// How small. Less leans harder.
        small_change_scale: f64 = "smallChangeScale",
            fraction("Bias regularisation smallChangeScale", 0.5);
    }
}

options! {
    /// How long discovery's caches keep things.
    pub struct DiscoveryCache {
        /// The most successes kept.
        success_max_entries: u64 = "successMaxEntries",
            count("Discovery cache successMaxEntries", 10_000, 1);
        /// The most failures kept.
        failure_max_entries: u64 = "failureMaxEntries",
            count("Discovery cache failureMaxEntries", 50_000, 1);
        /// Days that an entry is kept.
        ttl_days: f64 = "ttlDays", number("Discovery cache ttlDays", 30.0).min(0.001);
        /// Days that an archived success is kept.
        obsolete_ttl_days: f64 = "obsoleteTTLDays",
            number("Discovery cache obsoleteTTLDays", 7.0).min(0.001);
    }
}

options! {
    /// How much disk discovery leaves free.
    pub struct DiskSpace {
        /// Whether that is checked.
        enabled: bool = "enabled", truthy_or_null(true);
        /// Less than this gives a warning.
        min_free_disk_mb: f64 = "minFreeDiskMB",
            number("Disk space minFreeDiskMB", 500.0).min(0.0);
        /// Less than this stops discovery.
        critical_free_disk_mb: f64 = "criticalFreeDiskMB",
            number("Disk space criticalFreeDiskMB", 100.0).min(0.0);
    }
}

options! {
    /// How many compiled networks are kept.
    pub struct WasmCache(population_size: u64) {
        /// Creatures. Unless given, twice the population.
        max_cached_activations: u64 = "maxCachedActivations",
            count("WASM cache maxCachedActivations", population_size.saturating_mul(2), 1);
        /// Shapes of creature.
        compilation_cache_size: u64 = "compilationCacheSize",
            count("WASM cache compilationCacheSize", 100, 1);
    }
}

options! {
    /// Stops scoring a creature that cannot win.
    pub struct Racing {
        /// Whether it does.
        enabled: bool = "enabled", truthy(false);
        /// The fraction of records that every creature is scored on.
        min_corpus_fraction: f64 = "minCorpusFraction",
            racing("minCorpusFraction", 0.2, "(0, 1]", |value| value > 0.0 && value <= 1.0);
        /// How likely stopping may be to be wrong.
        confidence: f64 = "confidence",
            racing("confidence", 0.01, "(0, 1)", |value| value > 0.0 && value < 1.0);
        /// The most that the errors of two records differ by.
        error_range: f64 = "errorRange",
            racing("errorRange", 1.0, "(0, 1.7976931348623157e+308]", |value| value > 0.0);
    }
}

options! {
    /// What happens as memory runs out.
    pub struct Memory(analysis_budget: u64) {
        /// Whether memory is watched.
        enabled: bool = "enabled", truthy_or_null(true);
        /// The fraction of the heap at which caches shrink.
        warning_threshold: f64 = "warningThreshold", fraction("Memory warningThreshold", 0.7);
        /// The fraction of the heap at which caches are cleared.
        critical_threshold: f64 = "criticalThreshold", fraction("Memory criticalThreshold", 0.85);
        /// The fraction of the heap at which what holds it is logged.
        snapshot_threshold: f64 = "snapshotThreshold", fraction("Memory snapshotThreshold", 0.9);
        /// The least time between two such logs.
        snapshot_interval_ms: u64 = "snapshotIntervalMs",
            count("Memory snapshotIntervalMs", 10_000, 0);
        /// Times that caches may be cleared in one window.
        critical_backoff_burst: u64 = "criticalBackoffBurst",
            count("Memory criticalBackoffBurst", 5, 1);
        /// The length of that window.
        critical_backoff_window_ms: u64 = "criticalBackoffWindowMs",
            count("Memory criticalBackoffWindowMs", 10_000, 0);
        /// How long clearing then rests.
        critical_backoff_cooldown_ms: u64 = "criticalBackoffCooldownMs",
            count("Memory criticalBackoffCooldownMs", 60_000, 0);
        /// Bytes that the process may use outside the heap. 0 is no limit.
        native_budget_bytes: u64 = "nativeBudgetBytes", count("Memory nativeBudgetBytes", 0, 0);
        /// Megabytes that discovery's analysis may use. 0 is no limit. Unless
        /// given, the environment's `DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB`.
        max_analysis_memory_mb: u64 = "maxAnalysisMemoryMb",
            count("Memory maxAnalysisMemoryMb", analysis_budget, 0);
    }
}

options! {
    /// Fewer workers when memory is short.
    pub struct WorkerThreadCap(from_env: Option<(f64, Option<f64>)>) {
        /// Megabytes for all workers together. 0 is no limit. Unless given,
        /// the environment's `DISCOVERY_WORKER_ENVELOPE_MB`.
        max_memory_mb: f64 = "maxMemoryMB",
            number("Worker thread cap maxMemoryMB", from_env.map_or(0.0, |(all, _)| all)).min(0.0);
        /// Megabytes that one worker takes. Unless given, the environment's
        /// `DISCOVERY_PER_WORKER_HEAP_CAP_MB` or `DISCOVERY_HEAP_SIZE_MB`,
        /// where it also limits all of them.
        estimated_memory_per_worker_mb: f64 = "estimatedMemoryPerWorkerMB",
            number(
                "Worker thread cap estimatedMemoryPerWorkerMB",
                from_env.and_then(|(_, one)| one).unwrap_or(2048.0),
            )
            .min(1.0);
    }
}

options! {
    /// How far fine-tuning moves weights.
    pub struct QuantumStep {
        /// The smallest step.
        min_step: f64 = "minStep", number("Quantum step minStep", 1e-7).min(1e-12);
        /// The largest step.
        max_step: f64 = "maxStep", number("Quantum step maxStep", 0.001).min(1e-12);
        /// How fast steps grow with the error.
        error_scale: f64 = "errorScale", number("Quantum step errorScale", 10.0).min(0.0);
    }
}

options! {
    /// How much of the population fine-tuning fills.
    pub struct FineTunePopulation {
        /// The least.
        min_population_fraction: f64 = "minPopulationFraction",
            fraction("Fine-tune population minPopulationFraction", 0.1);
        /// The most.
        max_population_fraction: f64 = "maxPopulationFraction",
            fraction("Fine-tune population maxPopulationFraction", 0.4);
        /// Where it starts.
        base_population_fraction: f64 = "basePopulationFraction",
            fraction("Fine-tune population basePopulationFraction", 0.2);
        /// Generations looked back over to see whether it works.
        success_rate_window: u64 = "successRateWindow",
            count("Fine-tune population successRateWindow", 10, 1);
    }
}

options! {
    /// Accepts some mutations that score worse, fewer as the run cools.
    pub struct Mcmc {
        /// Whether it does.
        enabled: bool = "enabled", switch(false);
        /// Where the temperature starts.
        initial_temperature: f64 = "initialTemperature",
            number("MCMC initialTemperature", 1.0).above(0.0);
        /// The lowest temperature.
        min_temperature: f64 = "minTemperature", number("MCMC minTemperature", 0.01).above(0.0);
        /// What each generation multiplies the temperature by.
        cooling_rate: f64 = "coolingRate",
            number("MCMC coolingRate", 0.995).above(0.0).below(1.0);
        /// The fraction of mutations to accept.
        target_acceptance_rate: f64 = "targetAcceptanceRate",
            number("MCMC targetAcceptanceRate", 0.234).above(0.0).below(1.0);
        /// How fast the temperature moves to reach that.
        adjustment_rate: f64 = "adjustmentRate",
            number("MCMC adjustmentRate", 0.02).above(0.0).below(1.0);
        /// How far off it may be before the temperature moves.
        tolerance_rate: f64 = "toleranceRate",
            number("MCMC toleranceRate", 0.05).above(0.0).below(1.0);
        /// Warms up again when creatures become too alike.
        diversity_aware_mcmc: DiversityAwareMcmc = "diversityAwareMCMC", DiversityAwareMcmc::read;
        /// What a score is measured against: `absolute`, `groupRelative` or
        /// `rankShaped`.
        mcmc_advantage_mode: String = "mcmcAdvantageMode", advantage_mode;
        /// The fewest scores to compare a mutation with.
        min_cohort_size: u64 = "minCohortSize", count("MCMC minCohortSize", 4, 1);
        /// Keeps the comparison from dividing by nothing.
        advantage_eps: f64 = "advantageEps", number("MCMC advantageEps", 1e-8).above(0.0);
        /// The largest advantage counted.
        advantage_clip: f64 = "advantageClip", number("MCMC advantageClip", 10.0).above(0.0);
        /// Scores remembered for ranking.
        rank_shaping_window: u64 = "rankShapingWindow", count("MCMC rankShapingWindow", 128, 1);
    }
}

options! {
    /// Warms the run up again when creatures become too alike.
    pub struct DiversityAwareMcmc {
        /// Whether it does.
        enabled: bool = "enabled", switch(true);
        /// Fewer species than this is too alike.
        min_species: u64 = "minSpecies", count("Diversity-aware MCMC minSpecies", 4, 0);
        /// More crowding than this is too alike.
        crowding_threshold: f64 = "crowdingThreshold",
            number("Diversity-aware MCMC crowdingThreshold", 0.85).min(0.0);
        /// What the temperature is multiplied by.
        reheat_factor: f64 = "reheatFactor",
            number("Diversity-aware MCMC reheatFactor", 1.5).above(1.0);
    }
}

options! {
    /// How creatures are scored side by side.
    pub struct ParallelEvaluation {
        /// Scores creatures of one shape together.
        topology_grouping: bool = "topologyGrouping", switch(true);
    }
}

options! {
    /// Favours the activations that have worked.
    pub struct SquashEffectiveness {
        /// Whether it does.
        enabled: bool = "enabled", switch(true);
        /// Tries before an activation is judged.
        min_samples: u64 = "minSamples", count("Squash effectiveness minSamples", 20, 1);
        /// How often one is picked at random all the same.
        exploration_weight: f64 = "explorationWeight",
            fraction("Squash effectiveness explorationWeight", 0.2);
        /// How much the latest try counts.
        ema_alpha: f64 = "emaAlpha",
            number("Squash effectiveness emaAlpha", 0.2).above(0.0).max(1.0);
        /// How strongly the better one is favoured.
        boltzmann_beta: f64 = "boltzmannBeta",
            number("Squash effectiveness boltzmannBeta", 25.0).min(0.0);
        /// Inputs up to which a neuron counts as having few.
        fan_in_low_threshold: u64 = "fanInLowThreshold",
            count("Squash effectiveness fanInLowThreshold", 3, 1);
        /// Inputs from which it counts as having many.
        fan_in_high_threshold: u64 = "fanInHighThreshold",
            count("Squash effectiveness fanInHighThreshold", 8, 2);
    }
}

options! {
    /// Which activations may be used.
    pub struct SquashBudget {
        /// The only ones allowed. Empty allows all.
        allowed_squashes: Vec<String> = "allowedSquashes", allowed_squashes;
        /// How often each is picked, against 1 for the rest.
        squash_weights: BTreeMap<String, f64> = "squashWeights", squash_weights;
        /// The activation of every output. Empty lets them change.
        fixed_output_squash: String = "fixedOutputSquash", fixed_output_squash;
    }
}

options! {
    /// Shares the places in a generation among species.
    pub struct FitnessSharing {
        /// Whether it does.
        enabled: bool = "enabled", switch(true);
        /// Places that every species gets.
        min_species_slots: u64 = "minSpeciesSlots", count("Fitness sharing minSpeciesSlots", 1, 0);
    }
}

options! {
    /// What happens to a species that has stopped improving.
    pub struct SpeciesStagnation {
        /// Whether anything does.
        enabled: bool = "enabled", switch(true);
        /// Generations until it stops breeding.
        halt_window: u64 = "haltWindow", count("Species stagnation haltWindow", 15, 1);
        /// Generations until it is dropped.
        extinction_window: u64 = "extinctionWindow",
            count("Species stagnation extinctionWindow", 25, 1);
    }
}

options! {
    /// Favours fathers that are like the mother.
    pub struct CompatibilityGating {
        /// Whether it does.
        enabled: bool = "enabled", switch(true);
        /// How strongly.
        power: f64 = "power", number("Compatibility gating power", 1.5).min(0.0);
        /// Fathers turned down before one is taken anyway.
        max_draws: u64 = "maxDraws", count("Compatibility gating maxDraws", 3, 1);
    }
}

options! {
    /// How strongly good scores are favoured as parents.
    pub struct SelectionPressure {
        /// For `POWER` selection: more favours the best harder.
        power: f64 = "power", number("Selection pressure power", 4.0).above(0.0);
        /// Creatures in one tournament.
        tournament_size: u64 = "tournamentSize", count("Selection pressure tournamentSize", 5, 1);
        /// How likely the best of them is to win.
        tournament_probability: f64 = "tournamentProbability",
            fraction("Selection pressure tournamentProbability", 0.5);
        /// Whether tournaments grow with the population.
        adaptive_tournament: bool = "adaptiveTournament", switch(true);
        /// The smallest that they get.
        adaptive_tournament_min_size: u64 = "adaptiveTournamentMinSize",
            count("Selection pressure adaptiveTournamentMinSize", 3, 1);
        /// The power of the population's size that they follow.
        adaptive_tournament_sqrt_exponent: f64 = "adaptiveTournamentSqrtExponent",
            number("Selection pressure adaptiveTournamentSqrtExponent", 0.5).above(0.0);
        /// The most of the population that one takes.
        adaptive_tournament_cap_fraction: f64 = "adaptiveTournamentCapFraction",
            number("Selection pressure adaptiveTournamentCapFraction", 0.1).above(0.0).max(1.0);
    }
}

options! {
    /// What an output may be before the score suffers.
    pub struct OutputRange {
        /// The least.
        min: f64 = "min", number("Output range min", 0.0);
        /// The most.
        max: f64 = "max", number("Output range max", 0.0);
        /// How much each unit outside adds to the error.
        penalty_weight: f64 = "penaltyWeight",
            number("Output range penaltyWeight", 1.0).min(0.0);
    }
}

fn output_ranges(value: &Value) -> Result<Vec<OutputRange>, Error> {
    list("outputRanges", value)?
        .iter()
        .map(OutputRange::read)
        .collect()
}

fn focus_list(value: &Value) -> Result<Vec<f64>, Error> {
    let observations = list("focusList", value)?.iter().enumerate();
    observations
        .map(|(index, value)| {
            // There is no default to fall back to for one of a list.
            let value = if value.is_nullish() {
                &Value::Null
            } else {
                value
            };
            number(&format!("focusList[{index}]"), 0.0).read(value)
        })
        .collect()
}

/// A neuron that discovery should look at first.
#[derive(Debug, Clone, PartialEq)]
pub enum FocusNeuron {
    /// Its number in this creature, which changes from one to the next.
    Id(f64),
    /// Its UUID, which does not.
    Uuid(String),
}

impl ToJson for FocusNeuron {
    fn to_json(&self) -> Option<JsonValue> {
        match self {
            Self::Id(id) => ToJson::to_json(id),
            Self::Uuid(uuid) => ToJson::to_json(uuid),
        }
    }
}

fn focus_neurons(value: &Value) -> Result<Vec<FocusNeuron>, Error> {
    let neurons = match value {
        Value::Undefined | Value::Null => return Ok(Vec::new()),
        Value::List(neurons) => neurons,
        _ => {
            return Err(Error::option(
                Refusal::InvalidType,
                "Discovery focus neuron UUIDs must be an array when provided.",
            ));
        }
    };
    let neurons = neurons.iter().map(|neuron| match neuron {
        Value::Number(id) if id.fract() == 0.0 => Ok(FocusNeuron::Id(*id)),
        Value::Text(uuid) if !trim(uuid).is_empty() => Ok(FocusNeuron::Uuid(uuid.clone())),
        other => Err(Error::option(
            Refusal::InvalidType,
            format!(
                "Discovery focus neuron IDs must be integers or non-empty UUID strings, found: {}",
                other.shown()
            ),
        )),
    });
    neurons.collect()
}

fn output_weights(value: &Value, cost_name: &str) -> Result<Option<Vec<f64>>, Error> {
    let given = match value {
        Value::Undefined => return Ok(None),
        Value::List(given) => given,
        other => {
            let shown = other.quoted();
            return Err(Error::option(
                Refusal::InvalidType,
                format!("outputWeights must be an array of numbers, one per output; got {shown}"),
            ));
        }
    };
    if given.is_empty() {
        return Err(Error::option(
            Refusal::OutOfRange,
            "outputWeights must not be empty: give one weight per output, or leave it unset",
        ));
    }
    let mut weights = Vec::with_capacity(given.len());
    for (index, weight) in given.iter().enumerate() {
        let Value::Number(weight) = weight else {
            let shown = weight.shown();
            return Err(Error::option(
                Refusal::NotFinite,
                format!("outputWeights[{index}] must be a finite number; got {shown}"),
            ));
        };
        weights.push(*weight);
    }
    // The cost multiplies in f32, so that is where a weight must stay above
    // zero.
    let narrow: Vec<f32> = weights.iter().map(|&weight| weight as f32).collect();
    validate_output_weights(&narrow, narrow.len()).map_err(|cause| {
        let which = match &cause {
            OutputWeightsError::NotPositive { index, .. } => format!("[{index}]"),
            OutputWeightsError::WrongCount { .. } => String::new(),
        };
        Error::option(
            Refusal::OutOfRange,
            format!("outputWeights{which} must be greater than zero and finite; {cause}"),
        )
    })?;
    if !CostKind::from_name(cost_name).is_some_and(CostKind::accepts_output_weights) {
        let costs = CostKind::ALL.into_iter();
        let costs = costs.filter(|cost| cost.accepts_output_weights());
        let costs: Vec<_> = costs.map(CostKind::name).collect();
        return Err(Error::option(
            Refusal::CrossField,
            format!(
                "outputWeights needs cost {}; got cost {cost_name}",
                costs.join(" or ")
            ),
        ));
    }
    Ok(Some(weights))
}

fn racing(
    name: &'static str,
    default: f64,
    range: &'static str,
    fits: fn(f64) -> bool,
) -> impl Fn(&Value) -> Result<f64, Error> {
    move |value| match value {
        Value::Undefined | Value::Null => Ok(default),
        Value::Number(value) if value.is_finite() && fits(*value) => Ok(*value),
        other => Err(Error::option(
            Refusal::OutOfRange,
            format!("racing.{name} must be in {range}, got {}", other.shown()),
        )),
    }
}

fn advantage_mode(value: &Value) -> Result<String, Error> {
    const MODES: [&str; 3] = ["absolute", "groupRelative", "rankShaped"];
    if value.is_nullish() {
        return Ok(MODES[0].to_string());
    }
    if let Some(mode) = value.as_text().filter(|mode| MODES.contains(mode)) {
        return Ok(mode.to_string());
    }
    let modes = MODES.map(|mode| format!("\"{mode}\"")).join(", ");
    Err(Error::option(
        Refusal::OutOfRange,
        format!(
            "MCMC mcmcAdvantageMode must be one of {modes}, got {}",
            value.quoted()
        ),
    ))
}

fn allowed_squashes(value: &Value) -> Result<Vec<String>, Error> {
    let given = match value {
        Value::Undefined | Value::Null => return Ok(Vec::new()),
        Value::List(given) => given,
        _ => {
            return Err(Error::option(
                Refusal::Other,
                "Squash budget allowedSquashes must be an array of activation names",
            ));
        }
    };
    let mut names: Vec<String> = Vec::new();
    for name in given {
        let name = name.as_text().map_or("", trim);
        if name.is_empty() {
            return Err(Error::option(
                Refusal::Other,
                "Squash budget allowedSquashes entries must be non-empty strings",
            ));
        }
        if !names.iter().any(|seen| seen == name) {
            names.push(name.to_string());
        }
    }
    Ok(names)
}

fn squash_weights(value: &Value) -> Result<BTreeMap<String, f64>, Error> {
    let given = match value {
        Value::Undefined | Value::Null => return Ok(BTreeMap::new()),
        Value::Group(given) => given,
        _ => {
            return Err(Error::option(
                Refusal::Other,
                "Squash budget squashWeights must be a map of activation name to weight",
            ));
        }
    };
    let mut weights = BTreeMap::new();
    for (name, weight) in given {
        let name = trim(name);
        if name.is_empty() {
            return Err(Error::option(
                Refusal::Other,
                "Squash budget squashWeights names must be non-empty strings",
            ));
        }
        let label = format!("Squash budget squashWeights[\"{name}\"]");
        let weight: f64 = number(&label, 0.0).min(0.0).read(weight)?;
        let before = weights.insert(name.to_string(), weight);
        if let Some(before) = before.filter(|&before| before != weight) {
            let (before, weight) = (Value::from(before).shown(), Value::from(weight).shown());
            return Err(Error::option(
                Refusal::Other,
                format!(
                    "Squash budget squashWeights has conflicting weights for \"{name}\": \
                     {before} and {weight}"
                ),
            ));
        }
    }
    Ok(weights)
}

fn fixed_output_squash(value: &Value) -> Result<String, Error> {
    match value {
        Value::Undefined | Value::Null => Ok(String::new()),
        Value::Text(name) => Ok(trim(name).to_string()),
        _ => Err(Error::option(
            Refusal::Other,
            "Squash budget fixedOutputSquash must be an activation name string",
        )),
    }
}
