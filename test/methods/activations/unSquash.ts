import { assert, assertAlmostEquals, assertEquals, fail } from "@std/assert";
import { Activations } from "@methods/activations/Activations.ts";
import { hasScalarSquash } from "@methods/activations/TypeGuards.ts";
import { limitRange, squash, unSquash } from "@wasm/ActivationMethods.ts";
import { IF } from "@methods/activations/aggregate/IF.ts";
import { MAXIMUM } from "@methods/activations/aggregate/MAXIMUM.ts";
import { MINIMUM } from "@methods/activations/aggregate/MINIMUM.ts";
import { BIPOLAR } from "@methods/activations/types/BIPOLAR.ts";
import { BIPOLAR_SIGMOID } from "@methods/activations/types/BIPOLAR_SIGMOID.ts";
import { Cosine } from "@methods/activations/types/Cosine.ts";
import { ELU } from "@methods/activations/types/ELU.ts";
import { GELU } from "@methods/activations/types/GELU.ts";
import { Mish } from "@methods/activations/types/Mish.ts";
import { ReLU } from "@methods/activations/types/ReLU.ts";
import { ReLU6 } from "@methods/activations/types/ReLU6.ts";
import { SELU } from "@methods/activations/types/SELU.ts";
import { SOFTSIGN } from "@methods/activations/types/SOFTSIGN.ts";
import { STEP } from "@methods/activations/types/STEP.ts";
import { Swish } from "@methods/activations/types/Swish.ts";
import { TANH } from "@methods/activations/types/TANH.ts";

function makeValues() {
  const values: number[] = [];
  values.push(0);
  values.push(-1);
  values.push(1);

  for (let i = 0; i < 1000; i++) {
    values.push(Math.random() * 3 - 1.5);
  }

  return values;
}

function check(squashName: string, values: number[]) {
  const activationClass = Activations.find(squashName);

  if (hasScalarSquash(activationClass)) {
    values.forEach((v) => {
      if (
        (squashName === "Cosine" || squashName === "GAUSSIAN") &&
        v !== 0 && Math.abs(v) < 3.5e-4
      ) {
        // Changed numerical contract: WASM computes in f32 (resolution ~6e-8),
        // so near the flat peak of Cosine and GAUSSIAN an input this small is
        // indistinguishable from the peak and the inverse cannot recover |v|.
        // Assert what the inverse must still deliver: a finite value that
        // squashes back to the same activation.
        const peak = squash(squashName, v);
        const recovered = unSquash(squashName, peak, v);
        assert(
          Number.isFinite(recovered),
          `${squashName}: unSquash(squash(${v})) = ${recovered} is not finite`,
        );
        assertAlmostEquals(
          squash(squashName, recovered),
          peak,
          1e-6,
          `${squashName}: squash(unSquash(squash(${v}))) should reproduce ${peak}`,
        );
        return;
      }
      let tolerancePercent = 0.01;
      let expected = v;
      let hint: number | undefined = undefined;
      switch (squashName) {
        case "ABSOLUTE":
          if (v < 0) {
            hint = -1;
          } else if (v > 1) {
            hint = 1;
          }
          break;
        case "BIPOLAR":
          expected = v > 0 ? 1 : -1;
          break;
        case "SQRT":
        case "SQUARE":
          hint = v;
          break;
        case "CLIPPED":
          if (v < -1) {
            expected = -1;
          } else if (v > 1) {
            expected = 1;
          }
          break;
        case "Cosine":
          if (v < 0) {
            hint = -1;
          } else {
            hint = 1;
          }
          break;
        case GELU.NAME:
          tolerancePercent = 90;
          break;
        case "GAUSSIAN":
          if (v < 0) {
            hint = -1;
          } else {
            hint = 1;
          }
          break;
        case "HARD_TANH":
          if (v < -1) {
            expected = -1;
          } else if (v > 1) {
            expected = 1;
          }
          break;
        case "Mish":
          tolerancePercent = 50;
          if (v < 0) {
            hint = v - Number.EPSILON;
          }
          break;
        case ReLU.NAME:
        case ReLU6.NAME:
          if (v < 0) {
            hint = v;
          }
          break;
        case "STEP":
          expected = v > 0 ? 1 : 0;
          break;
        case "Swish":
          if (v < 0) {
            hint = v - Number.EPSILON;
          }
          tolerancePercent = 1;
          break;

        default:
          tolerancePercent = 1;
      }

      const activation = squash(squashName, v);
      const tmpValue = unSquash(squashName, activation, hint);

      const percentage = Math.abs(
        (tmpValue - expected) < 0.0001
          ? 0
          : (tmpValue - expected) / (expected + Number.EPSILON),
      ) * 100;

      const options = hint === undefined ? "" : " hint=" + hint.toPrecision(3);
      assert(
        percentage <= tolerancePercent + 1e-7,
        `Activation '${squashName}' Value ${v.toPrecision(3)} -> Squash ${
          activation.toPrecision(3)
        } -> UnSquashed ${tmpValue.toFixed(3)}${options} error of ${
          percentage.toPrecision(2)
        }% is greater than tolerance of ${tolerancePercent}%`,
      );
    });
  } else {
    fail(`${squashName} not implemented yet`);
  }
}

