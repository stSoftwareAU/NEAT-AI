/* tslint:disable */
/* eslint-disable */

/**
 * What `breed` answers. JS reads `json` first: `synapses()` gives the numbers
 * away, and this with them. A caller that does not want these calls `free()`.
 */
export class BredChild {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    synapses(): Float64Array;
    readonly json: string;
}

/**
 * Compiled network data structure
 *
 * `Clone` is supported so native tools (for example the NEAT-AI scorer) can run
 * forward-only batch scoring on multiple threads, each with its own activation buffers.
 *
 * Format (Issue #1125 - updated to support aggregate functions):
 * - Header: [num_neurons: u32, num_inputs: u32]
 * - Neuron data: For each neuron after inputs:
 *   - [bias: f64, squash_type: u8, is_constant: u8, num_synapses: u16]
 *   - Connections: [from_index: u16, synapse_type: u8, padding: u8, weight: f64] * num_connections
 *
 * Synapse types (for IF activation):
 *   - 0: Standard/Positive (used in weighted sum or as positive branch for IF)
 *   - 1: Condition (for IF: summed to determine branch)
 *   - 2: Negative (for IF: used when condition <= 0)
 *   - 3: Positive (explicit, same as Standard for IF)
 *
 * This compact format minimises memory access and enables efficient iteration.
 * Issue #1175 - Uses typed structs for better cache locality and compiler optimisation.
 *
 * # Field invariant the forward pass relies on
 *
 * [`Self::new`] rejects any `from_index` outside `0..num_neurons`
 * ([`NetworkError::InvalidSynapseIndex`]), and every activation buffer is sized
 * to `num_neurons`. The forward and batched-scoring paths discharge the
 * `simd::*_unchecked` index contract (Issue #613) from exactly that check, so
 * the invariant has to survive for as long as the value does.
 *
 * Issue #625 makes it survive **by construction**: every field is private, so
 * the crate's own construction paths ([`Self::new`] and
 * [`crate::creature::compile_creature`]) are the only way to set one and safe
 * code outside the crate cannot write `synapses`, `hot_from`, `neurons`,
 * `activations` or `num_neurons` after validation, nor assemble the struct as
 * a literal that skips it. Consumers read the same data through the
 * borrow-only accessors — [`Self::neurons`], [`Self::synapses`],
 * [`Self::hot_weights`], [`Self::hot_from`], [`Self::activations`],
 * [`Self::hint_values`], [`Self::trace_data`], [`Self::num_neurons`],
 * [`Self::num_inputs`] — which hand out `&[T]`, never `&mut`. To change a
 * network, rebuild it through `new` rather than editing one in place.
 *
 * The gate is the pair of doctests below. A doctest is compiled as its own
 * crate linking `neat_core`, so it *is* an out-of-crate safe caller — the exact
 * threat model. The first must not compile; the second is identical except that
 * it reads through the accessors, and it compiles **and runs**, so a refusal
 * can never come from a broken fixture rather than from the privacy rule
 * (AGENTS.md oracle rule 5). They run under `cargo test --doc`, which
 * `quality.sh` and the CI Rust job both execute.
 *
 * The Issue #625 write is refused:
 *
 * ```compile_fail
 * use neat_core::network::CompiledNetwork;
 * # fn main() {
 * let mut net = CompiledNetwork::new(&neat_core::network::doc_fixture_bytes()).unwrap();
 * net.synapses[0].from_index = 60_000;
 * net.hot_from[0] = 60_000;
 * let _ = net.activate(&[1.0], 1);
 * # }
 * ```
 *
 * So is assembling the struct as a literal, which would skip validation
 * altogether:
 *
 * ```compile_fail
 * use neat_core::network::CompiledNetwork;
 * # fn main() {
 * let net = CompiledNetwork { num_neurons: 2, num_inputs: 1, ..todo!() };
 * # let _ = net;
 * # }
 * ```
 *
 * The same fixture read through the accessors compiles and activates:
 *
 * ```
 * use neat_core::network::CompiledNetwork;
 * let mut net = CompiledNetwork::new(&neat_core::network::doc_fixture_bytes()).unwrap();
 * assert_eq!(net.synapses()[0].from_index, 0);
 * assert_eq!(net.hot_from()[0], 0);
 * assert_eq!(net.activations().len(), net.num_neurons());
 * // identity(2.0 * 1.0 + 0.5)
 * let out = net.activate(&[2.0], 1);
 * assert!((out[0] - 2.5).abs() < 1e-5, "{out:?}");
 * ```
 */
export class CompiledNetwork {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Issue #1212 - Batch activate and trace for 4 records simultaneously.
     *
     * Processes 4 input records through the network in parallel, capturing trace
     * data for backpropagation. Uses SIMD via
     * [`weighted_sum_simd_4records_unchecked`] for standard squash functions.
     *
     * # Arguments
     * * `inputs` - Packed input array: [input0..., input1..., input2..., input3...]
     * * `input_size` - Number of input values per record
     * * `num_outputs` - Number of output neurons
     *
     * # Returns
     * Four `Vec<f32>` values, one per record. Each has the same format as `activate_and_trace`:
     * [outputs..., activations..., hints..., trace_data...]
     */
    activate_and_trace_batch_4way(inputs: Float32Array | number[], input_size: number, num_outputs: number): Float32Array;
    /**
     * Activate the network with tracing for backpropagation support
     * Issue #1121 - WASM Migration Phase 4: activateAndTrace
     * Issue #1173 - Pre-allocate `Vec<f32>` buffers in CompiledNetwork struct
     * Issue #1175 - Uses typed structs for better cache locality
     * Issue #1177 - Inlines common squash functions to avoid function call overhead
     *
     * Returns a combined result containing:
     * - Output activation values (num_outputs floats)
     * - All non-input neuron activations (for state.activations)
     * - Pre-squash values (hintValues) for all non-input neurons
     * - Trace data for aggregate functions
     *
     * The result format is a Float32Array:
     * - [0..num_outputs): output activation values
     * - [num_outputs..num_outputs+num_non_inputs): post-squash activations
     * - [num_outputs+num_non_inputs..num_outputs+2*num_non_inputs): pre-squash values (hintValues)
     * - [num_outputs+2*num_non_inputs..]: trace data encoded as:
     *   - For each non-input neuron with aggregate squash:
     *     - neuron_index (as f32, relative to input count)
     *     - For MINIMUM/MAXIMUM: winning_local_synapse_index (as f32)
     *     - For IF: branch_taken (1.0 = positive, 0.0 = negative)
     *   - Terminated by -1.0
     */
    activate_and_trace(input: Float32Array | number[], num_outputs: number): Float32Array;
    /**
     * Activate the network with the given input values
     * Returns the output values
     * Issue #1175 - Uses typed structs for better cache locality
     * Issue #1177 - Inlines common squash functions to avoid function call overhead
     */
    activate(input: Float32Array | number[], num_outputs: number): Float32Array;
    /**
     * Activate the network with the given input values, writing to a pre-allocated output buffer
     * Issue #1171 - Avoids per-call Float32Array allocation overhead
     *
     * This method writes directly to the caller's output buffer instead of allocating
     * a new Float32Array on each call. For repeated activations (e.g., scoring millions
     * of records), this eliminates allocation overhead and GC pressure.
     *
     * # Arguments
     * * `input` - Input values slice
     * * `output` - Pre-allocated output buffer to write results into
     *
     * # Panics
     * Panics if the output buffer length doesn't match num_outputs
     */
    activate_into(input: Float32Array | number[], output: Float32Array): void;
    /**
     * Activate the network and return a freshly allocated `Vec<f32>` of outputs.
     *
     * On WASM this surfaces as `activate_view`. The original wrapper crate
     * returned a zero-copy view over the activations buffer; this safe variant
     * returns a copy to keep the surface safe (no `unsafe` blocks). The JS
     * signature is preserved so existing TS wrappers continue to compile.
     */
    activate_view(input: Float32Array | number[], num_outputs: number): Float32Array;
    /**
     * Create a new compiled network from serialised data
     *
     * Data format (all values little-endian):
     * - u32: num_neurons
     * - u32: num_inputs
     * - For each non-input neuron:
     *   - f32: bias
     *   - u8: squash_type
     *   - u8: is_constant (0 or 1)
     *   - u16: num_synapses
     *   - For each synapse:
     *     - u16: from_index
     *     - u8: synapse_type
     *     - u8: padding
     *     - f64: weight
     */
    constructor(data: Uint8Array | number[]);
    /**
     * Reset non-input activations to 0.0.
     *
     * This is important for parity with the JS implementation when
     * `feedbackLoop=false` (stateless activation). Without this, the reused
     * activation buffer can leak state between calls, effectively behaving
     * like a feedback loop.
     */
    reset_state(): void;
    /**
     * Export this network as a DOT (Graphviz) string.
     *
     * See [`to_dot`] for format details and determinism guarantees.
     *
     * `num_outputs` is required because [`CompiledNetwork`] itself does not
     * record the output count — outputs are the last `num_outputs` neurons
     * by construction.
     */
    to_dot(num_outputs: number): string;
    /**
     * Export this network as a topology JSON string.
     *
     * See [`to_topology_json`] for format details and determinism guarantees.
     */
    to_topology_json(num_outputs: number): string;
    /**
     * Get the number of input neurons
     */
    readonly num_inputs: number;
    /**
     * Get the number of neurons in the network
     */
    readonly num_neurons: number;
    /**
     * Get the number of synapses in the network
     */
    readonly num_synapses: number;
}

