import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContextOptions, type LaunchOptions, type Page } from 'playwright';
import { validateScenario, type Issue, type ParsedStep, type ScenarioData, type Step, type Viewport } from './schema.ts';
import { Stage } from './stage.ts';

/** A scenario object for `record()`: the YAML/JSON fields plus optional SDK-only hooks. */
export type Scenario = Omit<ScenarioData, 'steps'> & {
  steps?: Step[];
  /** Custom logic, run after `steps` (escape hatch: `s.page` is the raw Playwright Page). */
  run?: (s: Stage) => Promise<void>;
  /** Extra Playwright context options (merged last). */
  contextOptions?: BrowserContextOptions;
  launchOptions?: LaunchOptions;
  /** Step log sink (default: silent). */
  log?: (msg: string) => void;
};

/** Typed identity helper for scenario objects (`.ts` scenarios: `export default defineScenario({...})`). */
export function defineScenario(s: Scenario): Scenario {
  return s;
}

export class CueValidationError extends Error {
  constructor(readonly issues: Issue[]) {
    super(`invalid scenario:\n${issues.map((i) => `  - ${i.line ? `line ${i.line}: ` : ''}${i.path ? `${i.path}: ` : ''}${i.message}`).join('\n')}`);
    this.name = 'CueValidationError';
  }
}

export class CueStepError extends Error {
  constructor(
    readonly index: number,
    readonly step: string,
    override readonly cause: unknown,
    readonly partialVideo?: string,
  ) {
    const msg = cause instanceof Error ? cause.message.split('\n')[0] : String(cause);
    super(`step ${index + 1} (${step}) failed: ${msg}${partialVideo ? `\n  partial video: ${partialVideo}` : ''}`);
    this.name = 'CueStepError';
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const DEFAULT_VIEWPORT: Viewport = { width: 1280, height: 720 };

/** Env-provided overrides (set by the CLI for `.ts` scripts that call `record()` themselves). */
function envOverrides(): Partial<Scenario> {
  try {
    return JSON.parse(process.env.CUE_OVERRIDES || '{}') as Partial<Scenario>;
  } catch {
    return {};
  }
}

export function ffmpegPath(): string | null {
  return Bun.which('ffmpeg');
}

function requireFfmpeg(why: string) {
  const bin = ffmpegPath();
  if (!bin) throw new Error(`${why} needs ffmpeg on PATH, but it was not found. Install it (e.g. \`brew install ffmpeg\`) or drop --hq/--mp4.`);
  return bin;
}

function ffmpegRun(bin: string, args: string[]) {
  return new Promise<void>((ok, fail) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited with ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`))));
  });
}

function stepLabel(s: ParsedStep) {
  return s.arg === null || s.arg === undefined ? s.name : `${s.name} ${JSON.stringify(s.arg)}`;
}

/** Resolve final output path + format from options. */
export function resolveOutput(name: string, out: string | undefined, hq?: boolean, mp4?: boolean) {
  const wantsMp4 = !!hq || !!mp4 || (out !== undefined && extname(out).toLowerCase() === '.mp4');
  const path = resolve(out ?? `videos/${name}.${wantsMp4 ? 'mp4' : 'webm'}`);
  return { path, mp4: wantsMp4 };
}

/** HQ: high-quality JPEG screencast frames piped into ffmpeg (H.264) at a constant frame rate. */
async function startHq(page: Page, bin: string, outFile: string, size: Viewport, fps: number) {
  const ff = spawn(bin, [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', '-',
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-preset', 'medium', '-crf', '14',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outFile,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  ff.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
  const done = new Promise<void>((ok, fail) => {
    ff.on('error', fail);
    ff.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited with ${code}: ${err.trim()}`))));
  });
  const write = (buf: Buffer) => (ff.stdin.write(buf) ? Promise.resolve() : new Promise<void>((r) => ff.stdin.once('drain', () => r())));
  let t0 = 0;
  let written = 0;
  let last: Buffer | null = null;
  // Screencast only emits frames on change; repeat the previous frame to keep wall-clock timing.
  const fillTo = async (now: number) => {
    const target = Math.round(((now - t0) * fps) / 1000);
    while (last && written < target) {
      await write(last);
      written++;
    }
  };
  // NOTE: frames arrive at CSS-pixel size even with deviceScaleFactor 2 (headless), so hq = same
  // resolution, higher quality (JPEG q95 + x264 CRF 14) than the default VP8 webm.
  await page.screencast.start({
    size,
    quality: 95,
    onFrame: async ({ data }) => {
      const now = performance.now();
      if (!last) t0 = now;
      await fillTo(now);
      last = data;
    },
  });
  return async () => {
    await page.screencast.stop();
    await fillTo(performance.now());
    if (last) await write(last);
    ff.stdin.end();
    await done;
  };
}

/**
 * Record a scenario to a video file. Returns the absolute output path.
 *
 * @example
 * await record({ url: 'http://localhost:3000', steps: [{ click: '#save', zoom: 1.8, note: 'Save it' }] });
 * await record({ url }, async (s) => { await s.click('#save'); });
 */
