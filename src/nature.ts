import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Meadow, trees and fire: the organic half of the valley. Still nothing to download, it is all
// generated geometry plus a few small shaders that share one idea of what the ground looks like.

type Rand = () => number;

/** Uniforms shared by everything that moves with the wind or reacts to the bike. */
export const nature = {
  time: { value: 0 },
  /** Bike position as (x, z), then how hard it presses the grass down (0 in the air). */
  rider: { value: new THREE.Vector3(0, 0, 1) },
  /** Direction towards the setting sun; lets grass tips glow when you look into it. */
  sunDir: { value: new THREE.Vector3(-1, 0.13, 0.15).normalize() },
  shade: { value: null as THREE.Texture | null },
  /** 1 at sunset, 0 once night has fallen. */
  sunset: { value: 1 },
  /** Light each repaired stop throws on the grass around it, black while it is broken. */
  pools: { value: Array.from({ length: 8 }, () => new THREE.Color(0, 0, 0)) },
};

export const NOISE_GLSL = /* glsl */ `
  float nHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float nNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(nHash(i), nHash(i + vec2(1.0, 0.0)), f.x),
               mix(nHash(i + vec2(0.0, 1.0)), nHash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float nFbm(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 4; i++) { s += a * nNoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
    return s / 0.9375;
  }`;

/** Half-size in metres of the area covered by the baked contact shadows. */
const SHADE_EXTENT = 46;

/**
 * The one description of the ground, evaluated by both the terrain and the grass so every blade
 * grows out of matching colour and stops exactly where the dirt begins.
 */
const groundGlsl = (ringRadius: number, spokes: number) => /* glsl */ `
  ${NOISE_GLSL}
  uniform vec3 gNear; uniform vec3 gFar; uniform vec3 gDry; uniform vec3 gDirt; uniform vec3 gDirtDark;
  uniform sampler2D gShade;
  uniform vec3 gPools[${spokes}];
  float gSmin(float a, float b, float k) {
    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
  }
  // Signed distance to the trails: ring, plaza and spokes, melted together at the junctions.
  float trailBase(vec2 p) {
    float r = length(p);
    float seg = 6.2831853 / ${spokes.toFixed(1)};
    float a = mod(atan(p.x, p.y) + seg * 0.5, seg) - seg * 0.5;
    vec2 q = vec2(sin(a), cos(a)) * r;
    float spoke = max(abs(q.x) - 0.72, max(3.0 - q.y, q.y - ${ringRadius.toFixed(1)}));
    return gSmin(gSmin(abs(r - ${ringRadius.toFixed(1)}) - 1.2, r - 4.5, 0.5), spoke, 1.3);
  }
  float trailEdge(vec2 p) {
    return trailBase(p) + (nNoise(p * 0.8) - 0.5) * 0.55 + (nNoise(p * 3.7) - 0.5) * 0.2;
  }
  // Warm pools around the stops that have been fixed.
  vec3 poolLight(vec2 p) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < ${spokes}; i++) {
      float a = float(i) * 6.2831853 / ${spokes.toFixed(1)};
      vec2 d = p - vec2(sin(a), cos(a)) * ${(ringRadius + 2.8).toFixed(1)};
      sum += gPools[i] * exp(-dot(d, d) * 0.055);
    }
    return sum;
  }
  float groundShade(vec2 p) {
    return texture2D(gShade, p / ${(SHADE_EXTENT * 2).toFixed(1)} + 0.5).r;
  }
  vec3 meadow(vec2 p) {
    vec3 c = mix(gNear, gFar, smoothstep(22.0, 120.0, length(p)));
    c = mix(c, gDry, smoothstep(0.42, 0.78, nFbm(p * 0.1)) * 0.6);
    return c * (0.8 + 0.4 * nNoise(p * 0.55 + 9.0));
  }`;

const groundUniforms = {
  gNear: { value: new THREE.Color('#86a548') },
  gFar: { value: new THREE.Color('#547440') },
  gDry: { value: new THREE.Color('#c0a857') },
  gDirt: { value: new THREE.Color('#c3a683') },
  gDirtDark: { value: new THREE.Color('#8b6b4d') },
  gShade: nature.shade,
  gPools: nature.pools,
};

