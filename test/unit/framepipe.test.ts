import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { startFramePipe } from '../../src/recorder.ts';

describe('frame pipe', () => {
  test('onFrame returns at once while the encoder is busy (Chrome waits for the ack)', async () => {
    // Stand-in for ffmpeg: reads nothing for 1s (its stdin pipe fills up), then drains.
    const dir = mkdtempSync(join(tmpdir(), 'cue-pipe-'));
    const bin = join(dir, 'slow-ffmpeg');
    writeFileSync(bin, '#!/bin/sh\nsleep 1\ncat > /dev/null\n');
    chmodSync(bin, 0o755);
    let onFrame: (f: { data: Buffer }) => unknown = () => {};
    const page = {
      screencast: {
        start: async (o: { onFrame: typeof onFrame }) => void (onFrame = o.onFrame),
        stop: async () => {},
      },
      evaluate: async () => {},
    } as unknown as Page;
    const ctl = await startFramePipe(page, bin, join(dir, 'out.webm'), { width: 1440, height: 900 }, 60, false);
    const frame = Buffer.alloc(300_000, 1); // ~a 1440x900 JPEG
    expect(onFrame({ data: frame })).toBeUndefined();
    await new Promise((r) => setTimeout(r, 400)); // a still hold: ~24 repeated frames (7MB) owed
    const t0 = performance.now();
    const ack = onFrame({ data: frame });
    if (ack instanceof Promise) await ack;
    expect(performance.now() - t0).toBeLessThan(50); // was ~1s: blocked until the encoder caught up
    await ctl.stop();
  });

  test('a screenshot (freeze) takes no video time: no held frames, frames meanwhile dropped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cue-pipe-'));
    const bin = join(dir, 'count-ffmpeg');
    const out = join(dir, 'frames.bin');
    writeFileSync(bin, `#!/bin/sh\ncat > "${out}"\n`);
    chmodSync(bin, 0o755);
    let onFrame: (f: { data: Buffer }) => unknown = () => {};
    const page = {
      screencast: {
        start: async (o: { onFrame: typeof onFrame }) => void (onFrame = o.onFrame),
        stop: async () => {},
      },
      evaluate: async () => {},
    } as unknown as Page;
    const ctl = await startFramePipe(page, bin, join(dir, 'out.webm'), { width: 1440, height: 900 }, 60, false);
    const size = 1000;
    const before = Buffer.alloc(size, 1);
    const during = Buffer.alloc(size, 2); // e.g. overlays hidden for a clean shot: must never reach the video
    const after = Buffer.alloc(size, 3);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    onFrame({ data: before });
    await sleep(200);
    await ctl.freeze!(async () => {
      onFrame({ data: during });
      await sleep(600); // a slow screenshot
    });
    await sleep(200);
    onFrame({ data: after });
    await ctl.stop();
    const bytes = readFileSync(out);
    const frames = bytes.length / size;
    // ~400ms of video time at 60fps (~24 frames); holding the last frame through the shot gave ~60.
    expect(frames).toBeGreaterThan(20);
    expect(frames).toBeLessThan(34);
    expect(bytes.includes(2)).toBe(false);
    expect(bytes[bytes.length - 1]).toBe(3);
  });
});
