import { bubbleSchema } from "@/assets/bindGroupLayouts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Dimensions } from "react-native";
import { Canvas, useDevice, useGPUContext } from "react-native-wgpu";
import tgpu, {
  Render,
  Sampled,
  TgpuRoot,
  TgpuSampledTexture,
  TgpuTexture,
} from "typegpu";
import * as d from "typegpu/data";
import * as std from "typegpu/std";
import { noiseTexture } from "../assets/noiseTexture";

/* ─────────────────────────── Equaliser Shader “Knobs” ───────────────────────────
   Each constant below has a one‑line explanation so you can tune the effect
   without digging into the shader.  Suggested ranges are guidelines, not rules.
*/

// ── Render quality & speed ───────────────────────────────────────────────────
const METERS_DEPTH = 4.0; // Ray‑march steps: ↑ sharper, ↓ faster   (30‑200)
const STEP_LENGTH = 0.04; // Step length:    ↓ sharper, ↑ faster   (0.05‑0.15)
const VARYING_STEP_LENGTH = false; // Vary step length to reduce banding
const MIN_STEP = STEP_LENGTH * 0.5;
const MAX_STEP = STEP_LENGTH * 1.5;

const DITHERING = true; // Adds subtle noise to hide colour bands

// ── Sun / lighting ───────────────────────────────────────────────────────────
const ANGLE_DISTORTION = 0.7; // “Fisheye” strength (ray bend)          (0.1‑3)
const LIGHT_ABSORBTION = 0.8; // How quickly light fades in cloud       (0‑1)

// ── Colour palette ───────────────────────────────────────────────────────────
const COLOR_ONE = d.vec3f(0.19, 0.12, 0.9); // Base hues (RGB 0‑1)
const COLOR_TWO = d.vec3f(0.64, 0.91, 0.79);
const COLOR_THREE = d.vec3f(0.44, 0.72, 0.0);
const COLOR_FOUR = d.vec3f(0.62, 0.67, 0.0);
const COLOR_DENSITY = 0.03; // opacity of colour         (0.01‑1)
const COLOR_MULTIPLIER = 20.0; // How quickly colours change (0.1‑1)

const SCALE = 0.04;
const SCALE_MULTIPLIER = 1.0;
const FACTOR = 2.5;
const IS_OPTIMISED = true;
const NUMBER_OF_OCTAVES = 2;
const SHIFT_VECTOR = d.vec3f(0.3, 0.2, 0.4);

// ── Primary cloud volume (deformed sphere) ───────────────────────────────────
const SPHERE_RADIUS = 1.4; // Base radius of hollow sphere          (0.5‑2)
const SPHERE_THICKNESS = 0.05; // Shell thickness (0 = solid)
const SPHERE_NOISE_MULTIPLIER = 3.0; // How much noise is added to the shape (0.01‑0.5)

// ── Optional secondary deformation layer ─────────────────────────────────────
const ADDITIONAL_LAYER_OF_DEFORMATIONS = true; // Toggle second shape layer
const ABS_IN_FORMULA = true; // Mirror negative noise into bumps
const NOISE_IS_ADDED = true; // Invert noise: holes vs. bumps
const ADD_NOISE_MULTIPLIER = 1.0; // How much noise is added to the shape (0.01‑0.5)

// ── External volume control & smoothing ──────────────────────────────────────
const VOLUME_MULTIPLIER = 5.0; // Scales props.volume influence         (0.1‑2)
const SMOOTH_CONST = 0.1; // Smoothing time‑constant               (0.01‑0.3)
const ALPHA = 0.016 / (0.016 + SMOOTH_CONST); // Derived blend factor; edit via SMOOTH_CONST

const mainVertex = tgpu["~unstable"].vertexFn({
  in: { vertexIndex: d.builtin.vertexIndex },
  out: { outPos: d.builtin.position, uv: d.vec2f },
})/* wgsl */ `{
  var pos = array<vec2f, 6>(vec2(-1.0, 1.0), vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), 
    vec2(1.0, -1.0),
    vec2(1.0, 1.0));
  var uv = array<vec2f, 6>(
    vec2(0.0, 1.0), 
    vec2(0.0, 0.0),  
    vec2(1.0, 0.0),  
    vec2(0.0, 1.0),
    vec2(1.0, 0.0), 
    vec2(1.0, 1.0)   
  );
  return Out(vec4f(pos[in.vertexIndex], 0.0, 1.0), uv[in.vertexIndex]);
}`;