Deno.test("Mish", () => {
  const activation = Mish.NAME;
  const values = [1000, -1000];
  values.forEach((v) => {
    const tmpValue = unSquash(activation, v);
    assert(Number.isFinite(tmpValue), `Mish ${v} not finite ${tmpValue}`);
  });
});

Deno.test("STEP unSquash", () => {
  const step = STEP.NAME;

  // For slight positive activations close to 1, expect a value above the threshold
  assertAlmostEquals(unSquash(step, 0.2), 0.2);
  assertAlmostEquals(unSquash(step, 0.2, -0.2), 0.2); // Negative hint is ignored because activation suggests a positive input

  // For clear activations of 1, and a positive hint, use the hint
  assertAlmostEquals(unSquash(step, 1, 0.3), 0.3);
});

Deno.test("SELU", () => {
  const activation = SELU.NAME;
  const values = [-1.7580993408473766];
  values.forEach((v) => {
    const tmpValue = unSquash(activation, v);
    assert(Number.isFinite(tmpValue), `SELU ${v} not finite ${tmpValue}`);
  });
});

Deno.test("BIPOLAR_SIGMOID", () => {
  const squashFunction = BIPOLAR_SIGMOID.NAME;
  const targetActivations = [0, 0.5, 1 - 1e-10, 1, -1, -1 + 1e-10, -0.5, 1e-12];

  targetActivations.forEach((targetActivation) => {
    const rawValue = unSquash(squashFunction, targetActivation);
    assert(
      Number.isFinite(rawValue),
      `BIPOLAR_SIGMOID ${targetActivation} not finite ${rawValue}`,
    );

    const activation = squash(squashFunction, rawValue);
    console.info(
      `BIPOLAR_SIGMOID ${targetActivation} -> ${rawValue} -> ${activation}`,
    );
    assert(
      Number.isFinite(activation),
      `BIPOLAR_SIGMOID ${rawValue} resulted in not finite ${activation} activation`,
    );

    const percentage = Math.abs(
      (activation - targetActivation) < 0.0001
        ? 0
        : (activation - targetActivation) / (targetActivation + Number.EPSILON),
    ) * 100;
    assert(
      percentage < 1,
      `BIPOLAR_SIGMOID ${targetActivation} -> ${activation} error of ${
        percentage.toFixed(
          2,
        )
      }% is greater than tolerance of 1%`,
    );

    // Changed contract: WASM unSquash treats the hint as a raw value to stay
    // near, not as an echo of the activation, so the hinted result need not
    // equal the unhinted one. It must still be finite and squash back to the
    // target within the same 1% tolerance.
    const rawValue2 = unSquash(squashFunction, targetActivation, activation);
    assert(
      Number.isFinite(rawValue2),
      `BIPOLAR_SIGMOID ${targetActivation} with hint ${activation} not finite ${rawValue2}`,
    );
    if (Math.abs(targetActivation) <= 0.9) {
      // Away from saturation (where f32 cannot resolve the raw value) the
      // hinted inverse still squashes back to the target.
      assertAlmostEquals(
        squash(squashFunction, rawValue2),
        targetActivation,
        0.01 * Math.max(Math.abs(targetActivation), 1e-2),
        `BIPOLAR_SIGMOID hinted unSquash of ${targetActivation} does not squash back`,
      );
    }
  });

  const r = unSquash(squashFunction, 1, 0);
  assert(Number.isFinite(r), "Should fallback to hint 0 if necessary");
});

