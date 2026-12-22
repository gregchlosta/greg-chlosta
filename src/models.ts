import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import type { StationKind } from './content';
import { NOISE_GLSL, pineGeometry, rockGeometry } from './nature';
import { clamp, rng, type Collider } from './world';

// Everything here is built from primitives — no model files to download.

const materials = new Map<string, THREE.MeshStandardMaterial>();
function mat(color: string, extra: THREE.MeshStandardMaterialParameters = {}) {
  const key = color + JSON.stringify(extra);
  let m = materials.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.02, ...extra });
    materials.set(key, m);
  }
  return m;
}
const glow = (color: string, intensity = 1.6) => mat(color, { emissive: color, emissiveIntensity: intensity });

function add(parent: THREE.Object3D, geo: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}
/** Boxes get a small bevel: the bright edge it catches is most of what makes a model look solid. */
const box = (w: number, h: number, d: number, r = 0.05) => new RoundedBoxGeometry(w, h, d, 2, Math.min(r, Math.min(w, h, d) * 0.3));
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = new THREE.Vector3(0, 1, 0);

/** A cylinder stretched between two points — frames, ladders, limbs. */
function tube(parent: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, r: number, material: THREE.Material, r2 = r) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const m = add(parent, new THREE.CylinderGeometry(r2, r, dir.length(), 12), material);
  m.position.copy(a).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(UP, dir.normalize());
  return m;
}

/** Limb segment: a tapered tube with a round joint at either end. */
function limb(parent: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, r1: number, r2: number, material: THREE.Material) {
  tube(parent, a, b, r1, material, r2);
  add(parent, new THREE.SphereGeometry(r1, 14, 10), material, a.x, a.y, a.z);
  add(parent, new THREE.SphereGeometry(r2, 14, 10), material, b.x, b.y, b.z);
}

/** A bent pipe through a list of points. */
function pipe(parent: THREE.Object3D, points: THREE.Vector3[], r: number, material: THREE.Material) {
  return add(parent, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), points.length * 6, r, 10), material);
}

/** Side profile given as [z, y] points, extruded to `width` across x with rounded edges. */
function sculpt(profile: THREE.Shape | [number, number][], width: number, bevel = 0.03, smooth = true) {
  let shape: THREE.Shape;
  if (profile instanceof THREE.Shape) shape = profile;
  else if (smooth) {
    const curve = new THREE.CatmullRomCurve3(profile.map(([z, y]) => v(z, y, 0)), true, 'centripetal');
    shape = new THREE.Shape(curve.getPoints(profile.length * 5).slice(0, -1).map((p) => new THREE.Vector2(p.x, p.y)));
  } else shape = new THREE.Shape(profile.map(([z, y]) => new THREE.Vector2(z, y)));
  const depth = Math.max(0.001, width - bevel * 2);
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 3, curveSegments: 16 });
  g.translate(0, 0, -depth / 2).rotateY(-Math.PI / 2);
  return toCreasedNormals(g, 0.7);
}

/** Marks something that moves on its own, so `compact` leaves it alone. */
function live<T extends THREE.Object3D>(o: T): T {
  o.userData.live = true;
  return o;
}

/**
 * Merges every static mesh below `root` that shares a material into one, so detailed models still
 * cost only a handful of draw calls. Parts marked `live` keep their own transform.
 */
function compact(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert();
  const groups = new Map<string, THREE.Mesh[]>();
  const movers: THREE.Object3D[] = [];
  const walk = (o: THREE.Object3D) => {
    for (const child of o.children) {
      if (child.userData.live) {
        movers.push(child);
        continue;
      }
      if (child instanceof THREE.Mesh) {
        const key = `${(child.material as THREE.Material).uuid}|${child.castShadow}|${child.receiveShadow}`;
        const list = groups.get(key);
        if (list) list.push(child);
        else groups.set(key, [child]);
      }
      walk(child);
    }
  };
  walk(root);
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const parts = list.map((mesh) => {
      const g = (mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()) as THREE.BufferGeometry;
      for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
      return g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toRoot, mesh.matrixWorld));
    });
    const merged = new THREE.Mesh(mergeGeometries(parts), list[0].material);
    merged.castShadow = list[0].castShadow;
    merged.receiveShadow = list[0].receiveShadow;
    for (const mesh of list) {
      // A mesh can also be the parent of others, so only empty it out.
      mesh.geometry.dispose();
      if (mesh.children.length) mesh.geometry = new THREE.BufferGeometry();
      else mesh.removeFromParent();
    }
    parts.forEach((g) => g.dispose());
    root.add(merged);
  }
  movers.forEach(compact);
}

function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d')!);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function signTexture(text: string, bg: string, fg: string) {
  return canvasTexture(512, 128, (ctx) => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = fg;
    ctx.font = 'bold 64px "Arial Black", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 68);
  });
}

/** What the monitors show until the bug is caught. */
function crashTexture() {
  return canvasTexture(512, 320, (ctx) => {
    ctx.fillStyle = '#7f1020';
    ctx.fillRect(0, 0, 512, 320);
    ctx.fillStyle = '#ffd9d9';
    ctx.font = 'bold 96px ui-monospace, Menlo, monospace';
    ctx.fillText(':(', 36, 118);
    ctx.font = 'bold 40px ui-monospace, Menlo, monospace';
    ctx.fillText('BUILD FAILED', 36, 196);
    ctx.fillStyle = '#ff9c9c';
    ctx.font = '26px ui-monospace, Menlo, monospace';
    ctx.fillText('1 bug at large', 36, 246);
  });
}

function codeTexture(seed: number) {
  let s = seed;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  return canvasTexture(512, 320, (ctx) => {
    ctx.fillStyle = '#0d1424';
    ctx.fillRect(0, 0, 512, 320);
    const palette = ['#7dd3fc', '#c4b5fd', '#f9a8d4', '#86efac', '#fde68a', '#94a3b8'];
    let indent = 0;
    for (let line = 0; line < 13; line++) {
      const y = 22 + line * 22;
      indent = Math.max(0, Math.min(4, indent + (r() < 0.3 ? 1 : r() < 0.3 ? -1 : 0)));
      let x = 24 + indent * 26;
      const tokens = 1 + Math.floor(r() * 4);
      for (let t = 0; t < tokens; t++) {
        const w = 24 + r() * 80;
        ctx.fillStyle = palette[Math.floor(r() * palette.length)];
        ctx.fillRect(x, y, w, 9);
        x += w + 12;
      }
    }
  });
}

// --- Vehicles -------------------------------------------------------------------

export interface Motorbike {
  root: THREE.Group;
  /** Child group that leans and pitches; pivot sits on the ground. */
  lean: THREE.Group;
  wheels: THREE.Group[];
  taillight: THREE.MeshStandardMaterial;
  headlamp: THREE.MeshStandardMaterial;
}

function spokedWheel(o: { radius: number; tire: number; knobs: number; spokes: number; rim: THREE.Material; hub: number; disc: boolean }) {
  const w = live(new THREE.Group());
  const rubber = mat('#1d1d21', { roughness: 0.92 });
  const steel = mat('#c9ced6', { metalness: 0.9, roughness: 0.28 });
  const r = o.radius - o.tire;
  add(w, new THREE.TorusGeometry(r, o.tire, 12, 40).rotateY(Math.PI / 2), rubber);
  for (let i = 0; i < o.knobs; i++) {
    const a = (i / o.knobs) * Math.PI * 2;
    for (const side of i % 2 ? [-1, 1] : [0]) {
      const knob = add(w, new THREE.BoxGeometry(o.tire * 0.72, o.tire * 0.42, o.tire * 0.62), rubber);
      const tilt = side * 0.75;
      const reach = r + Math.cos(tilt) * o.tire;
      knob.position.set(Math.sin(tilt) * o.tire, Math.cos(a) * reach, Math.sin(a) * reach);
      knob.rotation.set(a, 0, -tilt, 'XYZ');
    }
  }
  add(w, new THREE.CylinderGeometry(r - o.tire * 0.55, r - o.tire * 0.55, o.tire * 1.2, 40, 1, true).rotateZ(Math.PI / 2), o.rim);
  add(w, new THREE.TorusGeometry(r - o.tire * 0.6, o.tire * 0.16, 8, 40).rotateY(Math.PI / 2), o.rim);
  add(w, new THREE.CylinderGeometry(o.hub, o.hub, o.tire * 2.1, 14).rotateZ(Math.PI / 2), steel);
  for (let i = 0; i < o.spokes; i++) {
    const a = (i / o.spokes) * Math.PI * 2;
    const b = a + (i % 2 ? 0.35 : -0.35);
    const x = (i % 2 ? 1 : -1) * o.tire * 0.75;
    const out = r - o.tire * 0.5;
    tube(w, v(x, Math.cos(a) * o.hub, Math.sin(a) * o.hub), v(0, Math.cos(b) * out, Math.sin(b) * out), Math.max(0.006, o.tire * 0.075), steel);
  }
  if (o.disc) add(w, new THREE.TorusGeometry(o.hub * 2.1, o.hub * 0.42, 2, 28).rotateY(Math.PI / 2), mat('#a3a8b0', { metalness: 0.95, roughness: 0.35 }), o.tire * 1.05, 0, 0);
  return w;
}