/**
 * JS `new ErrorRecorder(...)`: one creature, ready to record samples.
 */
export class ErrorRecorder {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Pack a creature. The arrays are [`RecordTopologyInput`]'s fields.
     */
    constructor(neuron_types: Uint8Array | number[], squash_types: Uint8Array | number[], biases: Float64Array | number[], range_low: Float64Array | number[], range_high: Float64Array | number[], inward_counts: Uint32Array | number[], from: Uint32Array | number[], weights: Float64Array | number[], roles: Uint8Array | number[], output_count: number);
    /**
     * Record one sample.
     */
    record(activations: Float32Array | number[], expected: Float32Array | number[]): Float64Array;
}

/**
 * JS `new FitnessRanking(scores: Float64Array)`: candidates ranked once, to
 * choose many parents from.
 */
export class FitnessRanking {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * See [`FitnessRanking::adjusted_total`].
     */
    adjusted_total(): number;
    /**
     * See [`FitnessRanking::fitness_proportionate`].
     */
    fitness_proportionate(random: () => number): number;
    /**
     * See [`FitnessRanking::min`].
     */
    min(): number;
    /**
     * Rank them; throws when there are none.
     */
    constructor(scores: Float64Array | number[]);
    /**
     * The candidates, best first.
     */
    order(): Uint32Array;
    /**
     * See [`FitnessRanking::power`].
     */
    power(power: number, random: () => number): number;
    /**
     * See [`FitnessRanking::total`].
     */
    total(): number;
    /**
     * See [`FitnessRanking::tournament`].
     */
    tournament(size: number, probability: number, random: () => number): number;
}

/**
 * Issue #1518 - Batch bias accumulation for 4 neurons.
 *
 * Processes 4 neurons in a single WASM call, returning a packed f64 array
 * with 3 values per neuron (12 total). The caller unpacks these into the
 * corresponding NeuronState objects.
 *
 * # Arguments
 * * `target_pre_activations` - 4 target pre-activation values
 * * `pre_activations` - 4 current pre-activation values
 * * `current_biases` - 4 current neuron biases
 * * `plank_constant` - Minimum unit threshold
 * * `learning_rate` - Learning rate for bias adjustment
 * * `max_bias_adj_scale` - Maximum bias adjustment scale
 * * `limit_bias_scale` - Global bias scale limit
 *
 * # Returns
 * Float64Array with 12 values (3 per neuron):
 *   [count, totalBias, totalAdjustedBias] × 4
 *
 * # Malformed input (Issue #658)
 * The three slices are walked with one index, so a caller that passes fewer
 * than 4 values in any of them would index out of range — and a panic on wasm
 * aborts the whole module instance. Such a call returns an empty `Vec` instead,
 * the sentinel a successful call (always 12 values) can never produce.
 */
export function accumulate_bias_batch_4way(target_pre_activations: Float64Array | number[], pre_activations: Float64Array | number[], current_biases: Float64Array | number[], plank_constant: number, learning_rate: number, max_bias_adj_scale: number, limit_bias_scale: number): Float64Array;

/**
 * Issue #1518 - Batch bias accumulation for 8 neurons.
 *
 * Same as 4-way but processes 8 neurons. Returns 24 f64 values.
 *
 * # Malformed input (Issue #658)
 * The three slices are walked with one index, so a caller that passes fewer
 * than 8 values in any of them would index out of range — and a panic on wasm
 * aborts the whole module instance. Such a call returns an empty `Vec` instead,
 * the sentinel a successful call (always 24 values) can never produce.
 */
export function accumulate_bias_batch_8way(target_pre_activations: Float64Array | number[], pre_activations: Float64Array | number[], current_biases: Float64Array | number[], plank_constant: number, learning_rate: number, max_bias_adj_scale: number, limit_bias_scale: number): Float64Array;

/**
 * Accumulate bias adjustments for 4 neurons into persistent state.
 *
 * Same arithmetic as `accumulate_bias_batch_4way`, but results are
 * accumulated directly into the persistent state buffer.
 *
 * # Arguments
 * * `start_index` - Index of the first neuron in the state buffer
 * * `target_pre_activations` - 4 target pre-activation values
 * * `pre_activations` - 4 current pre-activation values
 * * `current_biases` - 4 current neuron biases
 * * `plank_constant` - Minimum unit threshold
 * * `learning_rate` - Learning rate for bias adjustment
 * * `max_bias_adj_scale` - Maximum bias adjustment scale
 * * `limit_bias_scale` - Global bias scale limit
 */
export function accumulate_bias_persistent_4way(start_index: number, target_pre_activations: Float64Array | number[], pre_activations: Float64Array | number[], current_biases: Float64Array | number[], plank_constant: number, learning_rate: number, max_bias_adj_scale: number, limit_bias_scale: number): void;

/**
 * Accumulate bias adjustments for 8 neurons into persistent state.
 */
export function accumulate_bias_persistent_8way(start_index: number, target_pre_activations: Float64Array | number[], pre_activations: Float64Array | number[], current_biases: Float64Array | number[], plank_constant: number, learning_rate: number, max_bias_adj_scale: number, limit_bias_scale: number): void;