export function groundMaterial(ringRadius: number, spokes: number) {
  const m = new THREE.MeshStandardMaterial({ roughness: 1 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, groundUniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGround;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGround;\n${groundGlsl(ringRadius, spokes)}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        vec2 gp = vGround.xz;
        float edge = trailEdge(gp);
        float aa = max(fwidth(edge), 0.05);
        // Grass is darker at the roots, so the soil under the blades reads as depth.
        vec3 grass = meadow(gp) * (0.74 + 0.16 * nNoise(gp * 5.0));
        // Packed wheel lines in the middle of the trail, loose pale dirt and pebbles at the sides.
        float ruts = smoothstep(0.34, 0.1, abs(abs(abs(length(gp) - ${ringRadius.toFixed(1)}) - 0.5) - 0.04));
        ruts *= 0.45 + 0.55 * nNoise(gp * 1.3);
        vec3 soil = mix(gDirt, gDirtDark, 0.5 * nFbm(gp * 0.9) + 0.22 * ruts);
        float near = 1.0 - smoothstep(12.0, 34.0, length(cameraPosition - vGround));
        float grain = nNoise(gp * 26.0);
        float pebble = smoothstep(0.8, 0.9, nNoise(gp * 8.0));
        soil *= 1.0 + near * ((grain - 0.5) * 0.16 + pebble * 0.2);
        soil = mix(soil, gDirtDark * 0.85, (1.0 - smoothstep(0.0, 0.4, -edge)) * 0.55);
        diffuseColor.rgb = mix(soil, grass, smoothstep(-aa, aa, edge)) * groundShade(gp);`,
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * poolLight(vGround.xz);');
  };
  return m;
}

/** Soft contact shadows painted into one texture; cheap ambient occlusion for every device. */
export class ShadeMap {
  private readonly ctx: CanvasRenderingContext2D;
  readonly texture: THREE.CanvasTexture;
  private readonly size = 1024;

  constructor() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = this.size;
    this.ctx = canvas.getContext('2d')!;
    this.ctx.fillStyle = '#fff';
    this.ctx.fillRect(0, 0, this.size, this.size);
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.flipY = false;
    nature.shade.value = this.texture;
  }

  blob(x: number, z: number, r: number, strength = 0.5) {
    const k = this.size / (SHADE_EXTENT * 2);
    const px = (x + SHADE_EXTENT) * k;
    const py = (z + SHADE_EXTENT) * k;
    const pr = r * k;
    const g = this.ctx.createRadialGradient(px, py, 0, px, py, pr);
    g.addColorStop(0, `rgba(0,0,0,${strength})`);
    g.addColorStop(0.55, `rgba(0,0,0,${strength * 0.62})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    this.ctx.fillStyle = g;
    this.ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
    this.texture.needsUpdate = true;
  }
}

/** A tuft of curved blades. uv.y runs from root (0) to tip (1). */
function tuftGeometry(rand: Rand, blades: number) {
  const pos: number[] = [];
  const uv: number[] = [];
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + rand();
    const lean = 0.08 + rand() * 0.16;
    const h = 0.2 + rand() * 0.2;
    const w = 0.02 + rand() * 0.012;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const ox = dx * rand() * 0.13;
    const oz = dz * rand() * 0.13;
    // Two segments: straight root, then a tip that bends outwards.
    const at = (t: number, side: number): [number, number, number] => {
      const half = w * (1 - t * 0.45) * side;
      return [ox + dx * lean * t * t - dz * half, h * t, oz + dz * lean * t * t + dx * half];
    };
    const [a0, a1, b0, b1] = [at(0, -1), at(0, 1), at(0.55, -1), at(0.55, 1)];
    const tip = at(1, 0);
    pos.push(...a0, ...a1, ...b0, ...a1, ...b1, ...b0, ...b0, ...b1, ...tip);
    uv.push(0, 0, 1, 0, 0, 0.55, 1, 0, 1, 0.55, 0, 0.55, 0, 0.55, 1, 0.55, 0.5, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  // Lit like the ground they stand on, which is what makes a field read as one soft surface.
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  return g;
}

/** World-space push from wind and bike, turned back into the instance's own space. */
const SWAY_GLSL = /* glsl */ `
  uniform float nTime; uniform vec3 nRider;
  vec3 toInstance(vec3 v) {
    mat3 im = mat3(instanceMatrix);
    return (v * im) / dot(im[0], im[0]);
  }
  vec2 windAt(vec2 p) {
    float gust = sin(p.x * 0.16 + p.y * 0.1 - nTime * 1.1) * 0.5 + 0.5;
    return vec2(0.86, 0.35) * (0.25 + gust * 0.75) * (0.7 + 0.3 * sin(nTime * 2.6 + p.x * 1.7 + p.y * 2.3));
  }`;

function swayUniforms(s: { uniforms: Record<string, THREE.IUniform> }) {
  s.uniforms.nTime = nature.time;
  s.uniforms.nRider = nature.rider;
}

export interface GrassOptions {
  rand: Rand;
  count: number;
  ringRadius: number;
  spokes: number;
  heightAt(x: number, z: number): number;
  blocked(x: number, z: number): boolean;
}

export function createGrass({ rand, count, ringRadius, spokes, heightAt, blocked }: GrassOptions) {
  const material = new THREE.MeshStandardMaterial({ roughness: 1, side: THREE.DoubleSide });
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, groundUniforms);
    swayUniforms(s);
    s.uniforms.nSun = nature.sunDir;
    s.uniforms.nSunset = nature.sunset;
    s.vertexShader = s.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vTint; varying vec3 vPool; varying float vTip; varying vec3 vBlade;\n${groundGlsl(ringRadius, spokes)}\n${SWAY_GLSL}`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        vec3 root = instanceMatrix[3].xyz;
        float t = uv.y;
        float grow = smoothstep(-0.03, 0.34, trailEdge(root.xz));
        vec3 transformed = position * vec3(step(0.02, grow), 0.35 + 0.65 * grow, step(0.02, grow)) * step(0.02, grow);
        vec2 push = windAt(root.xz) * 0.13;
        vec2 away = root.xz - nRider.xy;
        float d = length(away);
        float squash = (1.0 - smoothstep(0.25, 1.05, d)) * nRider.z;
        push += away / max(d, 0.05) * squash * 0.34;
        transformed += toInstance(vec3(push.x, -squash * 0.24, push.y)) * t * t;
        vTip = t;
        vBlade = root;
        vPool = poolLight(root.xz);
        float tone = nHash(root.xz * 7.3);
        vTint = meadow(root.xz) * groundShade(root.xz) * (0.86 + 0.34 * tone);
        vTint = mix(vTint, gDry * 1.1, step(0.86, tone) * 0.45);`,
      );
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTint; varying vec3 vPool; varying float vTip; varying vec3 vBlade; uniform vec3 nSun; uniform float nSunset;')
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        diffuseColor.rgb = vTint * mix(0.62, 1.4, vTip);
        float into = pow(max(dot(normalize(vBlade - cameraPosition), nSun), 0.0), 4.0);
        diffuseColor.rgb += vec3(0.5, 0.34, 0.06) * into * vTip * vTip * 0.8 * nSunset;`,
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vPool;')
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
  };

  const mesh = new THREE.InstancedMesh(tuftGeometry(rand, 6), material, count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  let placed = 0;
  for (let i = 0; i < count; i++) {
    // Thick inside the fence, thinning out towards the trees.
    const r = i % 4 ? 4.2 + Math.sqrt(rand()) * 22.5 : 26 + rand() * 24;
    const a = rand() * Math.PI * 2;
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    if (blocked(x, z)) continue;
    p.set(x, heightAt(x, z) - 0.01, z);
    const sc = (0.75 + rand() * 0.75) * (r > 26 ? 1.35 : 1);
    m.compose(p, q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, rand() * 6.28), s.setScalar(sc));
    mesh.setMatrixAt(placed++, m);
  }
  mesh.count = placed;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return {
    mesh,
    /** Fraction of the tufts to draw; instances are in random order so any prefix is even. */
    setDensity(k: number) {
      mesh.count = Math.floor(placed * k);
    },
  };
}

function paint(g: THREE.BufferGeometry, color: THREE.ColorRepresentation) {
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(arr, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

/** Wild roses, lupins and daisies: a stem with a few petals, tinted per instance. */
export function createFlowers(rand: Rand, count: number, blocked: (x: number, z: number) => boolean) {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const petal = new THREE.CircleGeometry(0.055, 6).scale(0.75, 1.15, 1).translate(0, 0.06, 0);
    petal.rotateX(-1.15).rotateY((i / 5) * Math.PI * 2).translate(0, 0.34, 0);
    parts.push(paint(petal, '#ffffff'));
  }
  const heads = mergeGeometries(parts);
  const stems = mergeGeometries([
    paint(new THREE.CylinderGeometry(0.008, 0.011, 0.34, 4).translate(0, 0.17, 0), '#5d8238'),
    paint(new THREE.IcosahedronGeometry(0.03, 1).scale(1, 0.7, 1).translate(0, 0.35, 0), '#f4b72e'),
  ].map((g) => (g.index ? g.toNonIndexed() : g)));
  const make = (geo: THREE.BufferGeometry) => {
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
    material.onBeforeCompile = (s) => {
      swayUniforms(s);
      s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n${SWAY_GLSL}`).replace(
        '#include <begin_vertex>',
        /* glsl */ `
        vec3 transformed = position;
        vec2 root = instanceMatrix[3].xz;
        float d = length(root - nRider.xy);
        float squash = (1.0 - smoothstep(0.25, 1.0, d)) * nRider.z;
        vec2 push = windAt(root) * 0.1 + (root - nRider.xy) / max(d, 0.05) * squash * 0.4;
        transformed += toInstance(vec3(push.x, -squash * 0.3, push.y)) * position.y * 2.8;`,
      );
    };
    return new THREE.InstancedMesh(geo, material, count);
  };
  const head = make(heads);
  const stem = make(stems);
  const colors = ['#f27aa8', '#f7a3c1', '#8f74dc', '#b79bf0', '#fffaf0', '#ffd75e'].map((h) => new THREE.Color(h));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  let placed = 0;
  // Flowers grow in drifts of one kind rather than evenly sprinkled.
  while (placed < count) {
    const a = rand() * Math.PI * 2;
    const r = 5.5 + Math.sqrt(rand()) * 19;
    const color = colors[Math.floor(rand() * colors.length)];
    const n = 4 + Math.floor(rand() * 8);
    for (let k = 0; k < n && placed < count; k++) {
      const x = Math.sin(a) * r + (rand() - 0.5) * 2.6;
      const z = Math.cos(a) * r + (rand() - 0.5) * 2.6;
      if (blocked(x, z)) continue;
      p.set(x, 0, z);
      q.setFromEuler(e.set((rand() - 0.5) * 0.4, rand() * 6.28, (rand() - 0.5) * 0.4));
      m.compose(p, q, s.setScalar(0.8 + rand() * 0.6));
      head.setMatrixAt(placed, m);
      stem.setMatrixAt(placed, m);
      head.setColorAt(placed, color);
      placed++;
    }
  }
  head.frustumCulled = stem.frustumCulled = false;
  return [stem, head];
}