export function buildMotorbike({ body, accent, rider }: { body: string; accent: string; rider: boolean }): Motorbike {
  const root = new THREE.Group();
  const lean = live(new THREE.Group());
  root.add(lean);

  const dark = mat('#2a2c33', { roughness: 0.5 });
  const steel = mat('#cfd4dc', { metalness: 0.9, roughness: 0.25 });
  const alloy = mat('#8b9099', { metalness: 0.75, roughness: 0.42 });
  const gold = mat('#d3a03c', { metalness: 0.85, roughness: 0.32 });
  const paint = mat(body, { roughness: 0.34 });
  const accentMat = mat(accent, { roughness: 0.4 });
  const frame = mat('#454a55', { metalness: 0.5, roughness: 0.45 });

  const wheels: THREE.Group[] = [];
  for (const z of [0.78, -0.78]) {
    const w = spokedWheel({ radius: 0.53, tire: 0.105, knobs: 26, spokes: 20, rim: gold, hub: 0.065, disc: true });
    w.position.set(0, 0.54, z);
    lean.add(w);
    wheels.push(w);
  }

  // Frame, swingarm and rear shock
  for (const x of [-0.1, 0.1]) {
    pipe(lean, [v(0, 1.36, 0.5), v(x, 1.0, 0.42), v(x, 0.6, 0.3), v(x, 0.55, -0.05), v(x, 0.8, -0.24)], 0.03, frame);
    tube(lean, v(x, 0.95, -0.2), v(x * 0.9, 1.18, -0.95), 0.022, frame);
    tube(lean, v(x * 1.35, 0.66, -0.14), v(x * 1.35, 0.54, -0.8), 0.036, alloy, 0.028);
  }
  const spring = mat('#facc15', { roughness: 0.4 });
  for (let i = 0; i < 6; i++) add(lean, new THREE.TorusGeometry(0.052, 0.013, 6, 14).rotateX(Math.PI / 2 - 0.35), spring, 0, 0.7 + i * 0.05, -0.25 - i * 0.018);
  // Engine: cases, finned cylinder, clutch cover
  add(lean, box(0.25, 0.27, 0.42), alloy, 0, 0.67, 0.06);
  add(lean, new THREE.CylinderGeometry(0.13, 0.13, 0.31, 20).rotateZ(Math.PI / 2), alloy, 0, 0.67, -0.04);
  add(lean, new THREE.CylinderGeometry(0.095, 0.1, 0.35, 20).rotateZ(Math.PI / 2), dark, 0, 0.67, -0.04);
  for (let i = 0; i < 6; i++) add(lean, box(0.24, 0.018, 0.25, 0.005), alloy, 0, 0.83 + i * 0.033, 0.12 + i * 0.008).rotation.x = 0.15;
  add(lean, box(0.2, 0.07, 0.2), dark, 0, 1.04, 0.16);
  // Exhaust
  pipe(lean, [v(0.05, 0.94, 0.24), v(0.13, 0.86, 0.4), v(0.18, 0.62, 0.36), v(0.2, 0.62, 0.06), v(0.2, 0.84, -0.25), v(0.19, 0.95, -0.5)], 0.034, steel);
  tube(lean, v(0.19, 0.93, -0.45), v(0.21, 1.1, -1.0), 0.066, alloy, 0.058);
  tube(lean, v(0.21, 1.1, -1.0), v(0.213, 1.12, -1.06), 0.035, dark);
  // Bodywork: tank, shrouds, seat, side panels and fenders
  add(lean, sculpt([[-0.16, 1.14], [0.02, 1.33], [0.24, 1.41], [0.42, 1.36], [0.46, 1.2], [0.36, 1.02], [0.1, 1.02]], 0.31, 0.09), paint);
  add(lean, sculpt([[0.1, 1.24], [0.4, 1.3], [0.64, 1.2], [0.5, 0.98], [0.28, 0.82]], 0.4, 0.03), accentMat);
  add(lean, sculpt([[0.24, 1.18], [0.5, 1.21], [0.6, 1.16], [0.42, 1.02]], 0.415, 0.01), paint);
  add(lean, sculpt([[-1.0, 1.29], [-0.55, 1.24], [-0.1, 1.27], [0.08, 1.33], [0.04, 1.2], [-0.4, 1.12], [-0.98, 1.21]], 0.23, 0.05), mat('#1d1e23', { roughness: 0.85 }));
  add(lean, sculpt([[-0.12, 1.12], [-0.72, 1.17], [-0.62, 0.96], [-0.34, 0.84], [-0.16, 0.92]], 0.33, 0.03), accentMat);
  add(lean, sculpt([[-0.26, 1.08], [-0.6, 1.11], [-0.52, 0.99], [-0.34, 0.94]], 0.342, 0.008), mat('#f5f5f4'));
  add(lean, sculpt([[-0.5, 1.14], [-0.95, 1.2], [-1.26, 1.34], [-1.27, 1.31], [-0.95, 1.13], [-0.5, 1.07]], 0.22, 0.012), paint);
  add(lean, sculpt([[0.38, 1.1], [0.72, 1.21], [1.05, 1.18], [1.3, 1.05], [1.29, 1.02], [1.04, 1.13], [0.72, 1.16], [0.4, 1.05]], 0.2, 0.012), paint);
  // Fork, bars and headlight
  for (const x of [-0.125, 0.125]) {
    tube(lean, v(x, 0.54, 0.78), v(x, 0.98, 0.64), 0.04, dark);
    tube(lean, v(x, 0.96, 0.645), v(x, 1.47, 0.48), 0.029, gold);
  }
  for (const y of [1.22, 1.42]) add(lean, box(0.34, 0.05, 0.11, 0.02), alloy, 0, y, 0.57 - (y - 1.22) * 0.33);
  pipe(lean, [v(-0.42, 1.55, 0.38), v(-0.2, 1.54, 0.45), v(0, 1.48, 0.48), v(0.2, 1.54, 0.45), v(0.42, 1.55, 0.38)], 0.02, steel);
  for (const sx of [-1, 1]) {
    tube(lean, v(sx * 0.3, 1.55, 0.42), v(sx * 0.45, 1.552, 0.37), 0.03, dark);
    tube(lean, v(sx * 0.27, 1.54, 0.48), v(sx * 0.42, 1.52, 0.48), 0.01, steel);
    add(lean, box(0.14, 0.03, 0.07, 0.01), alloy, sx * 0.2, 0.6, 0.02);
  }
  add(lean, sculpt([[0.6, 1.5], [0.67, 1.46], [0.76, 1.24], [0.7, 1.16], [0.6, 1.2]], 0.28, 0.03), accentMat);
  const headlamp = glow('#fff4c8', 2.5).clone();
  add(lean, new THREE.SphereGeometry(0.085, 20, 12).scale(1.15, 0.9, 0.45), headlamp, 0, 1.32, 0.735);
  const taillight = glow('#ff3b3b', 1.8).clone();
  add(lean, box(0.16, 0.06, 0.05, 0.015), taillight, 0, 1.29, -1.22).rotation.x = -0.3;
  // Drive chain and sprocket
  add(lean, new THREE.TorusGeometry(0.12, 0.014, 6, 28).rotateY(Math.PI / 2), gold, -0.12, 0.54, -0.78);
  for (const y of [0.05, -0.05]) tube(lean, v(-0.12, 0.66 + y, -0.06), v(-0.12, 0.54 + y * 2.3, -0.78), 0.011, dark);

  if (rider) {
    // Soft volumetric headlight beam cone for dusk atmosphere
    const beamGeo = new THREE.CylinderGeometry(0.1, 1.15, 6.2, 16, 1, true);
    beamGeo.rotateX(-Math.PI / 2);
    beamGeo.translate(0, 0, 3.1);
    const beamCone = new THREE.Mesh(
      beamGeo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
          varying float vT;
          varying float vRim;
          void main() {
            vT = uv.y;
            vec3 n = normalize(normalMatrix * normal);
            vec3 viewDir = normalize(-(modelViewMatrix * vec4(position, 1.0)).xyz);
            vRim = abs(dot(n, viewDir));
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying float vT;
          varying float vRim;
          void main() {
            float fade = pow(clamp(vT, 0.0, 1.0), 1.8) * smoothstep(0.05, 0.9, vRim);
            gl_FragColor = vec4(1.0, 0.91, 0.68, fade * 0.14);
          }`,
      }),
    );
    beamCone.position.set(0, 1.32, 0.74);
    beamCone.rotation.x = 0.16;
    lean.add(live(beamCone));
    const jacket = mat('#3f5f86', { roughness: 0.8 });
    const jacketTrim = mat('#f3ede2', { roughness: 0.8 });
    const pants = mat('#4a4f5c', { roughness: 0.85 });
    const leather = mat('#26272d', { roughness: 0.55 });
    // Torso leaning into the bars: hips, waist, chest and shoulders as overlapping volumes
    add(lean, new THREE.SphereGeometry(0.19, 20, 14).scale(1.05, 0.8, 1), pants, 0, 1.38, -0.32);
    const torso = new THREE.Group();
    torso.position.set(0, 1.4, -0.3);
    torso.rotation.x = 0.42;
    add(torso, new THREE.CapsuleGeometry(0.175, 0.26, 8, 20).scale(1.16, 1, 0.86), jacket, 0, 0.27, 0);
    add(torso, new THREE.CapsuleGeometry(0.105, 0.24, 8, 16).rotateZ(Math.PI / 2), jacket, 0, 0.46, 0);
    add(torso, new THREE.TorusGeometry(0.085, 0.035, 8, 20).rotateX(Math.PI / 2), leather, 0, 0.57, 0.01);
    // Backpack with a reflective strip: it is what you look at for the whole ride
    const pack = mat(body, { roughness: 0.7 });
    add(torso, box(0.3, 0.38, 0.15, 0.06), pack, 0, 0.29, -0.2);
    add(torso, box(0.22, 0.17, 0.06, 0.03), pack, 0, 0.2, -0.29);
    add(torso, box(0.305, 0.028, 0.155, 0.008), glow('#fff3d6', 0.55), 0, 0.36, -0.2);
    add(torso, box(0.1, 0.02, 0.02, 0.005), steel, 0, 0.27, -0.32);
    for (const sx of [-1, 1]) add(torso, new THREE.TorusGeometry(0.17, 0.02, 6, 20, Math.PI).rotateY(Math.PI / 2).scale(1.4, 1.1, 1), leather, sx * 0.12, 0.38, -0.02);
    lean.add(torso);
    for (const sx of [-1, 1]) {
      limb(lean, v(sx * 0.12, 1.36, -0.28), v(sx * 0.235, 1.18, 0.16), 0.11, 0.085, pants);
      limb(lean, v(sx * 0.235, 1.18, 0.16), v(sx * 0.215, 0.76, -0.05), 0.082, 0.062, pants);
      add(lean, new THREE.SphereGeometry(0.075, 14, 10).scale(1, 1.2, 0.7), leather, sx * 0.238, 1.17, 0.21);
      tube(lean, v(sx * 0.215, 0.88, 0), v(sx * 0.21, 0.66, -0.05), 0.08, leather, 0.075);
      add(lean, box(0.12, 0.11, 0.31, 0.04), leather, sx * 0.215, 0.665, 0.04);
      limb(lean, v(sx * 0.22, 1.82, -0.12), v(sx * 0.41, 1.64, 0.12), 0.088, 0.068, jacket);
      limb(lean, v(sx * 0.41, 1.64, 0.12), v(sx * 0.375, 1.58, 0.34), 0.066, 0.05, jacket);
      tube(lean, v(sx * 0.316, 1.735, 0), v(sx * 0.34, 1.71, 0.03), 0.083, jacketTrim, 0.081);
      add(lean, new THREE.SphereGeometry(0.062, 14, 10).scale(1.15, 0.9, 1.1), leather, sx * 0.375, 1.572, 0.38);
    }
    // Helmet: shell, chin bar, goggles, peak and a stripe
    const head = new THREE.Group();
    head.position.set(0, 2.1, 0.03);
    head.rotation.x = 0.08;
    const shell = mat(body, { roughness: 0.22 });
    add(head, new THREE.SphereGeometry(0.205, 28, 20).scale(1, 1.06, 1.12), shell);
    add(head, sculpt([[-0.02, -0.07], [0.15, -0.075], [0.25, -0.09], [0.255, -0.15], [0.2, -0.2], [0.04, -0.215], [-0.08, -0.17]], 0.33, 0.09), shell);
    add(head, box(0.12, 0.05, 0.02, 0.01), leather, 0, -0.135, 0.258);
    add(head, new THREE.SphereGeometry(0.21, 32, 12, Math.PI * 0.08, Math.PI * 0.84, Math.PI * 0.36, Math.PI * 0.24).scale(1, 1.02, 1.13), mat('#1b2233', { metalness: 0.9, roughness: 0.12 }), 0, 0.02, 0.01);
    add(head, sculpt([[0.08, 0.2], [0.24, 0.17], [0.42, 0.18], [0.42, 0.165], [0.24, 0.135], [0.1, 0.15]], 0.27, 0.007), accentMat);
    add(head, new THREE.TorusGeometry(0.215, 0.022, 6, 30, Math.PI * 0.95).rotateY(Math.PI / 2).rotateX(-0.35).scale(1.4, 1.05, 1.1), mat('#fff8ec', { roughness: 0.3 }), 0, 0.005, 0);
    add(head, new THREE.TorusGeometry(0.2, 0.014, 6, 30).rotateX(Math.PI / 2).scale(1.04, 1, 1.14), leather, 0, 0.02, 0);
    lean.add(head);
  }

  compact(root);
  return { root, lean, wheels, taillight, headlamp };
}

function buildCar(color: string) {
  const lamps = [glow('#fff6d5', 2).clone(), glow('#ff3030', 1.6).clone()];
  let loose = new THREE.Group();
  const g = new THREE.Group();
  const paint = mat(color, { metalness: 0.25, roughness: 0.26 });
  const chrome = mat('#dfe3e9', { metalness: 0.95, roughness: 0.16 });
  const black = mat('#1b1c20', { roughness: 0.7 });
  const glass = mat('#22303f', { metalness: 0.85, roughness: 0.1 });
  // Body side with real wheel arches cut out of it
  const side = new THREE.Shape();
  side.moveTo(-1.88, 0.42);
  side.lineTo(-1.94, 0.72);
  side.quadraticCurveTo(-1.95, 0.92, -1.78, 0.95);
  side.lineTo(-1.0, 0.98);
  side.lineTo(0.78, 0.95);
  side.quadraticCurveTo(1.6, 0.9, 1.86, 0.78);
  side.quadraticCurveTo(1.97, 0.7, 1.94, 0.42);
  side.lineTo(1.66, 0.34);
  side.absarc(1.2, 0.36, 0.46, 0, Math.PI, false);
  side.lineTo(-0.74, 0.32);
  side.absarc(-1.2, 0.36, 0.46, 0, Math.PI, false);
  side.closePath();
  add(g, sculpt(side, 1.8, 0.07), paint);
  add(g, box(1.3, 0.42, 3.5), black, 0, 0.55, 0);
  // Greenhouse: tinted glass with a painted roof and pillars
  add(g, sculpt([[-1.34, 0.93], [-0.84, 1.4], [0.18, 1.42], [0.82, 0.92]], 1.5, 0.06, false), glass);
  add(g, sculpt([[-0.9, 1.36], [-0.72, 1.45], [0.1, 1.47], [0.26, 1.39]], 1.5, 0.03), paint);
  for (const x of [-0.71, 0.71]) {
    tube(g, v(x, 0.94, 0.8), v(x * 0.98, 1.41, 0.2), 0.035, paint);
    tube(g, v(x, 0.94, -1.28), v(x * 0.98, 1.39, -0.82), 0.05, paint);
    tube(g, v(x * 1.03, 0.94, -0.3), v(x, 1.41, -0.3), 0.032, paint);
    add(g, box(0.05, 0.1, 0.16, 0.02), paint, x * 1.36, 1.02, 0.55);
    add(g, box(0.02, 0.025, 0.14, 0.006), chrome, x * 1.275, 0.82, -0.15);
    add(g, box(0.015, 0.03, 2.9, 0.005), chrome, x * 1.272, 0.62, 0);
  }
  // Twin racing stripes over bonnet, roof and boot
  const stripe = mat('#f8f5ee', { roughness: 0.35 });
  for (const x of [-0.2, 0.2]) {
    add(g, sculpt([[0.8, 0.956], [1.3, 0.925], [1.84, 0.8], [1.84, 0.79], [1.3, 0.905], [0.8, 0.94]], 0.2, 0.003), stripe, x);
    add(g, box(0.2, 0.012, 0.86, 0.004), stripe, x, 1.47, -0.3).rotation.x = -0.022;
    add(g, box(0.2, 0.012, 0.42, 0.004), stripe, x, 0.978, -1.52).rotation.x = -0.02;
  }
  // Nose and tail
  add(g, box(1.3, 0.2, 0.06, 0.02), black, 0, 0.64, 1.93);
  for (let i = 0; i < 3; i++) add(g, box(1.24, 0.014, 0.03, 0.004), chrome, 0, 0.59 + i * 0.05, 1.965);
  for (const z of [1.97, -1.97]) add(g, box(1.78, 0.11, 0.12, 0.05), chrome, 0, 0.42, z);
  add(g, box(0.42, 0.14, 0.02, 0.005), mat('#f1f1ee'), 0, 0.58, -1.955);
  for (const x of [-0.66, 0.66]) {
    add(g, new THREE.CylinderGeometry(0.125, 0.125, 0.06, 24).rotateX(Math.PI / 2), chrome, x, 0.66, 1.94);
    add(g, new THREE.SphereGeometry(0.1, 20, 12).scale(1, 1, 0.4), lamps[0], x, 0.66, 1.965);
    add(g, box(0.34, 0.12, 0.05, 0.02), lamps[1], x, 0.74, -1.95);
  }
  for (const x of [-0.8, 0.8])
    for (const z of [-1.2, 1.2]) {
      const w = buildCarWheel(Math.sign(x));
      w.position.set(x, 0.38, z);
      g.add(w);
      // The one that has gone missing; its brake disc stays behind on the car.
      if (x < 0 && z < 0) {
        loose = live(w);
        add(g, new THREE.CylinderGeometry(0.17, 0.17, 0.05, 28).rotateZ(Math.PI / 2), mat('#8d929b', { metalness: 0.9, roughness: 0.4 }), x + 0.02, 0.38, z);
      }
    }
  return { group: g, lamps, loose };
}

function buildCarWheel(out: number) {
  const w = new THREE.Group();
  const chrome = mat('#dfe3e9', { metalness: 0.95, roughness: 0.16 });
  add(w, new THREE.TorusGeometry(0.285, 0.095, 12, 32).rotateY(Math.PI / 2).scale(1.25, 1, 1), mat('#1b1c20', { roughness: 0.9 }));
  add(w, new THREE.CylinderGeometry(0.235, 0.235, 0.16, 28).rotateZ(Math.PI / 2), mat('#3b3e45', { metalness: 0.6, roughness: 0.4 }));
  add(w, new THREE.TorusGeometry(0.225, 0.018, 8, 30).rotateY(Math.PI / 2), chrome, out * 0.09);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    tube(w, v(out * 0.1, 0, 0), v(out * 0.085, Math.cos(a) * 0.22, Math.sin(a) * 0.22), 0.034, chrome, 0.026);
  }
  add(w, new THREE.SphereGeometry(0.05, 14, 10), chrome, out * 0.105);
  return w;
}

function buildMountainBike(color: string) {
  const g = new THREE.Group();
  const frame = mat(color, { metalness: 0.35, roughness: 0.25 });
  const dark = mat('#1f2025', { roughness: 0.6 });
  const steel = mat('#c9ced6', { metalness: 0.9, roughness: 0.28 });
  for (const z of [0.6, -0.56]) {
    const w = spokedWheel({ radius: 0.41, tire: 0.045, knobs: 44, spokes: 24, rim: dark, hub: 0.032, disc: true });
    w.position.set(0, 0.42, z);
    w.userData.live = false;
    g.add(w);
  }
  const bb = v(0, 0.42, -0.06);
  const seat = v(0, 0.86, -0.2);
  const headTop = v(0, 0.98, 0.36);
  const headBot = v(0, 0.86, 0.4);
  tube(g, bb, seat, 0.03, frame);
  tube(g, v(0, 0.8, -0.18), headTop, 0.032, frame, 0.036);
  tube(g, bb, headBot, 0.042, frame);
  tube(g, headTop, headBot, 0.045, frame);
  for (const x of [-0.055, 0.055]) {
    tube(g, v(x * 0.6, 0.42, -0.08), v(x, 0.42, -0.56), 0.018, frame);
    tube(g, v(x * 0.5, 0.76, -0.17), v(x, 0.42, -0.56), 0.016, frame);
    tube(g, v(x * 1.2, 0.42, 0.6), v(x * 1.2, 0.66, 0.5), 0.028, dark);
    tube(g, v(x * 1.2, 0.64, 0.51), v(x * 1.2, 0.86, 0.42), 0.019, mat('#d3a03c', { metalness: 0.85, roughness: 0.32 }));
  }
  add(g, box(0.17, 0.04, 0.07, 0.015), dark, 0, 0.86, 0.415);
  tube(g, seat, v(0, 1.08, -0.27), 0.016, steel);
  add(g, sculpt([[-0.42, 1.12], [-0.3, 1.1], [-0.13, 1.115], [-0.13, 1.09], [-0.3, 1.07], [-0.42, 1.09]], 0.1, 0.012), dark);
  tube(g, headTop, v(0, 1.05, 0.38), 0.022, dark);
  pipe(g, [v(-0.38, 1.1, 0.3), v(-0.12, 1.06, 0.38), v(0.12, 1.06, 0.38), v(0.38, 1.1, 0.3)], 0.014, dark);
  for (const sx of [-1, 1]) {
    tube(g, v(sx * 0.27, 1.085, 0.335), v(sx * 0.39, 1.102, 0.297), 0.022, frame);
    const pedal = v(sx * 0.1, 0.42 + sx * 0.13, -0.06 + sx * 0.08);
    tube(g, v(sx * 0.07, 0.42, -0.06), pedal, 0.014, steel);
    add(g, box(0.1, 0.02, 0.08, 0.006), dark, pedal.x + sx * 0.06, pedal.y, pedal.z);
  }
  add(g, new THREE.TorusGeometry(0.085, 0.01, 6, 26).rotateY(Math.PI / 2), steel, 0.065, 0.42, -0.06);
  for (const y of [0.08, -0.08]) tube(g, v(0.065, 0.42 + y, -0.06), v(0.065, 0.42 + y * 0.55, -0.56), 0.007, dark);
  return g;
}

// --- Station props --------------------------------------------------------------

export interface Prop {
  group: THREE.Group;
  /** Colliders in the prop's local space. */
  colliders: Collider[];
  /** Extra floor area to keep free of grass, in local space. */
  clear?: Collider[];
  /** `k` is the state of repair: 0 broken, 1 as good as new, in between while it is being fixed. */
  update?: (t: number, k: number) => void;
}

const steelMat = () => mat('#c9ced6', { metalness: 0.9, roughness: 0.28 });
const darkMat = () => mat('#2a2c33', { roughness: 0.5 });

/** Soft puffs that rise, swell and fade: coffee steam and chimney smoke. */
function puffs(parent: THREE.Object3D, count: number, size: number, color: string, opacity: number) {
  const geo = new THREE.SphereGeometry(size, 14, 10);
  return Array.from({ length: count }, () => {
    const material = softMaterial(color, opacity);
    const puff = live(new THREE.Mesh(geo, material));
    parent.add(puff);
    return { puff, material };
  });
}

/** Transparent material that fades towards the silhouette, so a sphere reads as a wisp of smoke. */
export function softMaterial(color: THREE.ColorRepresentation, opacity: number) {
  const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSoftN; varying vec3 vSoftV;').replace(
      '#include <project_vertex>',
      /* glsl */ `#include <project_vertex>
      vec3 sn = normal;
      #ifdef USE_INSTANCING
        sn = mat3(instanceMatrix) * sn;
      #endif
      vSoftN = normalMatrix * sn;
      vSoftV = -mvPosition.xyz;`,
    );
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSoftN; varying vec3 vSoftV;')
      .replace('#include <color_fragment>', '#include <color_fragment>\nfloat face = max(dot(normalize(vSoftN), normalize(vSoftV)), 0.0);\ndiffuseColor.a *= face * face;');
  };
  return m;
}

let cityWindows: THREE.Texture | null = null;
/** Tiling grid of office windows, some still lit. */
function windowTexture() {
  if (cityWindows) return cityWindows;
  const r = rng(21);
  cityWindows = canvasTexture(128, 128, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 128, 128);
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const k = r();
        if (k < 0.5) continue;
        ctx.fillStyle = k > 0.94 ? '#cfe8ff' : '#ffcf8a';
        ctx.globalAlpha = 0.35 + r() * 0.65;
        ctx.fillRect(x * 16 + 3, y * 16 + 3, 10, 9);
      }
  });
  cityWindows.wrapS = cityWindows.wrapT = THREE.RepeatWrapping;
  return cityWindows;
}

// Each prop is built facing +Z, which is turned towards the centre of the valley.
const builders: Record<StationKind, () => Prop> = {
  ai() {
    const g = new THREE.Group();
    const casing = mat('#39405c', { metalness: 0.5, roughness: 0.4 });
    add(g, new THREE.CylinderGeometry(1.15, 1.3, 0.16, 48), darkMat(), 0, 0.08, 0);
    add(g, new THREE.CylinderGeometry(0.62, 0.98, 0.7, 48), casing, 0, 0.5, 0);
    const halo = glow('#a78bfa', 1.8).clone();
    add(g, new THREE.TorusGeometry(0.99, 0.03, 8, 64).rotateX(Math.PI / 2), halo, 0, 0.19, 0);
    add(g, new THREE.CylinderGeometry(0.72, 0.62, 0.1, 48), steelMat(), 0, 0.9, 0);
    add(g, new THREE.TorusGeometry(0.6, 0.035, 8, 64).rotateX(Math.PI / 2), halo, 0, 0.96, 0);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      tube(g, v(Math.sin(a) * 1.02, 0.14, Math.cos(a) * 1.02), v(Math.sin(a) * 0.66, 0.86, Math.cos(a) * 0.66), 0.035, steelMat());
    }

    // The mind itself: a plasma orb inside a neural lattice.
    const brain = live(new THREE.Group());
    let spin = 0;
    let last = 0;
    const time = { value: 0 };
    const power = { value: 0 };
    const orb = new THREE.Mesh(
      new THREE.SphereGeometry(0.7, 48, 32),
      new THREE.ShaderMaterial({
        uniforms: { time, power },
        vertexShader: /* glsl */ `
          varying vec3 vP; varying vec3 vN; varying vec3 vV;
          void main() {
            vP = position;
            vN = normalMatrix * normal;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vV = -mv.xyz;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          uniform float time; uniform float power;
          varying vec3 vP; varying vec3 vN; varying vec3 vV;
          ${NOISE_GLSL}
          void main() {
            vec2 q = vec2(vP.x + vP.z * 0.6, vP.y - vP.z * 0.5) * 2.4;
            float a = nFbm(q + vec2(time * 0.22, -time * 0.13));
            float b = nFbm(q * 1.3 + a * 2.6 - time * 0.16);
            float vein = pow(1.0 - abs(b * 2.0 - 1.0), 7.0);
            float rim = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), 2.4);
            vec3 c = mix(vec3(0.07, 0.02, 0.24), vec3(0.42, 0.14, 0.95), smoothstep(0.25, 0.75, a));
            c += vec3(1.5, 0.8, 2.3) * vein * 0.75 + vec3(0.75, 0.5, 1.7) * rim;
            // Unpowered it is just a dull glass ball.
            c = mix(vec3(0.05, 0.05, 0.08) + 0.14 * rim, c, power);
            gl_FragColor = vec4(c, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }),
    );
    orb.castShadow = true;
    brain.add(live(orb));
    const lattice = live(new THREE.Group());
    const cage = new THREE.IcosahedronGeometry(1.02, 1);
    const wire = new THREE.LineSegments(new THREE.EdgesGeometry(cage, 1), new THREE.LineBasicMaterial({ color: '#d6ccff', transparent: true, opacity: 0.55 }));
    lattice.add(wire);
    const seen = new Set<string>();
    const cp = cage.attributes.position;
    for (let i = 0; i < cp.count; i++) {
      const key = [cp.getX(i), cp.getY(i), cp.getZ(i)].map((n) => n.toFixed(2)).join();
      if (seen.has(key)) continue;
      seen.add(key);
      add(lattice, new THREE.SphereGeometry(0.036, 10, 8), glow('#efeaff', 1.5), cp.getX(i), cp.getY(i), cp.getZ(i));
    }
    brain.add(lattice);
    const orbits = Array.from({ length: 3 }, (_, i) => {
      const tilt = live(new THREE.Group());
      tilt.rotation.set(i * 1.1 + 0.3, 0, i * 0.8);
      const o = live(new THREE.Group());
      add(tilt, new THREE.TorusGeometry(1.36, 0.006, 5, 90).rotateX(Math.PI / 2), glow('#8b7cc9', 0.6)).castShadow = false;
      add(o, new THREE.SphereGeometry(0.075, 16, 12), glow('#f5f3ff', 2), 1.36, 0, 0);
      tilt.add(o);
      brain.add(tilt);
      return o;
    });
    g.add(brain);

    // Server rack with blinking lights.
    const rack = new THREE.Group();
    rack.position.set(1.95, 0, -0.3);
    rack.rotation.y = -0.25;
    add(rack, box(0.95, 2.2, 0.78, 0.04), mat('#262b3d', { metalness: 0.4, roughness: 0.45 }), 0, 1.12, 0);
    add(rack, box(0.8, 2.0, 0.03, 0.01), mat('#14161f'), 0, 1.12, 0.385);
    const leds: THREE.MeshStandardMaterial[] = [];
    for (let i = 0; i < 8; i++) {
      const y = 0.3 + i * 0.235;
      add(rack, box(0.74, 0.19, 0.05, 0.015), mat('#434a66', { metalness: 0.6, roughness: 0.4 }), 0, y, 0.4);
      for (let k = 0; k < 5; k++) add(rack, box(0.05, 0.1, 0.02, 0.004), mat('#14161f'), -0.28 + k * 0.075, y, 0.425);
      const led = glow(i % 2 ? '#4ade80' : '#a78bfa', 2).clone();
      leds.push(led);
      for (let k = 0; k < 3; k++) add(rack, box(0.035, 0.035, 0.02, 0.008), led, 0.16 + k * 0.07, y, 0.43);
    }
    g.add(rack);
    pipe(g, [v(1.55, 0.12, 0.05), v(1.35, 0.05, 0.4), v(1.15, 0.1, 0.3), v(0.95, 0.3, 0.2)], 0.035, darkMat());
    pipe(g, [v(1.55, 0.1, -0.1), v(1.4, 0.05, 0.1), v(1.2, 0.08, 0.05), v(0.95, 0.28, 0)], 0.028, mat('#8b5cf6'));
    return {
      group: g,
      colliders: [
        { x: 0, z: 0, r: 1.1 },
        { x: 1.9, z: -0.3, r: 0.7 },
      ],
      update(t, k) {
        time.value = t;
        power.value = k;
        spin += (t - last) * k;
        last = t;
        brain.position.y = 1.72 + k * (0.63 + Math.sin(t * 1.6) * 0.09);
        lattice.scale.setScalar(0.74 + k * 0.26);
        lattice.rotation.set(spin * 0.17, spin * 0.32, 0);
        halo.emissiveIntensity = 0.05 + 2.1 * k;
        orbits.forEach((o, i) => {
          o.rotation.y = spin * (1.2 + i * 0.5) * (i % 2 ? -1 : 1);
          o.parent!.visible = k > 0.4;
        });
        leds.forEach((l, i) => {
          l.emissive.set(k < 0.5 ? '#ff3b30' : i % 2 ? '#4ade80' : '#a78bfa');
          l.emissiveIntensity = k < 0.5 ? (i === 3 && Math.sin(t * 5) > 0 ? 2.4 : 0) : Math.sin(t * (3 + i * 1.7) + i) > 0.2 ? 2.4 : 0.2;
        });
      },
    };
  },

  code() {
    const g = new THREE.Group();
    const wood = mat('#a56b43', { roughness: 0.5 });
    const legs = darkMat();
    add(g, box(3.0, 0.09, 1.35, 0.03), wood, 0, 0.96, 0);
    for (const x of [-1.3, 1.3]) {
      for (const z of [-0.5, 0.5]) add(g, box(0.08, 0.92, 0.08, 0.015), legs, x, 0.47, z);
      add(g, box(0.07, 0.07, 1.0, 0.015), legs, x, 0.88, 0);
      add(g, box(0.07, 0.05, 1.0, 0.015), legs, x, 0.12, 0);
    }
    add(g, box(0.62, 0.62, 1.05, 0.03), mat('#e8e2d6'), 0.95, 0.6, -0.02);
    for (let i = 0; i < 3; i++) {
      add(g, box(0.56, 0.17, 0.03, 0.01), mat('#f7f3ea'), 0.95, 0.4 + i * 0.2, 0.515);
      add(g, box(0.16, 0.02, 0.03, 0.008), steelMat(), 0.95, 0.44 + i * 0.2, 0.54);
    }
    // Two monitors, turned in towards the chair
    const shellMat = mat('#1d1f26', { roughness: 0.4 });
    const crash = new THREE.MeshBasicMaterial({ map: crashTexture(), toneMapped: false });
    const errors: THREE.Mesh[] = [];
    const screenAt = (x: number, turn: number, w: number, seed: number) => {
      const mon = new THREE.Group();
      mon.position.set(x, 1.0, -0.32);
      mon.rotation.y = turn;
      add(mon, new THREE.CylinderGeometry(0.2, 0.22, 0.025, 28), steelMat(), 0, 0.02, 0);
      tube(mon, v(0, 0.02, -0.03), v(0, 0.55, -0.05), 0.035, steelMat());
      add(mon, box(w, w * 0.61, 0.05, 0.02), shellMat, 0, 0.75, 0);
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(w - 0.06, w * 0.61 - 0.06),
        new THREE.MeshBasicMaterial({ map: codeTexture(seed), toneMapped: false }),
      );
      face.position.set(0, 0.75, 0.027);
      mon.add(face);
      const error = live(new THREE.Mesh(face.geometry.clone(), crash));
      error.position.set(0, 0.75, 0.031);
      mon.add(error);
      errors.push(error);
      g.add(mon);
      return mon;
    };
    const main = screenAt(-0.45, 0.1, 1.42, 42);
    screenAt(0.88, -0.38, 1.0, 7);
    const cursor = live(new THREE.Mesh(new THREE.PlaneGeometry(0.04, 0.07), new THREE.MeshBasicMaterial({ color: '#4ade80', toneMapped: false })));
    cursor.position.set(-0.55, 0.42, 0.03);
    main.add(cursor);
    // Keyboard with real keycaps, mouse on a mat
    add(g, box(1.35, 0.012, 0.46, 0.005), mat('#2c3550', { roughness: 0.9 }), -0.25, 1.01, 0.32);
    add(g, box(0.78, 0.035, 0.26, 0.012), shellMat, -0.4, 1.03, 0.32);
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 12; k++) {
        const accentKey = (r === 0 && k === 0) || (r === 2 && k === 11);
        add(g, new THREE.BoxGeometry(0.05, 0.022, 0.045), accentKey ? mat('#fb923c') : mat(k % 11 && r < 3 ? '#e9ebf0' : '#8f98ad'), -0.745 + k * 0.0628, 1.057, 0.235 + r * 0.056);
      }
    add(g, new THREE.SphereGeometry(0.06, 18, 12).scale(0.8, 0.5, 1.25), mat('#f1f3f6', { roughness: 0.3 }), 0.2, 1.03, 0.34);
    // Mug of coffee
    const mug = mat('#f6f1e7', { roughness: 0.25 });
    add(g, new THREE.CylinderGeometry(0.085, 0.075, 0.19, 28), mug, -1.2, 1.1, 0.25);
    add(g, new THREE.CylinderGeometry(0.072, 0.072, 0.01, 24), mat('#3b2417', { roughness: 0.15 }), -1.2, 1.193, 0.25);
    add(g, new THREE.TorusGeometry(0.052, 0.014, 8, 20), mug, -1.29, 1.1, 0.25);
    const steam = puffs(g, 4, 0.06, '#fff3e4', 0.4);
    // Desk lamp and a plant
    const lamp = mat('#fb923c', { roughness: 0.35 });
    add(g, new THREE.CylinderGeometry(0.11, 0.12, 0.03, 24), lamp, -1.3, 1.02, -0.4);
    tube(g, v(-1.3, 1.02, -0.4), v(-1.38, 1.5, -0.45), 0.014, steelMat());
    tube(g, v(-1.38, 1.5, -0.45), v(-1.12, 1.78, -0.2), 0.014, steelMat());
    const shadeCone = add(g, new THREE.CylinderGeometry(0.045, 0.13, 0.17, 24), lamp, -1.1, 1.74, -0.17);
    shadeCone.rotation.set(-0.5, 0, 0.35);
    add(g, new THREE.SphereGeometry(0.055, 14, 10), glow('#ffe2a8', 2.4), -1.08, 1.68, -0.14);
    // Office chair
    const chair = new THREE.Group();
    chair.position.set(-0.35, 0, 1.08);
    chair.rotation.y = 0.35;
    const cloth = mat('#38a9dd', { roughness: 0.85 });
    add(chair, box(0.62, 0.12, 0.6, 0.05), cloth, 0, 0.58, 0);
    add(chair, box(0.56, 0.68, 0.1, 0.045), cloth, 0, 1.06, 0.3).rotation.x = 0.12;
    tube(chair, v(0, 0.56, 0.24), v(0, 0.86, 0.33), 0.03, legs);
    tube(chair, v(0, 0.12, 0), v(0, 0.54, 0), 0.035, steelMat());
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      tube(chair, v(0, 0.16, 0), v(Math.sin(a) * 0.32, 0.09, Math.cos(a) * 0.32), 0.026, legs);
      add(chair, new THREE.SphereGeometry(0.045, 12, 8), legs, Math.sin(a) * 0.33, 0.045, Math.cos(a) * 0.33);
    }
    g.add(chair);
    return {
      group: g,
      colliders: [{ x: -0.6, z: 0, r: 1.1 }, { x: 0.7, z: 0, r: 1.1 }, { x: 0, z: 1.1, r: 0.5 }],
      update(t, k) {
        // Flickers between red and code while the fix goes in.
        const down = k < 1 && Math.sin(k * 40) > k * 2 - 1;
        for (const e of errors) e.visible = down;
        crash.color.setScalar(0.75 + Math.sin(t * 4) * 0.25);
        cursor.visible = !down && Math.sin(t * 5.2) > 0;
        steam.forEach(({ puff, material }, i) => {
          const u = (t * 0.3 + i / steam.length) % 1;
          puff.position.set(-1.2 + Math.sin(u * 5 + i) * 0.04, 1.22 + u * 0.5, 0.25 + Math.cos(u * 4 + i) * 0.03);
          puff.scale.setScalar(0.6 + u * 1.3);
          material.opacity = Math.sin(u * Math.PI) * 0.42;
        });
      },
    };
  },

  garage() {
    const g = new THREE.Group();
    // Concrete slab and a tool wall behind the lift
    add(g, box(6.6, 0.1, 4.3, 0.03), mat('#a7a299', { roughness: 0.95 }), 0.1, 0.03, -0.15);
    const plank = mat('#8d5d3c', { roughness: 0.85 });
    for (let i = 0; i < 12; i++) add(g, box(0.4, 2.5 + (i % 3) * 0.03, 0.08, 0.015), i % 4 === 1 ? mat('#7c5033', { roughness: 0.85 }) : plank, -2.25 + i * 0.41, 1.3, -2.12);
    for (const x of [-2.5, 2.5]) add(g, box(0.16, 2.8, 0.16, 0.02), mat('#5f3f29', { roughness: 0.9 }), x, 1.4, -2.12);
    add(g, box(5.4, 0.09, 0.7, 0.02), mat('#b4533c', { roughness: 0.8 }), 0, 2.86, -1.9).rotation.x = 0.22;
    add(g, box(2.5, 1.15, 0.04, 0.01), mat('#d9c7a3', { roughness: 0.9 }), -0.9, 1.72, -2.05);
    const steel = steelMat();
    for (let i = 0; i < 6; i++) {
      const x = -1.95 + i * 0.27;
      const len = 0.62 - i * 0.07;
      tube(g, v(x, 2.12, -2.0), v(x, 2.12 - len, -2.0), 0.022, steel);
      for (const y of [2.12, 2.12 - len]) add(g, new THREE.TorusGeometry(0.042, 0.018, 6, 16), steel, x, y, -2.0);
    }
    for (let i = 0; i < 3; i++) {
      tube(g, v(-0.2 + i * 0.22, 2.12, -2.0), v(-0.2 + i * 0.22, 1.86, -2.0), 0.035, mat(['#dc2626', '#facc15', '#2563eb'][i], { roughness: 0.35 }));
      tube(g, v(-0.2 + i * 0.22, 1.86, -2.0), v(-0.2 + i * 0.22, 1.5, -2.0), 0.012, steel);
    }
    const oldTire = add(g, new THREE.TorusGeometry(0.33, 0.11, 12, 32), mat('#1d1d21', { roughness: 0.92 }), 1.45, 1.75, -1.98);
    add(g, new THREE.TorusGeometry(0.23, 0.02, 6, 28), steel, oldTire.position.x, oldTire.position.y, -1.95);
    // Two-post lift with the car raised on it.
    const lift = mat('#f2b91d', { metalness: 0.2, roughness: 0.4 });
    for (const z of [-1.35, 1.35]) {
      add(g, box(0.3, 2.7, 0.24, 0.03), lift, 0, 1.4, z);
      add(g, box(0.62, 0.05, 0.5, 0.015), darkMat(), 0, 0.1, z);
      add(g, box(0.38, 0.34, 0.3, 0.03), darkMat(), 0, 0.98, z);
      for (const x of [-0.75, 0.75]) tube(g, v(0, 0.95, z), v(x, 1.0, z * 0.5), 0.05, darkMat());
      for (let i = 0; i < 3; i++) add(g, box(0.31, 0.07, 0.25, 0.01), darkMat(), 0, 0.3 + i * 0.17, z);
    }
    add(g, box(0.18, 0.16, 2.9, 0.03), lift, 0, 2.72, 0);
    const car = buildCar('#c8352b');
    car.group.rotation.y = Math.PI / 2;
    car.group.position.y = 0.72;
    g.add(car.group);
    // Work light under the car
    add(g, new THREE.SphereGeometry(0.07, 14, 10), glow('#ffe9b8', 2.5), 0.5, 0.26, 0.6);
    add(g, box(0.16, 0.1, 0.16, 0.02), darkMat(), 0.5, 0.14, 0.6);
    // Toolbox on castors
    const tb = new THREE.Group();
    tb.position.set(2.75, 0.08, 0.95);
    tb.rotation.y = -0.45;
    const red = mat('#dc2626', { metalness: 0.25, roughness: 0.32 });
    add(tb, box(0.95, 0.85, 0.55, 0.03), red, 0, 0.52, 0);
    for (let i = 0; i < 4; i++) {
      add(tb, box(0.87, 0.165, 0.03, 0.01), mat('#ef4444', { metalness: 0.25, roughness: 0.3 }), 0, 0.21 + i * 0.195, 0.28);
      add(tb, box(0.6, 0.022, 0.04, 0.008), steel, 0, 0.25 + i * 0.195, 0.31);
    }
    add(tb, box(0.98, 0.03, 0.58, 0.01), darkMat(), 0, 0.96, 0);
    tube(tb, v(-0.25, 0.995, 0.05), v(0.2, 0.995, -0.08), 0.02, steel);
    for (const x of [-0.38, 0.38]) for (const z of [-0.18, 0.18]) add(tb, new THREE.SphereGeometry(0.055, 12, 8), darkMat(), x, 0.05, z);
    g.add(tb);
    // Stack of spare tyres
    for (let i = 0; i < 3; i++) {
      const y = 0.22 + i * 0.27;
      const x = -2.75 + (i % 2) * 0.05;
      add(g, new THREE.TorusGeometry(0.34, 0.14, 12, 32).rotateX(Math.PI / 2), mat('#1d1d21', { roughness: 0.92 }), x, y, 0.75);
      for (let k = 0; k < 22; k++) {
        const a = (k / 22) * Math.PI * 2;
        add(g, new THREE.BoxGeometry(0.03, 0.17, 0.05), mat('#1d1d21', { roughness: 0.92 }), x + Math.sin(a) * 0.475, y, 0.75 + Math.cos(a) * 0.475).rotation.y = a;
      }
    }
    // Giant floating wrench: open jaw on top, ring at the bottom, slot down the shaft
    const wrench = live(new THREE.Group());
    const polished = mat('#e5e7eb', { metalness: 0.95, roughness: 0.18 });
    add(wrench, box(0.17, 1.15, 0.08, 0.03), polished);
    add(wrench, box(0.07, 0.8, 0.085, 0.01), mat('#9aa0aa', { metalness: 0.9, roughness: 0.4 }));
    const jaw = new THREE.Shape();
    jaw.absarc(0, 0, 0.24, Math.PI / 2 + 0.55, Math.PI / 2 - 0.55 + Math.PI * 2, false);
    jaw.lineTo(0.1, 0.02);
    jaw.lineTo(-0.1, 0.02);
    jaw.closePath();
    add(wrench, sculpt(jaw, 0.11, 0.02).rotateY(Math.PI / 2), polished, 0, 0.72, 0);
    add(wrench, new THREE.TorusGeometry(0.16, 0.06, 10, 28), polished, 0, -0.68, 0);
    g.add(wrench);
    return {
      group: g,
      colliders: [
        { x: 0, z: -1.3, r: 1.0 },
        { x: 0, z: 1.3, r: 1.0 },
        { x: 1.4, z: 0, r: 0.9 },
        { x: -1.4, z: 0, r: 0.9 },
        { x: 2.9, z: 0.8, r: 0.6 },
        { x: -2.9, z: 0.6, r: 0.6 },
      ],
      clear: [
        { x: -1.6, z: -0.2, r: 2.7 },
        { x: 1.8, z: -0.2, r: 2.7 },
      ],
      update(t, k) {
        car.loose.visible = k > 0;
        car.loose.position.x = -0.8 - (1 - k) * 0.7;
        car.loose.rotation.x = (1 - k) * 14;
        // Lights blink twice, like a car that has just been unlocked.
        const on = k === 1 ? 1 : k > 0.5 && Math.sin(k * 38) > 0 ? 1 : 0;
        car.lamps[0].emissiveIntensity = 0.05 + on * 2;
        car.lamps[1].emissiveIntensity = 0.05 + on * 1.6;
        wrench.rotation.y = t * 1.2;
        wrench.rotation.z = Math.sin(t * 0.8) * 0.3;
        wrench.position.y = 3.95 + Math.sin(t * 1.5) * 0.12;
      },
    };
  },

  moto() {
    const g = new THREE.Group();
    add(g, new THREE.CylinderGeometry(2.05, 2.15, 0.14, 64), darkMat(), 0, 0.07, 0);
    const table = live(new THREE.Group());
    const rim = glow('#f43f5e', 2).clone();
    add(table, new THREE.CylinderGeometry(1.9, 1.9, 0.14, 64), mat('#565a66', { metalness: 0.6, roughness: 0.38 }), 0, 0.19, 0);
    add(table, new THREE.TorusGeometry(1.86, 0.028, 8, 80).rotateX(Math.PI / 2), rim, 0, 0.265, 0);
    for (const r of [1.2, 1.55]) add(table, new THREE.TorusGeometry(r, 0.008, 4, 72).rotateX(Math.PI / 2), mat('#3a3d47'), 0, 0.262, 0);
    const bike = buildMotorbike({ body: '#e11d48', accent: '#f1ece4', rider: false });
    bike.root.scale.setScalar(1.35);
    bike.root.position.y = 0.26;
    table.add(live(bike.root));
    // Side stand
    tube(table, v(-0.16, 0.95, -0.05), v(-0.5, 0.27, 0.08), 0.022, darkMat());
    // Helmet and gloves resting beside the bike
    const helmet = new THREE.Group();
    helmet.position.set(1.15, 0.47, 0.5);
    helmet.rotation.y = 0.7;
    add(helmet, new THREE.SphereGeometry(0.22, 28, 20).scale(1, 1.02, 1.1), mat('#f1ece4', { roughness: 0.2 }));
    add(helmet, new THREE.SphereGeometry(0.225, 32, 12, Math.PI * 0.08, Math.PI * 0.84, Math.PI * 0.36, Math.PI * 0.24).scale(1, 1.02, 1.11), mat('#1b2233', { metalness: 0.9, roughness: 0.12 }));
    add(helmet, new THREE.TorusGeometry(0.223, 0.018, 6, 30, Math.PI).rotateY(Math.PI / 2).scale(1.3, 1.03, 1.08), mat('#e11d48', { roughness: 0.34 }));
    table.add(helmet);
    g.add(table);
    const smoke = puffs(bike.root, 4, 0.07, '#efe7e0', 0.5);
    let turn = 0.5;
    let last = 0;
    return {
      group: g,
      colliders: [{ x: 0, z: 0, r: 2.0 }],
      update(t, k) {
        turn += (t - last) * 0.32 * k;
        last = t;
        table.rotation.y = turn;
        // Coughs, catches, then settles into an idle you can see.
        const running = k > 0.35 ? 1 : 0;
        bike.lean.position.y = running * Math.sin(t * 46) * (k < 1 ? 0.02 : 0.004);
        bike.headlamp.emissiveIntensity = 0.04 + 2.5 * running;
        bike.taillight.emissiveIntensity = 0.04 + 1.8 * running;
        rim.emissiveIntensity = 0.15 + 1.85 * k;
        smoke.forEach(({ puff, material }, i) => {
          const u = (t * 0.8 + i / smoke.length) % 1;
          puff.position.set(0.22, 1.14 + u * 0.35, -1.1 - u * 0.8);
          puff.scale.setScalar(0.6 + u * 2.4);
          material.opacity = running * (1 - u) * (k < 1 ? 0.8 : 0.3);
        });
      },
    };
  },

  trail() {
    const g = new THREE.Group();
    const r = rng(5);
    // Dirt mound, roughened so it does not read as a dome
    const moundGeo = new THREE.SphereGeometry(2.5, 40, 16, 0, Math.PI * 2, 0, Math.PI / 2);
    const mp = moundGeo.attributes.position;
    for (let i = 0; i < mp.count; i++) {
      const [x, y, z] = [mp.getX(i), mp.getY(i), mp.getZ(i)];
      const a = Math.atan2(z, x);
      const lump = 1 + Math.sin(a * 3 + 1) * 0.06 + Math.sin(a * 5 + y * 2) * 0.05 + Math.sin(x * 4.1 + z * 3.3) * 0.02;
      mp.setXYZ(i, x * lump, y * 0.4 * lump, z * lump);
    }
    moundGeo.computeVertexNormals();
    add(g, moundGeo, mat('#a5794d', { roughness: 1 }));
    // Wooden kicker leading up the mound
    const plank = mat('#c39159', { roughness: 0.8 });
    const planks: { mesh: THREE.Mesh; y: number }[] = [];
    for (let i = 0; i < 9; i++) {
      const u = i / 8;
      const p = live(add(g, box(1.0, 0.055, 0.2, 0.015), i % 3 === 1 ? mat('#b07f49', { roughness: 0.8 }) : plank, -1.55 + u * 0.1, 0.16 + u * u * 0.85, 2.35 - u * 1.55));
      p.rotation.x = 0.12 + u * 0.75;
      planks.push({ mesh: p, y: p.position.y });
    }
    for (const sx of [-1, 1]) {
      tube(g, v(-1.5 + sx * 0.42, 0, 0.95), v(-1.5 + sx * 0.42, 0.95, 0.88), 0.045, mat('#8d5d3c', { roughness: 0.85 }));
      tube(g, v(-1.5 + sx * 0.42, 0, 1.6), v(-1.5 + sx * 0.42, 0.4, 1.55), 0.045, mat('#8d5d3c', { roughness: 0.85 }));
    }
    const bike = buildMountainBike('#22c55e');
    bike.scale.setScalar(1.3);
    bike.position.set(0.25, 0.94, 0.1);
    bike.rotation.set(-0.08, 1.15, 0.06, 'YXZ');
    g.add(bike);
    const stoneMat = mat('#9c958b', { roughness: 0.95, flatShading: true });
    for (const [x, z, s] of [
      [2.3, 1.1, 0.4],
      [-2.7, 0.3, 0.34],
      [-1.7, -2.0, 0.55],
      [1.5, -2.2, 0.3],
      [2.0, 1.6, 0.2],
    ]) {
      add(g, rockGeometry(r).scale(s * 1.2, s, s), stoneMat, x, s * 0.4, z);
    }
    // A couple of trail-side spruces
    const pines = (
      [
        [-2.4, -1.2, 0.78],
        [2.7, -1.2, 0.62],
      ] as const
    ).map(([x, z, s]) => {
      const tree = live(new THREE.Group());
      tree.position.set(x, 0, z);
      tree.scale.setScalar(s);
      add(tree, new THREE.CylinderGeometry(0.13, 0.24, 1.6, 8), mat('#6b4a35'), 0, 0.8, 0);
      add(tree, pineGeometry(r), mat('#468050', { vertexColors: true, roughness: 0.95 }));
      g.add(tree);
      return tree;
    });
    // Trail marker post: red while the jump is closed, green once it is open
    const blaze = glow('#22c55e', 0.5).clone();
    add(g, box(0.15, 1.35, 0.15, 0.02), mat('#8d5d3c', { roughness: 0.85 }), 1.75, 0.67, 1.95);
    add(g, box(0.52, 0.34, 0.05, 0.02), mat('#f1e4c8'), 1.75, 1.12, 2.04);
    add(g, new THREE.CylinderGeometry(0.1, 0.1, 0.03, 28).rotateX(Math.PI / 2), blaze, 1.75, 1.12, 2.07);
    return {
      group: g,
      colliders: [{ x: 0, z: 0, r: 2.2 }],
      clear: [{ x: -1.5, z: 1.8, r: 0.9 }],
      update(t, k) {
        planks.forEach(({ mesh, y }, i) => {
          // Two loose boards are all that is left of it at first.
          const u = i === 0 || i === 3 ? 1 : clamp(k * 1.9 - (i / planks.length) * 0.9, 0, 1);
          mesh.visible = u > 0;
          mesh.position.y = y + (1 - u) * (1 - u) * 2.2;
        });
        blaze.color.set(k < 1 ? '#ef4444' : '#22c55e');
        blaze.emissive.copy(blaze.color);
        pines.forEach((tree, i) => {
          tree.rotation.z = Math.sin(t * 1.35 + i * 2.1) * 0.018;
          tree.rotation.x = Math.cos(t * 1.05 + i) * 0.012;
        });
      },
    };
  },

  calgary() {
    const g = new THREE.Group();
    add(g, new THREE.CylinderGeometry(3.0, 3.08, 0.12, 64), mat('#8f8c86', { roughness: 0.95 }), 0, 0.05, -0.1);
    // Calgary Tower: flared concrete shaft, observation deck, red crown
    const concrete = mat('#dcd9d2', { roughness: 0.8 });
    const shaft = [[0.62, 0.1], [0.42, 0.35], [0.29, 1.0], [0.225, 2.4], [0.215, 4.2], [0.3, 4.62], [0.36, 4.7]].map(([x, y]) => new THREE.Vector2(x, y));
    add(g, new THREE.LatheGeometry(shaft, 40), concrete);
    const red = mat('#d8342a', { roughness: 0.4 });
    const crown = [[0.34, 4.68], [0.62, 4.8], [0.72, 4.88], [0.72, 4.93]].map(([x, y]) => new THREE.Vector2(x, y));
    add(g, new THREE.LatheGeometry(crown, 40), red);
    const deckGlow = glow('#fde68a', 1.1).clone();
    add(g, new THREE.CylinderGeometry(0.67, 0.67, 0.2, 40), deckGlow, 0, 5.02, 0);
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      add(g, new THREE.BoxGeometry(0.025, 0.2, 0.025), darkMat(), Math.sin(a) * 0.68, 5.02, Math.cos(a) * 0.68).rotation.y = a;
    }
    const cap = [[0.74, 5.12], [0.73, 5.17], [0.5, 5.3], [0.46, 5.44], [0.2, 5.54], [0, 5.56]].map(([x, y]) => new THREE.Vector2(x, y));
    add(g, new THREE.LatheGeometry(cap, 40), red);
    tube(g, v(0, 5.5, 0), v(0, 6.12, 0), 0.035, steelMat(), 0.012);
    const towerBeaconMat = new THREE.MeshBasicMaterial({ color: '#ff3b30', toneMapped: false });
    const towerBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.07, 14, 10), towerBeaconMat);
    towerBeacon.position.set(0, 6.14, 0);
    g.add(towerBeacon);
    // Mini downtown: glass towers with offices still lit
    const glass = mat('#5f7899', { metalness: 0.75, roughness: 0.2 }).clone();
    glass.emissive.set('#ffffff');
    glass.emissiveMap = windowTexture();
    glass.emissiveIntensity = 1.3;
    const roof = mat('#4a5266', { metalness: 0.4 });
    const block = (x: number, z: number, w: number, d: number, h: number, turn = 0) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      const uv = geo.attributes.uv;
      // Same window size on every tower, whatever its shape.
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.max(1, Math.round(w * 8)) * 0.125 + x, uv.getY(i) * Math.round(h * 6) * 0.125);
      for (let i = 8; i < 16; i++) uv.setXY(i, 0.01, 0.01);
      add(g, geo, glass, x, 0.1 + h / 2, z).rotation.y = turn;
      add(g, box(w + 0.05, 0.07, d + 0.05, 0.015), roof, x, 0.12 + h, z).rotation.y = turn;
      add(g, box(w * 0.45, 0.16, d * 0.45, 0.02), roof, x, 0.2 + h, z).rotation.y = turn;
    };
    block(-1.55, -0.8, 0.72, 0.72, 2.7);
    block(-2.25, 0.0, 0.55, 0.62, 1.6, 0.1);
    block(1.55, -0.9, 0.82, 0.7, 3.2);
    block(2.3, -0.1, 0.52, 0.52, 1.95, -0.1);
    block(-0.85, -1.75, 0.62, 0.55, 1.75);
    block(0.85, -1.85, 0.66, 0.6, 2.3);
    // The Bow: a crescent of glass
    const bow = new THREE.Shape();
    bow.absarc(0, 0, 0.62, 0.25, Math.PI - 0.25, false);
    bow.absarc(0, 0.06, 0.4, Math.PI - 0.45, 0.45, true);
    bow.closePath();
    const bowGeo = new THREE.ExtrudeGeometry(bow, { depth: 2.95, bevelEnabled: false, curveSegments: 20 }).rotateX(-Math.PI / 2);
    const buv = bowGeo.attributes.uv;
    const bp = bowGeo.attributes.position;
    for (let i = 0; i < buv.count; i++) buv.setXY(i, bp.getX(i) * 1.2, bp.getY(i) * 0.75);
    add(g, toCreasedNormals(bowGeo, 0.6), glass, -0.1, 0.1, -0.75);
    // Saddledome: a round bowl under its famous saddle-shaped roof
    const dome = new THREE.Group();
    dome.position.set(-1.75, 0.1, 1.25);
    dome.rotation.y = 0.5;
    const R = 0.72;
    const saddle = (x: number, z: number) => 0.44 + (0.24 * (x * x - z * z)) / (R * R);
    const wall = new THREE.CylinderGeometry(R, R * 0.84, 1, 56, 1, true);
    const wp = wall.attributes.position;
    for (let i = 0; i < wp.count; i++) wp.setY(i, wp.getY(i) > 0 ? saddle(wp.getX(i), wp.getZ(i)) : 0);
    wall.computeVertexNormals();
    add(dome, wall, concrete);
    const rings: number[] = [];
    const idx: number[] = [];
    const seg = 48;
    const steps = 8;
    for (let i = 0; i <= steps; i++)
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2;
        const rr = (i / steps) * R * 1.04;
        const [x, z] = [Math.cos(a) * rr, Math.sin(a) * rr];
        rings.push(x, saddle(x, z) + 0.012, z);
        if (i < steps && k < seg) {
          const n = i * (seg + 1) + k;
          idx.push(n, n + 1, n + seg + 1, n + 1, n + seg + 2, n + seg + 1);
        }
      }
    const saddleGeo = new THREE.BufferGeometry();
    saddleGeo.setAttribute('position', new THREE.Float32BufferAttribute(rings, 3));
    saddleGeo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((rings.length / 3) * 2), 2));
    saddleGeo.setIndex(idx);
    saddleGeo.computeVertexNormals();
    add(dome, saddleGeo, mat('#f2efe8', { roughness: 0.45, side: THREE.DoubleSide }));
    g.add(dome);
    // Sign post
    const post = new THREE.Group();
    post.position.set(1.4, 0, 1.4);
    post.rotation.y = -0.3;
    add(post, new THREE.CylinderGeometry(0.07, 0.085, 2.35, 14), mat('#8d5d3c', { roughness: 0.85 }), 0, 1.17, 0);
    const signs: [string, number, number][] = [
      ['CALGARY, AB', 2.0, 0],
      ['ROCKIES  →', 1.5, 0.5],
    ];
    for (const [text, y, rot] of signs) {
      const board = new THREE.Group();
      board.position.y = y;
      board.rotation.y = rot;
      add(board, box(1.7, 0.4, 0.07, 0.02), mat('#f5e6c8'), 0.75, 0, 0.06);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.34), mat('#ffffff', { roughness: 0.8 }).clone());
      face.material.map = signTexture(text, '#f5e6c8', '#3b2a1a');
      face.position.set(0.75, 0, 0.098);
      face.receiveShadow = true;
      board.add(face);
      post.add(board);
    }
    g.add(post);
    return {
      group: g,
      colliders: [
        { x: 0, z: 0, r: 0.8 },
        { x: -1.8, z: -0.5, r: 0.8 },
        { x: 1.8, z: -0.5, r: 0.8 },
        { x: 1.4, z: 1.4, r: 0.3 },
        { x: -1.75, z: 1.25, r: 0.75 },
      ],
      clear: [{ x: 0, z: -0.1, r: 3.15 }],
      update(t, k) {
        // Power comes back in fits and starts.
        const lit = k === 1 ? 1 : k * (Math.sin(k * 60) > -0.2 ? 1 : 0.1);
        glass.emissiveIntensity = 1.5 * lit;
        towerBeaconMat.color.setRGB(1, 0.23, 0.19).multiplyScalar(k > 0.7 && Math.sin(t * 2.2) > 0.2 ? 3.8 : 0.2);
        deckGlow.emissiveIntensity = 0.02 + lit * (1.0 + Math.sin(t * 1.4) * 0.22);
      },
    };
  },

  home() {
    const g = new THREE.Group();
    const siding = mat('#f0e4d0', { roughness: 0.8 });
    const trim = mat('#fffaf0', { roughness: 0.6 });
    const roofMat = mat('#a94a38', { roughness: 0.85 });
    add(g, box(3.2, 0.2, 2.6, 0.03), mat('#8f8a82', { roughness: 0.95 }), 0, 0.1, 0);
    // Gable walls, clapboard siding, shingled roof
    add(g, sculpt([[-1.2, 0.15], [1.2, 0.15], [1.2, 2.0], [0, 3.02], [-1.2, 2.0]], 3.0, 0.02, false), siding);
    for (let i = 0; i < 10; i++) add(g, box(3.03, 0.02, 2.43, 0.006), mat('#dccdb4', { roughness: 0.85 }), 0, 0.34 + i * 0.175, 0);
    for (const x of [-1.49, 1.49]) for (const z of [-1.19, 1.19]) add(g, box(0.11, 1.85, 0.11, 0.015), trim, x, 1.08, z);
    const pitch = Math.atan2(1.02, 1.2);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 6; i++) {
        const along = 0.16 + i * 0.3;
        const row = add(g, box(3.5, 0.075, 0.36, 0.015), i % 2 ? roofMat : mat('#b9573f', { roughness: 0.85 }), 0, 3.1 - Math.sin(pitch) * along, side * Math.cos(pitch) * along);
        row.rotation.x = side * (pitch - 0.09);
      }
    }
    add(g, box(3.54, 0.1, 0.16, 0.03), roofMat, 0, 3.13, 0);
    for (const x of [-1.72, 1.72]) for (const side of [-1, 1]) add(g, box(0.06, 0.13, 1.78, 0.015), trim, x, 2.42, side * 0.7).rotation.x = side * pitch;
    // Brick chimney with a cap
    add(g, box(0.4, 1.15, 0.4, 0.02), mat('#a65a45', { roughness: 0.9 }), 0.85, 3.0, -0.4);
    for (let i = 0; i < 5; i++) add(g, box(0.415, 0.018, 0.415, 0.004), mat('#d5b9a6', { roughness: 0.9 }), 0.85, 2.72 + i * 0.17, -0.4);
    add(g, box(0.5, 0.08, 0.5, 0.02), mat('#6d6a66'), 0.85, 3.58, -0.4);
    // Porch: step, posts, small roof, door and lantern
    add(g, box(1.25, 0.14, 0.62, 0.03), mat('#b98a5c', { roughness: 0.8 }), 0, 0.12, 1.5);
    for (const x of [-0.55, 0.55]) add(g, box(0.08, 1.55, 0.08, 0.015), trim, x, 0.95, 1.72);
    add(g, box(1.4, 0.07, 0.72, 0.02), roofMat, 0, 1.79, 1.52).rotation.x = 0.2;
    add(g, box(0.74, 1.3, 0.06, 0.01), trim, 0, 0.84, 1.2);
    add(g, box(0.6, 1.2, 0.07, 0.02), mat('#2b8f86', { roughness: 0.4 }), 0, 0.81, 1.215);
    for (const y of [0.52, 1.02]) add(g, box(0.42, 0.36, 0.03, 0.01), mat('#247a72', { roughness: 0.45 }), 0, y, 1.245);
    add(g, new THREE.SphereGeometry(0.035, 14, 10), mat('#facc15', { metalness: 0.9, roughness: 0.25 }), 0.22, 0.78, 1.275);
    const winGlow = glow('#ffd27a', 0.9).clone();
    add(g, box(0.09, 0.15, 0.09, 0.02), winGlow, 0.44, 1.32, 1.27);
    // Windows with muntins, sills and flower boxes
    for (const x of [-0.98, 0.98]) {
      add(g, box(0.76, 0.72, 0.06, 0.012), trim, x, 1.32, 1.2);
      add(g, box(0.62, 0.58, 0.05, 0.005), winGlow, x, 1.32, 1.216);
      add(g, box(0.035, 0.6, 0.03, 0.005), trim, x, 1.32, 1.245);
      add(g, box(0.64, 0.035, 0.03, 0.005), trim, x, 1.32, 1.245);
      add(g, box(0.72, 0.13, 0.18, 0.02), mat('#8d5d3c', { roughness: 0.85 }), x, 0.89, 1.29);
      for (let i = 0; i < 6; i++) {
        add(g, new THREE.IcosahedronGeometry(0.06, 1), mat('#5d8f3f'), x - 0.27 + i * 0.108, 0.97, 1.29);
        add(g, new THREE.IcosahedronGeometry(0.04, 1), mat(['#f472b6', '#fde68a', '#fb7185'][i % 3]), x - 0.27 + i * 0.108, 1.03, 1.31);
      }
    }
    add(g, new THREE.CylinderGeometry(0.22, 0.22, 0.05, 28).rotateX(Math.PI / 2).rotateY(Math.PI / 2), winGlow, 1.5, 2.3, 0);
    add(g, new THREE.TorusGeometry(0.23, 0.035, 8, 28).rotateY(Math.PI / 2), trim, 1.52, 2.3, 0);
    const smoke = puffs(g, 6, 0.2, '#f3e4d8', 0.5);
    // Blue tarp over the leak, held down with two battens
    const tarp = live(new THREE.Group());
    tarp.position.set(-0.75, 2.56, 0.74);
    tarp.rotation.x = pitch;
    add(tarp, box(1.25, 0.035, 1.05, 0.012), mat('#2f7fd0', { roughness: 0.5 }), 0, 0.09, 0);
    for (const z of [-0.38, 0.38]) add(tarp, box(1.35, 0.05, 0.07, 0.012), mat('#c99655', { roughness: 0.7 }), 0, 0.12, z);
    g.add(tarp);
    // Ladder leaning on the wall
    const ladderMat = mat('#c99655', { roughness: 0.7 });
    for (const z of [0.4, 0.9]) tube(g, v(2.3, 0, z), v(1.6, 2.15, z), 0.035, ladderMat);
    for (let i = 1; i <= 7; i++) {
      const k = i / 8;
      tube(g, v(2.3 - 0.7 * k, 2.15 * k, 0.4), v(2.3 - 0.7 * k, 2.15 * k, 0.9), 0.022, ladderMat);
    }
    // Paint bucket, sawhorse, lumber and a hammer
    add(g, new THREE.CylinderGeometry(0.19, 0.17, 0.34, 28), mat('#d9dde3', { metalness: 0.6, roughness: 0.35 }), 2.5, 0.17, 1.35);
    add(g, new THREE.CylinderGeometry(0.17, 0.17, 0.02, 28), mat('#2dd4bf', { roughness: 0.2 }), 2.5, 0.335, 1.35);
    add(g, new THREE.TorusGeometry(0.185, 0.012, 6, 28).rotateX(Math.PI / 2), steelMat(), 2.5, 0.345, 1.35);
    const horse = new THREE.Group();
    horse.position.set(-2.45, 0, 1.0);
    horse.rotation.y = 0.5;
    add(horse, box(1.2, 0.1, 0.12, 0.02), ladderMat, 0, 0.75, 0);
    for (const x of [-0.45, 0.45]) for (const z of [-0.18, 0.18]) tube(horse, v(x, 0.72, 0), v(x, 0, z * 1.6), 0.035, ladderMat);
    for (let i = 0; i < 3; i++) add(horse, box(1.8, 0.05, 0.19, 0.012), mat(i % 2 ? '#dcb880' : '#e8c99a', { roughness: 0.75 }), 0.1 + i * 0.07, 0.83 + i * 0.055, i * 0.02).rotation.y = i * 0.05;
    tube(horse, v(-0.35, 1.0, 0.03), v(0.0, 1.0, 0.08), 0.017, mat('#8d5d3c'));
    add(horse, box(0.06, 0.06, 0.18, 0.015), steelMat(), 0.02, 1.0, 0.08);
    g.add(horse);
    return {
      group: g,
      colliders: [
        { x: -0.8, z: 0, r: 1.5 },
        { x: 0.8, z: 0, r: 1.5 },
        { x: 2.1, z: 0.7, r: 0.5 },
        { x: -2.4, z: 1.0, r: 0.7 },
      ],
      clear: [{ x: 0, z: 1.5, r: 0.8 }],
      update(t, k) {
        winGlow.emissiveIntensity = 0.03 + clamp(k * 2 - 1, 0, 1) * (1.15 + Math.sin(t * 2.1) * 0.08);
        // The tarp slides off the roof and blows away.
        tarp.visible = k < 1;
        tarp.position.set(-0.75 - k * k * 1.5, 2.56 + Math.sin(k * Math.PI) * 0.7 - k * k * 1.2, 0.74 + k * 1.7);
        tarp.rotation.set(pitch + k * 2.4, 0, k * 0.9);
        tarp.scale.setScalar(1 - k * k * 0.9);
        smoke.forEach(({ puff, material }, i) => {
          const u = (t * 0.17 + i / smoke.length) % 1;
          puff.position.set(0.85 + u * u * 1.0 + Math.sin(u * 4 + i) * 0.08, 3.65 + u * 1.8, -0.4 + Math.cos(u * 3 + i) * 0.08);
          puff.scale.setScalar(0.6 + u * 2.2);
          material.opacity = Math.min(1, u * 6) * (1 - u) * 0.55 * k;
        });
      },
    };
  },

  contact() {
    const g = new THREE.Group();
    const wood = mat('#8d5d3c', { roughness: 0.85 });
    add(g, box(0.16, 1.15, 0.16, 0.02), wood, 0, 0.57, 0);
    tube(g, v(0, 0.72, 0.02), v(0, 1.06, 0.32), 0.04, wood);
    add(g, box(0.5, 0.05, 0.86, 0.015), wood, 0, 1.12, 0.02);
    // Classic tunnel-shaped mailbox
    const pink = mat('#ec4899', { metalness: 0.25, roughness: 0.28 });
    const tunnel = (w: number, h: number) => {
      const shape = new THREE.Shape();
      shape.moveTo(-w / 2, 0);
      shape.lineTo(w / 2, 0);
      shape.lineTo(w / 2, h - w / 2);
      shape.absarc(0, h - w / 2, w / 2, 0, Math.PI, false);
      shape.closePath();
      return shape;
    };
    add(g, sculpt(tunnel(0.56, 0.6), 0.95, 0.025).rotateY(Math.PI / 2), pink, 0, 1.15, 0);
    add(g, sculpt(tunnel(0.6, 0.63), 0.06, 0.02).rotateY(Math.PI / 2), mat('#d12d7f', { metalness: 0.25, roughness: 0.3 }), 0, 1.135, 0.47);
    add(g, box(0.14, 0.035, 0.05, 0.012), steelMat(), 0, 1.58, 0.51);
    add(g, box(0.3, 0.02, 0.02, 0.005), mat('#fff1f7'), 0, 1.4, 0.505);
    const flag = live(new THREE.Group());
    flag.position.set(0.3, 1.35, -0.15);
    const yellow = mat('#facc15', { roughness: 0.4 });
    add(flag, box(0.03, 0.5, 0.05, 0.01), yellow, 0, 0.24, 0);
    add(flag, box(0.03, 0.17, 0.26, 0.012), yellow, 0, 0.42, 0.13);
    add(flag, new THREE.SphereGeometry(0.035, 12, 8), steelMat());
    g.add(flag);
    // Floating envelope with a wax seal
    const env = live(new THREE.Group());
    const paper = mat('#fff8ea', { roughness: 0.7 });
    add(env, box(0.96, 0.62, 0.05, 0.015), paper);
    const flap = (points: [number, number][], z: number, color: string) => {
      const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
      add(env, new THREE.ExtrudeGeometry(shape, { depth: 0.008, bevelEnabled: false }), mat(color, { roughness: 0.7 }), 0, 0, z);
    };
    flap([[-0.46, -0.29], [0.46, -0.29], [0, 0.06]], 0.024, '#f7e6d8');
    flap([[-0.47, 0.3], [0, -0.07], [0.47, 0.3]], 0.034, '#fbd3e3');
    add(env, new THREE.CylinderGeometry(0.085, 0.09, 0.03, 24).rotateX(Math.PI / 2), mat('#d11f45', { roughness: 0.3 }), 0, -0.04, 0.055);
    g.add(env);
    // Slatted bench for a chat, with two coffees
    const bench = new THREE.Group();
    bench.position.set(-1.7, 0, 0.3);
    bench.rotation.y = 0.6;
    const slat = mat('#b57a45', { roughness: 0.6 });
    const iron = darkMat();
    for (let i = 0; i < 4; i++) add(bench, box(1.6, 0.045, 0.1, 0.015), slat, 0, 0.5, -0.15 + i * 0.12);
    for (let i = 0; i < 3; i++) add(bench, box(1.6, 0.1, 0.04, 0.015), slat, 0, 0.68 + i * 0.135, -0.24 - i * 0.03).rotation.x = -0.2;
    for (const x of [-0.65, 0.65]) {
      tube(bench, v(x, 0, 0.2), v(x, 0.48, 0.18), 0.03, iron);
      tube(bench, v(x, 0, -0.26), v(x, 1.0, -0.34), 0.03, iron);
      tube(bench, v(x, 0.46, 0.22), v(x, 0.46, -0.28), 0.03, iron);
      pipe(bench, [v(x, 0.46, 0.2), v(x, 0.7, 0.19), v(x, 0.72, 0), v(x, 0.7, -0.27)], 0.022, iron);
    }
    for (const x of [0.12, 0.34]) {
      add(bench, new THREE.CylinderGeometry(0.05, 0.038, 0.13, 20), mat('#f6f1e7', { roughness: 0.5 }), x, 0.59, 0.05);
      add(bench, new THREE.CylinderGeometry(0.052, 0.052, 0.015, 20), mat('#7a4a2e'), x, 0.66, 0.05);
    }
    g.add(bench);
    // Lantern post to read letters by
    const lantern = glow('#ffd58a', 2.2).clone();
    tube(g, v(1.25, 0, -0.5), v(1.25, 2.1, -0.5), 0.04, iron, 0.03);
    pipe(g, [v(1.25, 2.1, -0.5), v(1.22, 2.3, -0.48), v(1.05, 2.33, -0.38), v(0.98, 2.2, -0.34)], 0.02, iron);
    add(g, new THREE.CylinderGeometry(0.06, 0.14, 0.09, 20), iron, 0.98, 2.16, -0.34);
    add(g, new THREE.SphereGeometry(0.095, 18, 12), lantern, 0.98, 2.06, -0.34);
    return {
      group: g,
      colliders: [
        { x: 0, z: 0, r: 0.6 },
        { x: -1.6, z: 0.3, r: 0.8 },
        { x: 1.25, z: -0.5, r: 0.2 },
      ],
      update(t, k) {
        flag.rotation.x = (1 - k) * 1.75 + k * (-0.1 + Math.sin(t * 2) * 0.12);
        env.visible = k > 0;
        env.scale.setScalar(Math.max(0.001, k));
        lantern.emissiveIntensity = 0.05 + 2.2 * k;
        env.rotation.y = Math.sin(t * 0.9) * 0.6;
        env.position.y = 2.75 + Math.sin(t * 1.7) * 0.12;
      },
    };
  },
};

