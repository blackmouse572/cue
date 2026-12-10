// NOTE: stringified into the page (overlay helper) — self-contained, no imports.

export interface KeepAliveOpts {
  /** Continuous camera motion (ms) after which Chrome's capture may lock onto full-frame damage. */
  lockMs?: number;
  /** Keep ticking this long (ms) after the last cue animation. */
  tailMs?: number;
  /** A pause longer than this (ms) between camera frames starts a new motion. */
  gapMs?: number;
  /** Stay armed this long (ms) after the tail: the lock outlives the last full-frame repaint by ~250ms. */
  releaseMs?: number;
}

export interface KeepAlive {
  readonly armed: boolean;
  /** A camera frame (full-viewport repaint) was drawn at `now`. */
  camera(now: number): void;
  /** Per display frame: true when the keep-alive should repaint this frame (disarms when idle long enough). */
  frame(now: number, animating: boolean): boolean;
}

/**
 * Screencast capture keep-alive scope. After ~1s of full-frame repaints (a zoom) Chrome's capture
 * locks onto them and drops smaller updates (cursor, note) for ~250ms. A pixel-invisible full-frame
 * repaint each frame keeps those frames captured. It only runs after a long camera motion and
 * while cue animates (+tailMs): ticking ≥1s on its own would create the same lock. Once it stops,
 * it stays armed for releaseMs so an animation starting while the lock fades still ticks.
 */
export function createKeepAlive(o: KeepAliveOpts = {}): KeepAlive {
  const lockMs = o.lockMs ?? 600;
  const tailMs = o.tailMs ?? 400;
  const gapMs = o.gapMs ?? 100;
  const releaseMs = o.releaseMs ?? 300;
  let camStart = -Infinity;
  let camLast = -Infinity;
  let armed = false;
  let lastActive = -Infinity;
  return {
    get armed() {
      return armed;
    },
    camera(now) {
      if (now - camLast > gapMs) camStart = now;
      camLast = now;
      if (now - camStart >= lockMs) armed = true;
      if (armed) lastActive = now;
    },
    frame(now, animating) {
      if (!armed) return false;
      if (animating) lastActive = now;
      const idle = now - lastActive;
      if (idle > tailMs + releaseMs) armed = false;
      return idle <= tailMs;
    },
  };
}
