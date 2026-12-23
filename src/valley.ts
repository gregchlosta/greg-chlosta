import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { Autopilot } from './autopilot';
import { createAvatarStage } from './avatar';
import { stations, type Station } from './content';
import { beamMaterial, Particles } from './effects';
import { Input } from './input';
import { buildMotorbike, buildStationProp, softMaterial, type Prop } from './models';
import { nature } from './nature';
import { createQuest } from './quest';
import { Rider, type DriveInput } from './rider';
import { loadProgress, saveProgress } from './save';
import { Sound } from './sound';
import type { UI } from './ui';
import { clamp, createWorld, FOG_COLOR, PLAY_RADIUS, RING_RADIUS, type Collider } from './world';

interface StationRT {
  data: Station;
  pad: THREE.Vector3;
  prop: Prop;
  ringMat: THREE.MeshBasicMaterial;
  beam: THREE.ShaderMaterial;
  beamMesh: THREE.Mesh;
  marker: THREE.Mesh;
  label: HTMLElement;
  lastOpacity: string;
  hit: THREE.Mesh;
  discovered: boolean;
}

const BEAM_OPACITY = 0.5;
const WARM = new THREE.Color('#ffc27a');
const INTRO_ANGLE = innerWidth < innerHeight ? 1.9 : 2.25;