export function buildStationProp(kind: StationKind): Prop {
  const prop = builders[kind]();
  compact(prop.group);
  return prop;
}

// --- Quest parts and jumps ---------------------------------------------------------

/** The missing part for each stop, roughly 0.8 units across and centred on the origin. */
const parts: Record<StationKind, (g: THREE.Group) => void> = {
  ai(g) {
    add(g, box(0.62, 0.1, 0.62, 0.03), mat('#2b2f45', { roughness: 0.4 }));
    add(g, box(0.36, 0.13, 0.36, 0.03), glow('#a78bfa', 1.4));
    for (let i = 0; i < 6; i++)
      for (const s of [-1, 1]) {
        add(g, box(0.05, 0.04, 0.14, 0.01), mat('#e2b84c', { metalness: 0.9, roughness: 0.25 }), -0.24 + i * 0.096, -0.01, s * 0.36);
        add(g, box(0.14, 0.04, 0.05, 0.01), mat('#e2b84c', { metalness: 0.9, roughness: 0.25 }), s * 0.36, -0.01, -0.24 + i * 0.096);
      }
  },
  code(g) {
    // A beetle, head towards +Z
    const shell = mat('#38bdf8', { metalness: 0.45, roughness: 0.22 });
    const dark = mat('#1b2233', { roughness: 0.4 });
    add(g, new THREE.SphereGeometry(0.3, 28, 16).scale(0.85, 0.62, 1.15), shell);
    add(g, box(0.02, 0.05, 0.6, 0.008), dark, 0, 0.17, -0.03);
    add(g, new THREE.SphereGeometry(0.17, 20, 14).scale(1.1, 0.8, 0.8), dark, 0, -0.01, 0.36);
    for (const s of [-1, 1]) {
      add(g, new THREE.SphereGeometry(0.055, 12, 10), mat('#ffffff', { roughness: 0.2 }), s * 0.1, 0.06, 0.45);
      add(g, new THREE.SphereGeometry(0.028, 10, 8), dark, s * 0.105, 0.065, 0.495);
      pipe(g, [v(s * 0.06, 0.1, 0.42), v(s * 0.13, 0.27, 0.52), v(s * 0.22, 0.3, 0.6)], 0.012, dark);
      for (const z of [-0.2, 0.02, 0.22]) pipe(g, [v(s * 0.2, -0.04, z), v(s * 0.38, 0.03, z * 1.2), v(s * 0.44, -0.2, z * 1.4)], 0.02, dark);
      for (const z of [-0.16, 0.08]) add(g, new THREE.SphereGeometry(0.05, 12, 8).scale(1, 0.4, 1), dark, s * 0.14, 0.145, z);
    }
  },
  garage(g) {
    const w = buildCarWheel(1);
    w.scale.setScalar(1.1);
    g.add(w);
  },
  moto(g) {
    const steel = mat('#cfd4dc', { metalness: 0.9, roughness: 0.25 });
    add(g, new THREE.CylinderGeometry(0.1, 0.13, 0.36, 24), mat('#fbf7ef', { roughness: 0.2 }), 0, 0.12, 0);
    for (let i = 0; i < 3; i++) add(g, new THREE.TorusGeometry(0.115, 0.014, 6, 24).rotateX(Math.PI / 2), mat('#e11d48'), 0, 0.06 + i * 0.07, 0);
    add(g, new THREE.CylinderGeometry(0.055, 0.055, 0.12, 16), steel, 0, 0.36, 0);
    add(g, new THREE.CylinderGeometry(0.19, 0.19, 0.12, 6), steel, 0, -0.11, 0);
    add(g, new THREE.CylinderGeometry(0.1, 0.1, 0.2, 20), mat('#8b9099', { metalness: 0.8, roughness: 0.5 }), 0, -0.26, 0);
    for (let i = 0; i < 4; i++) add(g, new THREE.TorusGeometry(0.102, 0.012, 5, 20).rotateX(Math.PI / 2), steel, 0, -0.19 - i * 0.045, 0);
    pipe(g, [v(0.08, -0.35, 0), v(0.08, -0.45, 0), v(0, -0.46, 0)], 0.018, steel);
    add(g, new THREE.SphereGeometry(0.045, 12, 10), glow('#8fd3ff', 3), 0, -0.41, 0);
  },
  trail(g) {
    const wood = [mat('#c39159', { roughness: 0.8 }), mat('#b07f49', { roughness: 0.8 })];
    for (let i = 0; i < 5; i++) add(g, box(0.2, 0.06, 1.05, 0.015), wood[i % 2], (i % 3) * 0.22 - 0.22 + (i > 2 ? 0.11 : 0), -0.05 + Math.floor(i / 3) * 0.075, 0).rotation.y = (i % 2) * 0.04;
    for (const z of [-0.3, 0.3]) add(g, box(0.72, 0.17, 0.035, 0.012), mat('#4ade80', { roughness: 0.6 }), 0, -0.01, z);
  },
  calgary(g) {
    const cap = mat('#d9b04a', { metalness: 0.95, roughness: 0.22 });
    add(g, new THREE.CylinderGeometry(0.15, 0.15, 0.4, 28, 1, true).rotateZ(Math.PI / 2), mat('#eaf4ff', { transparent: true, opacity: 0.3, roughness: 0.05, metalness: 0.4, side: THREE.DoubleSide }));
    for (const s of [-1, 1]) add(g, new THREE.CylinderGeometry(0.17, 0.17, 0.2, 28).rotateZ(Math.PI / 2), cap, s * 0.29);
    pipe(g, [v(-0.22, 0, 0), v(-0.1, 0.05, 0), v(0.02, -0.04, 0), v(0.12, 0.04, 0), v(0.22, 0, 0)], 0.02, glow('#facc15', 3));
  },
  home(g) {
    const steel = mat('#cfd4dc', { metalness: 0.9, roughness: 0.25 });
    tube(g, v(0, -0.45, 0), v(0, 0.3, 0), 0.05, mat('#c08a4a', { roughness: 0.6 }), 0.04);
    tube(g, v(0, -0.46, 0), v(0, -0.12, 0), 0.058, mat('#2dd4bf', { roughness: 0.6 }), 0.054);
    add(g, box(0.16, 0.16, 0.2, 0.03), steel, 0, 0.33, 0.02);
    add(g, new THREE.CylinderGeometry(0.095, 0.08, 0.14, 20).rotateX(Math.PI / 2), steel, 0, 0.33, 0.19);
    for (const s of [-1, 1]) pipe(g, [v(s * 0.04, 0.35, -0.06), v(s * 0.05, 0.36, -0.2), v(s * 0.06, 0.29, -0.31)], 0.028, steel);
  },
  contact(g) {
    add(g, box(0.76, 0.5, 0.05, 0.015), mat('#fff8ea', { roughness: 0.7 }));
    for (const s of [-1, 1]) {
      const flap = new THREE.Shape([new THREE.Vector2(-0.37, 0.24), new THREE.Vector2(0, -0.05), new THREE.Vector2(0.37, 0.24)]);
      add(g, new THREE.ExtrudeGeometry(flap, { depth: 0.008, bevelEnabled: false }), mat('#fbd3e3', { roughness: 0.7 }), 0, 0, s > 0 ? 0.026 : -0.034);
      add(g, new THREE.CylinderGeometry(0.07, 0.07, 0.02, 24).rotateX(Math.PI / 2), mat('#d11f45', { roughness: 0.3 }), 0, -0.03, s * 0.042);
    }
  },
};