/**
 * Issue #1518 - Batch weight accumulation for 4 synapses.
 *
 * Processes 4 synapses in a single WASM call, returning a packed f64 array
 * with 7 values per synapse (28 total). The caller unpacks these into the
 * corresponding SynapseState objects.
 *
 * # Arguments
 * * `current_weights` - 4 current synapse weights
 * * `target_values` - 4 target values for weight calculation
 * * `activations` - 4 activation values from source neurons
 * * `plank_constant` - Minimum unit threshold
 * * `learning_rate` - Learning rate for weight adjustment
 * * `max_weight_adj_scale` - Maximum weight adjustment scale
 * * `limit_weight_scale` - Global weight scale limit
 *
 * # Returns
 * Float64Array with 28 values (7 per synapse):
 *   [count, totalPositiveActivation, totalNegativeActivation,
 *    countPositiveActivations, countNegativeActivations,
 *    totalPositiveAdjustedValue, totalNegativeAdjustedValue] × 4
 *
 * # Malformed input (Issue #658)
 * The three slices are walked with one index, so a caller that passes fewer
 * than 4 values in any of them would index out of range — and a panic on wasm
 * aborts the whole module instance. Such a call returns an empty `Vec` instead,
 * the sentinel a successful call (always 28 values) can never produce.
 */
export function accumulate_weight_batch_4way(current_weights: Float64Array | number[], target_values: Float64Array | number[], activations: Float64Array | number[], plank_constant: number, learning_rate: number, max_weight_adj_scale: number, limit_weight_scale: number): Float64Array;

/**
 * Issue #1518 - Batch weight accumulation for 8 synapses.
 *
 * Same as 4-way but processes 8 synapses. Returns 56 f64 values.
 *
 * # Malformed input (Issue #658)
 * The three slices are walked with one index, so a caller that passes fewer
 * than 8 values in any of them would index out of range — and a panic on wasm
 * aborts the whole module instance. Such a call returns an empty `Vec` instead,
 * the sentinel a successful call (always 56 values) can never produce.
 */
export function accumulate_weight_batch_8way(current_weights: Float64Array | number[], target_values: Float64Array | number[], activations: Float64Array | number[], plank_constant: number, learning_rate: number, max_weight_adj_scale: number, limit_weight_scale: number): Float64Array;

/**
 * Accumulate weight adjustments for 4 synapses into persistent state.
 *
 * Same arithmetic as `accumulate_weight_batch_4way`, but results are
 * accumulated directly into the persistent state buffer rather than
 * being returned to JavaScript.
 *
 * # Arguments
 * * `start_index` - Index of the first synapse in the state buffer
 * * `current_weights` - 4 current synapse weights
 * * `target_values` - 4 target values for weight calculation
 * * `activations` - 4 activation values from source neurons
 * * `plank_constant` - Minimum unit threshold
 * * `learning_rate` - Learning rate for weight adjustment
 * * `max_weight_adj_scale` - Maximum weight adjustment scale
 * * `limit_weight_scale` - Global weight scale limit
 */
export function accumulate_weight_persistent_4way(start_index: number, current_weights: Float64Array | number[], target_values: Float64Array | number[], activations: Float64Array | number[], plank_constant: number, learning_rate: number, max_weight_adj_scale: number, limit_weight_scale: number): void;

/**
 * Accumulate weight adjustments for 8 synapses into persistent state.
 */
export function accumulate_weight_persistent_8way(start_index: number, current_weights: Float64Array | number[], target_values: Float64Array | number[], activations: Float64Array | number[], plank_constant: number, learning_rate: number, max_weight_adj_scale: number, limit_weight_scale: number): void;

/**
 * Apply discovery removal compensation to row views without graph cleanup.
 * Numeric buffers preserve NaN, infinities and signed zero; JSON holds labels.
 */
export function apply_remove_neuron_compensation_rows(descriptor_json: string, biases: Float64Array | number[], weights: Float64Array | number[], constant_deltas: Float64Array | number[], mean_activation: number, delta_weight: number): Float64Array;

/**
 * JS `breed(request: string, mother_synapses: Float64Array, father_synapses:
 * Float64Array, random: () => number, uuid: () => string) -> BredChild`: the child
 * of two parents (NEAT-AI#4479). The request, the numbers, the response and why it
 * cannot panic are in `breed_json`.
 */
export function breed(request: string, mother_synapses: Float64Array | number[], father_synapses: Float64Array | number[], random: () => number, uuid: () => string): BredChild;

/**
 * Issue #1518 - Calculate the finalised bias after accumulation.
 *
 * Mirrors the TypeScript `calculateBias()` function.
 *
 * # Arguments
 * * `count` - Total accumulation count
 * * `total_adjusted_bias` - Sum of limited biases
 * * `current_bias` - The neuron's current bias
 * * `no_change` - Whether the neuron has flagged no change
 * * `generations` - Config generations value
 * * `plank_constant` - Minimum unit threshold
 * * `learning_rate` - Learning rate
 * * `max_bias_adj_scale` - Maximum bias adjustment scale
 * * `limit_bias_scale` - Global bias scale limit
 * * `l1_bias_decay` - L1 regularisation strength (Issue #1953)
 * * `l2_bias_decay` - L2 regularisation strength (Issue #1953)
 *
 * # Returns
 * The calculated bias
 */
export function calculate_bias(count: number, total_adjusted_bias: number, current_bias: number, no_change: boolean, generations: number, plank_constant: number, learning_rate: number, max_bias_adj_scale: number, limit_bias_scale: number, l1_bias_decay: number, l2_bias_decay: number): number;

/**
 * Issue #1960 - Batch calculate_bias for 4 neurons in a single WASM call.
 *
 * Amortises boundary crossing overhead by processing 4 bias calculations
 * at once. Each neuron provides 4 state values packed into a single
 * Float64Array, plus shared config scalars. The noChange flags are passed
 * as a separate Uint8Array (0 = false, nonzero = true).
 *
 * # Arguments
 * * `packed_state` - 12 f64 values: 3 per neuron ×4
 *   Per neuron: [count, totalAdjustedBias, currentBias]
 * * `no_change_flags` - 4 u8 values: 0 = false, nonzero = true
 * * `generations` - Config generations value
 * * `plank_constant` - Minimum unit threshold
 * * `learning_rate` - Learning rate
 * * `max_bias_adj_scale` - Maximum bias adjustment scale
 * * `limit_bias_scale` - Global bias scale limit
 * * `l1_bias_decay` - L1 regularisation strength
 * * `l2_bias_decay` - L2 regularisation strength
 *
 * # Returns
 * Float64Array with 4 calculated biases
 *
 * # Malformed input (Issue #658)
 * The 3-value stride is walked four times, so a `packed_state` shorter than 12
 * values would index out of range — and a panic on wasm aborts the whole module
 * instance. Such a call returns an empty `Vec` instead, the sentinel a
 * successful call (always 4 biases) can never produce. `no_change_flags` is
 * already read defensively and a short one keeps defaulting to `false`.
 */
export function calculate_bias_batch_4way(packed_state: Float64Array | number[], no_change_flags: Uint8Array | number[], generations: number, plank_constant: number, learning_rate: number, max_bias_adj_scale: number, limit_bias_scale: number, l1_bias_decay: number, l2_bias_decay: number): Float64Array;

/**
 * JS `calculate_error(squash_type, current_activation, target_activation, current_value)`.
 */
export function calculate_error(squash_type: number, current_activation: number, target_activation: number, current_value: number): number;

/**
 * JS `calculate_score(error, hidden_neuron_count, synapse_count,
 * squash_complexity_penalty, mean_value_penalty, growth_cost,
 * semantic_version?) -> number`; throws on an invalid error, count or cost term.
 */
