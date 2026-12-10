// Spring generator — portions adapted from Motion (MIT) © Motion B.V.
// (motion-dom animation/generators/spring.ts @ a0edfa4): analytic under/critical/overdamped
// closed forms, visualDuration/bounce mapping, rest thresholds, FollowAnimation-style retarget.
// Time-based: values are sampled at t (seconds since last retarget), never integrated per frame.
// NOTE: stringified into the page — functions reference each other only by these top-level names.

export interface Physics {
  stiffness?: number;
  damping?: number;
  mass?: number;
}

export interface Timed {
  /** Perceived duration in seconds. */
  visualDuration: number;
  /** 0 = critically damped, (0, 1) = bouncy, < 0 = overdamped. */
  bounce?: number;
}

export interface RestOpts {
  /** units/s; default 2 (0.01 when |to - from| < 5). */
  restSpeed?: number;
  /** units; default 0.5 (0.005 when |to - from| < 5). */
  restDelta?: number;
}

export type SpringOpts = (Physics | Timed) & RestOpts;

export interface ResolvedPhysics {
  k: number;
  c: number;
  m: number;
}

export function bounceToDampingRatio(bounce: number): number {
  return bounce < 0 ? 1 / Math.max(1 + bounce, 0.05) : Math.max(1 - bounce, 0.05);
}

/** Frequency correction so overdamped visualDuration springs still settle in ~visualDuration. */
export function overdampedFreqScale(zeta: number, T: number): number {
  if (zeta <= 1) return 1;
  const r = Math.sqrt(zeta * zeta - 1);
  const s = zeta - r;
  const f = zeta + r;
  const target = 2 * r * Math.exp(-T) * (1 + T);
  let x = T;
  for (let i = 0; i < 20; i++) {
    const g = f * Math.exp(-s * x) - s * Math.exp(-f * x) - target;
    const dg = f * s * (Math.exp(-f * x) - Math.exp(-s * x));
    if (!Number.isFinite(g) || !Number.isFinite(dg) || dg === 0) break;
    const next = x - g / dg;
    if (Math.abs(next - x) < 1e-10) {
      x = next;
      break;
    }
    x = next;
  }
  return x > 0 && Number.isFinite(x) ? x / T : 1;
}

/** Validate params (defaults 100/10/1) or derive them from visualDuration + bounce. */
export function resolvePhysics(o: SpringOpts = {}): ResolvedPhysics {
  const p = o as Physics & Partial<Timed>;
  const valid = (v: unknown, min0: boolean) => typeof v === 'number' && Number.isFinite(v) && (min0 ? v >= 0 : v > 0);
  const hasPhysics = valid(p.stiffness, false) || valid(p.damping, true) || valid(p.mass, false);
  if (!hasPhysics && valid(p.visualDuration, false)) {
    const zeta = bounceToDampingRatio(p.bounce ?? 0);
    const base = (2 * Math.PI) / 1.2;
    const w = ((2 * Math.PI) / (p.visualDuration! * 1.2)) * overdampedFreqScale(zeta, base);
    const k = w * w;
    return { k, c: 2 * zeta * Math.sqrt(k), m: 1 };
  }
  return {
    k: valid(p.stiffness, false) ? p.stiffness! : 100,
    c: valid(p.damping, true) ? p.damping! : 10,
    m: valid(p.mass, false) ? p.mass! : 1,
  };
}

export interface SpringGen {
  from: number;
  to: number;
  valueAt(t: number): number;
  velocityAt(t: number): number;
  done(t: number): boolean;
  /** Keep k/c/m; restart from (from, velocity) toward `to`. */
  retarget(to: number, from: number, velocity: number): void;
}