export function buildPart(kind: StationKind) {
  const g = new THREE.Group();
  parts[kind](g);
  compact(g);
  return g;
}

export interface RampShape {
  length: number;
  width: number;
  height: number;
}
/** Height of a jump `u` of the way up it (0–1): shared by the model and the physics. */
export const rampProfile = (u: number, height: number) => height * Math.pow(u, 1.45);

/** Wooden kicker rising along +Z from the origin. `boards` can be shown separately from the frame. */
export function buildRamp({ length, width, height }: RampShape) {
  const group = new THREE.Group();
  const frame = live(new THREE.Group());
  const boards = live(new THREE.Group());
  group.add(frame, boards);
  const post = mat('#8d5d3c', { roughness: 0.85 });
  const wood = [mat('#c39159', { roughness: 0.8 }), mat('#b07f49', { roughness: 0.8 }), mat('#cb9c66', { roughness: 0.8 })];
  for (const sx of [-1, 1]) {
    const x = sx * (width / 2 - 0.1);
    for (const u of [0.45, 0.72, 0.97]) tube(frame, v(x, 0, u * length), v(x, rampProfile(u, height) - 0.05, u * length), 0.05, post);
    tube(frame, v(x, 0.04, 0.45 * length), v(x, rampProfile(0.97, height) - 0.12, 0.97 * length), 0.035, post);
  }
  tube(frame, v(-width / 2 + 0.1, 0.08, 0.97 * length), v(width / 2 - 0.1, height - 0.15, 0.97 * length), 0.035, post);
  const n = Math.round(length / 0.24);
  for (let i = 0; i < n; i++) {
    const [a, b] = [i / n, (i + 1) / n];
    const [ya, yb] = [rampProfile(a, height), rampProfile(b, height)];
    const run = length / n;
    const board = add(boards, box(width + ((i * 7) % 3) * 0.05, 0.06, Math.hypot(run, yb - ya) - 0.012, 0.015), wood[(i * 5) % 3], 0, (ya + yb) / 2 - 0.01, (i + 0.5) * run);
    board.rotation.x = -Math.atan2(yb - ya, run);
  }
  // Bright lip, so it reads as a jump from across the meadow
  add(boards, box(width + 0.06, 0.07, 0.08, 0.02), mat('#fb923c', { roughness: 0.5 }), 0, height, length);
  compact(group);
  return { group, boards };
}
