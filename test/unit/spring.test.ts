import { describe, expect, test } from 'bun:test';
import { createFollower, createSpring, createSpring2D, resolvePhysics } from '../../src/spring.ts';
import { CSS_EASE, cubicBezier } from '../../src/easing.ts';
import { arcPoint, cameraTransform, fitScale, windowFor, windowTransform, zoomPath, zoomTransform } from '../../src/geometry.ts';

const k = 100;
const m = 1;
const cases = { under: 2 * 0.5 * Math.sqrt(k * m), critical: 2 * Math.sqrt(k * m), over: 2 * 2 * Math.sqrt(k * m) };

describe('spring (Motion port)', () => {
  test('1. x(0) = from and v(0) = v0 in all three regimes', () => {
    for (const c of Object.values(cases)) {
      const s = createSpring({ stiffness: k, damping: c, mass: m, from: 10, to: 110, velocity: 37 });
      expect(s.valueAt(0)).toBeCloseTo(10, 9);
      expect(s.velocityAt(0)).toBeCloseTo(37, 9);
    }
  });

  test('2. velocityAt matches the finite difference of valueAt', () => {
    const h = 1e-5;
    for (const c of Object.values(cases)) {
      const s = createSpring({ stiffness: k, damping: c, mass: m, from: 0, to: 100, velocity: -20 });
      for (const t of [0.01, 0.1, 0.33, 0.8, 1.5]) {
        const fd = (s.valueAt(t + h) - s.valueAt(t - h)) / (2 * h);
        expect(s.velocityAt(t)).toBeCloseTo(fd, 2);
      }
    }
  });

  test('3. converges to the target; follower snaps exactly when done', () => {
    for (const c of Object.values(cases)) {
      const s = createSpring({ stiffness: k, damping: c, from: 0, to: 100 });
      expect(s.valueAt(10)).toBeCloseTo(100, 3);
      expect(s.done(10)).toBe(true);
    }
    const f = createFollower([0], { stiffness: k, damping: cases.critical });
    f.setTarget([100]);
    let now = 0;
    while (!f.step(now)) now += 16;
    expect(f.values[0]).toBe(100);
  });

  test('4. bounce overshoots; critical/overdamped (v0 = 0) are monotonic, no overshoot', () => {
    const sample = (s: ReturnType<typeof createSpring>) => Array.from({ length: 300 }, (_, i) => s.valueAt(i / 100));
    const bouncy = sample(createSpring({ visualDuration: 0.4, bounce: 0.3, from: 0, to: 100 }));
    expect(Math.max(...bouncy)).toBeGreaterThan(100);
    for (const c of [cases.critical, cases.over]) {
      const v = sample(createSpring({ stiffness: k, damping: c, from: 0, to: 100 }));
      expect(Math.max(...v)).toBeLessThanOrEqual(100);
      for (let i = 1; i < v.length; i++) expect(v[i]!).toBeGreaterThanOrEqual(v[i - 1]! - 1e-9);
    }
  });

  test('5. rest thresholds: granular below |Δ| 5, overridable', () => {
    const granular = createSpring({ visualDuration: 0.3, from: 1, to: 2 });
    const px = createSpring({ visualDuration: 0.3, from: 0, to: 100 });
    const t = (s: ReturnType<typeof createSpring>) => {
      let x = 0;
      while (!s.done(x)) x += 0.001;
      return x;
    };
    // Granular stops only when within 0.005 (vs 0.5 px): relatively much tighter.
    expect(Math.abs(granular.to - granular.valueAt(t(granular)))).toBeLessThanOrEqual(0.005);
    expect(Math.abs(px.to - px.valueAt(t(px)))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(px.to - px.valueAt(t(px)))).toBeGreaterThan(0.005);
    const loose = createSpring({ visualDuration: 0.3, from: 0, to: 100, restDelta: 20, restSpeed: 1e9 });
    expect(t(loose)).toBeLessThan(t(px));
  });

  test('6. visualDuration mapping', () => {
    const p = resolvePhysics({ visualDuration: 0.5, bounce: 0 });
    expect(p.k).toBeCloseTo(Math.pow((2 * Math.PI) / (1.2 * 0.5), 2), 9);
    expect(p.c / (2 * Math.sqrt(p.k * p.m))).toBe(1);
    expect(resolvePhysics({ visualDuration: 0.5, bounce: 0.3 }).k).toBeCloseTo(p.k, 9);
    const over = resolvePhysics({ visualDuration: 0.5, bounce: -0.5 });
    expect(over.c / (2 * Math.sqrt(over.k))).toBeGreaterThan(1);
    expect(Number.isFinite(over.k) && Number.isFinite(over.c)).toBe(true);
  });

  test('7. invalid input falls back to 100/10/1; damping 0 never rests', () => {
    expect(resolvePhysics({ stiffness: -1, mass: Number.NaN, damping: Infinity })).toEqual({ k: 100, c: 10, m: 1 });
    const undamped = createSpring({ stiffness: 100, damping: 0, from: 0, to: 100 });
    for (const t of [1, 5, 20]) expect(undamped.done(t)).toBe(false);
  });

  test('8. retarget mid-flight: position and velocity continuous', () => {
    const f = createFollower([0], { visualDuration: 0.4 });
    f.setTarget([100]);
    for (let now = 0; now <= 160; now += 16) f.step(now);
    const [x0, v0] = [f.values[0]!, f.velocities[0]!];
    f.setTarget([-100]);
    f.step(160); // same instant: retarget only
    expect(f.values[0]).toBeCloseTo(x0, 9);
    expect(f.velocities[0]).toBeCloseTo(v0, 9);
  });

  test('9. several setTarget calls in one frame = one retarget to the last target', () => {
    const a = createFollower([0], { visualDuration: 0.3 });
    const b = createFollower([0], { visualDuration: 0.3 });
    a.step(0);
    b.step(0);
    a.setTarget([50]);
    a.setTarget([80]);
    a.setTarget([30]);
    b.setTarget([30]);
    for (let now = 16; now < 400; now += 16) {
      a.step(now);
      b.step(now);
      expect(a.values[0]).toBe(b.values[0]!);
    }
    expect(a.targets[0]).toBe(30);
  });

  test('10. 2D: from rest moves in a straight line; done only when both axes rest', () => {
    const s = createSpring2D({ x: 0, y: 0, visualDuration: 0.4 });
    s.step(0);
    s.setTarget(300, 100);
    let r = s.step(0);
    for (let now = 16; !r.done; now += 16) {
      r = s.step(now);
      // Straight until an axis enters its rest band (per-axis rest, as in Motion).
      if (r.x > 1 && 300 - r.x > 0.5 && 100 - r.y > 0.5) expect(r.y / r.x).toBeCloseTo(1 / 3, 6);
      if (!r.done) expect(Math.abs(r.x - 300) > 0.5 || Math.abs(r.y - 100) > 0.5 || Math.hypot(r.vx, r.vy) > 0).toBe(true);
    }
    expect([r.x, r.y]).toEqual([300, 100]);
  });

  test('11. deterministic across sample rates (30/60/240 Hz)', () => {
    const at = (hz: number) => {
      const f = createFollower([0, 0], { stiffness: 500, damping: 25 });
      f.setTarget([200, -80]);
      f.step(0);
      for (let i = 1; i * (1000 / hz) <= 500; i++) f.step(i * (1000 / hz));
      f.step(500);
      return [...f.values];
    };
    const ref = at(60);
    for (const hz of [30, 240]) {
      const v = at(hz);
      expect(v[0]).toBeCloseTo(ref[0]!, 6);
      expect(v[1]).toBeCloseTo(ref[1]!, 6);
    }
  });

  test('12. cubicBezier: endpoints, CSS ease, linear shortcut', () => {
    const ease = cubicBezier(...CSS_EASE);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    // Reference values for CSS `ease`.
    expect(Math.abs(ease(0.25) - 0.40851)).toBeLessThan(1e-4);
    expect(Math.abs(ease(0.5) - 0.80240)).toBeLessThan(1e-4);
    const lin = cubicBezier(0.3, 0.3, 0.7, 0.7);
    expect(lin(0.37)).toBe(0.37);
  });

  test('13. retargeted every frame (ghost cursor chasing a moving target): no NaN, no drift', () => {
    const f = createFollower([0, 0], { visualDuration: 0.5, bounce: 0.12, restDelta: 0.5, restSpeed: 12 });
    let now = 0;
    for (; now < 3000; now += 16.7) {
      const tx = Math.min(now, 1500) / 5; // target moves for 1.5 s, then stops at 300
      f.setTarget([tx, tx / 2]);
      f.step(now);
      expect(Number.isFinite(f.values[0]!) && Number.isFinite(f.values[1]!)).toBe(true);
    }
    expect(f.step(now)).toBe(true);
    expect(f.values).toEqual([300, 150]);
  });
});