/**
 * A spruce: skirts of drooping boughs with ragged hems. Vertex colours carry the shading a real
 * tree gets for free: dark under each skirt, bright at the tips.
 */
export function pineGeometry(rand: Rand) {
  const tiers = 6 + Math.floor(rand() * 2);
  const pos: number[] = [];
  const col: number[] = [];
  const tri = (pts: number[][], shades: number[]) => {
    pts.forEach((q, i) => {
      pos.push(...q);
      col.push(shades[i], shades[i], shades[i]);
    });
  };
  for (let i = 0; i < tiers; i++) {
    const u = i / (tiers - 1);
    const bottom = 0.75 + u * 3.35;
    const top = bottom + 1.35 - u * 0.35;
    const radius = 1.45 * Math.pow(1 - u, 0.85) + 0.26;
    const n = 14 - Math.floor(u * 4) * 2;
    const spin = rand() * 6.28;
    const lift = 0.7 + u * 0.3;
    const hem = Array.from({ length: n }, (_, k) => {
      const a = spin + (k / n) * Math.PI * 2;
      const out = k % 2 === 0;
      const r = radius * (out ? 1 + rand() * 0.12 : 0.74 + rand() * 0.08);
      return [Math.sin(a) * r, bottom + (out ? -0.12 : 0.1) + (rand() - 0.5) * 0.1, Math.cos(a) * r];
    });
    for (let k = 0; k < n; k++) {
      const a = hem[k];
      const b = hem[(k + 1) % n];
      const tipA = k % 2 === 0;
      tri([[0, top, 0], a, b], [0.5 * lift, (tipA ? 1.25 : 0.8) * lift, (tipA ? 0.8 : 1.25) * lift]);
      tri([[0, bottom + 0.35, 0], b, a], [0.22, 0.34, 0.34]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  // Pull the normals towards a smooth cone so the boughs shade as one volume, not as shards.
  const nrm = g.attributes.normal;
  const n = new THREE.Vector3();
  const round = new THREE.Vector3();
  for (let i = 0; i < nrm.count; i++) {
    n.fromBufferAttribute(nrm, i);
    if (n.y < 0) continue;
    round.set(pos[i * 3], 0.45, pos[i * 3 + 2]).normalize();
    n.lerp(round, 0.5).normalize().toArray(nrm.array, i * 3);
  }
  return g;
}

/** Foliage that leans with the wind, more at the top than the base. */
export function foliageMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  m.onBeforeCompile = (s) => {
    swayUniforms(s);
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n${SWAY_GLSL}`).replace(
      '#include <begin_vertex>',
      /* glsl */ `
      vec3 transformed = position;
      vec2 w = windAt(instanceMatrix[3].xz) * 0.0085 * position.y * position.y;
      transformed += toInstance(vec3(w.x, 0.0, w.y));`,
    );
  };
  return m;
}

/** A lumpy boulder with flat facets; lighter on top where the sky reaches it. */
export function rockGeometry(rand: Rand) {
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.attributes.position;
  const [a, b, c] = [rand() * 6, rand() * 6, rand() * 6];
  const v = new THREE.Vector3();
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 1 + Math.sin(v.x * 2.6 + a) * 0.14 + Math.sin(v.y * 3.4 + b) * 0.12 + Math.sin(v.z * 3 + c + v.x * 2) * 0.13;
    v.multiplyScalar(k);
    v.y = Math.max(v.y, -0.55);
    p.setXYZ(i, v.x, v.y, v.z);
    col.fill(0.62 + 0.4 * THREE.MathUtils.smoothstep(v.y, -0.5, 0.8), i * 3, i * 3 + 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** Billboard flame: scrolling noise shaped into a teardrop, bright enough to catch the bloom. */
export function createFlame(width: number, height: number) {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, height).translate(0, height / 2, 0),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { time: nature.time },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          // Turns to face the camera, but only around the vertical axis.
          vec3 right = normalize(vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]));
          vec3 w = modelMatrix[3].xyz + right * position.x + vec3(0.0, position.y, 0.0);
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float time;
        varying vec2 vUv;
        ${NOISE_GLSL}
        void main() {
          vec2 p = vec2((vUv.x - 0.5) * 2.0, vUv.y);
          float n = nNoise(vec2(p.x * 2.1, p.y * 2.4 - time * 2.4)) * 0.6 + nNoise(vec2(p.x * 4.7 + 7.0, p.y * 4.6 - time * 4.1)) * 0.4;
          p.x += (n - 0.5) * 0.9 * p.y;
          float w = 0.62 * pow(1.0 - p.y, 0.8) * smoothstep(-0.12, 0.16, p.y);
          float body = w - abs(p.x) + (n - 0.55) * 0.5 * smoothstep(0.1, 0.9, p.y) - smoothstep(0.55, 1.0, p.y) * 0.4;
          float heat = smoothstep(0.0, 0.5, body);
          vec3 c = mix(vec3(1.5, 0.2, 0.03), vec3(2.6, 0.95, 0.14), smoothstep(0.0, 0.45, heat));
          c = mix(c, vec3(3.2, 2.2, 0.85), smoothstep(0.5, 1.0, heat));
          gl_FragColor = vec4(c, smoothstep(0.0, 0.1, body));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
  mesh.frustumCulled = false;
  return mesh;
}