/** 1D spring generator; `t` in seconds since the last (re)start. */
export function createSpring(o: SpringOpts & { from: number; to: number; velocity?: number }): SpringGen {
  const { k, c, m } = resolvePhysics(o);
  const w0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  const decay = zeta * w0;
  let from = 0;
  let to = 0;
  let delta = 0;
  let u = 0;
  let restSpeed = 2;
  let restDelta = 0.5;
  // Coefficients per regime.
  let wd = 0;
  let A = 0;
  let C = 0;
  let S = 0;
  let F = 0;
  let slow = 0;
  let fast = 0;

  const gen: SpringGen = {
    from: 0,
    to: 0,
    valueAt(t) {
      if (zeta < 1) {
        const e = Math.exp(-decay * t);
        return to - e * (A * Math.sin(wd * t) + delta * Math.cos(wd * t));
      }
      if (zeta === 1) return to - Math.exp(-w0 * t) * (delta + C * t);
      return to - S * Math.exp(-slow * t) - F * Math.exp(-fast * t);
    },
    velocityAt(t) {
      if (zeta < 1) {
        const e = Math.exp(-decay * t);
        const sinC = decay * A + delta * wd;
        const cosC = decay * delta - A * wd;
        return e * (sinC * Math.sin(wd * t) + cosC * Math.cos(wd * t));
      }
      if (zeta === 1) return Math.exp(-w0 * t) * (w0 * C * t - u);
      return slow * S * Math.exp(-slow * t) + fast * F * Math.exp(-fast * t);
    },
    done(t) {
      return Math.abs(gen.velocityAt(t)) <= restSpeed && Math.abs(to - gen.valueAt(t)) <= restDelta;
    },
    retarget(nextTo, nextFrom, velocity) {
      from = nextFrom;
      to = nextTo;
      gen.from = from;
      gen.to = to;
      delta = to - from;
      u = -velocity; // Motion stores velocity negated
      const granular = Math.abs(delta) < 5;
      restSpeed = o.restSpeed ?? (granular ? 0.01 : 2);
      restDelta = o.restDelta ?? (granular ? 0.005 : 0.5);
      if (zeta < 1) {
        wd = w0 * Math.sqrt(1 - zeta * zeta);
        A = (u + decay * delta) / wd;
      } else if (zeta === 1) {
        C = u + w0 * delta;
      } else {
        wd = w0 * Math.sqrt(zeta * zeta - 1);
        slow = decay - wd;
        fast = decay + wd;
        const P = (u + decay * delta) / wd;
        S = (delta + P) / 2;
        F = (delta - P) / 2;
      }
    },
  };
  gen.retarget(o.to, o.from, o.velocity ?? 0);
  return gen;
}

export interface Follower {
  values: number[];
  velocities: number[];
  /** Lazy: applied on the next step (several calls per frame = one retarget). `undefined` keeps an axis. */
  setTarget(values: (number | undefined)[]): void;
  /** Sample at `now` (ms). Returns true when every axis is at rest (values snapped). */
  step(now: number): boolean;
  /** Teleport one axis (velocity 0). */
  jump(axis: number, value: number): void;
  readonly targets: number[];
}

/** N-dimensional follower: one spring per axis sharing k/c/m (exactly a vector spring). */
export function createFollower(initial: number[], o: SpringOpts = {}): Follower {
  const gens = initial.map((v) => createSpring({ ...o, from: v, to: v }));
  let start: number | null = null;
  let last = 0;
  let pending: (number | undefined)[] | null = null;
  const f: Follower = {
    values: [...initial],
    velocities: initial.map(() => 0),
    targets: [...initial],
    setTarget(values) {
      pending = values;
    },
    step(now) {
      if (start === null) start = now;
      last = now;
      let t = (now - start) / 1000;
      if (pending) {
        const next = pending;
        pending = null;
        gens.forEach((g, i) => {
          const to = next[i] ?? g.to;
          g.retarget(to, g.valueAt(t), g.velocityAt(t));
          f.targets[i] = to;
        });
        start = now;
        t = 0;
      }
      let rest = true;
      gens.forEach((g, i) => {
        if (g.done(t)) {
          f.values[i] = g.to;
          f.velocities[i] = 0;
        } else {
          rest = false;
          f.values[i] = g.valueAt(t);
          f.velocities[i] = g.velocityAt(t);
        }
      });
      if (rest) {
        // Re-anchor at rest so a later retarget starts from exactly the target.
        gens.forEach((g) => g.retarget(g.to, g.to, 0));
        start = now;
      }
      return rest;
    },
    jump(axis, value) {
      // Re-anchor every axis at the last sample time so the clock can restart there.
      const tl = start === null ? 0 : (last - start) / 1000;
      gens.forEach((g, i) => {
        if (i === axis) g.retarget(value, value, 0);
        else g.retarget(g.to, g.valueAt(tl), g.velocityAt(tl));
      });
      if (start !== null) start = last;
      f.values[axis] = value;
      f.velocities[axis] = 0;
      f.targets[axis] = value;
    },
  };
  return f;
}

/** 2D follower (cursor): reference API shape. */
export function createSpring2D(o: SpringOpts & { x: number; y: number }) {
  const f = createFollower([o.x, o.y], o);
  return {
    setTarget: (x: number, y: number) => f.setTarget([x, y]),
    step(now: number) {
      const done = f.step(now);
      return { x: f.values[0]!, y: f.values[1]!, vx: f.velocities[0]!, vy: f.velocities[1]!, done };
    },
    jump(x: number, y: number) {
      f.jump(0, x);
      f.jump(1, y);
    },
  };
}
