import * as THREE from 'three';
import { stations } from './content';
import { beamMaterial, type Particles } from './effects';
import { buildPart, buildRamp, rampProfile, type RampShape } from './models';
import type { Rider } from './rider';
import { STATION_COUNT, type Collider } from './world';

// The game: everything in the valley is broken, the missing parts are scattered around the meadow,
// and bringing one back to its stop repairs it.

export type JobState = 'broken' | 'carrying' | 'fixing' | 'fixed';

interface Ramp extends RampShape {
  x: number;
  z: number;
  heading: number;
  open: boolean;
  boards: THREE.Group;
  /** 0–1 while the boards are being laid. */
  built: number;
}

interface Part {
  station: number;
  model: THREE.Group;
  home: THREE.Vector3;
  aura: THREE.Group;
  beam: THREE.ShaderMaterial;
  state: JobState;
  repair: number;
  from: THREE.Vector3;
}

const SECTOR = (Math.PI * 2) / STATION_COUNT;
/** Direction that runs out midway between stop `k` and the next one. */
const between = (k: number) => (k + 0.5) * SECTOR;
const polar = (angle: number, r: number, y = 0) => new THREE.Vector3(Math.sin(angle) * r, y, Math.cos(angle) * r);

/** Where each part waits. `air` ones hang past the lip of a jump and need a leap or a hop. */
const HIDING: Record<(typeof stations)[number]['id'], { sector: number; r: number; air?: boolean }> = {
  home: { sector: 0, r: 9.6 },
  moto: { sector: 1, r: 12.4, air: true },
  ai: { sector: 2, r: 22 },
  calgary: { sector: 3, r: 12.4, air: true },
  code: { sector: 4, r: 21.5 },
  contact: { sector: 5, r: 22 },
  garage: { sector: 6, r: 12.4, air: true },
  trail: { sector: 7, r: 21.5 },
};
const RAMP: RampShape = { length: 3.1, width: 1.9, height: 1.15 };
const RAMP_START = 6;
/** The jump that only exists once the trail crew has its planks back. */
const TRAIL_RAMP = { sector: 4, length: 3.6, width: 2.3, height: 1.6 };
const AIR_HEIGHT = 2.1;
const REPAIR_DELAY = 1;
const FLIGHT = 0.75;
const REPAIR_TIME = 1.5;

export interface QuestEvents {
  picked(station: number, carried: number): void;
  /** The part is in and the repair animation starts. */
  repairing(station: number): void;
  fixed(station: number, count: number): void;
}

