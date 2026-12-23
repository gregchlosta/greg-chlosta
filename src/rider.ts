import * as THREE from 'three';
import { clamp, type Collider } from './world';

export interface DriveInput {
  throttle: number;
  steer: number;
  jump: boolean;
}

/** Arcade bike physics: heading + speed on a flat plane, with a hop and the odd ramp. */
export class Rider {
  readonly maxSpeed = 13;
  speed = 0;
  steerSmooth = 0;
  y = 0;
  vy = 0;
  grounded = true;
  /** 1 right after landing, decays to 0 — drives the suspension squash. */
  landing = 0;
  bumped = false;
  /** Rise over run of whatever the bike stands on, along its heading. */
  slope = 0;
  /** Vertical speed gained from riding uphill; becomes the launch off a lip. */
  private climb = 0;

  constructor(
    readonly pos: THREE.Vector3,
    public heading: number,
  ) {}

  /** Back to a standstill at the given spot. */
  reset(x: number, z: number, heading: number) {
    this.pos.set(x, 0, z);
    this.heading = heading;
    this.speed = this.steerSmooth = this.y = this.vy = this.landing = this.slope = this.climb = 0;
    this.grounded = true;
    this.bumped = false;
  }

  update(dt: number, input: DriveInput, colliders: Collider[], radius: number, groundAt: (x: number, z: number) => number) {
    const fromX = this.pos.x;
    const fromZ = this.pos.z;
    const { throttle, steer } = input;
    const control = this.grounded ? 1 : 0.35;

    if (throttle > 0) this.speed += (this.speed < 0 ? 26 : 15) * throttle * control * dt;
    else if (throttle < 0) this.speed -= (this.speed > 0 ? 26 : 9) * -throttle * control * dt;
    else this.speed -= this.speed * Math.min(1, 1.5 * dt);
    this.speed = clamp(this.speed, -5, this.maxSpeed);
    if (throttle === 0 && Math.abs(this.speed) < 0.05) this.speed = 0;

    this.steerSmooth += (steer - this.steerSmooth) * Math.min(1, dt * 8);
    const grip = clamp(Math.abs(this.speed) / 3, 0, 1) * (1 - 0.3 * (Math.abs(this.speed) / this.maxSpeed));
    this.heading -= this.steerSmooth * 2.4 * grip * Math.sign(this.speed) * dt;

    this.pos.x += Math.sin(this.heading) * this.speed * dt;
    this.pos.z += Math.cos(this.heading) * this.speed * dt;

    this.bumped = false;
    for (const c of colliders) {
      const dx = this.pos.x - c.x;
      const dz = this.pos.z - c.z;
      const d = Math.hypot(dx, dz);
      const min = c.r + 0.55;
      if (d < min && d > 1e-4) {
        const nx = dx / d;
        const nz = dz / d;
        this.pos.x = c.x + nx * min;
        this.pos.z = c.z + nz * min;
        const into = Math.sin(this.heading) * nx + Math.cos(this.heading) * nz;
        if (into * this.speed < 0) {
          this.speed *= 0.55;
          this.bumped = true;
        }
      }
    }

    const r = Math.hypot(this.pos.x, this.pos.z);
    if (r > radius) {
      this.pos.x *= radius / r;
      this.pos.z *= radius / r;
      const outward = (Math.sin(this.heading) * this.pos.x + Math.cos(this.heading) * this.pos.z) / radius;
      if (outward * this.speed > 0) this.speed *= 0.6;
    }

    // Riding into the back or side of a jump is a wall, not a slope.
    let ground = groundAt(this.pos.x, this.pos.z);
    if (ground > this.y + 0.42) {
      this.pos.x = fromX;
      this.pos.z = fromZ;
      this.speed *= -0.25;
      this.bumped = true;
      ground = groundAt(fromX, fromZ);
    }

    if (input.jump && this.grounded) {
      this.vy = 7.2 + Math.max(0, this.climb) * 0.6;
      this.grounded = false;
    } else if (this.grounded) {
      if (ground < this.y - 0.16) {
        // The ground fell away: keep the upward speed the slope gave us.
        this.vy = Math.max(0, this.climb);
        this.grounded = false;
      } else {
        this.climb = dt > 0 ? clamp((ground - this.y) / dt, -8, 7.5) : 0;
        this.y = ground;
      }
    }
    if (!this.grounded) {
      this.vy -= 24 * dt;
      this.y += this.vy * dt;
      if (this.y <= ground) {
        this.y = ground;
        this.vy = 0;
        this.climb = 0;
        this.grounded = true;
        this.landing = 1;
      }
    }
    const reach = 0.5;
    this.slope = this.grounded
      ? (groundAt(this.pos.x + Math.sin(this.heading) * reach, this.pos.z + Math.cos(this.heading) * reach) - groundAt(this.pos.x - Math.sin(this.heading) * reach, this.pos.z - Math.cos(this.heading) * reach)) / (reach * 2)
      : 0;
    this.landing = Math.max(0, this.landing - dt * 4);
  }
}
