import { useEffect, useMemo, useRef, useState } from "react";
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
const MAX_ITERATIONS = 90; // Ray‑march steps: ↑ sharper, ↓ faster   (30‑200)
const MARCH_SIZE = 0.1; // Step length:    ↓ sharper, ↑ faster   (0.05‑0.15)
const DITHERING = true; // Adds subtle noise to hide colour bands

// ── Sun / lighting ───────────────────────────────────────────────────────────
const SUN_DIRECTION = d.vec3f(1.0, 0.0, 0.0); // Light vector (x,y,z); (1,0,0)=from right
const SUN_INTENSITY = 1.0; // Brightness of sun light               (0.01‑1)
const ANGLE_DISTORTION = 1.2; // “Fisheye” strength (ray bend)          (0.1‑3)
const LIGHT_ABSORBTION = 1.5; // How quickly light fades in cloud       (0‑1)

// ── Colour palette ───────────────────────────────────────────────────────────
const COLOR_ONE = d.vec3f(0.05, 0.1, 0.75); // Base hues (RGB 0‑1)
const COLOR_TWO = d.vec3f(0.3, 0.62, 0.41);
const COLOR_THREE = d.vec3f(0.55, 0.61, 0.74);
const COLOR_FOUR = d.vec3f(1.0, 1.0, 0.85);
const COLOR_SCALE = 0.9; // Frequency of colour bands              (0.01‑1)
const COLOR_SCALE_MULTIPLIER = 0.1; // How fast that frequency ramps          (0.01‑1)
const COLOR_DENSITY = 0.05; // opacity of colour         (0.01‑1)

// ── Primary cloud volume (deformed sphere) ───────────────────────────────────
const SPHERE_VECTOR_OF_CHANGE = d.vec3f(2, 0.0, 0.0); // Drift direction over time
const SPHERE_DEFORMATION_SCALE = 0.2; // Bump amplitude                      (0‑1)
const TOP_BOUND_OF_DEFORMATION_SCALE = 0.9; // Safety cap for bumps
const SPHERE_SECONDARY_DEFORMATION_THICKNESS = 0.4; // FBM thickness           (0‑2)
const SPHERE_NUMBER_OF_SECONDARY_DEFORMATIONS = 0.1; // Extra FBM octaves      (0‑5)
const SPHERE_RADIUS = 1.5; // Base radius of hollow sphere          (0.5‑2)
const SPHERE_THICKNESS = 0.1; // Shell thickness (0 = solid)

// ── Optional secondary deformation layer ─────────────────────────────────────
const ADDITIONAL_LAYER_OF_DEFORMATIONS = true; // Toggle second shape layer
const ABS_IN_FORMULA = true; // Mirror negative noise into bumps
const NOISE_IS_ADDED = false; // Invert noise: holes vs. bumps
const ADD_LAYER_VECTOR_OF_CHANGE = d.vec3f(1.0, 0.0, 0.0); // Drift vector
const ADD_LAYER_DEFORMATION_SCALE = 0.3; // Bump strength                    (0‑1)
const ADD_LAYER_TOP_BOUND_OF_DEFORMATION_SCALE = 0.3; // Cap for bump strength
const ADD_LAYER_SECONDARY_DEFORMATION_THICKNESS = 0.4; // FBM thickness       (0.01‑1)
const ADD_LAYER_NUMBER_OF_SECONDARY_DEFORMATIONS = 5.0; // Extra octaves      (0‑5)

// ── External volume control & smoothing ──────────────────────────────────────
const VOLUME_MULTIPLIER = 2.0; // Scales props.volume influence         (0.1‑2)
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