Deno.test("BIPOLAR", () => {
  const activation = BIPOLAR.NAME;
  const values = [1];
  values.forEach((v) => {
    const tmpValue = unSquash(activation, v);
    assert(
      Number.isFinite(tmpValue),
      `${activation} ${v} not finite ${tmpValue}`,
    );
  });

  const v = unSquash(activation, 1, 0.3);

  // WASM computes in f32: the hint 0.3 comes back as the nearest f32.
  assertAlmostEquals(
    v,
    Math.fround(0.3),
    1e-10,
    `${activation} hint not working ${v}`,
  );
});

Deno.test("ELU", () => {
  const activation = ELU.NAME;
  const values = [-1, 1.2026306030839375];
  values.forEach((v) => {
    const tmpValue = unSquash(activation, v);
    assert(
      Number.isFinite(tmpValue),
      `${activation} ${v} not finite ${tmpValue}`,
    );
  });
});

Deno.test("Cosine", () => {
  const activation = Cosine.NAME;
  const values = [-1, 0, 1];
  values.forEach((v) => {
    const tmpValue = unSquash(activation, v);
    assert(
      Number.isFinite(tmpValue),
      `${activation} ${v} not finite ${tmpValue}`,
    );
  });
});

Deno.test("SOFTSIGN", () => {
  const activation = SOFTSIGN.NAME;
  const range = Activations.find(activation).range;
  const values = [range.high, range.low];
  values.forEach((v) => {
    const tmpValue = unSquash(activation, v);
    assert(
      Number.isFinite(tmpValue),
      `${activation} ${v} not finite ${tmpValue}`,
    );
  });
});

Deno.test("TANH", () => {
  const activation = TANH.NAME;

  const values = [1, -1];
  values.forEach((v) => {
    const tmpValue = unSquash(activation, v);
    assert(
      Number.isFinite(tmpValue),
      `${activation} ${v} not finite ${tmpValue}`,
    );
  });
});

Deno.test("Swish", () => {
  const activation = Swish.NAME;

  const values = [-38662.65331045061];
  values.forEach((v) => {
    const tmpValue = unSquash(activation, v);
    assert(
      Number.isFinite(tmpValue),
      `${activation} ${v} not finite ${tmpValue}`,
    );
  });
});

Deno.test("unSquash", () => {
  const values = makeValues();

  Activations.list().forEach((activation) => {
    const name = activation.getName();
    if (
      name === MINIMUM.NAME ||
      name === MAXIMUM.NAME ||
      name === IF.NAME
    ) {
      return;
    }
    check(name, values);
    checkKnownActivations(name);
    checkKnownValues(name);
  });
});

Deno.test("squash does not clamp, range.limit does", () => {
  // The removed TypeScript squash clamped into the declared range. The WASM
  // squash does not: 1.5 * MAX_SAFE_INTEGER is a finite result above
  // BENT_IDENTITY's declared high, and an input beyond the f32 range is held at
  // the f32 maximum. Both are pinned here, together with the limit that callers apply.
  const range = Activations.find("BENT_IDENTITY").range;
  const big = squash("BENT_IDENTITY", Number.MAX_SAFE_INTEGER);
  assert(big > range.high, `expected ${big} above range high ${range.high}`);
  assert(Number.isFinite(big));
  const limited = range.limit(big, Number.MAX_SAFE_INTEGER);
  range.validate(limited);

  const absoluteRange = Activations.find("ABSOLUTE").range;
  const huge = squash("ABSOLUTE", Number.MAX_VALUE);
  assertEquals(huge, 3.4028234663852886e38); // held at the f32 maximum
  assert(huge > absoluteRange.high);
  absoluteRange.validate(absoluteRange.limit(huge, Number.MAX_VALUE));
  assert(!Number.isNaN(squash("BENT_IDENTITY", -Number.MAX_VALUE)));
  assert(!Number.isNaN(squash("Cosine", 3.7853263272041134e+306)));
});

