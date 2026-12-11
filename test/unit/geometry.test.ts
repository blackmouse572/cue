import { describe, expect, test } from 'bun:test';
import { applyZoom, glideDuration, inWindow, placeCallout, splitTravel, travelBow, travelPoint, windowError, zoomPath, zoomTransform } from '../../src/geometry.ts';
import { createFollower } from '../../src/spring.ts';

const vp = { width: 1000, height: 800 };
const origin = { x: 0, y: 0 };

describe('zoomTransform', () => {
  test('centres a mid-page target in the viewport', () => {
    const target = { x: 450, y: 380, width: 100, height: 40 };
    const z = zoomTransform(target, origin, vp, 2);
    expect(z.scale).toBe(2);
    const c = applyZoom({ x: 500, y: 400 }, origin, z);
    expect(c.x).toBeCloseTo(500);
    expect(c.y).toBeCloseTo(400);
  });

  test('clamps near edges so no empty space is revealed', () => {
    const z = zoomTransform({ x: 0, y: 0, width: 20, height: 20 }, origin, vp, 2);
    expect(applyZoom({ x: 0, y: 0 }, origin, z)).toEqual({ x: 0, y: 0 });
    const zr = zoomTransform({ x: 980, y: 780, width: 20, height: 20 }, origin, vp, 2);
    const br = applyZoom({ x: 1000, y: 800 }, origin, zr);
    expect(br.x).toBeCloseTo(1000);
    expect(br.y).toBeCloseTo(800);
  });

  test('reduces scale so large targets still fit', () => {
    const z = zoomTransform({ x: 100, y: 100, width: 600, height: 200 }, origin, vp, 3);
    expect(z.scale).toBeCloseTo(1.5); // 0.9 * 1000 / 600
  });

  test('never zooms below 1', () => {
    expect(zoomTransform({ x: 0, y: 0, width: 2000, height: 2000 }, origin, vp, 2).scale).toBe(1);
  });

  test('scale 1 is identity', () => {
    const z = zoomTransform({ x: 300, y: 300, width: 10, height: 10 }, { x: 8, y: -120 }, vp, 1);
    expect(z.tx).toBeCloseTo(0);
    expect(z.ty).toBeCloseTo(0);
  });

  test('accounts for a body origin offset (margin / scroll)', () => {
    const o = { x: 8, y: -300 };
    const z = zoomTransform({ x: 450, y: 380, width: 100, height: 40 }, o, vp, 2);
    const c = applyZoom({ x: 500, y: 400 }, o, z);
    expect(c.x).toBeCloseTo(500);
    expect(c.y).toBeCloseTo(400);
  });
});

describe('placeCallout', () => {
  const bubble = { width: 200, height: 50 };

  test('prefers top when there is room', () => {
    const p = placeCallout({ x: 400, y: 400, width: 100, height: 40 }, bubble, vp);
    expect(p.side).toBe('top');
    expect(p.y + bubble.height).toBeLessThanOrEqual(400);
    expect(p.arrow).toBeCloseTo(100); // centred over the target
  });

  test('falls back to bottom near the top edge', () => {
    expect(placeCallout({ x: 400, y: 10, width: 100, height: 40 }, bubble, vp).side).toBe('bottom');
  });

  test('honours explicit placement and keeps the bubble on screen', () => {
    const p = placeCallout({ x: 5, y: 400, width: 40, height: 40 }, bubble, vp, 'left');
    expect(p.side).toBe('right'); // no room on the left
    const q = placeCallout({ x: 900, y: 400, width: 90, height: 40 }, bubble, vp, 'top');
    expect(q.x + bubble.width).toBeLessThanOrEqual(vp.width - 8);
    expect(q.arrow).toBeLessThanOrEqual(bubble.width - 12);
  });
});

describe('glideDuration', () => {
  test('zero for no movement, capped for long moves, shorter for short hops', () => {
    expect(glideDuration({ x: 0, y: 0 }, { x: 0, y: 0 }, 600)).toBe(0);
    expect(glideDuration({ x: 0, y: 0 }, { x: 5000, y: 0 }, 600)).toBe(600);
    expect(glideDuration({ x: 0, y: 0 }, { x: 50, y: 0 }, 600)).toBeLessThan(600);
  });
});

describe('windowError', () => {
  const u1 = { x: 200, y: 150 };
  test('is 0 at the final window', () => {
    expect(windowError(1.8, u1, 1.8, u1, vp)).toBeCloseTo(0);
  });

  test('is the largest corner offset in screen px along a zoom path', () => {
    const path = zoomPath(1, { x: 0, y: 0 }, 1.8, u1);
    // Near the end of the zoom the error shrinks with the scale error, and is 0 at the end.
    const near = windowError(1.799, path(1.799), 1.8, u1, vp);
    const far = windowError(1.7, path(1.7), 1.8, u1, vp);
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(1);
    expect(far).toBeGreaterThan(near * 50);
    expect(windowError(1.8, path(1.8), 1.8, u1, vp)).toBeCloseTo(0);
  });

  test('a pure pan of 2 page px at scale 2 is 4 screen px', () => {
    expect(windowError(2, { x: 102, y: 100 }, 2, { x: 100, y: 100 }, vp)).toBeCloseTo(4);
  });
});