export default function CloudsShader(props: any) {
  const presentationFormat = navigator.gpu.getPreferredCanvasFormat();
  const { device = null } = useDevice();
  const root = useMemo(
    () => (device ? tgpu.initFromDevice({ device }) : null),
    [device]
  );
  const { ref, context } = useGPUContext();
  const time = useMemo(() => root?.createUniform(d.f32) ?? null, [root]);
  const pipelineRef = useRef<GPURenderPipeline | null>(null);
  const { width, height } = props;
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
    if (w === null || h === null || time === null) return;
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
    });

    const hash31 = tgpu.fn(
      [d.vec3f],
      d.f32
    )((p) => {
      const k = d.vec3f(17.0, 59.4, 15.0);
      const m = 43758.5453123;
      return std.fract(std.mul(std.sin(std.dot(p, k)), m));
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

    const fbm = tgpu.fn(
      [d.vec3f, d.vec3f, d.f32, d.f32, d.f32],
      d.f32
    )((p, pos, scl, mlt, fctr) => {
      let q = std.add(p, pos);
      let f = d.f32(0.0);
      let scale = d.f32(scl);
      if (scale < 0.0) scale = 0.0;
      let factor = d.f32(fctr);

      for (let i = 0; i < 3.0; i++) {
        f += valueNoise(q) * scale;
        q = std.mul(q, factor);
        scale *= mlt;
        factor += 0.5;
      }
      return f;
    });

    const sdHollowSphere = tgpu.fn(
      [d.vec3f, d.f32, d.f32],
      d.f32
    )((p, er, ir) => {
      let vol = d.f32(volume.$) * VOLUME_MULTIPLIER;
      let fbmScale = std.clamp(
        SPHERE_DEFORMATION_SCALE + vol,
        SPHERE_DEFORMATION_SCALE,
        TOP_BOUND_OF_DEFORMATION_SCALE
      );
      return (
        std.abs(
          std.length(p) -
            er -
            fbm(
              p,
              d.vec3f(
                time.$ * SPHERE_VECTOR_OF_CHANGE.x,
                time.$ * SPHERE_VECTOR_OF_CHANGE.y,
                time.$ * SPHERE_VECTOR_OF_CHANGE.z
              ),
              fbmScale,
              SPHERE_SECONDARY_DEFORMATION_THICKNESS,
              SPHERE_NUMBER_OF_SECONDARY_DEFORMATIONS
            )
        ) - ir
      );
    });

    const palette = tgpu.fn(
      [d.f32],
      d.vec3f
    )((t) => {
      let a = COLOR_ONE;
      let b = COLOR_TWO;
      let c = COLOR_THREE;
      let e = COLOR_FOUR;
      return std.add(
        a,
        std.mul(b, std.cos(std.mul(6.28318, std.add(std.mul(c, t), e))))
      );
    });

    const scene = tgpu.fn(
      [d.vec3f],
      d.f32
    )((p) => {
      let sphere = sdHollowSphere(p, SPHERE_RADIUS, SPHERE_THICKNESS);
      if (ADDITIONAL_LAYER_OF_DEFORMATIONS) {
        let vol = d.f32(volume.$) * VOLUME_MULTIPLIER;
        let fbmScale = std.clamp(
          ADD_LAYER_DEFORMATION_SCALE + vol,
          ADD_LAYER_DEFORMATION_SCALE,
          ADD_LAYER_TOP_BOUND_OF_DEFORMATION_SCALE
        );
        let f = fbm(
          p,
          d.vec3f(
            time.$ * ADD_LAYER_VECTOR_OF_CHANGE.x,
            time.$ * ADD_LAYER_VECTOR_OF_CHANGE.y,
            time.$ * ADD_LAYER_VECTOR_OF_CHANGE.z
          ),
          fbmScale,
          ADD_LAYER_SECONDARY_DEFORMATION_THICKNESS,
          ADD_LAYER_NUMBER_OF_SECONDARY_DEFORMATIONS
        );
        if (ABS_IN_FORMULA) f = std.abs(f);
        if (NOISE_IS_ADDED) f = -f;
        return -sphere - f;
      }
      return -sphere;
      // return -sphere;
    });

    const raymarch = tgpu.fn(
      [d.vec3f, d.vec3f, d.vec3f],
      d.vec4f
    )((ro, rd, sunDirection) => {
      let res = d.vec4f(0.0, 0.0, 0.0, 0.0);
      let transparency = 0.0;
      let hash = hash31(rd);
      let depth = d.f32(0.0);
      depth = MARCH_SIZE;
      if (DITHERING) depth *= hash;
      for (let i = 0; i < MAX_ITERATIONS; i++) {
        let p = std.add(ro, std.mul(rd, depth));
        let density = std.clamp(scene(p), 0.0, 1.0);
        if (density > 0.0) {
          let diffuse = std.clamp(
            scene(p) - scene(std.add(p, sunDirection)),
            0.0,
            1.0
          );
          diffuse = std.mix(0.0, 1.0, diffuse);
          let lin = std.add(
            std.mul(d.vec3f(1.0, 1.0, 1.0), 1.0),
            std.mul(d.vec3f(1.0, 1.0, 1.0), diffuse * SUN_INTENSITY)
          );
          let pal = palette(
            fbm(
              p,
              d.vec3f(0.0, 0.0, time.$),
              COLOR_SCALE,
              COLOR_SCALE_MULTIPLIER,
              2.0
            )
          );
          let color = d.vec4f(pal.x, pal.y, pal.z, COLOR_DENSITY);
          color = d.vec4f(
            color.x * lin.x,
            color.y * lin.y,
            color.z * lin.z,
            color.w
          );
          color = d.vec4f(
            color.x * color.w,
            color.y * color.w,
            color.z * color.w,
            color.w
          );
          res = std.add(res, std.mul(color, LIGHT_ABSORBTION - res.w));
        }
        depth += MARCH_SIZE;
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
        let sunDirection = std.normalize(SUN_DIRECTION);
        let ro = d.vec3f(0.0, 0.0, -3.0);
        let rd = std.normalize(
          d.vec3f(new_uv.x, new_uv.y, 1.0 * ANGLE_DISTORTION)
        );
        let sun = std.clamp(std.dot(rd, sunDirection), 0.0, 1.0);

        //for rotation effect
        // let angle = time.$ * 0.2;
        // let cosA = std.cos(angle);
        // let sinA = std.sin(angle);
        // let px = ro.x;
        // let py = ro.y;
        // let pz = ro.z;
        // let rotatedX = px * cosA - pz * sinA;
        // let rotatedZ = px * sinA + pz * cosA;
        // let rotatedDirection = std.normalize(
        //   d.vec3f(rd.x * cosA - rd.z * sinA, rd.y, rd.z * cosA + rd.x * sinA)
        // );
        // let p_rotated = d.vec3f(rotatedX, py, rotatedZ);

        let res = raymarch(ro, rd, sunDirection);
        // let res = raymarch(p_rotated, rotatedDirection, sunDirection);
        return d.vec4f(res);
      }
    });

    const pipeline = root["~unstable"]
      .withVertex(mainVertex, {})
      .withFragment(mainFragment, { format: presentationFormat })
      .createPipeline();

    let startTime = performance.now();
    let frameId: number;

    const render = () => {
      const timestamp = (performance.now() - startTime) / 1000;
      if (timestamp > 500.0) {
        startTime = performance.now();
      }
      if (volume) {
        volume.write(smoothFunction(props.volume.current));
      }
      time.write(timestamp);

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
  }, [device, context, imageTexture]);

  return <Canvas ref={ref} style={{ width: "100%", height: "100%" }} />;

  //   return <> </>;
}