describe('arc path', () => {
  const a = { x: 0, y: 0 };
  const b = { x: 400, y: 0 };
  test('no offset at the ends, max sideways bow in the middle, capped', () => {
    expect(arcPoint(a, b, a)).toEqual({ x: 0, y: 0 });
    expect(arcPoint(a, b, b)).toEqual({ x: 400, y: 0 });
    const mid = arcPoint(a, b, { x: 200, y: 0 });
    expect(mid.x).toBeCloseTo(200);
    expect(Math.abs(mid.y)).toBeCloseTo(400 * 0.12);
    expect(Math.abs(arcPoint(a, { x: 5000, y: 0 }, { x: 2500, y: 0 }).y)).toBe(90);
  });
});

describe('camera', () => {
  const vp = { width: 1000, height: 800 };
  test('cameraTransform matches zoomTransform for the same centre', () => {
    const t = { x: 450, y: 380, width: 100, height: 40 };
    expect(cameraTransform({ x: 500, y: 400 }, { x: 8, y: -40 }, vp, 2)).toEqual(zoomTransform(t, { x: 8, y: -40 }, vp, 2));
  });
  test('scale 1 is identity regardless of focus', () => {
    const z = cameraTransform({ x: 10, y: 790 }, { x: 0, y: 0 }, vp, 1);
    expect([z.tx, z.ty, z.scale]).toEqual([0, 0, 1]);
  });
  test('fitScale keeps big targets on screen', () => {
    expect(fitScale({ x: 0, y: 0, width: 600, height: 100 }, vp, 3)).toBeCloseTo(1.5);
    expect(fitScale({ x: 0, y: 0, width: 50, height: 50 }, vp, 2)).toBe(2);
    expect(fitScale({ x: 0, y: 0, width: 5000, height: 50 }, vp, 2)).toBe(1);
  });
});

