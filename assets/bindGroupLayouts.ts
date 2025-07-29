import * as d from "typegpu/data";

// const METERS_DEPTH = 4.0; // Ray‑march steps: ↑ sharper, ↓ faster   (30‑200)
// const STEP_LENGTH = 0.04; // Step length:    ↓ sharper, ↑ faster   (0.05‑0.15)
// const VARYING_STEP_LENGTH = false; // Vary step length to reduce banding
// const MIN_STEP = STEP_LENGTH * 0.5;
// const MAX_STEP = STEP_LENGTH * 1.5;

// const DITHERING = true; // Adds subtle noise to hide colour bands

// // ── Sun / lighting ───────────────────────────────────────────────────────────
// const ANGLE_DISTORTION = 0.7; // “Fisheye” strength (ray bend)          (0.1‑3)
// const LIGHT_ABSORBTION = 0.8; // How quickly light fades in cloud       (0‑1)

// // ── Colour palette ───────────────────────────────────────────────────────────
// const COLOR_ONE = d.vec3f(0.19, 0.12, 0.9); // Base hues (RGB 0‑1)
// const COLOR_TWO = d.vec3f(0.64, 0.91, 0.79);
// const COLOR_THREE = d.vec3f(0.44, 0.72, 0.0);
// const COLOR_FOUR = d.vec3f(0.62, 0.67, 0.0);
// const COLOR_DENSITY = 0.03; // opacity of colour         (0.01‑1)
// const COLOR_MULTIPLIER = 20.0; // How quickly colours change (0.1‑1)

// const SCALE = 0.04;
// const SCALE_MULTIPLIER = 1.0;
// const FACTOR = 2.5;
// const IS_OPTIMISED = true;
// const NUMBER_OF_OCTAVES = 2;
// const SHIFT_VECTOR = d.vec3f(0.3, 0.2, 0.4);

// // ── Primary cloud volume (deformed sphere) ───────────────────────────────────
// const SPHERE_RADIUS = 1.4; // Base radius of hollow sphere          (0.5‑2)
// const SPHERE_THICKNESS = 0.05; // Shell thickness (0 = solid)
// const SPHERE_NOISE_MULTIPLIER = 3.0; // How much noise is added to the shape (0.01‑0.5)

// // ── Optional secondary deformation layer ─────────────────────────────────────
// const ADDITIONAL_LAYER_OF_DEFORMATIONS = true; // Toggle second shape layer
// const ABS_IN_FORMULA = true; // Mirror negative noise into bumps
// const NOISE_IS_ADDED = true; // Invert noise: holes vs. bumps
// const ADD_NOISE_MULTIPLIER = 1.0; // How much noise is added to the shape (0.01‑0.5)

// // ── External volume control & smoothing ──────────────────────────────────────
// const VOLUME_MULTIPLIER = 5.0; // Scales props.volume influence         (0.1‑2)
// const SMOOTH_CONST = 0.1; // Smoothing time‑constant               (0.01‑0.3)
// const ALPHA = 0.016 / (0.016 + SMOOTH_CONST); // Derived blend factor; edit via SMOOTH_CONST

export const bubbleSchema = d.struct({
  metersDepth: d.f32,
  stepLength: d.f32,
  varyingStepLength: d.u32,
  minStep: d.f32,
  maxStep: d.f32,
  dithering: d.u32,
  angleDistortion: d.f32,
  lightAbsorbtion: d.f32,
  colorOne: d.vec3f,
  colorTwo: d.vec3f,
  colorThree: d.vec3f,
  colorFour: d.vec3f,
  colorDensity: d.f32,
  colorMultiplier: d.f32,
  scale: d.f32,
  scaleMultiplier: d.f32,
  factor: d.f32,
  isOptimised: d.u32,
  numberOfOctaves: d.u32,
  shiftVector: d.vec3f,
  sphereRadius: d.f32,
  sphereThickness: d.f32,
  sphereNoiseMultiplier: d.f32,
  additionalLayerOfDeformations: d.u32,
  absInFormula: d.u32,
  noiseIsAdded: d.u32,
  addNoiseMultiplier: d.f32,
  volumeMultiplier: d.f32,
});

export interface BubbleData {
  metersDepth: number;
  stepLength: number;
  varyingStepLength: boolean;
  minStep: number;
  maxStep: number;
  dithering: boolean;
  angleDistortion: number;
  lightAbsorbtion: number;
  colorOne: [number, number, number];
  colorTwo: [number, number, number];
  colorThree: [number, number, number];
  colorFour: [number, number, number];
  colorDensity: number;
  colorMultiplier: number;
  scale: number;
  scaleMultiplier: number;
  factor: number;
  isOptimised: boolean;
  numberOfOctaves: number;
  shiftVector: [number, number, number];
  sphereRadius: number;
  sphereThickness: number;
  sphereNoiseMultiplier: number;
  additionalLayerOfDeformations: boolean;
  absInFormula: boolean;
  noiseIsAdded: boolean;
  addNoiseMultiplier: number;
  volumeMultiplier: number;
}

export const bubbleData = {
  metersDepth: 4.0,
  stepLength: 0.04,
  varyingStepLength: false,
  minStep: 0.02,
  maxStep: 0.06,
  dithering: true,
  angleDistortion: 0.7,
  lightAbsorbtion: 0.8,
  colorOne: d.vec3f(0.19, 0.12, 0.9),
  colorTwo: d.vec3f(0.64, 0.91, 0.79),
  colorThree: d.vec3f(0.44, 0.72, 0.0),
  colorFour: d.vec3f(0.62, 0.67, 0.0),
  colorDensity: 0.03,
  colorMultiplier: 20.0,
  scale: 0.04,
  scaleMultiplier: 1.0,
  factor: 2.5,
  isOptimised: true,
  numberOfOctaves: 2,
  shiftVector: d.vec3f(0.3, 0.2, 0.4),
  sphereRadius: 1.4,
  sphereThickness: 0.05,
  sphereNoiseMultiplier: 3.0,
  additionalLayerOfDeformations: true,
  absInFormula: true,
  noiseIsAdded: true,
  addNoiseMultiplier: 1.0,
  volumeMultiplier: 5.0,
};