describe('inWindow (camera window)', () => {
  const r = { x: 600, y: 500, width: 100, height: 40 };
  test('at 1x the window is the viewport', () => {
    expect(inWindow(r, { x: 0, y: 0 }, vp, 1)).toBe(true);
    expect(inWindow({ ...r, y: 790 }, { x: 0, y: 0 }, vp, 1)).toBe(false);
  });

  test('zoomed: inside the page viewport but outside the visible window is not in view', () => {
    // 1.6x at the top-left shows 625 x 500: the rect is on the page but below the window.
    expect(inWindow(r, { x: 0, y: 0 }, vp, 1.6)).toBe(false);
    expect(inWindow(r, { x: 300, y: 300 }, vp, 1.6)).toBe(true);
  });
});

describe('splitTravel', () => {
  const max = { x: 0, y: 3000 };
  const centreOf = (t: ReturnType<typeof splitTravel>, s: number) => ({
    x: t.scroll.x + t.u.x + vp.width / s / 2,
    y: t.scroll.y + t.u.y + vp.height / s / 2,
  });

  test('target reachable by the window alone: no scroll', () => {
    const t = splitTravel({ x: 600, y: 500 }, { x: 0, y: 0 }, vp, 1.6, max);
    expect(t.scroll).toEqual({ x: 0, y: 0 });
    expect(centreOf(t, 1.6)).toEqual({ x: 600, y: 500 });
  });

  test('target further down: scrolls as little as possible, window at the bottom edge', () => {
    const t = splitTravel({ x: 500, y: 1500 }, { x: 0, y: 0 }, vp, 2, max);
    // Window 1px off the bottom edge (slack for scroll rounding).
    expect(t.u.y).toBeCloseTo(vp.height - vp.height / 2 - 1);
    expect(t.scroll.y).toBeCloseTo(1500 - 200 - 400 + 1);
    expect(centreOf(t, 2).y).toBeCloseTo(1500);
  });

  test('page cannot scroll further: window clamps inside the viewport', () => {
    const t = splitTravel({ x: 990, y: 3790 }, { x: 0, y: 0 }, vp, 2, max);
    expect(t.scroll.y).toBe(3000);
    expect(t.u).toEqual({ x: 500, y: 400 });
  });
});

describe('travel path', () => {
  // 2x, window centre may sit in [250, 750] x [200, 600] on screen; page scrolls 0 → 1100.
  const d0 = { x: 300, y: 300 };
  const d1 = { x: 700, y: 1500 };
  const v0 = { x: 300, y: 300 };
  const v1 = { x: 700, y: 400 };
  const onScreen = (p: number, bow: number) => {
    const q = travelPoint(d0, d1, p, bow);
    return { x: q.x, y: q.y - 1100 * p }; // minus the linear scroll
  };

  test('bow is gentle, capped and keeps the window inside the viewport', () => {
    const bow = travelBow(d0, d1, v0, v1, 2, 2, vp);
    expect(Math.abs(bow)).toBeGreaterThan(10);
    expect(Math.abs(bow)).toBeLessThanOrEqual(48);
    for (let p = 0; p <= 1; p += 0.01) {
      const q = onScreen(p, bow);
      expect(q.x).toBeGreaterThanOrEqual(250);
      expect(q.x).toBeLessThanOrEqual(750);
      expect(q.y).toBeGreaterThanOrEqual(200);
      expect(q.y).toBeLessThanOrEqual(600);
    }
  });

  test('straight down from the left edge bows right (the only side with room)', () => {
    const a = { x: 250, y: 300 };
    const b = { x: 250, y: 1500 };
    const bow = travelBow(a, b, a, { x: 250, y: 400 }, 2, 2, vp);
    expect(travelPoint(a, b, 0.5, bow).x).toBeGreaterThan(260);
  });

  test('no room sideways (1x): no bow', () => {
    const a = { x: 500, y: 400 };
    expect(travelBow(a, { x: 500, y: 1400 }, a, a, 1, 1, vp)).toBe(0);
  });

  test('ends exactly on d0 and d1', () => {
    expect(travelPoint(d0, d1, 0, 40)).toEqual(d0);
    expect(travelPoint(d0, d1, 1, 40)).toEqual(d1);
  });

  test('one spring progress: speed starts and ends near 0, single bell, path curved', () => {
    const bow = travelBow(d0, d1, v0, v1, 2, 2, vp);
    const f = createFollower([0], { visualDuration: 0.9, bounce: 0, restDelta: 0.0002, restSpeed: 0.002 });
    f.setTarget([1]);
    const pts: { x: number; y: number }[] = [];
    for (let now = 0; now < 3000; now += 1000 / 60) {
      const rest = f.step(now);
      pts.push(travelPoint(d0, d1, f.values[0]!, bow));
      if (rest) break;
    }
    const sp = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i]!.x, p.y - pts[i]!.y));
    const peak = Math.max(...sp);
    expect(sp[0]!).toBeLessThan(peak * 0.15);
    expect(sp.at(-1)!).toBeLessThan(peak * 0.05);
    const top = sp.indexOf(peak);
    for (let i = 1; i <= top; i++) expect(sp[i]!).toBeGreaterThanOrEqual(sp[i - 1]! - 1e-9);
    // Last frame may snap the sub-pixel tail (< 0.5px).
    for (let i = top + 1; i < sp.length; i++) expect(sp[i]!).toBeLessThanOrEqual(sp[i - 1]! + (i === sp.length - 1 ? 0.5 : 1e-9));
    // Max distance from the chord: the bow, not a straight line.
    const len = Math.hypot(d1.x - d0.x, d1.y - d0.y);
    const dev = Math.max(...pts.map((p) => Math.abs((p.x - d0.x) * (d1.y - d0.y) - (p.y - d0.y) * (d1.x - d0.x)) / len));
    expect(dev).toBeGreaterThan(Math.abs(bow) * 0.95);
  });
});
