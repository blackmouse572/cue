import { describe, expect, test } from 'bun:test';
import { applyZoom, glideDuration, placeCallout, windowError, zoomPath, zoomTransform } from '../../src/geometry.ts';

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