describe('zoom path (fixed-point camera)', () => {
  const vp = { width: 1280, height: 800 };
  const u0 = { x: 0, y: 0 };
  const s1 = 1.8;
  const u1 = windowFor({ x: 409, y: 278 }, vp, s1);
  const path = zoomPath(1, u0, s1, u1);
  const steps = Array.from({ length: 101 }, (_, i) => 1 + ((s1 - 1) * i) / 100);

  test('hits both windows exactly', () => {
    expect(path(1).x).toBeCloseTo(0, 9);
    expect(path(1).y).toBeCloseTo(0, 9);
    expect(path(s1).x).toBeCloseTo(u1.x, 9);
    expect(path(s1).y).toBeCloseTo(u1.y, 9);
  });

  test('window is monotonic and always inside the viewport (no clamp kinks)', () => {
    let prev = path(1);
    for (const s of steps) {
      const u = path(s);
      expect(u.x).toBeGreaterThanOrEqual(prev.x - 1e-9);
      expect(u.y).toBeGreaterThanOrEqual(prev.y - 1e-9);
      expect(u.x).toBeGreaterThanOrEqual(-1e-9);
      expect(u.x).toBeLessThanOrEqual(vp.width - vp.width / s + 1e-9);
      expect(u.y).toBeLessThanOrEqual(vp.height - vp.height / s + 1e-9);
      prev = u;
    }
  });

  test('pure scale about one fixed point: every point moves radially, target moves smoothly', () => {
    const o = { x: 0, y: 0 };
    const screen = (p: { x: number; y: number }, s: number) => {
      const z = windowTransform(path(s), o, s);
      return { x: z.tx + s * p.x, y: z.ty + s * p.y };
    };
    // Target screen speed per equal scale step must change gradually (old clamp: sudden stop).
    const target = { x: 409, y: 278 };
    const pos = steps.map((s) => screen(target, s));
    const sp = pos.slice(1).map((p, i) => Math.hypot(p.x - pos[i]!.x, p.y - pos[i]!.y));
    for (let i = 1; i < sp.length; i++) expect(Math.abs(sp[i]! - sp[i - 1]!)).toBeLessThan(0.05);
  });

  test('windowFor clamps to the viewport', () => {
    expect(windowFor({ x: 0, y: 0 }, vp, 2)).toEqual({ x: 0, y: 0 });
    expect(windowFor({ x: 1280, y: 800 }, vp, 2)).toEqual({ x: 640, y: 400 });
    expect(windowFor({ x: 640, y: 400 }, vp, 1)).toEqual({ x: 0, y: 0 });
  });
});