export function calculate_score(error: number, hidden_neuron_count: number, synapse_count: number, squash_complexity_penalty: number, mean_value_penalty: number, growth_cost: number, semantic_version?: string | null): number;

/**
 * Issue #1518 - Calculate the finalised weight after accumulation.
 *
 * Mirrors the TypeScript `calculateWeight()` function. Performs the
 * weighted averaging with positive/negative tracking and generation-based
 * inertia.
 *
 * # Arguments
 * * `count` - Total accumulation count
 * * `total_positive_activation` - Sum of positive activations
 * * `total_negative_activation` - Sum of |negative activations|
 * * `count_positive` - Number of positive activations
 * * `count_negative` - Number of negative activations
 * * `total_positive_adjusted_value` - Sum of limited weight × positive activation
 * * `total_negative_adjusted_value` - Sum of limited weight × negative activation
 * * `current_weight` - The synapse's current weight
 * * `generations` - Config generations value
 * * `plank_constant` - Minimum unit threshold
 * * `learning_rate` - Learning rate
 * * `max_weight_adj_scale` - Maximum weight adjustment scale
 * * `limit_weight_scale` - Global weight scale limit
 * * `l1_weight_decay` - L1 regularisation strength (Issue #1953)
 * * `l2_weight_decay` - L2 regularisation strength (Issue #1953)
 *
 * # Returns
 * The calculated average weight
 */
export function calculate_weight(count: number, total_positive_activation: number, total_negative_activation: number, count_positive: number, count_negative: number, total_positive_adjusted_value: number, total_negative_adjusted_value: number, current_weight: number, generations: number, plank_constant: number, learning_rate: number, max_weight_adj_scale: number, limit_weight_scale: number, l1_weight_decay: number, l2_weight_decay: number): number;

/**
 * Issue #1960 - Batch calculate_weight for 4 synapses in a single WASM call.
 *
 * Amortises boundary crossing overhead by processing 4 weight calculations
 * at once. Each synapse provides 8 state values (count through currentWeight)
 * packed into a single Float64Array, plus shared config scalars.
 *
 * # Arguments
 * * `packed_state` — 32 f64 values (8 per synapse × 4): for each synapse,
 *   `[count, totalPosAct, totalNegAct, countPos, countNeg, totalPosAdj, totalNegAdj, currentWeight]`
 * * `generations` - Config generations value
 * * `plank_constant` - Minimum unit threshold
 * * `learning_rate` - Learning rate
 * * `max_weight_adj_scale` - Maximum weight adjustment scale
 * * `limit_weight_scale` - Global weight scale limit
 * * `l1_weight_decay` - L1 regularisation strength
 * * `l2_weight_decay` - L2 regularisation strength
 *
 * # Returns
 * Float64Array with 4 calculated weights
 *
 * # Malformed input (Issue #658)
 * The 8-value stride is walked four times, so a `packed_state` shorter than 32
 * values would index out of range — and a panic on wasm aborts the whole module
 * instance. Such a call returns an empty `Vec` instead, the sentinel a
 * successful call (always 4 weights) can never produce.
 */
export function calculate_weight_batch_4way(packed_state: Float64Array | number[], generations: number, plank_constant: number, learning_rate: number, max_weight_adj_scale: number, limit_weight_scale: number, l1_weight_decay: number, l2_weight_decay: number): Float64Array;

/**
 * Fused activate + Categorical Error (argmax misclassification) for batch scoring.
 *
 * Reference TypeScript: `NEAT-AI/src/costs/CategoricalError.ts`. For each
 * record, this compares the index of the largest target value (the true
 * class) with the index of the largest output value (the predicted class).
 * Each record contributes `0` for a correct prediction or `1` for an
 * incorrect one. The returned sum is therefore the **count of
 * misclassified records**; divide by `record_count` to obtain the mean
 * error rate (`1 - accuracy`).
 *
 * Ties resolve to the first index (standard argmax convention) on both the
 * target and output sides, matching the TS reference.
 *
 * This metric is intentionally **non-differentiable** — it is intended as a
 * scoring / early-stop signal, not a gradient source.
 *
 * # Arguments
 * * `network` - The compiled network to activate
 * * `records` - Packed array of `[inputs..., targets...]` records
 * * `input_size` - Number of inputs per record
 * * `num_outputs` - Number of outputs per record
 * * `forward_only` - If true, skip reset_state() (for forward-only networks)
 *
 * # Returns
 * Count of misclassified records (divide by record count for mean error
 * rate). Returns `0.0` when the record set is empty or `input_size +
 * num_outputs == 0`.
 *
 * Issue stSoftwareAU/NEAT-AI-core#88 — extend native scorer with the last
 * remaining built-in NEAT-AI cost function.
 */
export function categorical_error_sum_batch_packed(network: CompiledNetwork, records: Float32Array | number[], input_size: number, num_outputs: number, forward_only: boolean): number;

/**
 * JS `check_frozen_structure(request: string) -> string`.
 */
export function check_frozen_structure(request: string): string;

/**
 * JS `compact_creature(request: string) -> string`.
 */
export function compact_creature(request: string): string;

/**
 * Compute reverse topological order for backpropagation.
 *
 * Uses Kahn's algorithm on the forward connection graph. Returns neuron
 * indices ordered with output neurons first, then hidden neurons after
 * their downstream consumers. Input neurons are excluded. Neurons remaining
 * in cycles are appended at the end.
 */
export function compute_reverse_topological_order(from_indices: Uint32Array | number[], to_indices: Uint32Array | number[], num_neurons: number, num_inputs: number): Uint32Array;

/**
 * JS `compute_score_components(weights, biases) -> Float64Array of length 4`.
 */
export function compute_score_components(weights: Float64Array | number[], biases: Float64Array | number[]): Float64Array;

/**
 * JS `cost_facts(cost_name: string) -> string`: [`cost_facts_json`].
 */
export function cost_facts(cost_name: string): string;

/**
 * JS `cost_finalise_mean(cost_name, error_sum, record_count) -> number`.
 */
export function cost_finalise_mean(cost_name: string, error_sum: number, record_count: number): number;

/**
 * JS `cost_output_squash(cost_name, outputs) -> string | undefined`.
 */
export function cost_output_squash(cost_name: string, outputs: number): string | undefined;

/**
 * JS `cost_record_error(cost_name, targets: Float32Array, outputs: Float32Array)
 * -> number`; throws when core cannot score the record.
 */
export function cost_record_error(cost_name: string, targets: Float32Array | number[], outputs: Float32Array | number[]): number;

/**
 * JS `cost_should_stop_early(error, target_error, cost_name) -> boolean`.
 */
export function cost_should_stop_early(error: number, target_error: number, cost_name: string): boolean;

/**
 * JS `creature_round_trip(request: string) -> string`.
 */
export function creature_round_trip(request: string): string;

/**
 * JS `creature_validate(request: string) -> string`.
 */
export function creature_validate(request: string): string;

/**
 * JS `creature_validate_packed(request: Uint8Array, memetic: string) -> string`.
 */
export function creature_validate_packed(request: Uint8Array | number[], memetic: string): string;

/**
 * Fused activate + Cross Entropy calculation for batch scoring.
 *
 * Cross Entropy formula per record ([`cross_entropy_record`]): -(1/n) * Σ(t * log(o) + (1-t) * log(1-o))
 * Output values are clamped to [1e-15, 1-1e-15] to prevent log(0).
 *
 * # Arguments
 * * `network` - The compiled network to activate
 * * `records` - Packed array of `[inputs..., targets...]` records
 * * `input_size` - Number of inputs per record
 * * `num_outputs` - Number of outputs per record
 * * `forward_only` - If true, skip reset_state() (for forward-only networks)
 *
 * # Returns
 * Sum of per-record Cross Entropy errors (divide by record count for mean)
 */