export async function record(scenario: Scenario, run?: (s: Stage) => Promise<void>): Promise<string> {
  const merged: Scenario = { ...scenario, ...envOverrides() };
  const { run: scenarioRun, contextOptions, launchOptions, log, ...data } = merged;
  const { scenario: parsed, issues } = validateScenario(data, { requireSteps: false });
  if (!parsed) throw new CueValidationError(issues);

  const viewport = data.viewport ?? DEFAULT_VIEWPORT;
  const speed = data.speed ?? 1;
  const name = data.name ?? 'cue';
  const output = resolveOutput(name, data.out, data.hq, data.mp4);
  const ffmpeg = output.mp4 ? requireFfmpeg(data.hq ? '--hq' : 'mp4 output') : null;
  const fps = data.fps ?? (data.hq ? 30 : 25);
  const server = data.serve ? serveStatic(data.serve) : undefined;
  const origin = server?.url.href;
  const url = data.url !== undefined || origin ? new URL(data.url ?? '/', origin).href : undefined;
  const baseUrl = data.baseUrl ? new URL(data.baseUrl, origin).href : url;
  const stageOpts = { speed, pacing: data.pacing, baseUrl, cursor: data.cursor, accent: data.accent, log };

  const tmp = mkdtempSync(join(tmpdir(), 'cue-'));
  let browser: Browser | undefined;
  let stop: (() => Promise<void>) | undefined;
  const rawVideo = join(tmp, data.hq ? 'raw.mp4' : 'raw.webm');
  const finish = async () => {
    if (stop) await stop();
    stop = undefined;
    mkdirSync(dirname(output.path), { recursive: true });
  };

  try {
    browser = await chromium.launch({ headless: !data.headed, ...launchOptions });

    // Login: run unrecorded in its own context, carry the session over.
    let storageState: BrowserContextOptions['storageState'] = data.storageState;
    if (parsed.loginSteps.length) {
      log?.('login (not recorded)');
      const ctx = await browser.newContext({ viewport, storageState, bypassCSP: true });
      const page = await ctx.newPage();
      const s = await Stage.attach(page, { ...stageOpts, speed: 20, cursor: false, log: undefined });
      const loginUrl = data.login?.url ?? url;
      if (loginUrl) await page.goto(new URL(loginUrl, baseUrl).toString());
      for (const step of parsed.loginSteps) await s.run(step);
      storageState = await ctx.storageState();
      await ctx.close();
    }

    const context = await browser.newContext({
      viewport,
      storageState,
      bypassCSP: true,
      ...contextOptions,
    });
    const page = await context.newPage();
    const stage = await Stage.attach(page, stageOpts);
    if (url) await page.goto(url, { waitUntil: 'load' });

    // Start capturing only once the first page is ready: no blank leading frames.
    if (data.hq) stop = await startHq(page, ffmpeg!, rawVideo, viewport, fps);
    else {
      await page.screencast.start({ path: rawVideo, size: viewport, fps, quality: 90 });
      stop = () => page.screencast.stop();
    }
    await sleep(Math.min(400, stage.pacing.step));

    for (const [i, step] of parsed.steps.entries()) {
      try {
        await stage.run(step);
      } catch (e) {
        throw new CueStepError(i, stepLabel(step), e);
      }
    }
    for (const fn of [scenarioRun, run]) if (fn) await fn(stage);
    await sleep(Math.round(stage.pacing.step * 1.5));
    await finish();
    await context.close();

    if (output.mp4 && !data.hq)
      await ffmpegRun(ffmpeg!, ['-y', '-i', rawVideo, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output.path]);
    else moveFile(rawVideo, output.path);
    (globalThis as { __cueLastOutput?: string }).__cueLastOutput = output.path;
    return output.path;
  } catch (e) {
    // Keep what was recorded so far as evidence for debugging.
    if (e instanceof CueStepError && stop) {
      try {
        await finish();
        if (existsSync(rawVideo)) {
          const partial = output.path.replace(/(\.\w+)?$/, `.failed${extname(rawVideo)}`);
          moveFile(rawVideo, partial);
          throw new CueStepError(e.index, e.step, e.cause, partial);
        }
      } catch (inner) {
        if (inner instanceof CueStepError) throw inner;
      }
    }
    throw e;
  } finally {
    await browser?.close().catch(() => {});
    server?.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

function moveFile(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch {
    copyFileSync(from, to); // cross-device
  }
}

/** Minimal static file server for `serve:` (local fixtures, built apps). */
export function serveStatic(dir: string) {
  const root = resolve(dir);
  if (!existsSync(root)) throw new Error(`serve: directory not found: ${root}`);
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      let path = decodeURIComponent(new URL(req.url).pathname);
      if (path.endsWith('/')) path += 'index.html';
      const file = resolve(root, `.${path}`);
      if (!file.startsWith(root)) return new Response('forbidden', { status: 403 });
      const f = Bun.file(file);
      if (await f.exists()) return new Response(f);
      const html = Bun.file(`${file}.html`);
      return (await html.exists()) ? new Response(html) : new Response('not found', { status: 404 });
    },
  });
}