export function startValley(ui: UI) {
  const app = document.getElementById('app')!;
  const canvas = document.getElementById('scene') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  let pixelRatio = Math.min(devicePixelRatio, matchMedia('(pointer: coarse)').matches ? 1.5 : 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const labels = new CSS2DRenderer();
  labels.domElement.className = 'labels';
  app.insertBefore(labels.domElement, document.getElementById('ui'));

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(FOG_COLOR, 48, 260);
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 1400);
  const world = createWorld(scene);
  const colliders: Collider[] = [...world.colliders];
  world.bakeEnvironment(renderer);
  scene.environmentIntensity = 0.75;

  // Bloom on anything brighter than white: the sun, beacons, flames, fireflies. The scene is
  // rendered in HDR and tone-mapped once at the end, so only real highlights spill over.
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.7, 1.0);
  let composer: EffectComposer | null = new EffectComposer(
    renderer,
    new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }),
  );
  composer.addPass(new RenderPass(scene, camera));
  // Greg's bust on the landing screen: its own scene and lights, drawn over the valley.
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const avatar = createAvatarStage(reducedMotion);
  const avatarPass = new RenderPass(avatar.scene, avatar.camera);
  avatarPass.clear = false;
  avatarPass.clearDepth = true;
  composer.addPass(avatarPass);
  // Glints off chrome and glass can overflow a half-float buffer; one such pixel would be
  // smeared across the whole frame by the blur, so cap highlights before they reach it.
  composer.addPass(
    new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        varying vec2 vUv;
        void main() {
          gl_FragColor = vec4(clamp(texture2D(tDiffuse, vUv).rgb, 0.0, 24.0), 1.0);
        }`,
    }),
  );
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const skyLight = new THREE.HemisphereLight('#cdb9e6', '#5a5a30', 0.7);
  scene.add(skyLight);
  const sun = new THREE.DirectionalLight('#ffc78c', 3.6);
  sun.position.set(-40, 24, 10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 1, far: 120 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);

  // --- Stations ----------------------------------------------------------------
  const contactIndex = stations.findIndex((s) => s.id === 'contact');
  const padGeo = new THREE.CylinderGeometry(2.1, 2.2, 0.14, 72);
  const padMat = new THREE.MeshStandardMaterial({ color: '#716f74', roughness: 0.85 });
  const ringGeo = new THREE.RingGeometry(1.76, 1.92, 72);
  const beamGeo = new THREE.CylinderGeometry(1.84, 1.84, 5.5, 64, 1, true);
  const markerGeo = new THREE.OctahedronGeometry(0.3);
  const hitGeo = new THREE.CylinderGeometry(3.2, 3.2, 5, 12);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  /** Places where nothing may grow, on top of the colliders. */
  const planted: Collider[] = [];
  const rts: StationRT[] = stations.map((data, i) => {
    const angle = (i / stations.length) * Math.PI * 2;
    const dir = new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle));
    const pad = dir.clone().multiplyScalar(RING_RADIUS);
    const color = new THREE.Color(data.color);

    const padMesh = new THREE.Mesh(padGeo, padMat);
    padMesh.position.copy(pad).setY(0.07);
    padMesh.receiveShadow = true;
    const ringMat = new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(1.25), transparent: true, toneMapped: false });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.copy(pad).setY(0.15);
    const beam = beamMaterial(color, BEAM_OPACITY);
    const beamMesh = new THREE.Mesh(beamGeo, beam);
    beamMesh.position.copy(pad).setY(2.9);
    scene.add(padMesh, ring, beamMesh);

    const prop = buildStationProp(data.id);
    prop.group.position.copy(dir).multiplyScalar(RING_RADIUS + 3.8);
    prop.group.rotation.y = angle + Math.PI;
    scene.add(prop.group);
    for (const c of prop.colliders) {
      const p = new THREE.Vector3(c.x, 0, c.z).applyEuler(prop.group.rotation).add(prop.group.position);
      colliders.push({ x: p.x, z: p.z, r: c.r });
      world.contactShadow(p.x, p.z, c.r * 1.7, 0.6);
    }
    planted.push({ x: pad.x, z: pad.z, r: 2.3 });
    for (const c of prop.clear ?? []) {
      const p = new THREE.Vector3(c.x, 0, c.z).applyEuler(prop.group.rotation).add(prop.group.position);
      planted.push({ x: p.x, z: p.z, r: c.r });
    }
    world.contactShadow(pad.x, pad.z, 2.9, 0.5);

    const marker = new THREE.Mesh(
      markerGeo,
      new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.9, flatShading: true }),
    );
    marker.position.copy(pad).setY(3.1);
    scene.add(marker);

    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'world-label';
    label.style.setProperty('--c', data.color);
    label.innerHTML = `<span class="wl-dot"></span>${data.label}`;
    label.addEventListener('click', () => {
      if (state === 'play') travel(i);
      label.blur();
    });
    const labelObj = new CSS2DObject(label);
    labelObj.position.copy(pad).setY(3.9);
    scene.add(labelObj);

    const hit = new THREE.Mesh(hitGeo, hitMat);
    hit.position.copy(dir).multiplyScalar(RING_RADIUS + 2).setY(2.5);
    hit.userData.index = i;
    scene.add(hit);

    return { data, pad, prop, ringMat, beam, beamMesh, marker, label, lastOpacity: '', hit, discovered: false };
  });
  const hitMeshes = rts.map((r) => r.hit);

  // --- Player --------------------------------------------------------------------
  const bike = buildMotorbike({ body: '#f97316', accent: '#1e293b', rider: true });
  scene.add(bike.root);
  const headlight = new THREE.SpotLight('#ffe6b0', 10, 24, 0.5, 0.8, 0.9);
  headlight.position.set(0, 1.32, 0.78);
  headlight.target.position.set(0, 0, 9);
  bike.lean.add(headlight, headlight.target);
  const rider = new Rider(new THREE.Vector3(0, 0, 3.2), 0);
  const input = new Input();
  const particles = new Particles(scene);
  const sparks = new Particles(scene, { count: 540, material: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 2.6, 2.6), toneMapped: false }) });
  const dust = new Particles(scene, { count: 120, material: softMaterial('#ffffff', 0.42), swell: true });

  const sound = new Sound((on) => ui.setSound(on));
  const quest = createQuest(scene, bike.lean, rts.map((r) => r.prop.group), particles, {
    picked(i, carried) {
      sound.play?.pick(carried);
      // Parts picked up along the way do not interrupt the trip.
      if (autopilot?.part === i) autopilot = null;
      syncJobs();
      save();
      ui.toast(`<span>Got the <strong>${stations[i].job.part}</strong>.</span> <button class="toast-btn" data-action="travel" data-index="${i}">Take it to ${stations[i].label}</button>`, 4500);
    },
    repairing: (i) => sound.play?.repair(stations[i].id),
    fixed(i, count) {
      syncJobs();
      save();
      if (count === rts.length) {
        sound.play?.fanfare();
        ui.confetti();
        // A moment to see the last repair first.
        finale = { t: -2.4, angle: 0, shown: false, launched: 0, nextSpark: 1.4 };
      } else if (stations[i].id === 'trail') ui.toast('<span><strong>New jump open</strong> in the meadow. Hit it flat out.</span>', 5000);
    },
  });
  const coarse = matchMedia('(pointer: coarse)').matches;
  world.plant([...planted, ...quest.clearings, ...colliders], coarse ? 9000 : 26000);

  function syncJobs() {
    ui.setJobs(rts.map((_, i) => quest.state(i)));
  }

  /** Remembers the game; a repair cut short by a reload goes back on the bike. */
  function save() {
    const ids = (test: (i: number) => boolean) => stations.filter((_, i) => test(i)).map((s) => s.id);
    saveProgress({
      fixed: ids((i) => quest.state(i) === 'fixed'),
      carrying: ids((i) => quest.state(i) === 'carrying' || quest.state(i) === 'fixing'),
      seen: ids((i) => rts[i].discovered),
    });
  }

  /** Dusk turns to night as repairs add up, so the valley ends up lit by what has been fixed. */
  let night = 0;
  const sunDay = sun.color.clone();
  const sunNight = new THREE.Color('#8ea6ff');
  const cityStop = stations.findIndex((s) => s.id === 'calgary');
  function setNight(k: number) {
    night = k;
    world.setNight(k);
    sun.color.lerpColors(sunDay, sunNight, k);
    sun.intensity = 3.6 - 2.5 * k;
    skyLight.intensity = 0.7 - 0.25 * k;
    scene.environmentIntensity = 0.75 - 0.5 * k;
  }
  function updateMood(dt: number) {
    const goal = quest.fixedCount() / rts.length;
    if (Math.abs(goal - night) > 1e-4) {
      // Night falls slowly behind the ride, faster under the ending, and back to sunset in a few seconds.
      setNight(night + clamp(goal - night, -dt * 0.35, dt * (finale ? 0.2 : 0.06)));
    }
    rts.forEach((st, i) => {
      const k = quest.condition(i);
      nature.pools.value[i].set(st.data.color).lerp(WARM, 0.55).multiplyScalar(k * (0.12 + 1.5 * night));
    });
    world.setCity(quest.condition(cityStop));
  }

  const targetRing = new THREE.Mesh(
    new THREE.RingGeometry(0.45, 0.65, 32),
    new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.8, toneMapped: false, depthWrite: false }),
  );
  targetRing.rotation.x = -Math.PI / 2;
  targetRing.visible = false;
  scene.add(targetRing);

  // --- Game state ----------------------------------------------------------------
  let state: 'intro' | 'play' = 'intro';
  let autopilot: { pilot: Autopilot; station: number | null; part?: number } | null = null;
  /** Things to steer around; the jumps count, since only their front is rideable. */
  const obstacles = [...colliders, ...quest.clearings];
  let openIndex: number | null = null;
  let openManual = false;
  /** The closing flight over the valley. Counts up from below zero; the camera takes off at zero. */
  let finale: { t: number; angle: number; shown: boolean; launched: number; nextSpark: number } | null = null;
  const flying = () => finale !== null && finale.t >= 0;
  let nearIndex: number | null = null;
  let suppressIndex: number | null = null;
  let rideTime = 0;
  let dustTimer = 0;

  function syncLabels() {
    rts.forEach((st, i) => st.label.classList.toggle('hidden', i === openIndex));
  }

  function travel(i: number) {
    if (flying()) endFinale();
    // Already parked there: just show the card (again).
    if (nearIndex === i) {
      autopilot = null;
      targetRing.visible = false;
      if (openIndex !== i) openStation(i, false);
      else quest.arrive(i);
      return;
    }
    if (openIndex !== null) {
      ui.closeCard();
      openIndex = null;
      syncLabels();
    }
    suppressIndex = nearIndex;
    autopilot = { pilot: new Autopilot(rts[i].pad.x, rts[i].pad.z, obstacles), station: i };
    targetRing.visible = false;
  }

  function driveTo(p: THREE.Vector3) {
    const r = Math.hypot(p.x, p.z);
    if (r > PLAY_RADIUS - 1) p.multiplyScalar((PLAY_RADIUS - 1) / r);
    autopilot = { pilot: new Autopilot(p.x, p.z, obstacles), station: null };
    targetRing.position.copy(p).setY(0.06);
    targetRing.visible = true;
  }

  /** Rides to a missing part, hopping for the ones that hang in the air. */
  function fetchPart(i: number) {
    if (quest.state(i) !== 'broken') return;
    if (openIndex !== null) closeCard();
    suppressIndex = nearIndex;
    const { at } = quest.locate(i);
    autopilot = { pilot: new Autopilot(at.x, at.z, obstacles), station: null, part: i };
    targetRing.visible = false;
  }

  function nextStop(from: number) {
    for (let k = 1; k <= rts.length; k++) {
      const j = (from + k) % rts.length;
      if (!rts[j].discovered) return j;
    }
    return from === contactIndex ? null : contactIndex;
  }

  function openStation(i: number, manual: boolean) {
    if (flying()) endFinale();
    const st = rts[i];
    openIndex = i;
    openManual = manual;
    if (!st.discovered) {
      st.discovered = true;
      sound.play?.discover();
      st.label.classList.add('done');
      particles.emit(st.pad.clone().setY(1), st.data.color, 50, { speed: 6, up: 9, gravity: 14, life: 1.3, size: 0.13 });
      ui.setProgress(rts.map((r) => r.discovered));
      if (rts.every((r) => r.discovered)) {
        setTimeout(() => {
          if (quest.fixedCount() === rts.length) return;
          ui.toast(`<span><strong>You've seen it all!</strong> Thanks for riding.</span> <button class="toast-btn" data-action="contact">Get in touch</button>`, 8000);
        }, 700);
      }
    }
    if (!manual) quest.arrive(i);
    syncJobs();
    save();
    const n = nextStop(i);
    syncLabels();
    ui.openCard(st.data, i, {
      discovered: rts.filter((r) => r.discovered).length,
      next: n === null ? null : { index: n, label: rts[n].data.label },
    });
  }

  const FINALE_CARD = 6;
  const sparkAt = new THREE.Vector3();
  function takeOff() {
    ui.closeCard();
    openIndex = null;
    syncLabels();
    autopilot = null;
    targetRing.visible = false;
    input.enabled = false;
    finale!.t = 0;
    finale!.angle = Math.atan2(camPos.x, camPos.z);
    ui.setFinale(true);
  }

  function endFinale() {
    finale = null;
    input.enabled = !ui.classicOpen;
    input.consumeJump();
    ui.setFinale(false);
    ui.closeCard();
    // Do not pop the card of the stop the bike has been parked at all along.
    suppressIndex = rts.findIndex((st) => Math.hypot(rider.pos.x - st.pad.x, rider.pos.z - st.pad.z) < 2);
    if (suppressIndex < 0) suppressIndex = null;
  }

  function updateFinale(dt: number) {
    if (!finale) return;
    const before = finale.t;
    finale.t += dt;
    if (before < 0 && finale.t >= 0) takeOff();
    if (finale.t < 0) return;
    if (finale.t > FINALE_CARD && !finale.shown) {
      finale.shown = true;
      ui.openEnding();
    }
    // One firework in the colour of every stop, then a few more for as long as someone is watching.
    // They go up across the valley from the camera, above the trees.
    if (reducedMotion || finale.t < finale.nextSpark) return;
    const i = finale.launched < rts.length ? finale.launched : Math.floor(Math.random() * rts.length);
    finale.launched++;
    finale.nextSpark = finale.t + (finale.launched < rts.length ? 0.55 : 1.8 + Math.random() * 2);
    const a = Math.atan2(-camPos.x, -camPos.z) + ((finale.launched * 0.618) % 1 - 0.5) * (camera.aspect < 0.8 ? 0.7 : 1.7);
    sparkAt.set(Math.sin(a) * 27, 14 + Math.random() * 5, Math.cos(a) * 27);
    sparks.emit(sparkAt, rts[i].data.color, 90, { speed: 11, up: 0, gravity: 2.4, life: 1.7, size: 0.15, drag: 1.6, burst: true });
    sound.play?.firework();
  }

  /** Everything breaks again: parts back in the meadow, bike in the middle, sun up. */
  function startOver() {
    if (finale) endFinale();
    if (openIndex !== null) closeCard();
    autopilot = null;
    targetRing.visible = false;
    suppressIndex = null;
    rts.forEach((st, i) => {
      quest.restore(i, 'broken');
      st.discovered = false;
      st.label.classList.remove('done');
      st.beamMesh.visible = true;
    });
    rider.reset(0, 3.2, 0);
    ui.setProgress(rts.map(() => false));
    syncJobs();
    save();
  }

  function greet() {
    const left = rts.length - quest.fixedCount();
    if (left === 0) ui.toast('<span><strong>Welcome back.</strong> Everything still works.</span> <button class="toast-btn" data-action="ending">See the ending</button>', 9000);
    else if (loadProgress()) ui.toast(`<span><strong>Welcome back.</strong> ${left === 1 ? 'One thing still needs' : `${left} things still need`} fixing.</span>`, 5000);
    else ui.toast('<span><strong>Everything here is broken.</strong> Find the glowing parts and bring them back.</span>', 6500);
  }

  function closeCard() {
    if (flying()) {
      // Dismissing the flight itself brings up the card; dismissing the card goes back to riding.
      if (finale!.shown) endFinale();
      else finale!.t = Math.max(finale!.t, FINALE_CARD);
      return;
    }
    if (openIndex !== null && openIndex === nearIndex) suppressIndex = openIndex;
    openIndex = null;
    syncLabels();
    ui.closeCard();
  }

  ui.handlers = {
    start() {
      if (state === 'play') return;
      state = 'play';
      sound.restore();
      ui.hideIntro();
      avatar.exit();
      setTimeout(greet, 1400);
    },
    restart() {
      startOver();
      if (state === 'intro') ui.handlers.start();
      else greet();
    },
    ending() {
      if (!finale) finale = { t: -1e-3, angle: 0, shown: false, launched: 0, nextSpark: 1.4 };
    },
    travel,
    fetch: fetchPart,
    sound: () => sound.toggle(),
    closeCard,
    openContact: () => openStation(contactIndex, true),
    hop: () => input.queueJump(),
    classicChanged(open) {
      input.enabled = !open && !flying();
      sound.hush(open);
      last = performance.now();
    },
  };

  // --- Click / tap to ride --------------------------------------------------------
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let down = { x: 0, y: 0, t: 0 };
  canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY, t: performance.now() }));
  canvas.addEventListener('pointerup', (e) => {
    if (state !== 'play') return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10 || performance.now() - down.t > 600) return;
    if (flying()) {
      if (!finale!.shown) closeCard();
      return;
    }
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(hitMeshes, false)[0];
    if (hit) return travel(hit.object.userData.index as number);
    const p = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(groundPlane, p)) driveTo(p);
  });

  // --- Per-frame logic ----------------------------------------------------------
  function readDrive(dt: number): DriveInput {
    const jump = input.consumeJump();
    if (input.throttle || input.steer) {
      autopilot = null;
      targetRing.visible = false;
      return { throttle: input.throttle, steer: input.steer, jump };
    }
    if (!autopilot) return { throttle: 0, steer: 0, jump };

    const { pilot } = autopilot;
    const part = autopilot.part === undefined ? null : quest.locate(autopilot.part);
    if (part) {
      pilot.x = part.at.x;
      pilot.z = part.at.z;
    }
    const dist = pilot.distance(rider);
    // Hop a little early so the bike is in the air when it gets there.
    if (part?.air && dist < 2.4 && rider.grounded) return { throttle: dist > 0.7 ? 0.4 : 0, steer: 0, jump: true };
    if ((dist < 0.7 && !part) || pilot.time > 25) {
      autopilot = null;
      targetRing.visible = false;
      rider.speed *= 0.4;
      return { throttle: 0, steer: 0, jump };
    }
    return { ...pilot.steer(rider, dt), jump };
  }

  function poseBike(dt: number, throttle: number) {
    // The stops are low platforms: roll up onto them instead of sinking the wheels in.
    let ground = 0;
    for (const st of rts) {
      const d = Math.hypot(rider.pos.x - st.pad.x, rider.pos.z - st.pad.z);
      ground = Math.max(ground, 0.14 * clamp((2.9 - d) / 0.9, 0, 1));
    }
    bike.root.position.set(rider.pos.x, Math.max(rider.y, ground), rider.pos.z);
    bike.root.rotation.y = rider.heading;
    const sp = clamp(Math.abs(rider.speed) / rider.maxSpeed, 0, 1);
    const leanTarget = rider.steerSmooth * (0.1 + sp) * 0.45 * (rider.speed < 0 ? -1 : 1);
    let pitchTarget = 0;
    if (!rider.grounded) {
      pitchTarget = clamp(-rider.vy * 0.03, -0.25, 0.2);
    } else if (throttle > 0 && rider.speed >= 0) {
      pitchTarget = -0.075 * throttle * (1 - sp * 0.6);
    } else if (throttle < 0 && rider.speed > 0.5) {
      pitchTarget = 0.095 * -throttle * Math.min(1, sp * 1.4);
    }
    pitchTarget -= Math.atan(rider.slope);
    const k = Math.min(1, dt * (rider.slope ? 16 : 7));
    bike.lean.rotation.z += (leanTarget - bike.lean.rotation.z) * k;
    bike.lean.rotation.x += (pitchTarget - bike.lean.rotation.x) * k;
    bike.lean.scale.y = 1 - rider.landing * 0.08;
    const braking = throttle < 0;
    bike.taillight.emissiveIntensity += ((braking ? 4.8 : 1.6) - bike.taillight.emissiveIntensity) * Math.min(1, dt * 12);
    for (const w of bike.wheels) w.rotation.x += (rider.speed / 0.54) * dt;
  }

  function checkStations() {
    nearIndex = null;
    for (let i = 0; i < rts.length; i++) {
      const d = Math.hypot(rider.pos.x - rts[i].pad.x, rider.pos.z - rts[i].pad.z);
      if (d < 2.0 && rider.grounded) nearIndex = i;
      if (i === openIndex && !openManual && d > 4.5) closeCard();
    }
    if (suppressIndex !== null && nearIndex !== suppressIndex) suppressIndex = null;
    if (nearIndex !== null && nearIndex !== openIndex && nearIndex !== suppressIndex) {
      // Only stop the autopilot here if this is where it was headed.
      if (!autopilot || autopilot.station === nearIndex) {
        if (autopilot) rider.speed *= 0.4;
        autopilot = null;
        openStation(nearIndex, false);
      }
    }
  }

  let baseFov = 55;
  let fovKick = 0;
  const camPos = new THREE.Vector3(Math.sin(INTRO_ANGLE) * 36, 11, Math.cos(INTRO_ANGLE) * 36);
  const camLook = new THREE.Vector3();
  const wantPos = new THREE.Vector3();
  const wantLook = new THREE.Vector3();
  const side = new THREE.Vector3();
  /** How far the picture is slid aside to keep the stop clear of its card, in fractions of the screen. */
  const frame = { x: 0, y: 0 };
  let showcase = 0;
  const cardEl = document.querySelector<HTMLElement>('.card')!;
  function updateFrame(dt: number, active: boolean) {
    const w = innerWidth;
    const h = innerHeight;
    // The card is a side panel on wide screens and a bottom sheet on phones.
    const sheet = w <= 640;
    const k = 1 - Math.exp(-3 * dt);
    frame.x += ((active && !sheet ? Math.min(0.17, 210 / w) : 0) - frame.x) * k;
    frame.y += ((active && sheet ? Math.min(0.3, (cardEl.offsetHeight / h) * 0.48) : 0) - frame.y) * k;
    if (Math.abs(frame.x) + Math.abs(frame.y) < 5e-4) {
      if (camera.view?.enabled) camera.clearViewOffset();
    } else camera.setViewOffset(w, h, frame.x * w, frame.y * h, w, h);
  }
  function updateCamera(dt: number, t: number) {
    let k = 1.5;
    // Parked at a stop: swing round to show what is there, until the rider takes over again.
    const flight = finale && finale.t >= 0 ? finale : null;
    const stop = state === 'play' && !flight && openIndex !== null && !openManual && !autopilot && !input.throttle && !input.steer ? rts[openIndex] : null;
    showcase = stop ? showcase + dt : 0;
    updateFrame(dt, showcase > 0.25 || !!flight?.shown);
    if (flight) {
      // Rise from wherever the ride ended to a slow circle over the whole lit-up ring.
      const portrait = camera.aspect < 0.8;
      const a = flight.angle + (reducedMotion ? 0 : flight.t * 0.045);
      const r = portrait ? 43 : 35;
      wantPos.set(Math.sin(a) * r, portrait ? 26 : 14, Math.cos(a) * r);
      wantLook.set(0, portrait ? 2 : 4.5, 0);
      if (reducedMotion) camPos.copy(wantPos), camLook.copy(wantLook);
      k = Math.min(1.1, 0.15 + flight.t * 0.22);
    } else if (stop && showcase > 0.25) {
      const portrait = camera.aspect < 0.8;
      const dir = side.copy(stop.pad).normalize();
      const drift = reducedMotion ? 0 : Math.sin(showcase * 0.22) * 1.1;
      const across = (portrait ? 3.4 : 5.4) + drift;
      const from = RING_RADIUS + 3.8 - (portrait ? 13 : 9.6);
      wantPos.set(dir.x * from + dir.z * across, portrait ? 5 : 3.9, dir.z * from - dir.x * across);
      wantLook.copy(dir).multiplyScalar(RING_RADIUS + 2.7).setY(1.75);
      k = 2.2;
    } else if (state === 'intro') {
      // Slow orbit that opens with the sunset on the right, clear of the intro card.
      const a = INTRO_ANGLE - (reducedMotion ? 0 : t * 0.035);
      wantPos.set(Math.sin(a) * 33, 10, Math.cos(a) * 33);
      wantLook.set(0, 3, 0);
    } else {
      const portrait = camera.aspect < 0.8;
      const back = portrait ? 12.5 : 8.8;
      const up = portrait ? 7.2 : 4.8;
      const fx = Math.sin(rider.heading);
      const fz = Math.cos(rider.heading);
      wantPos.set(rider.pos.x - fx * back, up + rider.y * 0.4, rider.pos.z - fz * back);
      const r = Math.hypot(wantPos.x, wantPos.z);
      if (r > 29) wantPos.multiplyScalar(29 / r).setY(up);
      // Landscape screens look further up the trail, which lifts the horizon into frame.
      const ahead = portrait ? 2.5 : 5;
      wantLook.set(rider.pos.x + fx * ahead, (portrait ? 1 : 1.8) + rider.y * 0.5, rider.pos.z + fz * ahead);
      k = 3;
    }
    const f = 1 - Math.exp(-k * dt);
    camPos.lerp(wantPos, f);
    camLook.lerp(wantLook, Math.min(1, f * 1.6));
    camera.position.copy(camPos);
    // A small thump when the bike lands, and the view opens up a little at speed.
    if (!reducedMotion) camera.position.y -= Math.sin(rider.landing * Math.PI) * rider.landing * 0.22;
    camera.lookAt(camLook);
    const speedFov = reducedMotion || state === 'intro' ? 0 : clamp(rider.speed / rider.maxSpeed, 0, 1) * 7;
    fovKick += (speedFov - fovKick) * Math.min(1, dt * 2.5);
    const nextFov = baseFov + fovKick;
    if (Math.abs(nextFov - camera.fov) > 1e-4) {
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }
  }

  const rearWheel = new THREE.Vector3();
  const landingPos = new THREE.Vector3();
  function step(dt: number, t: number) {
    const drive = state === 'play' && !ui.classicOpen && !flying() ? readDrive(dt) : { throttle: 0, steer: 0, jump: false };
    const wasGrounded = rider.grounded;
    const fall = rider.vy;
    const wasBumped = rider.bumped;
    rider.update(dt, drive, colliders, PLAY_RADIUS, quest.groundAt);
    const play = state === 'play' ? sound.play : null;
    if (play) {
      if (wasGrounded && !rider.grounded) play.jump();
      if (!wasGrounded && rider.grounded) play.land(clamp(-fall / 9, 0.35, 1));
      if (rider.bumped && !wasBumped) play.bump();
      play.ride({
        speed: clamp(Math.abs(rider.speed) / rider.maxSpeed, 0, 1),
        throttle: Math.abs(drive.throttle),
        grounded: rider.grounded,
        night,
        fire: clamp(1 - Math.hypot(rider.pos.x - world.colliders[0].x, rider.pos.z - world.colliders[0].z) / 9, 0, 1),
        parked: openIndex !== null || flying(),
      });
    }
    poseBike(dt, drive.throttle);

    if (state === 'play') {
      updateFinale(dt);
      if (!flying()) checkStations();
      if (Math.abs(rider.speed) > 2) rideTime += dt;
      if (rideTime > 2.5) ui.hideHint();
    }

    // Dust from the rear wheel, plus a puff on landing.
    if (rider.grounded && Math.abs(rider.speed) > 4) {
      dustTimer += dt;
      if (dustTimer > 0.035) {
        dustTimer = 0;
        rearWheel.set(0, 0.15, -0.95);
        bike.root.localToWorld(rearWheel);
        dust.emit(rearWheel, '#e6c396', 1, { speed: 0.7, up: 0.9, gravity: -0.5, life: 1.1, size: 0.34, drag: 1.5 });
      }
    }
    if (rider.landing > 0.95) {
      landingPos.set(rider.pos.x, 0.1, rider.pos.z);
      dust.emit(landingPos, '#e6c396', 12, { speed: 3, up: 0.9, gravity: 0.6, life: 0.8, size: 0.42, drag: 2.4 });
    }

    if (targetRing.visible) targetRing.scale.setScalar(1 + Math.sin(t * 6) * 0.12);
    quest.update(dt, t, rider, state === 'play', camera.position);
    updateMood(dt);
    for (const [i, st] of rts.entries()) {
      st.prop.update?.(t, quest.condition(i));
      // The marker shrinks away while its stop is on show, or when it would fill the screen.
      const size = st === rts[openIndex ?? -1] || camera.position.distanceTo(st.marker.position) < 5 ? 0 : 1;
      st.marker.scale.setScalar(Math.max(1e-3, st.marker.scale.x + (size - st.marker.scale.x) * Math.min(1, dt * 6)));
      st.marker.rotation.y = t * 1.6;
      st.marker.position.y = 3.1 + Math.sin(t * 2 + st.pad.x) * 0.15;
      if (st.beamMesh.visible) {
        st.beam.uniforms.time.value = t;
        const targetOpacity = st.discovered ? 0 : BEAM_OPACITY;
        st.beam.uniforms.opacity.value += (targetOpacity - st.beam.uniforms.opacity.value) * Math.min(1, dt * 2);
        if (st.discovered && st.beam.uniforms.opacity.value < 0.005) st.beamMesh.visible = false;
      }
      st.ringMat.opacity = st.discovered ? 0.45 : 0.65 + Math.sin(t * 3) * 0.3;
      if (state === 'play') {
        const d = camera.position.distanceTo(st.pad);
        const op = clamp(1.4 - (d - 14) / 26, 0.4, 1).toFixed(2);
        if (op !== st.lastOpacity) {
          st.lastOpacity = op;
          st.label.style.opacity = op;
        }
      }
    }
    world.update(t);
    particles.update(dt);
    sparks.update(dt);
    dust.update(dt);
    nature.rider.value.set(rider.pos.x, rider.pos.z, rider.grounded ? 1 : clamp(1 - rider.y * 2, 0, 1));
    updateCamera(dt, t);
    avatar.update(dt, t);
  }

  function resize() {
    const w = innerWidth;
    const h = innerHeight;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h, false);
    composer?.setPixelRatio(pixelRatio);
    composer?.setSize(w, h);
    labels.setSize(w, h);
    world.setViewportHeight(h * pixelRatio);
    camera.aspect = w / h;
    baseFov = camera.aspect < 0.8 ? 62 : 55;
    camera.fov = baseFov + fovKick;
    camera.updateProjectionMatrix();
    layoutAvatar();
  }

  const introCard = document.querySelector<HTMLElement>('.intro-inner')!;
  function layoutAvatar() {
    avatar.layout(innerWidth, innerHeight, introCard.getBoundingClientRect());
  }
  // The card's size settles once the web fonts arrive and its rise-in animation ends.
  document.fonts?.ready.then(layoutAvatar);
  introCard.addEventListener('animationend', layoutAvatar);

  // Slow device? Trade the finest pixels first, then grass, resolution and bloom, rather than drop frames.
  let slowTime = 0;
  let sampleFrames = 0;
  let thinned = false;
  function watchFrameRate(rawDt: number) {
    if (rawDt > 0.25) return; // tab was in the background
    slowTime += rawDt;
    if (++sampleFrames < 90) return;
    const fps = sampleFrames / slowTime;
    slowTime = sampleFrames = 0;
    if (fps > 42) return;
    if (pixelRatio > 1.5) pixelRatio -= 0.5;
    else if (!thinned) {
      thinned = true;
      world.setGrassDensity(0.4);
    } else if (pixelRatio > 1) pixelRatio = 1;
    else if (composer) {
      composer.dispose();
      composer = null;
    } else return;
    resize();
  }
  addEventListener('resize', resize);
  resize();

  // Pick up where the last visit left off.
  const saved = loadProgress();
  if (saved) {
    rts.forEach((st, i) => {
      if (saved.fixed.includes(st.data.id)) quest.restore(i, 'fixed');
      else if (saved.carrying.includes(st.data.id)) quest.restore(i, 'carrying');
      if (!saved.seen.includes(st.data.id)) return;
      st.discovered = true;
      st.label.classList.add('done');
      st.beamMesh.visible = false;
      st.beam.uniforms.opacity.value = 0;
    });
    setNight(quest.fixedCount() / rts.length);
    ui.setProgress(rts.map((r) => r.discovered));
    syncJobs();
  }

  let last = performance.now();
  let elapsed = 0;
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const rawDt = (now - last) / 1000;
    const dt = Math.min(rawDt, 0.05);
    last = now;
    if (ui.classicOpen) return;
    if (document.visibilityState === 'visible') watchFrameRate(rawDt);
    elapsed += dt;
    step(dt, elapsed);
    avatarPass.enabled = avatar.visible;
    if (composer) composer.render(dt);
    else {
      renderer.render(scene, camera);
      if (avatar.visible) {
        renderer.autoClear = false;
        renderer.clearDepth();
        renderer.render(avatar.scene, avatar.camera);
        renderer.autoClear = true;
      }
    }
    if (state === 'play') labels.render(scene, camera);
  });
  document.body.classList.add('ready');
}