export function cross_entropy_sum_batch_packed(network: CompiledNetwork, records: Float32Array | number[], input_size: number, num_outputs: number, forward_only: boolean): number;

/**
 * JS `derivative(squash_type, value)`.
 */
export function derivative(squash_type: number, value: number): number;

/**
 * Detect whether the topology contains cycles among non-input neurons.
 *
 * Uses Kahn's algorithm on non-input neurons. Self-loops are explicitly
 * detected as cycles.
 *
 * # Cost
 *
 * Linear in neurons plus synapses (NEAT-AI#3832). The relaxation pass reads
 * an outward adjacency built once up front; it used to rescan the whole
 * synapse list for every dequeued neuron, which is `O(neurons × synapses)` —
 * 10.8 ms of the 10.9 ms `creature_validate` spent on a 4 272-neuron,
 * 22 928-synapse production creature, and the same cost again on every
 * `TypedTopology.detectCycles` call from the host.
 *
 * # Returns
 * `0` if acyclic, `1` if a cycle is detected.
 */
export function detect_cycles(from_indices: Uint32Array | number[], to_indices: Uint32Array | number[], num_neurons: number, num_inputs: number): number;

/**
 * Issue #1519 - WASM-exported standalone elastic error distribution.
 *
 * Distributes `error` across links proportional to activation² × safeZoneFactor,
 * with weight-based fallback when activations are near zero, and equal split
 * as a last resort.
 *
 * # Arguments
 * * `error` - The error value to distribute
 * * `activations` - Float32Array of link activation values
 * * `safe_zone_factors` - Float32Array of safe zone factors (0-1)
 * * `weights` - Float32Array of synapse weights (for fallback)
 * * `plank_constant` - Threshold for floating-point comparisons
 *
 * # Returns
 * `Vec<f32>` of error shares, one per link. Sum equals `error`.
 */
export function distribute_elastic_error(error: number, activations: Float32Array | number[], safe_zone_factors: Float32Array | number[], weights: Float32Array | number[], plank_constant: number): Float32Array;

/**
 * JS `father_renames(mother: string, mother_synapses: Float64Array, father:
 * string, father_synapses: Float64Array, location_threshold: number) -> string`,
 * each parent as [`father_renames_indexed`] has it; throws when one cannot be
 * read.
 */
export function father_renames(mother: string, mother_synapses: Float64Array | number[], father: string, father_synapses: Float64Array | number[], location_threshold: number): string;

/**
 * Fold observed constants through the canonical indexed batch implementation.
 * Arrays retain f64 values and avoid serialising a creature graph to JSON.
 */
export function fold_traced_constants_indexed(input: number, output: number, biases: Float64Array | number[], squashes: Uint8Array | number[], from: Uint32Array | number[], to: Uint32Array | number[], weights: Float64Array | number[], indices: Uint32Array | number[], values: Float64Array | number[]): Float64Array;

/**
 * Free all training state memory.
 *
 * Call this when training is complete to release WASM linear memory.
 */
export function free_training_state(): void;

/**
 * JS `fused_error_distribution(...)`.
 */
export function fused_error_distribution(neuron_squash_type: number, neuron_activation: number, neuron_target_activation: number, neuron_hint_value: number, upstream_squash_types: Uint8Array | number[], upstream_hint_values: Float32Array | number[], upstream_activations: Float32Array | number[], synapse_weights: Float32Array | number[]): Float32Array;

/**
 * JS `genetic_compatibility(mother: string, father: string) -> number`, each a
 * JSON array of hidden neurons' UUIDs; throws when one is not.
 */
export function genetic_compatibility(mother: string, father: string): number;

/**
 * JS `get_range(squash_type) -> Float32Array of [low, high]`.
 */
export function get_range(squash_type: number): Float32Array;

/**
 * JS `gradient_depth(creature: string, samples: Float32Array, limit?) -> string`.
 */
export function gradient_depth(creature: string, samples: Float32Array | number[], limit?: number | null): string;

/**
 * JS `group_relative_advantages(scores: Float64Array, species: Int32Array,
 * centred_rank: boolean, min_cohort_size?, eps?, clip?) -> Float64Array`; throws
 * when one array is longer. A centred rank has no `eps` or `clip`.
 */
export function group_relative_advantages(scores: Float64Array | number[], species: Int32Array | number[], centred_rank: boolean, min_cohort_size?: number | null, eps?: number | null, clip?: number | null): Float64Array;

/**
 * Check duplicate endpoint keys with the canonical ingestion grouping policy.
 * The host may skip JSON coalescing only when this answers false.
 */
export function has_duplicate_synapses_indexed(from: Uint32Array | number[], to: Uint32Array | number[], roles: Uint8Array | number[], if_targets: Uint32Array | number[]): boolean;

/**
 * Fused activate + Hinge Loss calculation for batch scoring.
 *
 * Hinge formula per record ([`hinge_record`]): Σmax(0, 1 - target * output)
 * Note: Unlike MSE/MAE, Hinge does NOT divide by number of outputs per record.
 *
 * # Arguments
 * * `network` - The compiled network to activate
 * * `records` - Packed array of `[inputs..., targets...]` records
 * * `input_size` - Number of inputs per record
 * * `num_outputs` - Number of outputs per record
 * * `forward_only` - If true, skip reset_state() (for forward-only networks)
 *
 * # Returns
 * Sum of per-record Hinge errors (divide by record count for mean)
 */
export function hinge_sum_batch_packed(network: CompiledNetwork, records: Float32Array | number[], input_size: number, num_outputs: number, forward_only: boolean): number;

/**
 * Initialise persistent training state for an epoch.
 *
 * Allocates and zeroes the synapse and neuron state arrays in WASM linear
 * memory. Call this once at the start of each training epoch.
 *
 * # Arguments
 * * `num_synapses` - Number of synapses in the network
 * * `num_neurons` - Number of neurons in the network
 *
 * # Panics
 *
 * Panics when either count is so large that its packed buffer size does not
 * fit `usize`. Wrapping instead would resize the buffer to a handful of values
 * while the recorded count stayed huge, and every later accumulation would be
 * dropped by the length guard — an epoch that trains nothing and reports
 * success.
 */
export function init_training_state(num_synapses: number, num_neurons: number): void;

/**
 * JS `is_better_champion(candidate_score, best_score) -> boolean`.
 */
export function is_better_champion(candidate_score: number, best_score: number): boolean;

/**
 * JS `layer_bucket(source_only: Uint8Array, outputs, from: Uint32Array,
 * to: Uint32Array, index) -> string`; throws when there is no such neuron.
 */
export function layer_bucket(source_only: Uint8Array | number[], outputs: number, from: Uint32Array | number[], to: Uint32Array | number[], index: number): string;

/**
 * JS `limit_range(squash_type, value) -> number`.
 */
export function limit_range(squash_type: number, value: number): number;

