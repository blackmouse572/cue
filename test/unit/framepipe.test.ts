import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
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
});