export function createQuest(scene: THREE.Scene, bike: THREE.Object3D, props: THREE.Object3D[], particles: Particles, events: QuestEvents) {
  // --- Jumps ---------------------------------------------------------------------
  const ramps: Ramp[] = [];
  const addRamp = (sector: number, shape: RampShape, open: boolean) => {
    const heading = between(sector);
    const at = polar(heading, RAMP_START);
    const { group, boards } = buildRamp(shape);
    group.position.copy(at);
    group.rotation.y = heading;
    scene.add(group);
    boards.visible = open;
    ramps.push({ ...shape, x: at.x, z: at.z, heading, open, boards, built: open ? 1 : 0 });
    return ramps[ramps.length - 1];
  };
  for (const { sector, air } of Object.values(HIDING)) if (air) addRamp(sector, RAMP, true);
  const trailRamp = addRamp(TRAIL_RAMP.sector, TRAIL_RAMP, false);

  /** Height of whatever the wheels stand on. */
  function groundAt(x: number, z: number) {
    let y = 0;
    for (const r of ramps) {
      if (!r.open) continue;
      const dx = x - r.x;
      const dz = z - r.z;
      const along = dx * Math.sin(r.heading) + dz * Math.cos(r.heading);
      const across = dx * Math.cos(r.heading) - dz * Math.sin(r.heading);
      if (along > 0 && along < r.length && Math.abs(across) < r.width / 2 + 0.1) y = Math.max(y, rampProfile(along / r.length, r.height));
    }
    return y;
  }

  // --- Parts -----------------------------------------------------------------------
  const ringGeo = new THREE.RingGeometry(0.66, 0.76, 48).rotateX(-Math.PI / 2);
  const beamGeo = new THREE.CylinderGeometry(0.72, 0.72, 7, 40, 1, true).translate(0, 3.5, 0);
  const parts: Part[] = stations.map((s, station) => {
    const spot = HIDING[s.id];
    const home = polar(between(spot.sector), spot.r, spot.air ? AIR_HEIGHT : 0.75);
    const model = buildPart(s.id);
    const aura = new THREE.Group();
    aura.position.set(home.x, 0.05, home.z);
    const color = new THREE.Color(s.color);
    const beam = beamMaterial(color, 1.3);
    aura.add(new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(1.6), toneMapped: false })), new THREE.Mesh(beamGeo, beam));
    model.position.copy(home);
    model.scale.setScalar(1.3);
    scene.add(aura, model);
    return { station, model, home, aura, beam, state: 'broken', repair: 0, from: new THREE.Vector3() };
  });
  const bug = parts[stations.findIndex((s) => s.id === 'code')];

  /** Collected parts ride along in an ever taller, wobblier stack behind the rider. */
  const rack = new THREE.Group();
  rack.position.set(0, 1.42, -0.98);
  bike.add(rack);
  const cargo: Part[] = [];
  let sway = 0;
  let swayV = 0;
  /** Parts on their way from the bike to a stop; riding off early does not stop the delivery. */
  let deliveries: { part: Part; wait: number }[] = [];
  const target = new THREE.Vector3();

  function pick(p: Part) {
    p.state = 'carrying';
    p.aura.visible = false;
    p.model.visible = true;
    cargo.push(p);
    rack.attach(p.model);
    p.model.rotation.set(0, 0, 0);
    particles.emit(p.home, stations[p.station].color, 26, { speed: 4, up: 5, gravity: 12, life: 0.9, size: 0.1 });
    events.picked(p.station, cargo.length);
  }

  return {
    groundAt,
    /** Keep grass out from under the jumps. */
    clearings: ramps.flatMap((r) =>
      [0.15, 0.5, 0.85].map((u): Collider => ({ x: r.x + Math.sin(r.heading) * r.length * u, z: r.z + Math.cos(r.heading) * r.length * u, r: r.width * 0.62 })),
    ),
    state: (station: number) => parts[station].state,
    /** 0 broken … 1 fixed, for the stop's own animation. */
    condition: (station: number) => parts[station].repair,
    fixedCount: () => parts.filter((p) => p.state === 'fixed').length,
    carrying: () => cargo.map((p) => p.station),
    /** Where the part is right now (the bug does not sit still), and whether it takes a jump. */
    locate: (station: number) => ({ at: parts[station].model.position, air: parts[station].home.y > 1 }),
    /** Puts a part and its stop straight into a state, without the show: for saved games and starting over. */
    restore(station: number, state: 'broken' | 'carrying' | 'fixed') {
      const p = parts[station];
      const fixed = state === 'fixed';
      deliveries = deliveries.filter((d) => d.part !== p);
      if (cargo.includes(p)) cargo.splice(cargo.indexOf(p), 1);
      p.state = state;
      p.repair = fixed ? 1 : 0;
      p.aura.visible = state === 'broken';
      p.model.visible = !fixed;
      p.model.rotation.set(0, 0, 0);
      if (state === 'carrying') {
        rack.add(p.model);
        p.model.position.set(0, 0.12 + cargo.length * 0.32, 0);
        p.model.scale.setScalar(0.5);
        cargo.push(p);
      } else {
        scene.add(p.model);
        p.model.position.copy(p.home);
        p.model.scale.setScalar(1.3);
      }
      if (stations[station].id === 'trail') {
        trailRamp.boards.visible = trailRamp.open = fixed;
        trailRamp.built = fixed ? 1 : 0;
        trailRamp.boards.position.y = 0;
      }
    },
    /** Called on pulling up at a stop: hands the part over if it is on board. */
    arrive(station: number) {
      const p = parts[station];
      if (p.state !== 'carrying') return;
      p.state = 'fixing';
      deliveries.push({ part: p, wait: REPAIR_DELAY });
    },
    update(dt: number, t: number, rider: Rider, playing: boolean, eye?: THREE.Vector3) {
      for (const p of parts) {
        if (p.state === 'broken') {
          if (p === bug) {
            // The bug scuttles in circles, stopping now and then to look around.
            const a = t * 0.55 + Math.sin(t * 0.9) * 0.6;
            const speed = 0.55 + Math.cos(t * 0.9) * 0.54;
            p.model.position.set(p.home.x + Math.sin(a) * 1.3, 0.26 + Math.abs(Math.sin(t * 13)) * 0.05 * speed, p.home.z + Math.cos(a) * 1.3);
            p.model.rotation.set(0, a + Math.PI / 2, Math.sin(t * 13) * 0.07 * speed);
            p.aura.position.set(p.model.position.x, 0.05, p.model.position.z);
          } else {
            p.model.position.y = p.home.y + Math.sin(t * 2 + p.station) * 0.12;
            p.model.rotation.set(0.25, t * 1.3 + p.station, 0.1);
          }
          p.beam.uniforms.time.value = t;
          // Never let a floating part block the view of a stop.
          p.model.visible = p.aura.visible = !eye || Math.hypot(eye.x - p.home.x, eye.z - p.home.z) > 4.5;
          const flat = Math.hypot(rider.pos.x - p.model.position.x, rider.pos.z - p.model.position.z);
          const high = p.home.y > 1;
          if (playing && flat < (high ? 1.7 : 1.35) && (!high || rider.y > 0.65)) pick(p);
        } else if (p.state === 'fixing' && !deliveries.some((d) => d.part === p)) {
          if (p.repair === 0) {
            p.repair = 1e-3;
            events.repairing(p.station);
          }
          p.repair = Math.min(1, p.repair + dt / REPAIR_TIME);
          if (p.repair === 1) {
            p.state = 'fixed';
            particles.emit(props[p.station].position.clone().setY(1.6), stations[p.station].color, 60, { speed: 7, up: 10, gravity: 14, life: 1.4, size: 0.13 });
            if (stations[p.station].id === 'trail') trailRamp.boards.visible = true;
            events.fixed(p.station, parts.filter((q) => q.state === 'fixed').length);
          }
        }
      }

      // Hand-over: the part leaves the stack and arcs across to the stop.
      for (const d of deliveries) {
        const { part } = d;
        const before = d.wait;
        d.wait -= dt;
        if (d.wait > 0) continue;
        if (before > 0) {
          cargo.splice(cargo.indexOf(part), 1);
          scene.attach(part.model);
          part.from.copy(part.model.position);
        }
        const u = Math.min(1, -d.wait / FLIGHT);
        target.copy(props[part.station].position).setY(1.3);
        part.model.position.lerpVectors(part.from, target, u * u * (3 - 2 * u));
        part.model.position.y += Math.sin(u * Math.PI) * 1.6;
        part.model.rotation.y += dt * 9;
        part.model.scale.setScalar(0.5 + Math.sin(u * Math.PI) * 0.5);
        part.model.visible = u < 1;
      }
      deliveries = deliveries.filter((d) => d.wait > -FLIGHT);

      if (trailRamp.boards.visible && trailRamp.built < 1) {
        trailRamp.built = Math.min(1, trailRamp.built + dt);
        trailRamp.boards.position.y = (1 - trailRamp.built) ** 2 * 3;
        trailRamp.open = trailRamp.built === 1;
      }

      // The stack leans out of corners and flops when the bike lands.
      swayV += (rider.steerSmooth * rider.speed * 0.9 - sway * 60 - swayV * 5 + Math.sin(t * 17) * rider.landing * 40) * dt;
      sway += swayV * dt;
      cargo.forEach((p, i) => {
        const bend = sway * (0.35 + i * 0.3);
        target.set(-Math.sin(bend) * (0.1 + i * 0.3), 0.12 + i * 0.32, 0);
        p.model.position.lerp(target, 1 - Math.exp(-9 * dt));
        p.model.rotation.set(0, i * 0.5, bend * 0.6);
        p.model.scale.setScalar(THREE.MathUtils.lerp(p.model.scale.x, 0.5, 1 - Math.exp(-9 * dt)));
      });
    },
  };
}

export type Quest = ReturnType<typeof createQuest>;
