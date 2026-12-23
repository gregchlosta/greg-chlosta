import { stations, type StationKind } from './content';

// How far a visitor got, kept in their own browser so a reload does not break everything again.

const KEY = 'progress';

export interface Progress {
  fixed: StationKind[];
  carrying: StationKind[];
  seen: StationKind[];
}

/** Null when there is nothing worth continuing. Stops that no longer exist are dropped. */
export function loadProgress(): Progress | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Record<keyof Progress, unknown>> | null;
    if (!saved) return null;
    const known = (list: unknown) => stations.map((s) => s.id).filter((id) => Array.isArray(list) && list.includes(id));
    const fixed = known(saved.fixed);
    const carrying = known(saved.carrying).filter((id) => !fixed.includes(id));
    const seen = known(saved.seen);
    return fixed.length + carrying.length + seen.length ? { fixed, carrying, seen } : null;
  } catch {
    return null; // storage blocked, or not ours
  }
}

export function saveProgress(p: Progress) {
  try {
    if (p.fixed.length + p.carrying.length + p.seen.length) localStorage.setItem(KEY, JSON.stringify(p));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: the game still works, it just forgets */
  }
}