export default function Equaliser(props: any) {
  const presentationFormat = navigator.gpu.getPreferredCanvasFormat();
  const { device = null } = useDevice();
  const { width, height } = Dimensions.get("window");
  const root = useMemo(
    () => (device ? tgpu.initFromDevice({ device }) : null),
    [device]
  );
  const { ref, context } = useGPUContext();
  const time = useMemo(() => root?.createUniform(d.f32) ?? null, [root]);
  const pipelineRef = useRef<GPURenderPipeline | null>(null);
  const w = useMemo(() => root?.createUniform(d.f32) ?? null, [root]);
  const h = useMemo(() => root?.createUniform(d.f32) ?? null, [root]);
  const volume = useMemo(() => root?.createUniform(d.f32) ?? null, [root]);
  const imageSampler = device?.createSampler({
    magFilter: "linear",
    minFilter: "linear",
  });
  const [imageTexture, setImageTexture] = useState<
    (TgpuTexture & Sampled & Render) | undefined
  >(undefined);
  const velSmooth = useRef(0.0);

  const smoothFunction = (value: number) => {
    velSmooth.current = velSmooth.current + ALPHA * (value - velSmooth.current);
    return velSmooth.current;
  };

  useEffect(() => {
    if (!root) {
      return;
    }

    async function init(root: TgpuRoot) {
      const response = await fetch(noiseTexture);
      const imageBitmap = await createImageBitmap(await response.blob());
      const [srcWidth, srcHeight] = [imageBitmap.width, imageBitmap.height];

      const image = root["~unstable"]
        .createTexture({
          size: [srcWidth, srcHeight],
          format: "rgba8unorm",
        })
        .$usage("sampled", "render");

      setImageTexture(image);

      root.device.queue.copyExternalImageToTexture(
        { source: imageBitmap },
        { texture: root.unwrap(image) },
        [srcWidth, srcHeight]
      );
    }
    init(root);
  }, [root]);

  useEffect(() => {
    if (!root || !device || !context) return;
    if (!imageTexture) return;
    if (
      w === null ||
      h === null ||
      time === null ||
      volume === null ||
      props.equaliserData === null
    )
      return;
    w.write(width);
    h.write(height);

    context.configure({
      device,
      format: presentationFormat,
      alphaMode: "premultiplied",
    });

    const sampledView = imageTexture.createView(
      "sampled"
    ) as TgpuSampledTexture<"2d", d.F32>;
    const sampler = tgpu["~unstable"].sampler({
      magFilter: "linear",
      minFilter: "linear",
      mipmapFilter: "linear",
    });

    const bubble = root.createUniform(bubbleSchema);

    const hash31 = tgpu.fn(
      [d.vec3f],
      d.f32
    )((p) => {
      const k = d.vec3f(17.0, 59.4, 15.0);
      const m = 43758.5453123;
      return std.fract(std.mul(std.cos(std.dot(p, k)), m));
    });

    const fade = tgpu.fn(
      [d.vec3f],
      d.vec3f
    )((t) => std.mul(std.mul(t, t), std.sub(3.0, std.mul(2.0, t))));

    const smoothstep = tgpu.fn(
      [d.f32, d.f32, d.f32],
      d.f32
    )((edge0, edge1, x) => {
      const t = std.clamp((x - edge0) / (edge1 - edge0), 0, 1);
      return t * t * (3.0 - 2.0 * t);
    });

    const valueNoise = tgpu.fn(
      [d.vec3f],
      d.f32
    )((p) => {
      const i0 = std.floor(p);
      const f0 = fade(std.fract(p));
      const c000 = hash31(i0);
      const c100 = hash31(std.add(i0, d.vec3f(1.0, 0.0, 0.0)));
      const c010 = hash31(std.add(i0, d.vec3f(0.0, 1.0, 0.0)));
      const c110 = hash31(std.add(i0, d.vec3f(1.0, 1.0, 0.0)));
      const c001 = hash31(std.add(i0, d.vec3f(0.0, 0.0, 1.0)));
      const c101 = hash31(std.add(i0, d.vec3f(1.0, 0.0, 1.0)));
      const c011 = hash31(std.add(i0, d.vec3f(0.0, 1.0, 1.0)));
      const c111 = hash31(std.add(i0, d.vec3f(1.0, 1.0, 1.0)));

      const x00 = std.mix(c000, c100, f0.x);
      const x10 = std.mix(c010, c110, f0.x);
      const x01 = std.mix(c001, c101, f0.x);
      const x11 = std.mix(c011, c111, f0.x);

      const y0 = std.mix(x00, x10, f0.y);
      const y1 = std.mix(x01, x11, f0.y);

      return std.sub(std.mul(std.mix(y0, y1, f0.z), 2.0), 1.0);
    });

    const noise = tgpu.fn(
      [d.vec3f],
      d.f32
    )((x) => {
      let p = std.floor(x);
      let f = fade(std.fract(x));

      let uv = std.add(
        std.add(p.xy, std.mul(d.vec2f(37.0, 239.0), d.vec2f(p.z, p.z))),
        f.xy
      );
      let tex = std.textureSampleLevel(
        sampledView,
        sampler,
        std.fract(std.div(std.add(uv, d.vec2f(0.5, 0.5)), 256.0)),
        0.0
      ).yx;

      return std.mix(tex.x, tex.y, f.z) * 2.0 - 1.0;
    });

    const fbm = tgpu.fn(
      [d.vec3f, d.vec3f, d.f32, d.f32, d.f32, d.u32, d.i32],
      d.f32
    )((p, pos, scl, mlt, fctr, isOptimised, iCount) => {
      let q = std.add(p, pos);
      let f = d.f32(0.0);
      let scale = d.f32(scl);
      if (scale < 0.0) scale = 0.0;
      let factor = d.f32(fctr);

      for (let i = 0; i < iCount; i++) {
        if (isOptimised) {
          f += noise(q) * scale;
        } else {
          f += valueNoise(q) * scale;
        }
        q = std.mul(q, factor);
        scale *= mlt;
        factor += 0.5;
      }
      return f;
    });

    const sdHollowSphere = tgpu.fn(
      [d.vec3f, d.f32, d.f32, d.f32],
      d.f32
    )((p, er, ir, fbmVal) => {
      let vol = d.f32(volume.$) * bubble.$.volumeMultiplier;
      return (
        std.abs(
          std.length(p) -
            er -
            (vol + 1.0) * bubble.$.sphereNoiseMultiplier * fbmVal
        ) - ir
      );
    });

    const palette = tgpu.fn(
      [d.f32],
      d.vec3f
    )((t) => {
      let a = bubble.$.colorOne;
      let b = bubble.$.colorTwo;
      let c = bubble.$.colorThree;
      let e = bubble.$.colorFour;
      return std.add(
        a,
        std.mul(b, std.cos(std.mul(6.28318, std.add(std.mul(c, t), e))))
      );
    });

    const scene = tgpu.fn(
      [d.vec3f, d.f32],
      d.f32
    )((p, fbmVal) => {
      let sphere = sdHollowSphere(
        p,
        bubble.$.sphereRadius,
        bubble.$.sphereThickness,
        fbmVal
      );
      if (bubble.$.additionalLayerOfDeformations) {
        let vol = d.f32(volume.$) * bubble.$.volumeMultiplier;
        let f = bubble.$.addNoiseMultiplier * fbmVal * (1.0 + vol);
        if (bubble.$.absInFormula) f = std.abs(f);
        if (bubble.$.noiseIsAdded) f = -f;
        return -sphere - f;
      }
      return -sphere;
    });

    const raymarch = tgpu.fn(
      [d.vec3f, d.vec3f],
      d.vec4f
    )((ro, rd) => {
      let res = d.vec4f(0.0, 0.0, 0.0, 0.0);
      let hash = hash31(rd);

      let depth = d.f32(0.0);
      depth = bubble.$.stepLength;
      if (bubble.$.dithering) {
        let hash = hash31(rd);
        depth *= hash;
      }

      let fbmVal = d.f32(0.0);
      let step = bubble.$.stepLength;

      for (let i = 0; depth < bubble.$.metersDepth; i++) {
        let p = std.add(ro, std.mul(rd, depth));
        fbmVal = fbm(
          p,
          d.vec3f(
            bubble.$.shiftVector.x * time.$,
            bubble.$.shiftVector.y * time.$,
            bubble.$.shiftVector.z * time.$
          ),
          bubble.$.scale,
          bubble.$.scaleMultiplier,
          bubble.$.factor,
          bubble.$.isOptimised,
          bubble.$.numberOfOctaves
        );
        let density = std.clamp(scene(p, fbmVal), 0.0, 1.0);
        if (bubble.$.varyingStepLength)
          step = std.mix(
            bubble.$.maxStep,
            bubble.$.minStep,
            smoothstep(0.0, 0.2, density)
          );
        if (density > 0.0) {
          let pal = palette(bubble.$.colorMultiplier * fbmVal);
          let color = d.vec4f(pal.x, pal.y, pal.z, bubble.$.colorDensity);
          color = d.vec4f(
            color.x * color.w,
            color.y * color.w,
            color.z * color.w,
            color.w
          );
          res = std.add(res, std.mul(color, bubble.$.lightAbsorbtion - res.w));
        }
        if (res.w > 0.95) {
          break;
        }
        depth += step;
      }
      return res;
    });

    const mainFragment = tgpu["~unstable"].fragmentFn({
      in: { uv: d.vec2f },
      out: d.vec4f,
    })(({ uv }) => {
      {
        let new_uv = std.mul(std.sub(uv, 0.5), 2.0);
        new_uv = d.vec2f(new_uv.x, new_uv.y * (h.$ / w.$));
        let ro = d.vec3f(0.0, 0.0, -2.2);
        let rd = std.normalize(
          d.vec3f(new_uv.x, new_uv.y, 1.0 * bubble.$.angleDistortion)
        );
        let res = raymarch(ro, rd);
        return d.vec4f(res);
      }
    });

    const pipeline = root["~unstable"]
      .withVertex(mainVertex, {})
      .withFragment(mainFragment, { format: presentationFormat })
      .createPipeline();

    let startTime = performance.now();
    let frameId: number;
    console.log(props.equaliserData.current);

    const render = () => {
      const timestamp = (performance.now() - startTime) / 1000;
      if (timestamp > 500.0) {
        startTime = performance.now();
      }
      volume.write(smoothFunction(props.volume.current));
      time.write(timestamp);
      // let scale = props.equaliserData?.current?.scale || SCALE;
      bubble.write({
        metersDepth: d.f32(METERS_DEPTH),
        stepLength: d.f32(STEP_LENGTH),
        varyingStepLength: d.u32(VARYING_STEP_LENGTH),
        minStep: d.f32(MIN_STEP),
        maxStep: d.f32(MAX_STEP),
        dithering: d.u32(DITHERING),
        angleDistortion: d.f32(ANGLE_DISTORTION),
        lightAbsorbtion: d.f32(LIGHT_ABSORBTION),
        colorOne: d.vec3f(COLOR_ONE),
        colorTwo: d.vec3f(COLOR_TWO),
        colorThree: d.vec3f(COLOR_THREE),
        colorFour: d.vec3f(COLOR_FOUR),
        colorDensity: d.f32(COLOR_DENSITY),
        colorMultiplier: d.f32(COLOR_MULTIPLIER),
        scale: d.f32(props.equaliserData.current.scale),
        scaleMultiplier: d.f32(SCALE_MULTIPLIER),
        factor: d.f32(FACTOR),
        isOptimised: d.u32(IS_OPTIMISED),
        numberOfOctaves: d.u32(NUMBER_OF_OCTAVES),
        shiftVector: d.vec3f(SHIFT_VECTOR),
        sphereRadius: d.f32(SPHERE_RADIUS),
        sphereThickness: d.f32(SPHERE_THICKNESS),
        sphereNoiseMultiplier: d.f32(SPHERE_NOISE_MULTIPLIER),
        additionalLayerOfDeformations: d.u32(ADDITIONAL_LAYER_OF_DEFORMATIONS),
        absInFormula: d.u32(ABS_IN_FORMULA),
        noiseIsAdded: d.u32(NOISE_IS_ADDED),
        addNoiseMultiplier: d.f32(ADD_NOISE_MULTIPLIER),
        volumeMultiplier: d.f32(VOLUME_MULTIPLIER),
      });

      const view = context.getCurrentTexture().createView();

      pipeline
        .withColorAttachment({
          view,
          clearValue: [0, 0, 0, 0],
          loadOp: "clear",
          storeOp: "store",
        })
        .draw(6);

      context.present();
      frameId = requestAnimationFrame(render);
    };

    frameId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(frameId);
      // root.destroy();
    };
  }, [
    device,
    context,
    imageTexture,
    root,
    w,
    h,
    time,
    volume,
    props.equaliserData,
  ]);

  return <Canvas ref={ref} style={{ width: "100%", height: "100%" }} />;

  //   return <> </>;
}
