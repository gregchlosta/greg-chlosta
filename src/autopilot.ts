import type { DriveInput, Rider } from './rider';
import { clamp, STATION_COUNT, type Collider } from './world';

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const SECTOR = (Math.PI * 2) / STATION_COUNT;
/** Line to follow around the valley: clear of the jumps inside it and the stops outside it. */
const LANE = 13.2;
/** Beyond this radius the stops themselves are in the way, except in the gaps between them. */
const OUTSIDE = 16.3;
/** Clear band behind the stops, just inside the fence. */
const BACK = 23;

/**
 * Finds its own way when someone taps a place instead of steering. Goes straight when it can,
 * otherwise follows the trail round and slips through the gap between two stops.
 */
export class Autopilot {
  time = 0;
  private backing = 0;
  private turn = 1;
  private bumps = 0;

  constructor(
    public x: number,
    public z: number,
    private readonly obstacles: Collider[],
  ) {}

  private clear(ax: number, az: number, bx: number, bz: number) {
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    for (const o of this.obstacles) {
      const ox = o.x - ax;
      const oz = o.z - az;
      const margin = o.r + 0.8;
      // Already brushing it: only a problem if we are heading further in.
      if (ox * ox + oz * oz < margin * margin && ox * dx + oz * dz <= 0) continue;
      const u = clamp((ox * dx + oz * dz) / len2, 0, 1);
      if (Math.hypot(ox - dx * u, oz - dz * u) < margin) return false;
    }
    return true;
  }

  private waypoint(px: number, pz: number): [number, number, boolean] {
    if (this.clear(px, pz, this.x, this.z)) return [this.x, this.z, true];
    const r = Math.hypot(px, pz);
    const a = Math.atan2(px, pz);
    const gap = (angle: number) => (Math.floor(angle / SECTOR) + 0.5) * SECTOR;
    const at = (angle: number, radius: number): [number, number, boolean] => [Math.sin(angle) * radius, Math.cos(angle) * radius, false];
    if (r > OUTSIDE) {
      const inward = at(a, LANE);
      if (this.clear(px, pz, inward[0], inward[1])) return inward;
      const mid = gap(a);
      if (Math.abs(wrapAngle(a - mid)) * r < 1.6) return at(mid, LANE);
      const behind = at(mid, Math.max(r, BACK));
      return this.clear(px, pz, behind[0], behind[1]) ? behind : at(a, BACK);
    }
    const targetR = Math.hypot(this.x, this.z);
    const targetA = Math.atan2(this.x, this.z);
    const goal = targetR > OUTSIDE ? gap(targetA) : targetA;
    const left = wrapAngle(goal - a);
    if (Math.abs(left) < 0.1) return targetR > OUTSIDE && r < LANE - 1.5 ? at(goal, LANE) : [this.x, this.z, true];
    return at(a + Math.sign(left) * Math.min(Math.abs(left), 0.42), LANE);
  }

  distance(rider: Rider) {
    return Math.hypot(this.x - rider.pos.x, this.z - rider.pos.z);
  }

  steer(rider: Rider, dt: number): DriveInput {
    this.time += dt;
    const [gx, gz, last] = this.waypoint(rider.pos.x, rider.pos.z);
    const dx = gx - rider.pos.x;
    const dz = gz - rider.pos.z;
    const diff = wrapAngle(Math.atan2(dx, dz) - rider.heading);
    const off = Math.abs(diff);
    if (rider.bumped) {
      // Back away from whatever it was, turning towards the route; if reversing hits something too, go forward.
      // Each try differs from the last, so a tight corner cannot trap it in a loop.
      this.bumps++;
      this.backing = this.backing > 0 ? 0 : 0.5 + (this.bumps % 4) * 0.25;
      this.turn = diff >= 0 === this.bumps % 5 < 3 ? 1 : -1;
    }
    if (this.backing > 0) {
      this.backing -= dt;
      return { throttle: -1, steer: this.turn, jump: false };
    }
    const cruise = last ? Math.min(rider.maxSpeed, Math.hypot(dx, dz) * 2.2 + 1) : 11;
    // Slow right down for a tight turn; the bike cannot pivot, and would only circle the target.
    const target = cruise * (off > 1.2 ? 0.28 : off > 0.5 ? 0.55 : 1);
    return { throttle: rider.speed < target ? 1 : -0.6, steer: clamp(-diff * 2.5, -1, 1), jump: false };
  }
}
