import { describe, expect, test } from 'bun:test';
import { createKeepAlive } from '../../src/keepalive.ts';

/** Camera frames every 16ms over [from, to). */
const cameraRun = (ka: ReturnType<typeof createKeepAlive>, from: number, to: number) => {
  for (let t = from; t < to; t += 16) ka.camera(t);
};

describe('capture keep-alive scope', () => {
  test('a short camera motion never arms it (ticking on its own would lock the capture)', () => {
    const ka = createKeepAlive();
    cameraRun(ka, 0, 500);
    expect(ka.armed).toBe(false);
    expect(ka.frame(520, true)).toBe(false);
  });

  test('arms after ≥600ms of continuous camera motion and ticks during it', () => {
    const ka = createKeepAlive();
    cameraRun(ka, 0, 700);
    expect(ka.armed).toBe(true);
    expect(ka.frame(700, false)).toBe(true);
  });

  test('a pause between camera frames restarts the motion clock', () => {
    const ka = createKeepAlive();
    cameraRun(ka, 0, 400);
    cameraRun(ka, 600, 1000); // 200ms gap: two 400ms motions, not one 1000ms motion
    expect(ka.armed).toBe(false);
  });

  test('keeps ticking while cue animates, then tailMs more, then stops', () => {
    const ka = createKeepAlive({ tailMs: 400, releaseMs: 300 });
    cameraRun(ka, 0, 700);
    expect(ka.frame(1000, true)).toBe(true); // note enter, press…
    expect(ka.frame(1300, false)).toBe(true); // within the tail
    expect(ka.frame(1450, false)).toBe(false); // tail over: static frames are not repainted
    expect(ka.armed).toBe(true); // still armed while the lock fades
  });

  test('an animation starting while the lock fades ticks again; long idle disarms', () => {
    const ka = createKeepAlive({ tailMs: 400, releaseMs: 300 });
    cameraRun(ka, 0, 700);
    expect(ka.frame(1200, false)).toBe(false);
    expect(ka.frame(1250, true)).toBe(true);
    expect(ka.frame(1700, false)).toBe(false);
    expect(ka.frame(2000, false)).toBe(false);
    expect(ka.armed).toBe(false);
    expect(ka.frame(2016, true)).toBe(false); // no camera since: nothing to keep alive
  });
});