/**
 * Fused activate + MAE (Mean Absolute Error) calculation for batch scoring.
 *
 * Like `mse_sum_batch_packed`, this processes a batch of `[inputs..., targets...]` records
 * in a single WASM call, returning the sum of per-record MAE errors.
 *
 * MAE formula per record ([`mae_record`]): (1/n) * Σ|target - output|
 *
 * # Arguments
 * * `network` - The compiled network to activate
 * * `records` - Packed array of `[inputs..., targets...]` records
 * * `input_size` - Number of inputs per record
 * * `num_outputs` - Number of outputs per record
 * * `forward_only` - If true, skip reset_state() (for forward-only networks)
 *
 * # Returns
 * Sum of per-record MAE errors (divide by record count for mean)
 */
export function mae_sum_batch_packed(network: CompiledNetwork, records: Float32Array | number[], input_size: number, num_outputs: number, forward_only: boolean): number;

/**
 * JS `magnitude_cost() -> number`: the multiplier of the mean magnitude
 * penalty in the complexity penalty.
 */
export function magnitude_cost(): number;

/**
 * JS `magnitude_penalty(value) -> number`; the sign is ignored and infinities
 * are clamped, so it throws only on NaN.
 */
export function magnitude_penalty(value: number): number;

/**
 * Fused activate + MAPE (Mean Absolute Percentage Error) calculation for batch scoring.
 *
 * MAPE formula per record ([`mape_record`]): (1/n) * Σ|(output - target) / max(target, ε)|
 *
 * # Arguments
 * * `network` - The compiled network to activate
 * * `records` - Packed array of `[inputs..., targets...]` records
 * * `input_size` - Number of inputs per record
 * * `num_outputs` - Number of outputs per record
 * * `forward_only` - If true, skip reset_state() (for forward-only networks)
 *
 * # Returns
 * Sum of per-record MAPE errors (divide by record count for mean)
 */
export function mape_sum_batch_packed(network: CompiledNetwork, records: Float32Array | number[], input_size: number, num_outputs: number, forward_only: boolean): number;

/**
 * JS `mean_magnitude_penalty(values: Float64Array) -> number`; non-finite
 * values are skipped, and no finite value answers 0. Never throws.
 */
export function mean_magnitude_penalty(values: Float64Array | number[]): number;

/**
 * JS `memetic_history(record: string) -> string`: where a record's biases and
 * weights have been heading, and the ancestry of the generation after it.
 */
export function memetic_history(record: string): string;

/**
 * JS `most_diverse(count, compatibility) -> number`.
 */
export function most_diverse(count: number, compatibility: (position: number) => number): number;

/**
 * Fused activate + MSE (Mean Squared Error) calculation for batch scoring.
 *
 * This is a scoring fast-path designed to minimise JS/WASM boundary crossings:
 * - Each record is laid out as: [inputs..., targets...]
 * - `input_size` must match the number of input floats in each record.
 * - `num_outputs` must match the number of target/output floats in each record.
 *
 * Returns the **sum** of per-record MSE values (not averaged over records).
 *
 * When `forward_only=true`, we skip clearing `network.activations` between records
 * because v4+ forward-only creatures guarantee there are no recurrent/back edges.
 * When `forward_only=false`, we must call `reset_state()` each record to preserve
 * stateless semantics (`feedbackLoop=false`) and avoid state leakage.
 *
 * Issue #118x - Fuse activate + MSE for scoring performance.
 * Issue #1202 - Use 4-record SIMD batching for forward-only networks.
 */
export function mse_sum_batch_packed(network: CompiledNetwork, records: Float32Array | number[], input_size: number, num_outputs: number, forward_only: boolean): number;

/**
 * Fused activate + MSLE (Mean Squared Logarithmic Error) calculation for batch scoring.
 *
 * MSLE formula per record ([`msle_record`]): Σ(log(max(target, ε)) - log(max(output, ε)))
 * Note: Unlike MSE/MAE, MSLE does NOT divide by number of outputs per record.
 *
 * # Arguments
 * * `network` - The compiled network to activate
 * * `records` - Packed array of `[inputs..., targets...]` records
 * * `input_size` - Number of inputs per record
 * * `num_outputs` - Number of outputs per record
 * * `forward_only` - If true, skip reset_state() (for forward-only networks)
 *
 * # Returns
 * Sum of per-record MSLE errors (divide by record count for mean)
 */
export function msle_sum_batch_packed(network: CompiledNetwork, records: Float32Array | number[], input_size: number, num_outputs: number, forward_only: boolean): number;

/**
 * JS `mutate_creature_turn(request: string, random: () => number) -> string`: every
 * mutation of a creature's turn, and the repair after them, in one copy of it.
 */
export function mutate_creature_turn(request: string, random: () => number): string;

/**
 * JS `neuron_depths(source_only: Uint8Array, outputs, from: Uint32Array,
 * to: Uint32Array) -> Uint32Array`.
 */
export function neuron_depths(source_only: Uint8Array | number[], outputs: number, from: Uint32Array | number[], to: Uint32Array | number[]): Uint32Array;

/**
 * JS `prune_neuron(request: string) -> string`.
 */
export function prune_neuron(request: string): string;

/**
 * JS `prune_synapse(request: string) -> string`.
 */
export function prune_synapse(request: string): string;

/**
 * Read all neuron state as a bulk f64 array.
 *
 * Returns the entire neuron state buffer (num_neurons × 3 values).
 * More efficient than calling `read_neuron_state` per neuron.
 */
export function read_all_neuron_state(): Float64Array;

/**
 * Read all synapse state as a bulk f64 array.
 *
 * Returns the entire synapse state buffer (num_synapses × 7 values).
 * More efficient than calling `read_synapse_state` per synapse.
 */
export function read_all_synapse_state(): Float64Array;

/**
 * Read the persistent state for a single neuron.
 *
 * Returns a packed f64 array with 3 values:
 *   [count, totalBias, totalAdjustedBias]
 */
export function read_neuron_state(index: number): Float64Array;

/**
 * Read the persistent state for a single synapse.
 *
 * Returns a packed f64 array with 7 values:
 *   [count, totalPositiveActivation, totalNegativeActivation,
 *    countPositiveActivations, countNegativeActivations,
 *    totalPositiveAdjustedValue, totalNegativeAdjustedValue]
 */
export function read_synapse_state(index: number): Float64Array;

/**
 * JS `refit_frozen(request: string) -> string`.
 */
export function refit_frozen(request: string): string;

/**
 * Reset all training state to zero without deallocating.
 *
 * More efficient than `init_training_state` when the network size
 * hasn't changed — avoids reallocation.
 */
export function reset_training_state(): void;

/**
 * JS `restore_memetic(request: string) -> string`: the creature a memetic record
 * describes.
 */
export function restore_memetic(request: string): string;

/**
 * JS `safe_zone_adjustment(squash_type, raw_input, error, weight)`.
 */
export function safe_zone_adjustment(squash_type: number, raw_input: number, error: number, weight: number): number;

/**
 * JS `safe_zone_adjustment_batch(squash_types, raw_inputs, error, weights)`.
 */
export function safe_zone_adjustment_batch(squash_types: Uint8Array | number[], raw_inputs: Float32Array | number[], error: number, weights: Float32Array | number[]): Float32Array;

