import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { stations } from './content';
import {
  createFlame,
  createFlowers,
  createGrass,
  foliageMaterial,
  groundMaterial,
  nature,
  NOISE_GLSL,
  pineGeometry,
  rockGeometry,
  ShadeMap,
} from './nature';

export interface Collider {
  x: number;
  z: number;
  r: number;
}

/** Radius of the trail ring the stations sit on. */
export const RING_RADIUS = 15;
/** How far from the centre the bike may ride (the fence sits just outside). */
export const PLAY_RADIUS = 25;
export const STATION_COUNT = stations.length;
export const FOG_COLOR = '#e3a184';
const FOG_DAY = new THREE.Color(FOG_COLOR);
const FOG_NIGHT = new THREE.Color('#2f3260');
/** Campfire sits off to one side of the plaza so it doesn't block the starting view. */
const FIRE = { x: -2.4, z: -1.6 };

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Small deterministic PRNG so the valley looks the same on every visit. */
export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function heightAt(x: number, z: number) {
  const r = Math.hypot(x, z);
  const n =
    Math.sin(x * 0.045) * Math.cos(z * 0.05) + Math.sin((x + z) * 0.021 + 1.7) * 0.8 + Math.sin(z * 0.11 + x * 0.03) * 0.3;
  return smooth(30, 75, r) * (5 + n * 2.4) + smooth(80, 190, r) * 10;
}

const std = (color: THREE.ColorRepresentation, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.9, ...extra });

