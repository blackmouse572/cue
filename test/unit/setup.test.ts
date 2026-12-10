import { describe, expect, test } from 'bun:test';
import { atLeast, evaluate, ffmpegInstallHint, type Facts } from '../../src/setup.ts';

const all: Facts = {
  bun: '1.3.2',
  chromium: true,
  bundledFfmpeg: true,
  systemFfmpeg: '/usr/bin/ffmpeg',
  encoders: ['libx264', 'libvpx-vp9'],
  platform: 'linux',
};
const status = (f: Partial<Facts>) => Object.fromEntries(evaluate({ ...all, ...f }).rows.map((r) => [r.name, r.status]));

describe('setup', () => {
  test('atLeast compares dotted versions', () => {
    expect(atLeast('1.3.0', '1.3')).toBe(true);
    expect(atLeast('1.10.0', '1.3')).toBe(true);
    expect(atLeast('1.2.9', '1.3')).toBe(false);
    expect(atLeast('2.0.0-canary.1', '1.3')).toBe(true);
  });

  test('everything present is ok', () => {
    const r = evaluate(all);
    expect(r.ok).toBe(true);
    expect(r.rows.every((x) => x.status === 'ok')).toBe(true);
  });

  test('old bun or missing chromium is required', () => {
    expect(evaluate({ ...all, bun: '1.2.0' }).ok).toBe(false);
    expect(evaluate({ ...all, chromium: false }).ok).toBe(false);
    expect(evaluate({ ...all, chromium: undefined }).ok).toBe(true); // unknown: let Playwright decide
  });

  test('missing Playwright ffmpeg is fine with a system ffmpeg that has libvpx-vp9', () => {
    expect(status({ bundledFfmpeg: false })['ffmpeg (playwright)']).toBe('warn');
    expect(evaluate({ ...all, bundledFfmpeg: false }).ok).toBe(true);
    expect(evaluate({ ...all, bundledFfmpeg: false, encoders: ['libx264'] }).ok).toBe(false);
    expect(evaluate({ ...all, bundledFfmpeg: false, systemFfmpeg: null }).ok).toBe(false);
  });

  test('system ffmpeg is optional; hints are per OS', () => {
    const r = evaluate({ ...all, systemFfmpeg: null, encoders: [], platform: 'darwin' });
    expect(r.ok).toBe(true);
    expect(r.rows.find((x) => x.name === 'ffmpeg (system)')).toMatchObject({ status: 'warn', detail: expect.stringContaining('brew install ffmpeg') });
    expect(status({ encoders: ['libvpx-vp9'] })['ffmpeg (system)']).toBe('warn');
    expect(ffmpegInstallHint('win32')).toContain('winget');
    expect(ffmpegInstallHint('linux')).toContain('apt');
  });
});