/**
 * Scan for available forward-only connection slots.
 *
 * Returns all `(from, to)` pairs where `from < to`, `to >= num_inputs`, the
 * target neuron is not constant, and no connection already exists.
 *
 * Issue #387 — existence is answered from a compressed per-`from` run of
 * existing targets (an `O(n + synapses)` adjacency built once), merge-walked
 * against the candidate range. The previous implementation allocated a dense
 * `n × n` boolean matrix for the same answer: 2.78 MB zeroed per call on the
 * production topology to record ~21.5k synapses, a fill factor under 0.8%.
 * The candidate count is also computed up front so the result vector is
 * allocated exactly once at its final size instead of growing through a
 * realloc chain. Output — pairs and their order — is unchanged.
 *
 * Sorted input is *not* required: each per-`from` run is sorted on build, so
 * an unsorted or duplicate-bearing edge list yields the same answer.
 *
 * # Returns
 * Flattened `[from, to, from, to, ...]` pairs. Returns an empty vector for
 * malformed input — mismatched `from`/`to` lengths, an implausibly large
 * `num_neurons`, or a candidate count whose result vector could not be
 * addressed — rather than panicking (which would trap under WASM).
 */
export function scan_available_connections(from_indices: Uint32Array | number[], to_indices: Uint32Array | number[], is_constant: Uint8Array | number[], num_neurons: number, num_inputs: number): Uint32Array;

/**
 * JS `scan_max_bias(weights, biases, exclude_idx, new_bias) -> Float64Array of [max, second_max]`.
 */
export function scan_max_bias(weights: Float64Array | number[], biases: Float64Array | number[], exclude_idx: number, new_bias: number): Float64Array;

/**
 * JS `scan_max_weight(weights, biases, exclude_idx, new_weight) -> Float64Array of [max, second_max]`.
 */
export function scan_max_weight(weights: Float64Array | number[], biases: Float64Array | number[], exclude_idx: number, new_weight: number): Float64Array;

/**
 * JS `score_verified_prune(request: string, scorer: (creature: string) => string,
 * expired: () => boolean) -> string`.
 *
 * The scorer must return a JSON string. A scorer that throws answers
 * `SCORER_FAILED` carrying the thrown string or `Error.message` (an object whose
 * `message` accessor throws answers `SCORER_FAILED` too); one that
 * returns a non-string answers `SCORER_FAILED` too. A deadline callback that
 * throws, or answers a non-boolean, stops the search exactly as an expired
 * deadline does (`DEADLINE_EXCEEDED`, no creature, the caller keeps its own),
 * so it can never promote a result. Nothing here panics.
 */
export function score_verified_prune(request: string, scorer: (creature: string) => string, expired: () => boolean): string;

/**
 * JS `serial_chains(source_only: Uint8Array, outputs, from: Uint32Array,
 * to: Uint32Array) -> Uint32Array`: for each chain, its first depth, how many
 * members it has, and those.
 */
export function serial_chains(source_only: Uint8Array | number[], outputs: number, from: Uint32Array | number[], to: Uint32Array | number[]): Uint32Array;

/**
 * JS `shared_fitness(scores: Float64Array, species: Int32Array) -> Float64Array`;
 * throws when one is longer.
 */
export function shared_fitness(scores: Float64Array | number[], species: Int32Array | number[]): Float64Array;

/**
 * JS `soft_compatibility_gate(count, power, max_draws, random, compatibility) ->
 * number`.
 */
export function soft_compatibility_gate(count: number, power: number, max_draws: number, random: () => number, compatibility: (position: number) => number): number;

/**
 * JS `squash(squash_type, value)` → `apply_squash(SquashType, f32)`.
 */
export function squash(squash_type: number, value: number): number;

/**
 * JS `sum_magnitude_penalties(weights: Float64Array, biases: Float64Array)
 * -> number`; weights then biases, left to right. Throws on NaN.
 */
export function sum_magnitude_penalties(weights: Float64Array | number[], biases: Float64Array | number[]): number;

/**
 * JS `synthetic_connections(request: string) -> string`.
 */
export function synthetic_connections(request: string): string;

/**
 * JS `tournament_size(population, min_size?, exponent?, cap_fraction?) -> number`.
 */
export function tournament_size(population: number, min_size?: number | null, exponent?: number | null, cap_fraction?: number | null): number;

/**
 * JS `training_config(options: string, random: () => number) -> string`.
 */
export function training_config(options: string, random: () => number): string;

/**
 * JS `unsquash(squash_type, activation, hint)`.
 */
export function unsquash(squash_type: number, activation: number, hint: number): number;

/**
 * JS `untrained_connections(weights: Float64Array, threshold?) -> Uint32Array`.
 */
export function untrained_connections(weights: Float64Array | number[], threshold?: number | null): Uint32Array;

/**
 * JS `validate_output_weights(weights: Float32Array, outputs: number) -> string`.
 */
export function validate_output_weights(weights: Float32Array | number[], outputs: number): string;

/**
 * JS `validate_range(squash_type, activation) -> boolean`.
 */
export function validate_range(squash_type: number, activation: number): boolean;

/**
 * Validate structural integrity of a typed topology.
 *
 * Checks:
 * - No synapse targets an input neuron.
 * - Constant neurons have no inward connections.
 * - Hidden neurons have at least 1 inward and 1 outward connection.
 * - Non-input neuron biases are finite.
 * - IF neurons have at least 3 inward connections with condition,
 *   positive (or standard), and negative synapse types.
 */
export function validate_structural_integrity(from_indices: Uint32Array | number[], to_indices: Uint32Array | number[], is_constant: Uint8Array | number[], squash_types: Uint8Array | number[], biases: Float64Array | number[], num_inputs: number, num_outputs: number, synapse_types: Uint8Array | number[]): Int32Array;

/**
 * Validate topology synapse ordering and forward-only constraints.
 *
 * Checks that synapses are sorted (ascending `from`, then ascending `to`
 * within the same `from`), contain no self-connections, and contain no
 * backward connections (`from > to`).
 *
 * Every synapse is read as carrying the **same** role, so a repeated
 * `(from, to)` pair is a [`DUPLICATE_CONNECTION`] whatever the roles say.
 * A caller holding the roles wants [`validate_topology_typed`], which keys
 * the pair by role as a creature does (Issue #577).
 *
 * # Arguments
 * * `from_indices` - source neuron index per synapse
 * * `to_indices` - destination neuron index per synapse
 *
 * # Returns
 * A two-element vector `[error_code, synapse_index]`.
 */
export function validate_topology(from_indices: Uint32Array | number[], to_indices: Uint32Array | number[]): Int32Array;

/**
 * Batch topology validation for multiple creatures.
 *
 * Validates multiple topologies in a single call to amortise WASM boundary
 * crossing. Each topology's `from`/`to` indices are concatenated; the
 * `lengths` array specifies per-topology synapse counts.
 *
 * # Returns
 * `[error_code_0, synapse_index_0, error_code_1, synapse_index_1, ...]`.
 */
export function validate_topology_batch(all_from_indices: Uint32Array | number[], all_to_indices: Uint32Array | number[], lengths: Uint32Array | number[]): Int32Array;

/**
 * [`validate_topology`] with the synapse roles, which complete the sort key.
 *
 * A creature keys its synapses by `(from, to, type)` (Issue #577), so an
 * ordered pair may appear once **per role** — how one source feeds both
 * branches of an `IF` neuron without an IDENTITY relay in between. Within a
 * repeated pair the roles must still ascend ([`SORT_ERROR_TYPE`]), and an
 * exact repeat of the triple is still a [`DUPLICATE_CONNECTION`].
 *
 * Whether the *target* may read more than one role is a question about its
 * squash, which this gate is not given: `creature_validate` rule 26 and
 * [`crate::creature::validate_no_duplicate_synapses`] are where a repeated
 * pair into a non-`IF` neuron is rejected.
 *
 * # Arguments
 * * `from_indices` - source neuron index per synapse
 * * `to_indices` - destination neuron index per synapse
 * * `synapse_types` - [`SynapseType`] code per synapse, same length as both
 *
 * # Returns
 * A two-element vector `[error_code, synapse_index]`; a `synapse_types`
 * length that does not match reports [`MALFORMED_BUFFER`].
 */
