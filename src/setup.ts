// `cue setup`: check (and install) what recording needs. Nothing is installed globally.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import { ffmpegPath, playwrightInstalled } from './recorder.ts';

export interface Facts {
  bun: string;
  /** undefined = can't tell (treated as ok). */
  chromium: boolean | undefined;
  bundledFfmpeg: boolean | undefined;
  systemFfmpeg: string | null;
  /** Encoders of the system ffmpeg (`ffmpeg -encoders`). */
  encoders: string[];
  platform: NodeJS.Platform;
}

export interface Row {
  status: 'ok' | 'missing' | 'warn';
  name: string;
  detail: string;
}

const MIN_BUN = pkg.engines.bun.replace(/^>=\s*/, '');

/** Compare dotted versions: true when `v` >= `min`. */
export function atLeast(v: string, min: string) {
  const [a, b] = [v, min].map((x) => x.split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0));
  for (let i = 0; i < Math.max(a!.length, b!.length); i++) if ((a![i] ?? 0) !== (b![i] ?? 0)) return (a![i] ?? 0) > (b![i] ?? 0);
  return true;
}

export function ffmpegInstallHint(platform: NodeJS.Platform) {
  return platform === 'darwin' ? 'brew install ffmpeg' : platform === 'win32' ? 'winget install --id Gyan.FFmpeg' : 'sudo apt install ffmpeg';
}

/** Turn facts into report rows; `ok` is false when something required is missing. */
export function evaluate(f: Facts): { rows: Row[]; ok: boolean } {
  const hint = ffmpegInstallHint(f.platform);
  const sys = f.systemFfmpeg;
  const vp9 = f.encoders.includes('libvpx-vp9');
  const x264 = f.encoders.includes('libx264');
  const rows: Row[] = [
    atLeast(f.bun, MIN_BUN)
      ? { status: 'ok', name: 'bun', detail: `${f.bun} (>= ${MIN_BUN})` }
      : { status: 'missing', name: 'bun', detail: `${f.bun}, needs >= ${MIN_BUN}: bun upgrade` },
    f.chromium === false
      ? { status: 'missing', name: 'chromium', detail: 'Playwright Chromium: cue setup (or use channel/executablePath)' }
      : { status: 'ok', name: 'chromium', detail: 'Playwright Chromium' },
    f.bundledFfmpeg === false
      ? sys && vp9
        ? { status: 'warn', name: 'ffmpeg (playwright)', detail: 'missing; recording falls back to the system ffmpeg' }
        : { status: 'missing', name: 'ffmpeg (playwright)', detail: 'needed to record (or a system ffmpeg with libvpx-vp9): cue setup' }
      : { status: 'ok', name: 'ffmpeg (playwright)', detail: 'records .webm' },
    !sys
      ? { status: 'warn', name: 'ffmpeg (system)', detail: `not found; needed for --mp4/--hq: ${hint} (or set FFMPEG_PATH)` }
      : !x264 || !vp9
        ? { status: 'warn', name: 'ffmpeg (system)', detail: `${sys} lacks ${[!x264 && 'libx264 (--mp4/--hq)', !vp9 && 'libvpx-vp9 (fallback)'].filter(Boolean).join(', ')}` }
        : { status: 'ok', name: 'ffmpeg (system)', detail: `${sys} (--mp4/--hq, fallback)` },
  ];
  return { rows, ok: rows.every((r) => r.status !== 'missing') };
}

function encoders(bin: string | null) {
  if (!bin) return [];
  const p = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  return [...(p.stdout ?? '').matchAll(/^\s*V\S*\s+(\S+)/gm)].map((m) => m[1]!);
}

export function gatherFacts(): Facts {
  const sys = ffmpegPath();
  const shell = playwrightInstalled('chromium-headless-shell');
  const full = playwrightInstalled('chromium');
  return {
    bun: Bun.version,
    chromium: shell === undefined || full === undefined ? undefined : shell || full,
    bundledFfmpeg: playwrightInstalled('ffmpeg'),
    systemFfmpeg: sys,
    encoders: encoders(sys),
    platform: process.platform,
  };
}

export function formatRows(rows: Row[]) {
  return rows.map((r) => `  ${r.status.padEnd(8)} ${r.name.padEnd(20)} ${r.detail}`).join('\n');
}

/** `playwright install chromium ffmpeg` with cue's own playwright dependency. */
export function installPlaywright() {
  const cliPath = join(dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
  return spawnSync(process.execPath, [cliPath, 'install', 'chromium', 'ffmpeg'], { stdio: 'inherit' }).status === 0;
}