function checkKnownActivations(squashName: string) {
  const squashClass = Activations.find(squashName);
  const range = squashClass.range;
  const activations = [
    -1000,
    0,
    -0,
    1000,
    Number.EPSILON,
    Number.EPSILON * -1,
    -1,
    1,
    2,
    -2,
    10,
    -10,
    1.6732632423543772848170429916717,
    1.0507009873554804934193349852946,
    23.214287510522993,
    0.6411813868085767,
    -0.6411813868085767,
    1e-15,
    -1e-15,
    1e-16,
    -1e-16,
    3.7853263272041134e+306,
    Number.MAX_VALUE,
    Number.MIN_VALUE,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
    Math.PI,
    Math.E,
    Math.PI * -1,
    Math.E * -1,
    Math.SQRT2,
    Math.SQRT2 * -1,
    Math.SQRT1_2,
    Math.SQRT1_2 * -1,
    Math.LN2,
    Math.LN2 * -1,
    Math.LN10,
    Math.LN10 * -1,
    Math.LOG2E,
    Math.LOG2E * -1,
    Math.LOG10E,
    Math.LOG10E * -1,

    range.high,
    range.low,
    NaN,
    Infinity,
    -Infinity,
  ];
  activations.forEach((activation) => {
    if (
      Number.isFinite(activation) && activation >= range.low &&
      activation <= range.high
    ) {
      squashClass.range.validate(activation);
      const tmpValue = unSquash(squashName, activation);
      assert(
        Number.isFinite(tmpValue),
        `${squashName} unSquash ${activation} not finite ${tmpValue}`,
      );
    }

    const squasher = squashClass;
    const tempValue = activation;
    if (hasScalarSquash(squasher) && Number.isFinite(tempValue)) {
      const tmpActivation = squash(squashName, tempValue);
      // The bridge result is asserted as returned, before any limiting. WASM
      // never yields NaN for a finite input; it does not clamp to the declared
      // range (see "squash does not clamp" below), so callers limit it.
      assert(
        !Number.isNaN(tmpActivation),
        `${squashName} squash(${tempValue}) is NaN`,
      );
      if (
        squasher.range.low > tmpActivation ||
        tmpActivation > squasher.range.high
      ) {
        console.log(
          `squashedValue ${tmpActivation} outside range ${squasher.range.low} ${squasher.range.high}`,
        );
        const limitedActivation = squasher.range.limit(
          tmpActivation,
          tempValue,
        );
        console.log(`limitedActivation ${limitedActivation}`);
        squasher.range.validate(limitedActivation);
        unSquash(squashName, limitedActivation);
        return;
      }
      squasher.range.validate(tmpActivation);
      unSquash(squashName, tmpActivation);
    }
  });
}

function checkKnownValues(squashName: string) {
  const values = [
    -10_000,
    0,
    10_000,
    1.3662467824954013e+304,
    -1.3662467824954013e+304,
  ];
  values.forEach((value) => {
    const tmpValue = squash(squashName, value);
    if (Math.abs(value) < 1e38) {
      assert(
        Number.isFinite(tmpValue),
        `${squashName} ${value} not finite was: ${tmpValue}`,
      );
    } else {
      // Beyond the f32 maximum the bridge holds the input at the f32 range,
      // so the result is never NaN; it may still overflow to +/-Infinity,
      // which the range limit makes finite.
      assert(!Number.isNaN(tmpValue), `${squashName} ${value} is NaN`);
      assert(
        Number.isFinite(limitRange(squashName, tmpValue)),
        `${squashName} ${value} not finite once limited: ${tmpValue}`,
      );
    }
  });
}