export function validate_topology_typed(from_indices: Uint32Array | number[], to_indices: Uint32Array | number[], synapse_types: Uint8Array | number[]): Int32Array;

/**
 * JS `value_penalty(value) -> number`; throws on a negative or non-finite value.
 */
export function value_penalty(value: number): number;

/**
 * JS `version() -> string` — returns the `neat-core` Cargo package version.
 */
export function version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_bredchild_free: (a: number, b: number) => void;
    readonly __wbg_compilednetwork_free: (a: number, b: number) => void;
    readonly __wbg_errorrecorder_free: (a: number, b: number) => void;
    readonly __wbg_fitnessranking_free: (a: number, b: number) => void;
    readonly accumulate_bias_batch_4way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly accumulate_bias_batch_8way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly accumulate_bias_persistent_4way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly accumulate_bias_persistent_8way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly accumulate_weight_batch_4way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly accumulate_weight_batch_8way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly accumulate_weight_persistent_4way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly accumulate_weight_persistent_8way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly apply_remove_neuron_compensation_rows: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly bredchild_json: (a: number) => [number, number];
    readonly bredchild_synapses: (a: number) => [number, number];
    readonly breed: (a: number, b: number, c: number, d: number, e: number, f: number, g: any, h: any) => number;
    readonly calculate_bias: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => number;
    readonly calculate_bias_batch_4way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly calculate_error: (a: number, b: number, c: number, d: number) => number;
    readonly calculate_score: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
    readonly calculate_weight: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => number;
    readonly calculate_weight_batch_4way: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly categorical_error_sum_batch_packed: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly check_frozen_structure: (a: number, b: number) => [number, number];
    readonly compact_creature: (a: number, b: number) => [number, number];
    readonly compilednetwork_activate: (a: number, b: number, c: number, d: number) => [number, number];
    readonly compilednetwork_activate_and_trace: (a: number, b: number, c: number, d: number) => [number, number];
    readonly compilednetwork_activate_and_trace_batch_4way: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly compilednetwork_activate_into: (a: number, b: number, c: number, d: number, e: number, f: any) => void;
    readonly compilednetwork_activate_view: (a: number, b: number, c: number, d: number) => [number, number];
    readonly compilednetwork_new: (a: number, b: number) => [number, number, number];
    readonly compilednetwork_num_inputs: (a: number) => number;
    readonly compilednetwork_num_neurons: (a: number) => number;
    readonly compilednetwork_num_synapses: (a: number) => number;
    readonly compilednetwork_reset_state: (a: number) => void;
    readonly compilednetwork_to_dot: (a: number, b: number) => [number, number];
    readonly compilednetwork_to_topology_json: (a: number, b: number) => [number, number];
    readonly compute_reverse_topological_order: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly compute_score_components: (a: number, b: number, c: number, d: number) => [number, number];
    readonly cost_facts: (a: number, b: number) => [number, number];
    readonly cost_finalise_mean: (a: number, b: number, c: number, d: number) => number;
    readonly cost_output_squash: (a: number, b: number, c: number) => [number, number];
    readonly cost_record_error: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly cost_should_stop_early: (a: number, b: number, c: number, d: number) => number;
    readonly creature_round_trip: (a: number, b: number) => [number, number];
    readonly creature_validate: (a: number, b: number) => [number, number];
    readonly creature_validate_packed: (a: number, b: number, c: number, d: number) => [number, number];
    readonly cross_entropy_sum_batch_packed: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly derivative: (a: number, b: number) => number;
    readonly detect_cycles: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly distribute_elastic_error: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly errorrecorder_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number) => [number, number, number];
    readonly errorrecorder_record: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly father_renames: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly fitnessranking_adjusted_total: (a: number) => number;
    readonly fitnessranking_fitness_proportionate: (a: number, b: any) => [number, number, number];
    readonly fitnessranking_min: (a: number) => number;
    readonly fitnessranking_new: (a: number, b: number) => [number, number, number];
    readonly fitnessranking_order: (a: number) => [number, number];
    readonly fitnessranking_power: (a: number, b: number, c: any) => [number, number, number];
    readonly fitnessranking_total: (a: number) => number;
    readonly fitnessranking_tournament: (a: number, b: number, c: number, d: any) => [number, number, number];
    readonly fold_traced_constants_indexed: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => [number, number, number, number];
    readonly free_training_state: () => void;
    readonly fused_error_distribution: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => [number, number];
    readonly genetic_compatibility: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly get_range: (a: number) => [number, number];
    readonly gradient_depth: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly group_relative_advantages: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly has_duplicate_synapses_indexed: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
    readonly hinge_sum_batch_packed: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly init_training_state: (a: number, b: number) => void;
    readonly is_better_champion: (a: number, b: number) => number;
    readonly layer_bucket: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly limit_range: (a: number, b: number) => number;
    readonly mae_sum_batch_packed: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly magnitude_cost: () => number;
    readonly magnitude_penalty: (a: number) => [number, number, number];
    readonly mape_sum_batch_packed: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly mean_magnitude_penalty: (a: number, b: number) => number;
    readonly memetic_history: (a: number, b: number) => [number, number];
    readonly most_diverse: (a: number, b: any) => [number, number, number];
    readonly mse_sum_batch_packed: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly msle_sum_batch_packed: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly mutate_creature_turn: (a: number, b: number, c: any) => [number, number];
    readonly neuron_depths: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly prune_neuron: (a: number, b: number) => [number, number];
    readonly prune_synapse: (a: number, b: number) => [number, number];
    readonly read_all_neuron_state: () => [number, number];
    readonly read_all_synapse_state: () => [number, number];
    readonly read_neuron_state: (a: number) => [number, number];
    readonly read_synapse_state: (a: number) => [number, number];
    readonly refit_frozen: (a: number, b: number) => [number, number];
    readonly reset_training_state: () => void;
    readonly restore_memetic: (a: number, b: number) => [number, number];
    readonly safe_zone_adjustment: (a: number, b: number, c: number, d: number) => number;
    readonly safe_zone_adjustment_batch: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly scan_available_connections: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly scan_max_bias: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly scan_max_weight: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly score_verified_prune: (a: number, b: number, c: any, d: any) => [number, number];
    readonly serial_chains: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly shared_fitness: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly soft_compatibility_gate: (a: number, b: number, c: number, d: any, e: any) => [number, number, number];
    readonly squash: (a: number, b: number) => number;
    readonly sum_magnitude_penalties: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly synthetic_connections: (a: number, b: number) => [number, number];
    readonly tournament_size: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly training_config: (a: number, b: number, c: any) => [number, number];
    readonly unsquash: (a: number, b: number, c: number) => number;
    readonly untrained_connections: (a: number, b: number, c: number, d: number) => [number, number];
    readonly validate_output_weights: (a: number, b: number, c: number) => [number, number];
    readonly validate_range: (a: number, b: number) => number;
    readonly validate_structural_integrity: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => [number, number];
    readonly validate_topology: (a: number, b: number, c: number, d: number) => [number, number];
    readonly validate_topology_batch: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly validate_topology_typed: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly value_penalty: (a: number) => [number, number, number];
    readonly version: () => [number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