export function createWorld(scene: THREE.Scene) {
  const rand = rng(7);
  const updaters: ((t: number) => void)[] = [];
  let setGrassDensity = (_: number) => {};

  /** Colours that drift from sunset to night as the valley is repaired. */
  const shifts: { color: THREE.Color; from: THREE.Color; to: THREE.Color }[] = [];
  const shifting = (from: string, to: string) => {
    const color = new THREE.Color(from);
    shifts.push({ color, from: color.clone(), to: new THREE.Color(to) });
    return color;
  };

  // --- Sky: dusk gradient, a sun low in the west, first stars overhead ----------
  // The sun sets through a pass in the Rockies; everything that glows takes its cue from here.
  const sunDir = nature.sunDir.value;
  const sunColor = shifting('#ffb066', '#3a2a4a');
  const time = nature.time;
  updaters.push((t) => (time.value = t));
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(600, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: shifting('#1c2a63', '#070b22') },
        high: { value: shifting('#7a6aa6', '#141d47') },
        mid: { value: shifting('#e98f78', '#2d3568') },
        bottom: { value: shifting('#ffcf94', '#6a5480') },
        sunDir: { value: sunDir },
        sunColor: { value: sunColor },
        sunset: nature.sunset,
        time,
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 top; uniform vec3 high; uniform vec3 mid; uniform vec3 bottom;
        uniform vec3 sunDir; uniform vec3 sunColor; uniform float time; uniform float sunset;
        varying vec3 vDir;
        ${NOISE_GLSL}
        float hash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          // Warm in the west, cooler and more violet the further you turn from the sun.
          float west = dot(normalize(d.xz), normalize(sunDir.xz)) * 0.5 + 0.5;
          vec3 c = mix(bottom, mid, smoothstep(-0.02, 0.13 + 0.05 * west, h));
          c = mix(c, high, smoothstep(0.08, 0.34 + 0.1 * west, h) * (1.0 - 0.25 * west));
          c = mix(c, top, smoothstep(0.24, 0.72, h));

          // Warm scatter around the sun, a tight corona, then the disc itself (HDR so it blooms).
          float s = max(dot(d, sunDir), 0.0);
          c += sunColor * (0.3 * pow(s, 5.0) + 0.55 * pow(s, 48.0));
          c = mix(c, vec3(4.6, 3.5, 2.0), smoothstep(0.99885, 0.9992, s) * sunset);

          // Stars fade in where the sky has gone dark.
          vec3 cell = d * 190.0;
          float n = hash(floor(cell));
          float star = step(0.9965, n) * (1.0 - smoothstep(0.0, 0.42, length(fract(cell) - 0.5)));
          star *= smoothstep(mix(0.0, 0.16, sunset), mix(0.2, 0.5, sunset), h) * (1.9 - 0.9 * sunset) * (0.55 + 0.45 * sin(time * 1.7 + n * 400.0));
          c += vec3(1.0, 0.95, 0.85) * star * 1.6;

          // Long streaks of evening cloud, lit from below where they face the sun.
          if (h > 0.015) {
            vec2 cp = d.xz / (h + 0.16);
            vec2 cq = vec2(cp.x * 0.42 + cp.y * 0.2, cp.y * 1.25 - cp.x * 0.35) + time * 0.0035;
            float n0 = nFbm(cq * 1.5);
            float cover = smoothstep(0.5, 0.74, n0) * smoothstep(0.03, 0.2, h) * (1.0 - 0.55 * smoothstep(0.45, 0.9, h));
            float lit = clamp((n0 - nFbm(cq * 1.5 + sunDir.xz * vec2(0.16, 0.3))) * 3.2 + 0.5, 0.0, 1.0);
            vec3 cloud = mix(mix(high, mid, 0.35) * 0.82, mix(vec3(0.13, 0.15, 0.3), vec3(1.25, 0.66, 0.46), sunset), lit * (0.45 + 0.55 * west));
            cloud += sunColor * pow(s, 10.0) * 0.8;
            c = mix(c, cloud, cover * mix(0.5, 0.85, sunset));
          }

          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
  // Drawn after the solid geometry so the clouds are only computed where the sky is visible.
  sky.renderOrder = 10;
  scene.add(sky);

  // --- Terrain, with the trails painted on by its shader ------------------------
  const ground = new THREE.PlaneGeometry(460, 460, 150, 150);
  ground.rotateX(-Math.PI / 2);
  const gp = ground.attributes.position;
  for (let i = 0; i < gp.count; i++) gp.setY(i, heightAt(gp.getX(i), gp.getZ(i)));
  ground.computeVertexNormals();
  const groundMesh = new THREE.Mesh(ground, groundMaterial(RING_RADIUS, STATION_COUNT));
  groundMesh.receiveShadow = true;
  scene.add(groundMesh);
  const shade = new ShadeMap();
  const m = new THREE.Matrix4();

  // --- Fence marking the edge of the ride area --------------------------------
  const fenceR = PLAY_RADIUS + 1.3;
  const wood = std('#7a5636');
  const postCount = 100;
  const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.085, 0.1, 1.2, 7), wood, postCount);
  for (let i = 0; i < postCount; i++) {
    const a = (i / postCount) * Math.PI * 2;
    // Hand-built: every post leans a little and none are quite the same height.
    m.makeRotationFromEuler(new THREE.Euler((rand() - 0.5) * 0.09, a, (rand() - 0.5) * 0.09));
    m.setPosition(Math.sin(a) * fenceR, 0.53 + rand() * 0.08, Math.cos(a) * fenceR);
    posts.setMatrixAt(i, m);
    shade.blob(Math.sin(a) * fenceR, Math.cos(a) * fenceR, 0.45, 0.4);
  }
  posts.castShadow = true;
  scene.add(posts);
  for (const y of [0.5, 0.95]) {
    const rail = new THREE.Mesh(new THREE.TorusGeometry(fenceR, 0.05, 4, 200), wood);
    rail.rotation.x = Math.PI / 2;
    rail.position.y = y;
    rail.castShadow = true;
    scene.add(rail);
  }

  // --- Forest: spruce with a few larches already turning gold --------------------
  const treeCount = 380;
  const variants = 3;
  const perVariant = Math.ceil(treeCount / variants);
  const needles = foliageMaterial();
  const forest = Array.from({ length: variants }, () => new THREE.InstancedMesh(pineGeometry(rand), needles, perVariant));
  const trunkGeo = new THREE.CylinderGeometry(0.13, 0.26, 1.8, 7).translate(0, 0.9, 0);
  const trunks = new THREE.InstancedMesh(trunkGeo, std('#6b4a35'), perVariant * variants);
  const pines = ['#3f7a48', '#4a8450', '#346a49', '#5c8f4e', '#447a40'].map((h) => new THREE.Color(h));
  const larches = ['#d9a23c', '#c98f35', '#b7a245'].map((h) => new THREE.Color(h));
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  for (let i = 0; i < perVariant * variants; i++) {
    const r = 29.8 + Math.pow(rand(), 1.6) * 88;
    const a = rand() * Math.PI * 2;
    p.set(Math.sin(a) * r, 0, Math.cos(a) * r);
    p.y = heightAt(p.x, p.z) - 0.1;
    const sc = 0.75 + rand() * 1.05;
    q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, rand() * Math.PI * 2);
    s.set(sc, sc * (0.95 + rand() * 0.45), sc);
    m.compose(p, q, s);
    const mesh = forest[i % variants];
    const k = Math.floor(i / variants);
    mesh.setMatrixAt(k, m);
    const palette = rand() < 0.1 ? larches : pines;
    mesh.setColorAt(k, palette[Math.floor(rand() * palette.length)]);
    trunks.setMatrixAt(i, m);
    if (r < 46) shade.blob(p.x, p.z, sc * 2.1, 0.62);
  }
  for (const mesh of [...forest, trunks]) {
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
  }

  // Boulders scattered among the trees.
  const rockCount = 60;
  const rocks = new THREE.InstancedMesh(rockGeometry(rand), std('#a39b90', { vertexColors: true }), rockCount);
  for (let i = 0; i < rockCount; i++) {
    const r = 28 + rand() * 50;
    const a = rand() * Math.PI * 2;
    p.set(Math.sin(a) * r, 0, Math.cos(a) * r);
    p.y = heightAt(p.x, p.z);
    const sc = 0.35 + Math.pow(rand(), 1.6) * 1.2;
    q.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.5, rand() * 6.28, (rand() - 0.5) * 0.5));
    s.set(sc * 1.3, sc * 0.9, sc);
    rocks.setMatrixAt(i, m.compose(p, q, s));
    if (r < 46) shade.blob(p.x, p.z, sc * 1.9, 0.55);
  }
  rocks.castShadow = rocks.receiveShadow = true;
  scene.add(rocks);

  // --- The Rockies to the west, foothills all around ---------------------------
  // One merged mesh with its own shader: scene fog would flatten peaks this far away into
  // a single brown wall, so they get aerial perspective instead (haze at the foot, alpenglow
  // on the faces that catch the light, snow up high).
  const sunAz = Math.atan2(sunDir.z, sunDir.x);
  const peaks: THREE.BufferGeometry[] = [];
  const addMountain = (a: number, d: number, h: number, r: number, kind: number) => {
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const base = heightAt(x, z) - 3;
    const g = new THREE.ConeGeometry(r, h, 30, 12, true);
    const mp = g.attributes.position;
    const p1 = rand() * 6.28;
    const p2 = rand() * 6.28;
    const p3 = rand() * 6.28;
    const leanX = (rand() - 0.5) * r * 0.4;
    const leanZ = (rand() - 0.5) * r * 0.4;
    const aT = new Float32Array(mp.count);
    const aKind = new Float32Array(mp.count).fill(kind);
    for (let i = 0; i < mp.count; i++) {
      const px = mp.getX(i);
      const pz = mp.getZ(i);
      const t = mp.getY(i) / h + 0.5;
      // Periodic in the angle so the seam stays closed; gives each peak ridges and gullies.
      const th = Math.atan2(pz, px);
      // The folded sines make sharp crests with rounded gullies between them.
      const crest = 1 - Math.abs(Math.sin(th * 2.5 + p1 + t * 1.6)) * 1.1;
      const spur = 1 - Math.abs(Math.sin(th * 5 + p2 - t * 2.4)) * 1.1;
      const k = 1 + Math.sin(th * 3 + p1) * 0.14 + crest * 0.22 + spur * 0.11 * (1 - t * 0.5) + Math.sin(th * 2 + t * 5 + p3) * 0.08;
      const step = Math.sin(t * 19 + th * 2 + p3) * 0.012 * (1 - t);
      // Ridges climb and gullies drop, which breaks the straight cone outline into shoulders.
      const shoulder = Math.sin(t * Math.PI) * ((crest - 0.45) * 0.17 + (spur - 0.45) * 0.09) + Math.sin(th * 7 + t * 9 + p2) * 0.02 * (1 - t);
      mp.setXYZ(i, x + px * k + leanX * t * t, base + (t + step + shoulder) * h, z + pz * k + leanZ * t * t);
      aT[i] = t;
    }
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    g.setAttribute('aT', new THREE.BufferAttribute(aT, 1));
    g.setAttribute('aKind', new THREE.BufferAttribute(aKind, 1));
    // Un-indexed so every facet gets its own normal: hard low-poly faces.
    const flat = g.toNonIndexed();
    g.dispose();
    flat.computeVertexNormals();
    peaks.push(flat);
  };
  for (let i = 0; i < 30; i++) {
    const off = (rand() - 0.5) * 2.4;
    // Leave a pass where the sun goes down: peaks near it sit further back and lower.
    const open = smooth(0.12, 0.6, Math.abs(off));
    const d = Math.abs(off) < 0.5 ? 215 + rand() * 40 : 150 + rand() * 80;
    addMountain(sunAz + off, d, (18 + rand() * 24) * (0.3 + 0.7 * open), 22 + rand() * 22, 1);
  }
  for (let i = 0; i < 18; i++) {
    addMountain(rand() * Math.PI * 2, 150 + rand() * 60, 14 + rand() * 16, 24 + rand() * 18, 0);
  }
  const mountainGeo = mergeGeometries(peaks);
  peaks.forEach((pk) => pk.dispose());
  const mountains = new THREE.Mesh(
    mountainGeo,
    new THREE.ShaderMaterial({
      uniforms: {
        sunDir: { value: sunDir },
        sunColor: { value: sunColor },
        haze: { value: shifting(FOG_COLOR, '#3b3a68') },
        rockLit: { value: shifting('#d98576', '#4d5590') },
        rockShade: { value: shifting('#444677', '#1a2048') },
        hillLit: { value: shifting('#9a9a5c', '#31456a') },
        hillShade: { value: shifting('#3c5458', '#18243f') },
        snowLit: { value: shifting('#ffe3d2', '#a9b8ee') },
        snowShade: { value: shifting('#9499d6', '#4a568f') },
      },
      vertexShader: /* glsl */ `
        attribute float aT; attribute float aKind;
        varying vec3 vW; varying vec3 vN; varying float vT; varying float vKind;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vW = w.xyz; vN = normal; vT = aT; vKind = aKind;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 sunDir; uniform vec3 sunColor; uniform vec3 haze;
        uniform vec3 rockLit; uniform vec3 rockShade; uniform vec3 hillLit; uniform vec3 hillShade;
        uniform vec3 snowLit; uniform vec3 snowShade;
        varying vec3 vW; varying vec3 vN; varying float vT; varying float vKind;
        void main() {
          vec3 n = normalize(vN + vec3(0.0, 1e-4, 0.0));
          float lit = smoothstep(-0.05, 0.75, dot(n, normalize(vec3(-0.55, 0.35, 0.75))));
          vec3 c = mix(mix(hillShade, hillLit, lit), mix(rockShade, rockLit, lit), vKind);
          // Strata in the rock, and snow that slides off the steepest faces.
          c *= 0.94 + 0.1 * smoothstep(-0.2, 0.2, sin(vW.y * 1.15 + sin(vW.x * 0.09) * 2.0 + sin(vW.z * 0.07) * 2.0));
          float line = vT + sin(vW.x * 0.21 + vW.y * 0.3) * 0.05 + sin(vW.z * 0.17) * 0.04 + (n.y - 0.5) * 0.35;
          c = mix(c, mix(snowShade, snowLit, lit), vKind * smoothstep(0.52, 0.57, line));

          float dist = length(vW.xz - cameraPosition.xz);
          float hz = smoothstep(90.0, 340.0, dist) * 0.45 + (1.0 - smoothstep(2.0, 50.0, vW.y)) * 0.6;
          c = mix(c, haze, clamp(hz, 0.0, 0.92));
          vec3 v = normalize(vW - cameraPosition);
          c += sunColor * pow(max(dot(v, sunDir), 0.0), 9.0) * 0.45;

          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
  scene.add(mountains);

  // --- A tiny Calgary skyline on the eastern horizon, lights coming on ------------
  const windows = document.createElement('canvas');
  windows.width = 16;
  windows.height = 64;
  const wctx = windows.getContext('2d')!;
  wctx.fillStyle = '#000';
  wctx.fillRect(0, 0, 16, 64);
  for (let y = 2; y < 62; y += 3)
    for (let x = 1; x < 15; x += 3) {
      if (rand() < 0.45) continue;
      wctx.fillStyle = rand() < 0.8 ? '#ffd9a0' : '#bfe3ff';
      wctx.fillRect(x, y, 2, 1);
    }
  const windowTex = new THREE.CanvasTexture(windows);
  windowTex.colorSpace = THREE.SRGBColorSpace;
  windowTex.magFilter = THREE.NearestFilter;
  const cityMat = std('#3f4670', { emissive: '#ffffff', emissiveMap: windowTex, emissiveIntensity: 2.2 });
  const buildingCount = 18;
  const buildings = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), cityMat, buildingCount);
  q.identity();
  for (let i = 0; i < buildingCount; i++) {
    const a = (rand() - 0.5) * 0.32;
    const d = 140 + rand() * 12;
    const h = 6 + Math.pow(rand(), 1.5) * 24;
    const w = 3 + rand() * 4;
    const bx = Math.cos(a) * d;
    const bz = Math.sin(a) * d;
    p.set(bx, heightAt(bx, bz) + h / 2 - 1, bz);
    s.set(w, h, w);
    buildings.setMatrixAt(i, m.compose(p, q, s));
  }
  buildings.computeBoundingSphere();
  scene.add(buildings);
  const tower = new THREE.Group();
  const tx = 138;
  const towerMat = std('#3f4670');
  tower.add(new THREE.Mesh(new THREE.CylinderGeometry(0.8, 1.3, 34, 8).translate(0, 17, 0), towerMat));
  tower.add(new THREE.Mesh(new THREE.CylinderGeometry(3, 2.3, 2.6, 12).translate(0, 34.5, 0), std('#b5333f', { emissive: '#ff5a4a', emissiveIntensity: 0.6 })));
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.7, 8, 6), new THREE.MeshBasicMaterial({ color: '#ff3b30', fog: false }));
  beacon.position.y = 37.5;
  tower.add(beacon);
  tower.position.set(tx, heightAt(tx, 6) - 1, 6);
  scene.add(tower);
  updaters.push((t) => (beacon.material.color.setRGB(1, 0.23, 0.19).multiplyScalar(Math.sin(t * 2.2) > 0.2 ? 5 : 0.4)));

  // --- Fireflies over the meadow ----------------------------------------------
  const flyCount = 150;
  const flyPos = new Float32Array(flyCount * 3);
  const flySeed = new Float32Array(flyCount);
  for (let i = 0; i < flyCount; i++) {
    const r = 4 + Math.pow(rand(), 0.7) * 44;
    const a = rand() * Math.PI * 2;
    const fx = Math.sin(a) * r;
    const fz = Math.cos(a) * r;
    flyPos.set([fx, heightAt(fx, fz) + 0.5 + rand() * 2.6, fz], i * 3);
    flySeed[i] = rand() * 100;
  }
  const flyGeo = new THREE.BufferGeometry();
  flyGeo.setAttribute('position', new THREE.BufferAttribute(flyPos, 3));
  flyGeo.setAttribute('seed', new THREE.BufferAttribute(flySeed, 1));
  const pointScale = { value: 400 };
  const fireflies = new THREE.Points(
    flyGeo,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { time, pointScale },
      vertexShader: /* glsl */ `
        attribute float seed;
        uniform float time; uniform float pointScale;
        varying float vGlow;
        void main() {
          vec3 p = position;
          p.x += sin(time * 0.45 + seed) * 1.1 + sin(time * 1.3 + seed * 3.0) * 0.25;
          p.y += sin(time * 0.8 + seed * 2.0) * 0.4;
          p.z += cos(time * 0.38 + seed * 1.7) * 1.1;
          vGlow = smoothstep(0.1, 0.9, sin(time * 1.4 + seed * 5.0) * 0.5 + 0.5);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = pointScale * (0.1 + 0.08 * vGlow) / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying float vGlow;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float core = 1.0 - smoothstep(0.0, 0.5, d);
          gl_FragColor = vec4(vec3(1.0, 0.8, 0.3) * (0.5 + 1.5 * vGlow), core * core * (0.25 + 0.75 * vGlow));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
  fireflies.frustumCulled = false;
  scene.add(fireflies);

  // --- A few birds wheeling in front of the sunset -----------------------------
  const flock = new THREE.Group();
  const wingGeo = new THREE.BufferGeometry();
  wingGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0.35, 0, 0, -0.35, 1.5, 0, -0.1]), 3));
  const birdMat = new THREE.MeshBasicMaterial({ color: '#2a2440', side: THREE.DoubleSide, fog: false });
  const birds = Array.from({ length: 7 }, (_, i) => {
    const bird = new THREE.Group();
    const wings = [1, -1].map((side) => {
      const w = new THREE.Mesh(wingGeo, birdMat);
      w.scale.x = side;
      bird.add(w);
      return w;
    });
    // Loose V formation, flying along the tangent of the flock's circle.
    const row = Math.ceil(i / 2);
    bird.position.set(78 + row * 2.4 * (i % 2 ? 1 : -1), 19 + rand() * 3, -row * 3.2);
    flock.add(bird);
    return { wings, phase: rand() * 6 };
  });
  scene.add(flock);
  updaters.push((t) => {
    flock.rotation.y = -sunAz + Math.sin(t * 0.05) * 1.1;
    for (const b of birds) {
      const flap = Math.sin(t * 5.5 + b.phase) * 0.55;
      b.wings[0].rotation.z = flap;
      b.wings[1].rotation.z = -flap;
    }
  });

  // --- Campfire in the plaza ---------------------------------------------------
  const fire = new THREE.Group();
  const stone = std('#8d8a83');
  const stoneGeo = new THREE.DodecahedronGeometry(0.22, 0);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const st = new THREE.Mesh(stoneGeo, stone);
    st.position.set(Math.sin(a) * 0.75, 0.12, Math.cos(a) * 0.75);
    st.castShadow = true;
    fire.add(st);
  }
  const logMat = std('#5b3a22');
  const logGeo = new THREE.CylinderGeometry(0.09, 0.09, 1.1, 6);
  for (let i = 0; i < 3; i++) {
    const log = new THREE.Mesh(logGeo, logMat);
    log.rotation.set(Math.PI / 2 - 0.35, (i / 3) * Math.PI, 0);
    log.position.y = 0.25;
    log.castShadow = true;
    fire.add(log);
  }
  const flame = createFlame(1.5, 1.7);
  flame.position.y = 0.14;
  fire.add(flame);
  // Glowing coals under the logs.
  const coals = new THREE.Mesh(new THREE.CircleGeometry(0.5, 20).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff5a14').multiplyScalar(1.7) }));
  coals.position.y = 0.05;
  fire.add(coals);
  shade.blob(FIRE.x, FIRE.z, 1.7, 0.75);
  const fireLight = new THREE.PointLight('#ff8a33', 30, 14, 2);
  fireLight.position.y = 1.3;
  fire.add(fireLight);

  // Rising glowing embers above the campfire (HDR so they catch the bloom).
  const emberCount = 26;
  const emberPhase = new Float32Array(emberCount);
  const emberSeed = new Float32Array(emberCount);
  const emberPos = new Float32Array(emberCount * 3);
  for (let i = 0; i < emberCount; i++) {
    emberPhase[i] = rand();
    emberSeed[i] = rand() * 100;
  }
  const emberGeo = new THREE.BufferGeometry();
  emberGeo.setAttribute('position', new THREE.BufferAttribute(emberPos, 3));
  emberGeo.setAttribute('phase', new THREE.BufferAttribute(emberPhase, 1));
  emberGeo.setAttribute('seed', new THREE.BufferAttribute(emberSeed, 1));
  const embers = new THREE.Points(
    emberGeo,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { time, pointScale },
      vertexShader: /* glsl */ `
        attribute float phase;
        attribute float seed;
        uniform float time; uniform float pointScale;
        varying float vLife;
        void main() {
          float u = fract(time * 0.26 + phase);
          vLife = u;
          float angle = seed + time * 1.4 + u * 4.5;
          float r = 0.08 + u * 0.42;
          vec3 p = vec3(cos(angle) * r, 0.35 + u * 3.1, sin(angle) * r);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float fade = sin(u * 3.14159);
          gl_PointSize = pointScale * (0.045 + 0.04 * fade) / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying float vLife;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float core = 1.0 - smoothstep(0.0, 0.5, d);
          float fade = sin(vLife * 3.14159);
          vec3 col = mix(vec3(2.4, 1.35, 0.35), vec3(1.8, 0.45, 0.12), vLife);
          gl_FragColor = vec4(col, core * core * fade);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
  embers.frustumCulled = false;
  fire.add(embers);

  fire.position.set(FIRE.x, 0, FIRE.z);
  scene.add(fire);
  updaters.push((t) => {
    fireLight.intensity = 26 + Math.sin(t * 13) * 4 + Math.sin(t * 31) * 2;
  });

  return {
    colliders: [{ ...FIRE, r: 1.0 }] as Collider[],
    /** Keeps point sprites the same apparent size at any canvas resolution. */
    setViewportHeight(px: number) {
      pointScale.value = px;
    },
    /** Soft contact shadow under something that stands on the ground. */
    contactShadow: (x: number, z: number, r: number, strength?: number) => shade.blob(x, z, r, strength),
    /** Call once everything is placed; grass and flowers fill whatever is left. */
    plant(obstacles: Collider[], tufts: number) {
      const blocked = (x: number, z: number) => obstacles.some((o) => Math.hypot(x - o.x, z - o.z) < o.r);
      const grass = createGrass({ rand, count: tufts, ringRadius: RING_RADIUS, spokes: STATION_COUNT, heightAt, blocked });
      const onTrail = (x: number, z: number) => {
        const r = Math.hypot(x, z);
        const seg = (Math.PI * 2) / STATION_COUNT;
        const a = Math.atan2(x, z);
        const off = Math.abs(a - Math.round(a / seg) * seg) * r;
        return Math.abs(r - RING_RADIUS) < 1.7 || r < 5.2 || (r < RING_RADIUS && off < 1.3) || r > PLAY_RADIUS;
      };
      scene.add(grass.mesh, ...createFlowers(rand, 420, (x, z) => onTrail(x, z) || blocked(x, z)));
      setGrassDensity = grass.setDensity;
    },
    /** 0 = the sunset you arrive at, 1 = night with the valley lit by what you repaired. */
    setNight(k: number) {
      for (const s of shifts) s.color.lerpColors(s.from, s.to, k);
      nature.sunset.value = 1 - clamp(k * 1.25, 0, 1);
      (scene.fog as THREE.Fog).color.copy(FOG_DAY).lerp(FOG_NIGHT, k);
    },
    /** Lights of the skyline on the horizon. */
    setCity: (k: number) => void (cityMat.emissiveIntensity = 0.03 + 2.2 * k),
    setGrassDensity: (k: number) => setGrassDensity(k),
    /** Image-based light from our own sky, so metal and glass have something to reflect. */
    bakeEnvironment(renderer: THREE.WebGLRenderer) {
      const studio = new THREE.Scene();
      const floor = new THREE.Mesh(new THREE.CircleGeometry(500, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#75773f' }));
      floor.position.y = -8;
      studio.add(new THREE.Mesh(sky.geometry, sky.material), floor);
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(studio, 0.02, 0.1, 1000).texture;
      pmrem.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
    },
    update(t: number) {
      for (const u of updaters) u(t);
    },
  };
}
