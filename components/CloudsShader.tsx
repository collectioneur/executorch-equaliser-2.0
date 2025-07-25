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
import { blueNoiseTexture } from "../assets/blueNoiseTexture";
import { noiseTexture } from "../assets/noiseTexture";
const MAX_ITERATIONS = 45; // 50 - 200
const MARCH_SIZE = 0.1; // 0.05 - 0.15
const SUN_DIRECTION = d.vec3f(1.0, 0.0, 0.0); // [-1.0, -1.0, -1.0] - [1.0, 1.0, 1.0]
const ANGLE_DISTORTION = 1.0; // 0.1 - 3.0
const SUN_INTENSITY = 0.7; // 0.01 - 1.0
const LIGHT_ABSORBTION = 0.88; // 0.0 - 1.0
const CLOUD_DENSITY = 1.0; // 0.0 - 1.0
const CLOUD_CORE_DENSITY = 10.0; //0.0 - 10.0
const FLIGHT_SPEED = 1.0; // 1.0 - 10.0
const CLOUD_DETALIZATION = 4.0; // 0.0 - 4.0
const SMOOTH_CONST = 0.1;
const ALPHA = 0.016 / (0.016 + SMOOTH_CONST);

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
  const velocity = useMemo(() => root?.createUniform(d.f32) ?? null, [root]);
  const imageSampler = device?.createSampler({
    magFilter: "linear",
    minFilter: "linear",
  });
  const [imageTexture, setImageTexture] = useState<
    (TgpuTexture & Sampled & Render) | undefined
  >(undefined);
  const [bNTexture, setBNTexture] = useState<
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

    async function initBlueNoise(root: TgpuRoot) {
      const response = await fetch(blueNoiseTexture);
      const imageBitmap = await createImageBitmap(await response.blob());
      const [srcWidth, srcHeight] = [imageBitmap.width, imageBitmap.height];

      const image = root["~unstable"]
        .createTexture({
          size: [srcWidth, srcHeight],
          format: "rgba8unorm",
        })
        .$usage("sampled", "render");

      setBNTexture(image);

      root.device.queue.copyExternalImageToTexture(
        { source: imageBitmap },
        { texture: root.unwrap(image) },
        [srcWidth, srcHeight]
      );
    }
    init(root);
    initBlueNoise(root);
  }, [root]);

  useEffect(() => {
    if (!root || !device || !context) return;
    if (!imageTexture || !bNTexture) return;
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

    const bNView = bNTexture.createView("sampled") as TgpuSampledTexture<
      "2d",
      d.F32
    >;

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
      [d.vec3f, d.vec3f, d.f32, d.f32],
      d.f32
    )((p, pos, scl, mlt) => {
      let q = std.add(p, pos);
      let f = d.f32(0.0);
      let scale = d.f32(scl);
      if (scale < 0.0) scale = 0.0;
      let factor = d.f32(0.5);

      for (let i = 0; i < 3.0; i++) {
        f += valueNoise(q) * scale;
        q = std.mul(q, factor);
        scale *= mlt;
        factor += 0.01;
      }
      return f;
    });

    const sdHollowSphere = tgpu.fn(
      [d.vec3f, d.f32, d.f32],
      d.f32
    )((p, er, ir) => {
      return (
        std.abs(
          std.length(p) -
            er -
            fbm(
              p,
              d.vec3f(0.0, 0.0, time.$),
              0.1 - velocity.$ / 1024.0,
              0.5 - velocity.$ / 127.0
            )
        ) - ir
      );
    });

    const palette = tgpu.fn(
      [d.f32],
      d.vec3f
    )((t) => {
      let a = d.vec3f(0.5, 0.5, 0.5);
      let b = d.vec3f(0.5, 0.5, 0.5);
      let c = d.vec3f(1.0, 1.0, 1.0);
      let e = d.vec3f(0.0, 0.33, 0.67);
      return std.add(
        a,
        std.mul(b, std.cos(std.mul(6.28318, std.add(std.mul(c, t), e))))
      );
    });

    const scene = tgpu.fn(
      [d.vec3f],
      d.f32
    )((p) => {
      let sphere = sdHollowSphere(p, 1.5, 0.0);
      let f = fbm(p, d.vec3f(time.$, 0.0, 0.0), 0.4 + velocity.$ / 256.0, 0.6);
      return -sphere + std.abs(f);
    });

    const raymarch = tgpu.fn(
      [d.vec3f, d.vec3f, d.vec3f],
      d.vec4f
    )((ro, rd, sunDirection) => {
      let res = d.vec4f(0.0, 0.0, 0.0, 0.0);
      let transparency = 0.0;
      let hash = hash31(rd);
      let depth = hash * MARCH_SIZE;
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
            std.mul(d.vec3f(1.0, 1.0, 1.0), 1.1),
            std.mul(d.vec3f(1.0, 1.0, 1.0), diffuse * SUN_INTENSITY)
          );
          let color = d.vec4f(
            palette(smoothstep(std.length(p), 0.0, 1.0) + diffuse / 5.0),
            0.05
          );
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
        let aa = 0.01;
        let alpha = smoothstep(aa, -aa, density);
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
        let rd = std.normalize(d.vec3f(new_uv.x, new_uv.y, 1.0));
        let sun = std.clamp(std.dot(rd, sunDirection), 0.0, 1.0);
        let angle = time.$ * 0.2;
        let cosA = std.cos(angle);
        let sinA = std.sin(angle);
        let px = ro.x;
        let py = ro.y;
        let pz = ro.z;
        let rotatedX = px * cosA - pz * sinA;
        let rotatedZ = px * sinA + pz * cosA;
        let rotatedDirection = std.normalize(
          d.vec3f(rd.x * cosA - rd.z * sinA, rd.y, rd.z * cosA + rd.x * sinA)
        );
        // let rotatedDirection = std

        let p_rotated = d.vec3f(rotatedX, py, rotatedZ);

        let color = d.vec4f(0.75, 0.66, 0.9, 1.0);

        color = std.sub(
          color,
          std.mul(0.35 * rd.y, d.vec4f(1, 0.7, 0.43, 1.0))
        );

        color = std.add(
          color,
          std.mul(
            d.vec4f(1.0, 0.37, 0.17, 1.0),
            std.pow(sun, 1.0 / std.pow(SUN_INTENSITY, 3.0))
          )
        );

        let res = raymarch(ro, rd, sunDirection);

        color = std.add(
          std.mul(color, 1.1 - res.w),
          d.vec4f(res.x, res.y, res.z, 1.0)
        );

        let radius = 0.5 + velocity.$ / 127.0;
        if (radius > 0.995) radius = 0.995;
        let dist = std.length(new_uv) - radius;
        let aa = 0.01;
        let alpha = smoothstep(aa, -aa, dist);

        let length = (radius - std.length(new_uv)) * 20;
        let w = d.vec4f(length, length, length, length);
        if (length > 1.0) {
          w = d.vec4f(1.0, 1.0, 1.0, 1.0);
        }

        // color = std.mul(color, d.vec4f(alpha, alpha, alpha, alpha));

        // return d.vec4f(res);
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
      if (velocity) {
        velocity.write(smoothFunction(props.velocity.current));
      }
      time.write(timestamp);

      const view = context.getCurrentTexture().createView();

      pipeline
        .withColorAttachment({
          view,
          //   clearValue: [0, 0, 0, 0],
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
  }, [device, context, imageTexture, bNTexture]);

  return <Canvas ref={ref} style={{ width: "100%", height: "100%" }} />;

  //   return <> </>;
}
