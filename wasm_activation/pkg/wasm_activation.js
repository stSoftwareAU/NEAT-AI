/* @ts-self-types="./wasm_activation.d.ts" */

/**
 * What `breed` answers. JS reads `json` first: `synapses()` gives the numbers
 * away, and this with them. A caller that does not want these calls `free()`.
 */
export class BredChild {
    static __wrap(ptr) {
        const obj = Object.create(BredChild.prototype);
        obj.__wbg_ptr = ptr;
        BredChildFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        BredChildFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_bredchild_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    get json() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.bredchild_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Float64Array}
     */
    synapses() {
        const ptr = this.__destroy_into_raw();
        const ret = wasm.bredchild_synapses(ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) BredChild.prototype[Symbol.dispose] = BredChild.prototype.free;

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
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CompiledNetworkFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_compilednetwork_free(ptr, 0);
    }
    /**
     * Activate the network with the given input values
     * Returns the output values
     * Issue #1175 - Uses typed structs for better cache locality
     * Issue #1177 - Inlines common squash functions to avoid function call overhead
     * @param {Float32Array | number[]} input
     * @param {number} num_outputs
     * @returns {Float32Array}
     */
    activate(input, num_outputs) {
        const val2 = +num_outputs;
        const ptr0 = passArrayF32ToWasm0(input, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.compilednetwork_activate(this.__wbg_ptr, ptr0, len0, val2);
        var v3 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v3;
    }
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
     * @param {Float32Array | number[]} input
     * @param {number} num_outputs
     * @returns {Float32Array}
     */
    activate_and_trace(input, num_outputs) {
        const val2 = +num_outputs;
        const ptr0 = passArrayF32ToWasm0(input, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.compilednetwork_activate_and_trace(this.__wbg_ptr, ptr0, len0, val2);
        var v3 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v3;
    }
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
     * @param {Float32Array | number[]} inputs
     * @param {number} input_size
     * @param {number} num_outputs
     * @returns {Float32Array}
     */
    activate_and_trace_batch_4way(inputs, input_size, num_outputs) {
        const val2 = +input_size;
        const val3 = +num_outputs;
        const ptr0 = passArrayF32ToWasm0(inputs, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.compilednetwork_activate_and_trace_batch_4way(this.__wbg_ptr, ptr0, len0, val2, val3);
        var v4 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v4;
    }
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
     * @param {Float32Array | number[]} input
     * @param {Float32Array} output
     */
    activate_into(input, output) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArrayF32ToWasm0(input, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArrayF32ToWasm0(output, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
            throw e;
        }
        wasm.compilednetwork_activate_into(this.__wbg_ptr, ptr0, len0, ptr1, len1, output);
    }
    /**
     * Activate the network and return a freshly allocated `Vec<f32>` of outputs.
     *
     * On WASM this surfaces as `activate_view`. The original wrapper crate
     * returned a zero-copy view over the activations buffer; this safe variant
     * returns a copy to keep the surface safe (no `unsafe` blocks). The JS
     * signature is preserved so existing TS wrappers continue to compile.
     * @param {Float32Array | number[]} input
     * @param {number} num_outputs
     * @returns {Float32Array}
     */
    activate_view(input, num_outputs) {
        const val2 = +num_outputs;
        const ptr0 = passArrayF32ToWasm0(input, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.compilednetwork_activate_view(this.__wbg_ptr, ptr0, len0, val2);
        var v3 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v3;
    }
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
     * @param {Uint8Array | number[]} data
     */
    constructor(data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.compilednetwork_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        CompiledNetworkFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Get the number of input neurons
     * @returns {number}
     */
    get num_inputs() {
        const ret = wasm.compilednetwork_num_inputs(this.__wbg_ptr);
        return ret;
    }
    /**
     * Get the number of neurons in the network
     * @returns {number}
     */
    get num_neurons() {
        const ret = wasm.compilednetwork_num_neurons(this.__wbg_ptr);
        return ret;
    }
    /**
     * Get the number of synapses in the network
     * @returns {number}
     */
    get num_synapses() {
        const ret = wasm.compilednetwork_num_synapses(this.__wbg_ptr);
        return ret;
    }
    /**
     * Reset non-input activations to 0.0.
     *
     * This is important for parity with the JS implementation when
     * `feedbackLoop=false` (stateless activation). Without this, the reused
     * activation buffer can leak state between calls, effectively behaving
     * like a feedback loop.
     */
    reset_state() {
        wasm.compilednetwork_reset_state(this.__wbg_ptr);
    }
    /**
     * Export this network as a DOT (Graphviz) string.
     *
     * See [`to_dot`] for format details and determinism guarantees.
     *
     * `num_outputs` is required because [`CompiledNetwork`] itself does not
     * record the output count — outputs are the last `num_outputs` neurons
     * by construction.
     * @param {number} num_outputs
     * @returns {string}
     */
    to_dot(num_outputs) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.compilednetwork_to_dot(this.__wbg_ptr, num_outputs);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Export this network as a topology JSON string.
     *
     * See [`to_topology_json`] for format details and determinism guarantees.
     * @param {number} num_outputs
     * @returns {string}
     */
    to_topology_json(num_outputs) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.compilednetwork_to_topology_json(this.__wbg_ptr, num_outputs);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}
if (Symbol.dispose) CompiledNetwork.prototype[Symbol.dispose] = CompiledNetwork.prototype.free;

/**
 * JS `new ErrorRecorder(...)`: one creature, ready to record samples.
 */
export class ErrorRecorder {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ErrorRecorderFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_errorrecorder_free(ptr, 0);
    }
    /**
     * Pack a creature. The arrays are [`RecordTopologyInput`]'s fields.
     * @param {Uint8Array | number[]} neuron_types
     * @param {Uint8Array | number[]} squash_types
     * @param {Float64Array | number[]} biases
     * @param {Float64Array | number[]} range_low
     * @param {Float64Array | number[]} range_high
     * @param {Uint32Array | number[]} inward_counts
     * @param {Uint32Array | number[]} from
     * @param {Float64Array | number[]} weights
     * @param {Uint8Array | number[]} roles
     * @param {number} output_count
     */
    constructor(neuron_types, squash_types, biases, range_low, range_high, inward_counts, from, weights, roles, output_count) {
        const val10 = +output_count;
        let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8;
        try {
            ptr0 = passArray8ToWasm0(neuron_types, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(squash_types, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArrayF64ToWasm0(biases, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
            ptr3 = passArrayF64ToWasm0(range_low, wasm.__wbindgen_malloc);
            len3 = WASM_VECTOR_LEN;
            ptr4 = passArrayF64ToWasm0(range_high, wasm.__wbindgen_malloc);
            len4 = WASM_VECTOR_LEN;
            ptr5 = passArray32ToWasm0(inward_counts, wasm.__wbindgen_malloc);
            len5 = WASM_VECTOR_LEN;
            ptr6 = passArray32ToWasm0(from, wasm.__wbindgen_malloc);
            len6 = WASM_VECTOR_LEN;
            ptr7 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
            len7 = WASM_VECTOR_LEN;
            ptr8 = passArray8ToWasm0(roles, wasm.__wbindgen_malloc);
            len8 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr8) { wasm.__wbindgen_free(ptr8, len8 * 1, 1); }
            if (ptr7) { wasm.__wbindgen_free(ptr7, len7 * 8, 8); }
            if (ptr6) { wasm.__wbindgen_free(ptr6, len6 * 4, 4); }
            if (ptr5) { wasm.__wbindgen_free(ptr5, len5 * 4, 4); }
            if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 8, 8); }
            if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 8, 8); }
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.errorrecorder_new(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, val10);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        ErrorRecorderFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Record one sample.
     * @param {Float32Array | number[]} activations
     * @param {Float32Array | number[]} expected
     * @returns {Float64Array}
     */
    record(activations, expected) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArrayF32ToWasm0(activations, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArrayF32ToWasm0(expected, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
            throw e;
        }
        const ret = wasm.errorrecorder_record(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v3;
    }
}
if (Symbol.dispose) ErrorRecorder.prototype[Symbol.dispose] = ErrorRecorder.prototype.free;

/**
 * JS `new FitnessRanking(scores: Float64Array)`: candidates ranked once, to
 * choose many parents from.
 */
export class FitnessRanking {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        FitnessRankingFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_fitnessranking_free(ptr, 0);
    }
    /**
     * See [`FitnessRanking::adjusted_total`].
     * @returns {number}
     */
    adjusted_total() {
        const ret = wasm.fitnessranking_adjusted_total(this.__wbg_ptr);
        return ret;
    }
    /**
     * See [`FitnessRanking::fitness_proportionate`].
     * @param {() => number} random
     * @returns {number}
     */
    fitness_proportionate(random) {
        const ret = wasm.fitnessranking_fitness_proportionate(this.__wbg_ptr, random);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
    /**
     * See [`FitnessRanking::min`].
     * @returns {number}
     */
    min() {
        const ret = wasm.fitnessranking_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * Rank them; throws when there are none.
     * @param {Float64Array | number[]} scores
     */
    constructor(scores) {
        const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.fitnessranking_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        FitnessRankingFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * The candidates, best first.
     * @returns {Uint32Array}
     */
    order() {
        const ret = wasm.fitnessranking_order(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * See [`FitnessRanking::power`].
     * @param {number} power
     * @param {() => number} random
     * @returns {number}
     */
    power(power, random) {
        const ret = wasm.fitnessranking_power(this.__wbg_ptr, power, random);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
    /**
     * See [`FitnessRanking::total`].
     * @returns {number}
     */
    total() {
        const ret = wasm.fitnessranking_total(this.__wbg_ptr);
        return ret;
    }
    /**
     * See [`FitnessRanking::tournament`].
     * @param {number} size
     * @param {number} probability
     * @param {() => number} random
     * @returns {number}
     */
    tournament(size, probability, random) {
        const ret = wasm.fitnessranking_tournament(this.__wbg_ptr, size, probability, random);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
}
if (Symbol.dispose) FitnessRanking.prototype[Symbol.dispose] = FitnessRanking.prototype.free;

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
 * @param {Float64Array | number[]} target_pre_activations
 * @param {Float64Array | number[]} pre_activations
 * @param {Float64Array | number[]} current_biases
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_bias_adj_scale
 * @param {number} limit_bias_scale
 * @returns {Float64Array}
 */
export function accumulate_bias_batch_4way(target_pre_activations, pre_activations, current_biases, plank_constant, learning_rate, max_bias_adj_scale, limit_bias_scale) {
    const val4 = +plank_constant;
    const val5 = +learning_rate;
    const val6 = +max_bias_adj_scale;
    const val7 = +limit_bias_scale;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(target_pre_activations, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(pre_activations, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(current_biases, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.accumulate_bias_batch_4way(ptr0, len0, ptr1, len1, ptr2, len2, val4, val5, val6, val7);
    var v8 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v8;
}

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
 * @param {Float64Array | number[]} target_pre_activations
 * @param {Float64Array | number[]} pre_activations
 * @param {Float64Array | number[]} current_biases
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_bias_adj_scale
 * @param {number} limit_bias_scale
 * @returns {Float64Array}
 */
export function accumulate_bias_batch_8way(target_pre_activations, pre_activations, current_biases, plank_constant, learning_rate, max_bias_adj_scale, limit_bias_scale) {
    const val4 = +plank_constant;
    const val5 = +learning_rate;
    const val6 = +max_bias_adj_scale;
    const val7 = +limit_bias_scale;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(target_pre_activations, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(pre_activations, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(current_biases, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.accumulate_bias_batch_8way(ptr0, len0, ptr1, len1, ptr2, len2, val4, val5, val6, val7);
    var v8 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v8;
}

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
 * @param {number} start_index
 * @param {Float64Array | number[]} target_pre_activations
 * @param {Float64Array | number[]} pre_activations
 * @param {Float64Array | number[]} current_biases
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_bias_adj_scale
 * @param {number} limit_bias_scale
 */
export function accumulate_bias_persistent_4way(start_index, target_pre_activations, pre_activations, current_biases, plank_constant, learning_rate, max_bias_adj_scale, limit_bias_scale) {
    const val4 = +start_index;
    const val5 = +plank_constant;
    const val6 = +learning_rate;
    const val7 = +max_bias_adj_scale;
    const val8 = +limit_bias_scale;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(target_pre_activations, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(pre_activations, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(current_biases, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    wasm.accumulate_bias_persistent_4way(val4, ptr0, len0, ptr1, len1, ptr2, len2, val5, val6, val7, val8);
}

/**
 * Accumulate bias adjustments for 8 neurons into persistent state.
 * @param {number} start_index
 * @param {Float64Array | number[]} target_pre_activations
 * @param {Float64Array | number[]} pre_activations
 * @param {Float64Array | number[]} current_biases
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_bias_adj_scale
 * @param {number} limit_bias_scale
 */
export function accumulate_bias_persistent_8way(start_index, target_pre_activations, pre_activations, current_biases, plank_constant, learning_rate, max_bias_adj_scale, limit_bias_scale) {
    const val4 = +start_index;
    const val5 = +plank_constant;
    const val6 = +learning_rate;
    const val7 = +max_bias_adj_scale;
    const val8 = +limit_bias_scale;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(target_pre_activations, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(pre_activations, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(current_biases, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    wasm.accumulate_bias_persistent_8way(val4, ptr0, len0, ptr1, len1, ptr2, len2, val5, val6, val7, val8);
}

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
 * @param {Float64Array | number[]} current_weights
 * @param {Float64Array | number[]} target_values
 * @param {Float64Array | number[]} activations
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_weight_adj_scale
 * @param {number} limit_weight_scale
 * @returns {Float64Array}
 */
export function accumulate_weight_batch_4way(current_weights, target_values, activations, plank_constant, learning_rate, max_weight_adj_scale, limit_weight_scale) {
    const val4 = +plank_constant;
    const val5 = +learning_rate;
    const val6 = +max_weight_adj_scale;
    const val7 = +limit_weight_scale;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(current_weights, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(target_values, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(activations, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.accumulate_weight_batch_4way(ptr0, len0, ptr1, len1, ptr2, len2, val4, val5, val6, val7);
    var v8 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v8;
}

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
 * @param {Float64Array | number[]} current_weights
 * @param {Float64Array | number[]} target_values
 * @param {Float64Array | number[]} activations
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_weight_adj_scale
 * @param {number} limit_weight_scale
 * @returns {Float64Array}
 */
export function accumulate_weight_batch_8way(current_weights, target_values, activations, plank_constant, learning_rate, max_weight_adj_scale, limit_weight_scale) {
    const val4 = +plank_constant;
    const val5 = +learning_rate;
    const val6 = +max_weight_adj_scale;
    const val7 = +limit_weight_scale;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(current_weights, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(target_values, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(activations, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.accumulate_weight_batch_8way(ptr0, len0, ptr1, len1, ptr2, len2, val4, val5, val6, val7);
    var v8 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v8;
}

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
 * @param {number} start_index
 * @param {Float64Array | number[]} current_weights
 * @param {Float64Array | number[]} target_values
 * @param {Float64Array | number[]} activations
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_weight_adj_scale
 * @param {number} limit_weight_scale
 */
export function accumulate_weight_persistent_4way(start_index, current_weights, target_values, activations, plank_constant, learning_rate, max_weight_adj_scale, limit_weight_scale) {
    const val4 = +start_index;
    const val5 = +plank_constant;
    const val6 = +learning_rate;
    const val7 = +max_weight_adj_scale;
    const val8 = +limit_weight_scale;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(current_weights, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(target_values, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(activations, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    wasm.accumulate_weight_persistent_4way(val4, ptr0, len0, ptr1, len1, ptr2, len2, val5, val6, val7, val8);
}

/**
 * Accumulate weight adjustments for 8 synapses into persistent state.
 * @param {number} start_index
 * @param {Float64Array | number[]} current_weights
 * @param {Float64Array | number[]} target_values
 * @param {Float64Array | number[]} activations
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_weight_adj_scale
 * @param {number} limit_weight_scale
 */
export function accumulate_weight_persistent_8way(start_index, current_weights, target_values, activations, plank_constant, learning_rate, max_weight_adj_scale, limit_weight_scale) {
    const val4 = +start_index;
    const val5 = +plank_constant;
    const val6 = +learning_rate;
    const val7 = +max_weight_adj_scale;
    const val8 = +limit_weight_scale;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(current_weights, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(target_values, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(activations, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    wasm.accumulate_weight_persistent_8way(val4, ptr0, len0, ptr1, len1, ptr2, len2, val5, val6, val7, val8);
}

/**
 * Apply discovery removal compensation to row views without graph cleanup.
 * Numeric buffers preserve NaN, infinities and signed zero; JSON holds labels.
 * @param {string} descriptor_json
 * @param {Float64Array | number[]} biases
 * @param {Float64Array | number[]} weights
 * @param {Float64Array | number[]} constant_deltas
 * @param {number} mean_activation
 * @param {number} delta_weight
 * @returns {Float64Array}
 */
export function apply_remove_neuron_compensation_rows(descriptor_json, biases, weights, constant_deltas, mean_activation, delta_weight) {
    const val5 = +mean_activation;
    const val6 = +delta_weight;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passStringToWasm0(descriptor_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(biases, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArrayF64ToWasm0(constant_deltas, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 8, 8); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.apply_remove_neuron_compensation_rows(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, val5, val6);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * JS `breed(request: string, mother_synapses: Float64Array, father_synapses:
 * Float64Array, random: () => number, uuid: () => string) -> BredChild`: the child
 * of two parents (NEAT-AI#4479). The request, the numbers, the response and why it
 * cannot panic are in `breed_json`.
 * @param {string} request
 * @param {Float64Array | number[]} mother_synapses
 * @param {Float64Array | number[]} father_synapses
 * @param {() => number} random
 * @param {() => string} uuid
 * @returns {BredChild}
 */
export function breed(request, mother_synapses, father_synapses, random, uuid) {
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(mother_synapses, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(father_synapses, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.breed(ptr0, len0, ptr1, len1, ptr2, len2, random, uuid);
    return BredChild.__wrap(ret);
}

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
 * @param {number} count
 * @param {number} total_adjusted_bias
 * @param {number} current_bias
 * @param {boolean} no_change
 * @param {number} generations
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_bias_adj_scale
 * @param {number} limit_bias_scale
 * @param {number} l1_bias_decay
 * @param {number} l2_bias_decay
 * @returns {number}
 */
export function calculate_bias(count, total_adjusted_bias, current_bias, no_change, generations, plank_constant, learning_rate, max_bias_adj_scale, limit_bias_scale, l1_bias_decay, l2_bias_decay) {
    const ret = wasm.calculate_bias(count, total_adjusted_bias, current_bias, no_change, generations, plank_constant, learning_rate, max_bias_adj_scale, limit_bias_scale, l1_bias_decay, l2_bias_decay);
    return ret;
}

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
 * @param {Float64Array | number[]} packed_state
 * @param {Uint8Array | number[]} no_change_flags
 * @param {number} generations
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_bias_adj_scale
 * @param {number} limit_bias_scale
 * @param {number} l1_bias_decay
 * @param {number} l2_bias_decay
 * @returns {Float64Array}
 */
export function calculate_bias_batch_4way(packed_state, no_change_flags, generations, plank_constant, learning_rate, max_bias_adj_scale, limit_bias_scale, l1_bias_decay, l2_bias_decay) {
    const val3 = +generations;
    const val4 = +plank_constant;
    const val5 = +learning_rate;
    const val6 = +max_bias_adj_scale;
    const val7 = +limit_bias_scale;
    const val8 = +l1_bias_decay;
    const val9 = +l2_bias_decay;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(packed_state, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(no_change_flags, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.calculate_bias_batch_4way(ptr0, len0, ptr1, len1, val3, val4, val5, val6, val7, val8, val9);
    var v10 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v10;
}

/**
 * JS `calculate_error(squash_type, current_activation, target_activation, current_value)`.
 * @param {number} squash_type
 * @param {number} current_activation
 * @param {number} target_activation
 * @param {number} current_value
 * @returns {number}
 */
export function calculate_error(squash_type, current_activation, target_activation, current_value) {
    const ret = wasm.calculate_error(squash_type, current_activation, target_activation, current_value);
    return ret;
}

/**
 * JS `calculate_score(error, hidden_neuron_count, synapse_count,
 * squash_complexity_penalty, mean_value_penalty, growth_cost,
 * semantic_version?) -> number`; throws on an invalid error, count or cost term.
 * @param {number} error
 * @param {number} hidden_neuron_count
 * @param {number} synapse_count
 * @param {number} squash_complexity_penalty
 * @param {number} mean_value_penalty
 * @param {number} growth_cost
 * @param {string | null} [semantic_version]
 * @returns {number}
 */
export function calculate_score(error, hidden_neuron_count, synapse_count, squash_complexity_penalty, mean_value_penalty, growth_cost, semantic_version) {
    const val2 = +error;
    const val3 = +hidden_neuron_count;
    const val4 = +synapse_count;
    const val5 = +squash_complexity_penalty;
    const val6 = +mean_value_penalty;
    const val7 = +growth_cost;
    var ptr0 = isLikeNone(semantic_version) ? 0 : passStringToWasm0(semantic_version, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    var len0 = WASM_VECTOR_LEN;
    const ret = wasm.calculate_score(val2, val3, val4, val5, val6, val7, ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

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
 * @param {number} count
 * @param {number} total_positive_activation
 * @param {number} total_negative_activation
 * @param {number} count_positive
 * @param {number} count_negative
 * @param {number} total_positive_adjusted_value
 * @param {number} total_negative_adjusted_value
 * @param {number} current_weight
 * @param {number} generations
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_weight_adj_scale
 * @param {number} limit_weight_scale
 * @param {number} l1_weight_decay
 * @param {number} l2_weight_decay
 * @returns {number}
 */
export function calculate_weight(count, total_positive_activation, total_negative_activation, count_positive, count_negative, total_positive_adjusted_value, total_negative_adjusted_value, current_weight, generations, plank_constant, learning_rate, max_weight_adj_scale, limit_weight_scale, l1_weight_decay, l2_weight_decay) {
    const ret = wasm.calculate_weight(count, total_positive_activation, total_negative_activation, count_positive, count_negative, total_positive_adjusted_value, total_negative_adjusted_value, current_weight, generations, plank_constant, learning_rate, max_weight_adj_scale, limit_weight_scale, l1_weight_decay, l2_weight_decay);
    return ret;
}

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
 * @param {Float64Array | number[]} packed_state
 * @param {number} generations
 * @param {number} plank_constant
 * @param {number} learning_rate
 * @param {number} max_weight_adj_scale
 * @param {number} limit_weight_scale
 * @param {number} l1_weight_decay
 * @param {number} l2_weight_decay
 * @returns {Float64Array}
 */
export function calculate_weight_batch_4way(packed_state, generations, plank_constant, learning_rate, max_weight_adj_scale, limit_weight_scale, l1_weight_decay, l2_weight_decay) {
    const val2 = +generations;
    const val3 = +plank_constant;
    const val4 = +learning_rate;
    const val5 = +max_weight_adj_scale;
    const val6 = +limit_weight_scale;
    const val7 = +l1_weight_decay;
    const val8 = +l2_weight_decay;
    const ptr0 = passArrayF64ToWasm0(packed_state, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.calculate_weight_batch_4way(ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
    var v9 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v9;
}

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
 * @param {CompiledNetwork} network
 * @param {Float32Array | number[]} records
 * @param {number} input_size
 * @param {number} num_outputs
 * @param {boolean} forward_only
 * @returns {number}
 */
export function categorical_error_sum_batch_packed(network, records, input_size, num_outputs, forward_only) {
    _assertClass(network, CompiledNetwork);
    const val2 = +input_size;
    const val3 = +num_outputs;
    const val4 = +forward_only;
    const ptr0 = passArrayF32ToWasm0(records, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.categorical_error_sum_batch_packed(network.__wbg_ptr, ptr0, len0, val2, val3, val4);
    return ret;
}

/**
 * JS `check_frozen_structure(request: string) -> string`.
 * @param {string} request
 * @returns {string}
 */
export function check_frozen_structure(request) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.check_frozen_structure(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `compact_creature(request: string) -> string`.
 * @param {string} request
 * @returns {string}
 */
export function compact_creature(request) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.compact_creature(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * Compute reverse topological order for backpropagation.
 *
 * Uses Kahn's algorithm on the forward connection graph. Returns neuron
 * indices ordered with output neurons first, then hidden neurons after
 * their downstream consumers. Input neurons are excluded. Neurons remaining
 * in cycles are appended at the end.
 * @param {Uint32Array | number[]} from_indices
 * @param {Uint32Array | number[]} to_indices
 * @param {number} num_neurons
 * @param {number} num_inputs
 * @returns {Uint32Array}
 */
export function compute_reverse_topological_order(from_indices, to_indices, num_neurons, num_inputs) {
    const val3 = +num_neurons;
    const val4 = +num_inputs;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray32ToWasm0(from_indices, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(to_indices, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.compute_reverse_topological_order(ptr0, len0, ptr1, len1, val3, val4);
    var v5 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v5;
}

/**
 * JS `compute_score_components(weights, biases) -> Float64Array of length 4`.
 * @param {Float64Array | number[]} weights
 * @param {Float64Array | number[]} biases
 * @returns {Float64Array}
 */
export function compute_score_components(weights, biases) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(biases, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.compute_score_components(ptr0, len0, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * JS `cost_facts(cost_name: string) -> string`: [`cost_facts_json`].
 * @param {string} cost_name
 * @returns {string}
 */
export function cost_facts(cost_name) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(cost_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.cost_facts(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `cost_finalise_mean(cost_name, error_sum, record_count) -> number`.
 * @param {string} cost_name
 * @param {number} error_sum
 * @param {number} record_count
 * @returns {number}
 */
export function cost_finalise_mean(cost_name, error_sum, record_count) {
    const val2 = +error_sum;
    const val3 = +record_count;
    const ptr0 = passStringToWasm0(cost_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.cost_finalise_mean(ptr0, len0, val2, val3);
    return ret;
}

/**
 * JS `cost_output_squash(cost_name, outputs) -> string | undefined`.
 * @param {string} cost_name
 * @param {number} outputs
 * @returns {string | undefined}
 */
export function cost_output_squash(cost_name, outputs) {
    const val2 = +outputs;
    const ptr0 = passStringToWasm0(cost_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.cost_output_squash(ptr0, len0, val2);
    let v3;
    if (ret[0] !== 0) {
        v3 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v3;
}

/**
 * JS `cost_record_error(cost_name, targets: Float32Array, outputs: Float32Array)
 * -> number`; throws when core cannot score the record.
 * @param {string} cost_name
 * @param {Float32Array | number[]} targets
 * @param {Float32Array | number[]} outputs
 * @returns {number}
 */
export function cost_record_error(cost_name, targets, outputs) {
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passStringToWasm0(cost_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(targets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF32ToWasm0(outputs, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.cost_record_error(ptr0, len0, ptr1, len1, ptr2, len2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * JS `cost_should_stop_early(error, target_error, cost_name) -> boolean`.
 * @param {number} error
 * @param {number} target_error
 * @param {string} cost_name
 * @returns {boolean}
 */
export function cost_should_stop_early(error, target_error, cost_name) {
    const val2 = +error;
    const val3 = +target_error;
    const ptr0 = passStringToWasm0(cost_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.cost_should_stop_early(val2, val3, ptr0, len0);
    return ret !== 0;
}

/**
 * JS `creature_round_trip(request: string) -> string`.
 * @param {string} request
 * @returns {string}
 */
export function creature_round_trip(request) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.creature_round_trip(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `creature_validate(request: string) -> string`.
 * @param {string} request
 * @returns {string}
 */
export function creature_validate(request) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.creature_validate(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `creature_validate_packed(request: Uint8Array, memetic: string) -> string`.
 * @param {Uint8Array | number[]} request
 * @param {string} memetic
 * @returns {string}
 */
export function creature_validate_packed(request, memetic) {
    let deferred3_0;
    let deferred3_1;
    try {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(request, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(memetic, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.creature_validate_packed(ptr0, len0, ptr1, len1);
        deferred3_0 = ret[0];
        deferred3_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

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
 * @param {CompiledNetwork} network
 * @param {Float32Array | number[]} records
 * @param {number} input_size
 * @param {number} num_outputs
 * @param {boolean} forward_only
 * @returns {number}
 */
export function cross_entropy_sum_batch_packed(network, records, input_size, num_outputs, forward_only) {
    _assertClass(network, CompiledNetwork);
    const val2 = +input_size;
    const val3 = +num_outputs;
    const val4 = +forward_only;
    const ptr0 = passArrayF32ToWasm0(records, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.cross_entropy_sum_batch_packed(network.__wbg_ptr, ptr0, len0, val2, val3, val4);
    return ret;
}

/**
 * JS `derivative(squash_type, value)`.
 * @param {number} squash_type
 * @param {number} value
 * @returns {number}
 */
export function derivative(squash_type, value) {
    const ret = wasm.derivative(squash_type, value);
    return ret;
}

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
 * @param {Uint32Array | number[]} from_indices
 * @param {Uint32Array | number[]} to_indices
 * @param {number} num_neurons
 * @param {number} num_inputs
 * @returns {number}
 */
export function detect_cycles(from_indices, to_indices, num_neurons, num_inputs) {
    const val3 = +num_neurons;
    const val4 = +num_inputs;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray32ToWasm0(from_indices, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(to_indices, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.detect_cycles(ptr0, len0, ptr1, len1, val3, val4);
    return ret >>> 0;
}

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
 * @param {number} error
 * @param {Float32Array | number[]} activations
 * @param {Float32Array | number[]} safe_zone_factors
 * @param {Float32Array | number[]} weights
 * @param {number} plank_constant
 * @returns {Float32Array}
 */
export function distribute_elastic_error(error, activations, safe_zone_factors, weights, plank_constant) {
    const val4 = +error;
    const val5 = +plank_constant;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF32ToWasm0(activations, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(safe_zone_factors, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF32ToWasm0(weights, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.distribute_elastic_error(val4, ptr0, len0, ptr1, len1, ptr2, len2, val5);
    var v6 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v6;
}

/**
 * JS `father_renames(mother: string, mother_synapses: Float64Array, father:
 * string, father_synapses: Float64Array, location_threshold: number) -> string`,
 * each parent as [`father_renames_indexed`] has it; throws when one cannot be
 * read.
 * @param {string} mother
 * @param {Float64Array | number[]} mother_synapses
 * @param {string} father
 * @param {Float64Array | number[]} father_synapses
 * @param {number} location_threshold
 * @returns {string}
 */
export function father_renames(mother, mother_synapses, father, father_synapses, location_threshold) {
    let deferred7_0;
    let deferred7_1;
    try {
        const val5 = +location_threshold;
        let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
        try {
            ptr0 = passStringToWasm0(mother, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArrayF64ToWasm0(mother_synapses, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passStringToWasm0(father, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len2 = WASM_VECTOR_LEN;
            ptr3 = passArrayF64ToWasm0(father_synapses, wasm.__wbindgen_malloc);
            len3 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 8, 8); }
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.father_renames(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, val5);
        var ptr6 = ret[0];
        var len6 = ret[1];
        if (ret[3]) {
            ptr6 = 0; len6 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred7_0 = ptr6;
        deferred7_1 = len6;
        return getStringFromWasm0(ptr6, len6);
    } finally {
        wasm.__wbindgen_free(deferred7_0, deferred7_1, 1);
    }
}

/**
 * Fold observed constants through the canonical indexed batch implementation.
 * Arrays retain f64 values and avoid serialising a creature graph to JSON.
 * @param {number} input
 * @param {number} output
 * @param {Float64Array | number[]} biases
 * @param {Uint8Array | number[]} squashes
 * @param {Uint32Array | number[]} from
 * @param {Uint32Array | number[]} to
 * @param {Float64Array | number[]} weights
 * @param {Uint32Array | number[]} indices
 * @param {Float64Array | number[]} values
 * @returns {Float64Array}
 */
export function fold_traced_constants_indexed(input, output, biases, squashes, from, to, weights, indices, values) {
    const val8 = +input;
    const val9 = +output;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6;
    try {
        ptr0 = passArrayF64ToWasm0(biases, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(squashes, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(from, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray32ToWasm0(to, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
        ptr4 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
        len4 = WASM_VECTOR_LEN;
        ptr5 = passArray32ToWasm0(indices, wasm.__wbindgen_malloc);
        len5 = WASM_VECTOR_LEN;
        ptr6 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
        len6 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr6) { wasm.__wbindgen_free(ptr6, len6 * 8, 8); }
        if (ptr5) { wasm.__wbindgen_free(ptr5, len5 * 4, 4); }
        if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 8, 8); }
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.fold_traced_constants_indexed(val8, val9, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v10 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v10;
}

/**
 * Free all training state memory.
 *
 * Call this when training is complete to release WASM linear memory.
 */
export function free_training_state() {
    wasm.free_training_state();
}

/**
 * JS `fused_error_distribution(...)`.
 * @param {number} neuron_squash_type
 * @param {number} neuron_activation
 * @param {number} neuron_target_activation
 * @param {number} neuron_hint_value
 * @param {Uint8Array | number[]} upstream_squash_types
 * @param {Float32Array | number[]} upstream_hint_values
 * @param {Float32Array | number[]} upstream_activations
 * @param {Float32Array | number[]} synapse_weights
 * @returns {Float32Array}
 */
export function fused_error_distribution(neuron_squash_type, neuron_activation, neuron_target_activation, neuron_hint_value, upstream_squash_types, upstream_hint_values, upstream_activations, synapse_weights) {
    const val5 = +neuron_squash_type;
    const val6 = +neuron_activation;
    const val7 = +neuron_target_activation;
    const val8 = +neuron_hint_value;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(upstream_squash_types, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(upstream_hint_values, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF32ToWasm0(upstream_activations, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArrayF32ToWasm0(synapse_weights, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.fused_error_distribution(val5, val6, val7, val8, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
    var v9 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v9;
}

/**
 * JS `genetic_compatibility(mother: string, father: string) -> number`, each a
 * JSON array of hidden neurons' UUIDs; throws when one is not.
 * @param {string} mother
 * @param {string} father
 * @returns {number}
 */
export function genetic_compatibility(mother, father) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(mother, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(father, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.genetic_compatibility(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * JS `get_range(squash_type) -> Float32Array of [low, high]`.
 * @param {number} squash_type
 * @returns {Float32Array}
 */
export function get_range(squash_type) {
    const ret = wasm.get_range(squash_type);
    var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * JS `gradient_depth(creature: string, samples: Float32Array, limit?) -> string`.
 * @param {string} creature
 * @param {Float32Array | number[]} samples
 * @param {number | null} [limit]
 * @returns {string}
 */
export function gradient_depth(creature, samples, limit) {
    let deferred4_0;
    let deferred4_1;
    try {
        const val3 = +(isLikeNone(limit) ? Number.MAX_SAFE_INTEGER : (limit) >>> 0);
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(creature, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArrayF32ToWasm0(samples, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.gradient_depth(ptr0, len0, ptr1, len1, val3);
        deferred4_0 = ret[0];
        deferred4_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}

/**
 * JS `group_relative_advantages(scores: Float64Array, species: Int32Array,
 * centred_rank: boolean, min_cohort_size?, eps?, clip?) -> Float64Array`; throws
 * when one array is longer. A centred rank has no `eps` or `clip`.
 * @param {Float64Array | number[]} scores
 * @param {Int32Array | number[]} species
 * @param {boolean} centred_rank
 * @param {number | null} [min_cohort_size]
 * @param {number | null} [eps]
 * @param {number | null} [clip]
 * @returns {Float64Array}
 */
export function group_relative_advantages(scores, species, centred_rank, min_cohort_size, eps, clip) {
    const val3 = +centred_rank;
    const val4 = +(isLikeNone(min_cohort_size) ? Number.MAX_SAFE_INTEGER : (min_cohort_size) >>> 0);
    const val5 = +(isLikeNone(eps) ? 0 : eps);
    const val6 = +(isLikeNone(clip) ? 0 : clip);
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(species, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.group_relative_advantages(ptr0, len0, ptr1, len1, val3, val4, !isLikeNone(eps), val5, !isLikeNone(clip), val6);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * Check duplicate endpoint keys with the canonical ingestion grouping policy.
 * The host may skip JSON coalescing only when this answers false.
 * @param {Uint32Array | number[]} from
 * @param {Uint32Array | number[]} to
 * @param {Uint8Array | number[]} roles
 * @param {Uint32Array | number[]} if_targets
 * @returns {boolean}
 */
export function has_duplicate_synapses_indexed(from, to, roles, if_targets) {
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray32ToWasm0(from, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(to, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(roles, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray32ToWasm0(if_targets, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.has_duplicate_synapses_indexed(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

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
 * @param {CompiledNetwork} network
 * @param {Float32Array | number[]} records
 * @param {number} input_size
 * @param {number} num_outputs
 * @param {boolean} forward_only
 * @returns {number}
 */
export function hinge_sum_batch_packed(network, records, input_size, num_outputs, forward_only) {
    _assertClass(network, CompiledNetwork);
    const val2 = +input_size;
    const val3 = +num_outputs;
    const val4 = +forward_only;
    const ptr0 = passArrayF32ToWasm0(records, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.hinge_sum_batch_packed(network.__wbg_ptr, ptr0, len0, val2, val3, val4);
    return ret;
}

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
 * @param {number} num_synapses
 * @param {number} num_neurons
 */
export function init_training_state(num_synapses, num_neurons) {
    wasm.init_training_state(num_synapses, num_neurons);
}

/**
 * JS `is_better_champion(candidate_score, best_score) -> boolean`.
 * @param {number} candidate_score
 * @param {number} best_score
 * @returns {boolean}
 */
export function is_better_champion(candidate_score, best_score) {
    const ret = wasm.is_better_champion(candidate_score, best_score);
    return ret !== 0;
}

/**
 * JS `layer_bucket(source_only: Uint8Array, outputs, from: Uint32Array,
 * to: Uint32Array, index) -> string`; throws when there is no such neuron.
 * @param {Uint8Array | number[]} source_only
 * @param {number} outputs
 * @param {Uint32Array | number[]} from
 * @param {Uint32Array | number[]} to
 * @param {number} index
 * @returns {string}
 */
export function layer_bucket(source_only, outputs, from, to, index) {
    let deferred7_0;
    let deferred7_1;
    try {
        const val4 = +outputs;
        const val5 = +index;
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passArray8ToWasm0(source_only, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray32ToWasm0(from, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray32ToWasm0(to, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.layer_bucket(ptr0, len0, val4, ptr1, len1, ptr2, len2, val5);
        var ptr6 = ret[0];
        var len6 = ret[1];
        if (ret[3]) {
            ptr6 = 0; len6 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred7_0 = ptr6;
        deferred7_1 = len6;
        return getStringFromWasm0(ptr6, len6);
    } finally {
        wasm.__wbindgen_free(deferred7_0, deferred7_1, 1);
    }
}

/**
 * JS `limit_range(squash_type, value) -> number`.
 * @param {number} squash_type
 * @param {number} value
 * @returns {number}
 */
export function limit_range(squash_type, value) {
    const ret = wasm.limit_range(squash_type, value);
    return ret;
}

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
 * @param {CompiledNetwork} network
 * @param {Float32Array | number[]} records
 * @param {number} input_size
 * @param {number} num_outputs
 * @param {boolean} forward_only
 * @returns {number}
 */
export function mae_sum_batch_packed(network, records, input_size, num_outputs, forward_only) {
    _assertClass(network, CompiledNetwork);
    const val2 = +input_size;
    const val3 = +num_outputs;
    const val4 = +forward_only;
    const ptr0 = passArrayF32ToWasm0(records, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.mae_sum_batch_packed(network.__wbg_ptr, ptr0, len0, val2, val3, val4);
    return ret;
}

/**
 * JS `magnitude_cost() -> number`: the multiplier of the mean magnitude
 * penalty in the complexity penalty.
 * @returns {number}
 */
export function magnitude_cost() {
    const ret = wasm.magnitude_cost();
    return ret;
}

/**
 * JS `magnitude_penalty(value) -> number`; the sign is ignored and infinities
 * are clamped, so it throws only on NaN.
 * @param {number} value
 * @returns {number}
 */
export function magnitude_penalty(value) {
    const ret = wasm.magnitude_penalty(value);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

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
 * @param {CompiledNetwork} network
 * @param {Float32Array | number[]} records
 * @param {number} input_size
 * @param {number} num_outputs
 * @param {boolean} forward_only
 * @returns {number}
 */
export function mape_sum_batch_packed(network, records, input_size, num_outputs, forward_only) {
    _assertClass(network, CompiledNetwork);
    const val2 = +input_size;
    const val3 = +num_outputs;
    const val4 = +forward_only;
    const ptr0 = passArrayF32ToWasm0(records, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.mape_sum_batch_packed(network.__wbg_ptr, ptr0, len0, val2, val3, val4);
    return ret;
}

/**
 * JS `mean_magnitude_penalty(values: Float64Array) -> number`; non-finite
 * values are skipped, and no finite value answers 0. Never throws.
 * @param {Float64Array | number[]} values
 * @returns {number}
 */
export function mean_magnitude_penalty(values) {
    const ptr0 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.mean_magnitude_penalty(ptr0, len0);
    return ret;
}

/**
 * JS `memetic_history(record: string) -> string`: where a record's biases and
 * weights have been heading, and the ancestry of the generation after it.
 * @param {string} record
 * @returns {string}
 */
export function memetic_history(record) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.memetic_history(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `most_diverse(count, compatibility) -> number`.
 * @param {number} count
 * @param {(position: number) => number} compatibility
 * @returns {number}
 */
export function most_diverse(count, compatibility) {
    const ret = wasm.most_diverse(count, compatibility);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] >>> 0;
}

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
 * @param {CompiledNetwork} network
 * @param {Float32Array | number[]} records
 * @param {number} input_size
 * @param {number} num_outputs
 * @param {boolean} forward_only
 * @returns {number}
 */
export function mse_sum_batch_packed(network, records, input_size, num_outputs, forward_only) {
    _assertClass(network, CompiledNetwork);
    const val2 = +input_size;
    const val3 = +num_outputs;
    const val4 = +forward_only;
    const ptr0 = passArrayF32ToWasm0(records, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.mse_sum_batch_packed(network.__wbg_ptr, ptr0, len0, val2, val3, val4);
    return ret;
}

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
 * @param {CompiledNetwork} network
 * @param {Float32Array | number[]} records
 * @param {number} input_size
 * @param {number} num_outputs
 * @param {boolean} forward_only
 * @returns {number}
 */
export function msle_sum_batch_packed(network, records, input_size, num_outputs, forward_only) {
    _assertClass(network, CompiledNetwork);
    const val2 = +input_size;
    const val3 = +num_outputs;
    const val4 = +forward_only;
    const ptr0 = passArrayF32ToWasm0(records, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.msle_sum_batch_packed(network.__wbg_ptr, ptr0, len0, val2, val3, val4);
    return ret;
}

/**
 * JS `mutate_creature_turn(request: string, random: () => number) -> string`: every
 * mutation of a creature's turn, and the repair after them, in one copy of it.
 * @param {string} request
 * @param {() => number} random
 * @returns {string}
 */
export function mutate_creature_turn(request, random) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.mutate_creature_turn(ptr0, len0, random);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `neuron_depths(source_only: Uint8Array, outputs, from: Uint32Array,
 * to: Uint32Array) -> Uint32Array`.
 * @param {Uint8Array | number[]} source_only
 * @param {number} outputs
 * @param {Uint32Array | number[]} from
 * @param {Uint32Array | number[]} to
 * @returns {Uint32Array}
 */
export function neuron_depths(source_only, outputs, from, to) {
    const val4 = +outputs;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(source_only, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(from, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(to, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.neuron_depths(ptr0, len0, val4, ptr1, len1, ptr2, len2);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v5 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v5;
}

/**
 * JS `prune_neuron(request: string) -> string`.
 * @param {string} request
 * @returns {string}
 */
export function prune_neuron(request) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.prune_neuron(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `prune_synapse(request: string) -> string`.
 * @param {string} request
 * @returns {string}
 */
export function prune_synapse(request) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.prune_synapse(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * Read all neuron state as a bulk f64 array.
 *
 * Returns the entire neuron state buffer (num_neurons × 3 values).
 * More efficient than calling `read_neuron_state` per neuron.
 * @returns {Float64Array}
 */
export function read_all_neuron_state() {
    const ret = wasm.read_all_neuron_state();
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * Read all synapse state as a bulk f64 array.
 *
 * Returns the entire synapse state buffer (num_synapses × 7 values).
 * More efficient than calling `read_synapse_state` per synapse.
 * @returns {Float64Array}
 */
export function read_all_synapse_state() {
    const ret = wasm.read_all_synapse_state();
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * Read the persistent state for a single neuron.
 *
 * Returns a packed f64 array with 3 values:
 *   [count, totalBias, totalAdjustedBias]
 * @param {number} index
 * @returns {Float64Array}
 */
export function read_neuron_state(index) {
    const ret = wasm.read_neuron_state(index);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * Read the persistent state for a single synapse.
 *
 * Returns a packed f64 array with 7 values:
 *   [count, totalPositiveActivation, totalNegativeActivation,
 *    countPositiveActivations, countNegativeActivations,
 *    totalPositiveAdjustedValue, totalNegativeAdjustedValue]
 * @param {number} index
 * @returns {Float64Array}
 */
export function read_synapse_state(index) {
    const ret = wasm.read_synapse_state(index);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * JS `refit_frozen(request: string) -> string`.
 * @param {string} request
 * @returns {string}
 */
export function refit_frozen(request) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.refit_frozen(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * Reset all training state to zero without deallocating.
 *
 * More efficient than `init_training_state` when the network size
 * hasn't changed — avoids reallocation.
 */
export function reset_training_state() {
    wasm.reset_training_state();
}

/**
 * JS `restore_memetic(request: string) -> string`: the creature a memetic record
 * describes.
 * @param {string} request
 * @returns {string}
 */
export function restore_memetic(request) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.restore_memetic(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `safe_zone_adjustment(squash_type, raw_input, error, weight)`.
 * @param {number} squash_type
 * @param {number} raw_input
 * @param {number} error
 * @param {number} weight
 * @returns {number}
 */
export function safe_zone_adjustment(squash_type, raw_input, error, weight) {
    const ret = wasm.safe_zone_adjustment(squash_type, raw_input, error, weight);
    return ret;
}

/**
 * JS `safe_zone_adjustment_batch(squash_types, raw_inputs, error, weights)`.
 * @param {Uint8Array | number[]} squash_types
 * @param {Float32Array | number[]} raw_inputs
 * @param {number} error
 * @param {Float32Array | number[]} weights
 * @returns {Float32Array}
 */
export function safe_zone_adjustment_batch(squash_types, raw_inputs, error, weights) {
    const val4 = +error;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(squash_types, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(raw_inputs, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF32ToWasm0(weights, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.safe_zone_adjustment_batch(ptr0, len0, ptr1, len1, val4, ptr2, len2);
    var v5 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v5;
}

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
 * @param {Uint32Array | number[]} from_indices
 * @param {Uint32Array | number[]} to_indices
 * @param {Uint8Array | number[]} is_constant
 * @param {number} num_neurons
 * @param {number} num_inputs
 * @returns {Uint32Array}
 */
export function scan_available_connections(from_indices, to_indices, is_constant, num_neurons, num_inputs) {
    const val4 = +num_neurons;
    const val5 = +num_inputs;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray32ToWasm0(from_indices, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(to_indices, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(is_constant, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.scan_available_connections(ptr0, len0, ptr1, len1, ptr2, len2, val4, val5);
    var v6 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v6;
}

/**
 * JS `scan_max_bias(weights, biases, exclude_idx, new_bias) -> Float64Array of [max, second_max]`.
 * @param {Float64Array | number[]} weights
 * @param {Float64Array | number[]} biases
 * @param {number} exclude_idx
 * @param {number} new_bias
 * @returns {Float64Array}
 */
export function scan_max_bias(weights, biases, exclude_idx, new_bias) {
    const val3 = +exclude_idx;
    const val4 = +new_bias;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(biases, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.scan_max_bias(ptr0, len0, ptr1, len1, val3, val4);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

/**
 * JS `scan_max_weight(weights, biases, exclude_idx, new_weight) -> Float64Array of [max, second_max]`.
 * @param {Float64Array | number[]} weights
 * @param {Float64Array | number[]} biases
 * @param {number} exclude_idx
 * @param {number} new_weight
 * @returns {Float64Array}
 */
export function scan_max_weight(weights, biases, exclude_idx, new_weight) {
    const val3 = +exclude_idx;
    const val4 = +new_weight;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(biases, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.scan_max_weight(ptr0, len0, ptr1, len1, val3, val4);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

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
 * @param {string} request
 * @param {(creature: string) => string} scorer
 * @param {() => boolean} expired
 * @returns {string}
 */
export function score_verified_prune(request, scorer, expired) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.score_verified_prune(ptr0, len0, scorer, expired);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `serial_chains(source_only: Uint8Array, outputs, from: Uint32Array,
 * to: Uint32Array) -> Uint32Array`: for each chain, its first depth, how many
 * members it has, and those.
 * @param {Uint8Array | number[]} source_only
 * @param {number} outputs
 * @param {Uint32Array | number[]} from
 * @param {Uint32Array | number[]} to
 * @returns {Uint32Array}
 */
export function serial_chains(source_only, outputs, from, to) {
    const val4 = +outputs;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(source_only, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(from, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(to, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.serial_chains(ptr0, len0, val4, ptr1, len1, ptr2, len2);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v5 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v5;
}

/**
 * JS `shared_fitness(scores: Float64Array, species: Int32Array) -> Float64Array`;
 * throws when one is longer.
 * @param {Float64Array | number[]} scores
 * @param {Int32Array | number[]} species
 * @returns {Float64Array}
 */
export function shared_fitness(scores, species) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(species, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.shared_fitness(ptr0, len0, ptr1, len1);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * JS `soft_compatibility_gate(count, power, max_draws, random, compatibility) ->
 * number`.
 * @param {number} count
 * @param {number} power
 * @param {number} max_draws
 * @param {() => number} random
 * @param {(position: number) => number} compatibility
 * @returns {number}
 */
export function soft_compatibility_gate(count, power, max_draws, random, compatibility) {
    const ret = wasm.soft_compatibility_gate(count, power, max_draws, random, compatibility);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] >>> 0;
}

/**
 * JS `squash(squash_type, value)` → `apply_squash(SquashType, f32)`.
 * @param {number} squash_type
 * @param {number} value
 * @returns {number}
 */
export function squash(squash_type, value) {
    const ret = wasm.squash(squash_type, value);
    return ret;
}

/**
 * JS `sum_magnitude_penalties(weights: Float64Array, biases: Float64Array)
 * -> number`; weights then biases, left to right. Throws on NaN.
 * @param {Float64Array | number[]} weights
 * @param {Float64Array | number[]} biases
 * @returns {number}
 */
export function sum_magnitude_penalties(weights, biases) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(biases, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.sum_magnitude_penalties(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * JS `synthetic_connections(request: string) -> string`.
 * @param {string} request
 * @returns {string}
 */
export function synthetic_connections(request) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.synthetic_connections(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `tournament_size(population, min_size?, exponent?, cap_fraction?) -> number`.
 * @param {number} population
 * @param {number | null} [min_size]
 * @param {number | null} [exponent]
 * @param {number | null} [cap_fraction]
 * @returns {number}
 */
export function tournament_size(population, min_size, exponent, cap_fraction) {
    const ret = wasm.tournament_size(population, isLikeNone(min_size) ? Number.MAX_SAFE_INTEGER : (min_size) >>> 0, !isLikeNone(exponent), isLikeNone(exponent) ? 0 : exponent, !isLikeNone(cap_fraction), isLikeNone(cap_fraction) ? 0 : cap_fraction);
    return ret >>> 0;
}

/**
 * JS `training_config(options: string, random: () => number) -> string`.
 * @param {string} options
 * @param {() => number} random
 * @returns {string}
 */
export function training_config(options, random) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passStringToWasm0(options, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.training_config(ptr0, len0, random);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * JS `unsquash(squash_type, activation, hint)`.
 * @param {number} squash_type
 * @param {number} activation
 * @param {number} hint
 * @returns {number}
 */
export function unsquash(squash_type, activation, hint) {
    const ret = wasm.unsquash(squash_type, activation, hint);
    return ret;
}

/**
 * JS `untrained_connections(weights: Float64Array, threshold?) -> Uint32Array`.
 * @param {Float64Array | number[]} weights
 * @param {number | null} [threshold]
 * @returns {Uint32Array}
 */
export function untrained_connections(weights, threshold) {
    const val2 = +(isLikeNone(threshold) ? 0 : threshold);
    const ptr0 = passArrayF64ToWasm0(weights, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.untrained_connections(ptr0, len0, !isLikeNone(threshold), val2);
    var v3 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v3;
}

/**
 * JS `validate_output_weights(weights: Float32Array, outputs: number) -> string`.
 * @param {Float32Array | number[]} weights
 * @param {number} outputs
 * @returns {string}
 */
export function validate_output_weights(weights, outputs) {
    let deferred3_0;
    let deferred3_1;
    try {
        const val2 = +outputs;
        const ptr0 = passArrayF32ToWasm0(weights, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.validate_output_weights(ptr0, len0, val2);
        deferred3_0 = ret[0];
        deferred3_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * JS `validate_range(squash_type, activation) -> boolean`.
 * @param {number} squash_type
 * @param {number} activation
 * @returns {boolean}
 */
export function validate_range(squash_type, activation) {
    const ret = wasm.validate_range(squash_type, activation);
    return ret !== 0;
}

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
 * @param {Uint32Array | number[]} from_indices
 * @param {Uint32Array | number[]} to_indices
 * @param {Uint8Array | number[]} is_constant
 * @param {Uint8Array | number[]} squash_types
 * @param {Float64Array | number[]} biases
 * @param {number} num_inputs
 * @param {number} num_outputs
 * @param {Uint8Array | number[]} synapse_types
 * @returns {Int32Array}
 */
export function validate_structural_integrity(from_indices, to_indices, is_constant, squash_types, biases, num_inputs, num_outputs, synapse_types) {
    const val7 = +num_inputs;
    const val8 = +num_outputs;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5;
    try {
        ptr0 = passArray32ToWasm0(from_indices, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(to_indices, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(is_constant, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray8ToWasm0(squash_types, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
        ptr4 = passArrayF64ToWasm0(biases, wasm.__wbindgen_malloc);
        len4 = WASM_VECTOR_LEN;
        ptr5 = passArray8ToWasm0(synapse_types, wasm.__wbindgen_malloc);
        len5 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr5) { wasm.__wbindgen_free(ptr5, len5 * 1, 1); }
        if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 8, 8); }
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.validate_structural_integrity(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, val7, val8, ptr5, len5);
    var v9 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v9;
}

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
 * @param {Uint32Array | number[]} from_indices
 * @param {Uint32Array | number[]} to_indices
 * @returns {Int32Array}
 */
export function validate_topology(from_indices, to_indices) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray32ToWasm0(from_indices, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(to_indices, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.validate_topology(ptr0, len0, ptr1, len1);
    var v3 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v3;
}

/**
 * Batch topology validation for multiple creatures.
 *
 * Validates multiple topologies in a single call to amortise WASM boundary
 * crossing. Each topology's `from`/`to` indices are concatenated; the
 * `lengths` array specifies per-topology synapse counts.
 *
 * # Returns
 * `[error_code_0, synapse_index_0, error_code_1, synapse_index_1, ...]`.
 * @param {Uint32Array | number[]} all_from_indices
 * @param {Uint32Array | number[]} all_to_indices
 * @param {Uint32Array | number[]} lengths
 * @returns {Int32Array}
 */
export function validate_topology_batch(all_from_indices, all_to_indices, lengths) {
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray32ToWasm0(all_from_indices, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(all_to_indices, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.validate_topology_batch(ptr0, len0, ptr1, len1, ptr2, len2);
    var v4 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v4;
}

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
 * @param {Uint32Array | number[]} from_indices
 * @param {Uint32Array | number[]} to_indices
 * @param {Uint8Array | number[]} synapse_types
 * @returns {Int32Array}
 */
export function validate_topology_typed(from_indices, to_indices, synapse_types) {
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray32ToWasm0(from_indices, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(to_indices, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(synapse_types, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.validate_topology_typed(ptr0, len0, ptr1, len1, ptr2, len2);
    var v4 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v4;
}

/**
 * JS `value_penalty(value) -> number`; throws on a negative or non-finite value.
 * @param {number} value
 * @returns {number}
 */
export function value_penalty(value) {
    const ret = wasm.value_penalty(value);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * JS `version() -> string` — returns the `neat-core` Cargo package version.
 * @returns {string}
 */
export function version() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.version();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg___wbindgen_boolean_get_4f1baf9a00be3c74: function(arg0) {
            const v = arg0;
            const ret = typeof(v) === 'boolean' ? v : undefined;
            return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
        },
        __wbg___wbindgen_copy_to_typed_array_680b191e71920dc1: function(arg0, arg1, arg2) {
            new Uint8Array(arg2.buffer, arg2.byteOffset, arg2.byteLength).set(getArrayU8FromWasm0(arg0, arg1));
        },
        __wbg___wbindgen_is_object_8b968c3ab8e96595: function(arg0) {
            const val = arg0;
            const ret = typeof(val) === 'object' && val !== null;
            return ret;
        },
        __wbg___wbindgen_number_get_934b640d0889af78: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'number' ? obj : undefined;
            getDataViewMemory0().setFloat64(Number(arg0) + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
            getDataViewMemory0().setInt32(Number(arg0) + 4 * 0, !isLikeNone(ret), true);
        },
        __wbg___wbindgen_string_get_7ce8eee7fd327545: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'string' ? obj : undefined;
            var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            var len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setFloat64(Number(arg0) + 8 * 1, len1, true);
            getDataViewMemory0().setFloat64(Number(arg0) + 8 * 0, ptr1, true);
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_call_0b6b869b520956e6: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.call(arg1, arg2 >>> 0);
            return ret;
        }, arguments); },
        __wbg_call_952170fa3ae4f6be: function() { return handleError(function (arg0, arg1, arg2, arg3) {
            const ret = arg0.call(arg1, getStringFromWasm0(arg2, arg3));
            return ret;
        }, arguments); },
        __wbg_call_a028b409ce093ff6: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.call(arg1);
            return ret;
        }, arguments); },
        __wbg_call_b4b7f0c88fcd8ae0: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.call(arg1);
            return ret;
        }, arguments); },
        __wbg_call_db8a967c23e37af8: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.call(arg1);
            return ret;
        }, arguments); },
        __wbg_message_c20ae9340e7661d9: function() { return handleError(function (arg0) {
            const ret = arg0.message;
            return ret;
        }, arguments); },
        __wbindgen_generic_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./wasm_activation_bg.js": import0,
    };
}

const BredChildFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_bredchild_free(ptr, 1));
const CompiledNetworkFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_compilednetwork_free(ptr, 1));
const ErrorRecorderFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_errorrecorder_free(ptr, 1));
const FitnessRankingFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_fitnessranking_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function getArrayF32FromWasm0(ptr, len) {

    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayF64FromWasm0(ptr, len) {

    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayI32FromWasm0(ptr, len) {

    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU32FromWasm0(ptr, len) {

    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {

    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

let cachedInt32ArrayMemory0 = null;
function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
        cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {

    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4);
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1);
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4);
    getFloat32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8);
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1);
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1);

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1);
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1);
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('wasm_activation_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
