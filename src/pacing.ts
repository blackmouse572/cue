import type { Pacing } from './schema.ts';

/** Default timings (ms) tuned for humans watching at speed 1. */
export const DEFAULT_PACING: Pacing = {
  move: 650,
  preClick: 220,
  postClick: 380,
  type: 65,
  zoom: 750,
  scroll: 650,
  step: 450,
  note: 1800,
};

export const DEFAULT_ZOOM = 1.8;

/** Merge overrides and divide by `speed` (2 = twice as fast). */
export function resolvePacing(speed = 1, overrides: Partial<Pacing> = {}): Pacing {
  if (!(speed > 0)) throw new Error(`speed must be > 0, got ${speed}`);
  const out = { ...DEFAULT_PACING, ...overrides };
  for (const k of Object.keys(out) as (keyof Pacing)[]) out[k] = Math.round(out[k] / speed);
  return out;
}

/** `zoom` step option → scale, or undefined for no zoom. */
export function zoomScale(zoom: number | boolean | undefined): number | undefined {
  if (zoom === undefined || zoom === false) return undefined;
  if (zoom === true) return DEFAULT_ZOOM;
  return zoom > 1 ? zoom : undefined;
}
