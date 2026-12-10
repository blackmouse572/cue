import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, copyFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type LaunchOptions, type Page } from 'playwright';
import { resolvePath } from './scenario.ts';
import { validateScenario, type Issue, type ParsedStep, type ScenarioData, type Step, type Viewport } from './schema.ts';
import { Stage } from './stage.ts';

/** A scenario object for `record()`: the YAML/JSON fields plus optional SDK-only hooks. */
export type Scenario = Omit<ScenarioData, 'steps' | 'initScript'> & {
  steps?: Step[];
  /** JS run in every page before app scripts: code string, { path } or a function (serialized, runs in the page). */
  initScript?: InitScript;
  /** Custom logic, run after `steps` (escape hatch: `s.page` is the raw Playwright Page). */
  run?: (s: Stage) => Promise<void>;
  /** Extra Playwright context options (merged last). */
  contextOptions?: BrowserContextOptions;
  launchOptions?: LaunchOptions;
  /** Step log sink (default: silent). */
  log?: (msg: string) => void;
};

export type InitScript = string | { path: string } | (() => unknown);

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

export type Phase = 'launch' | 'login' | 'setup' | 'run' | 'encode';

/** Failure outside YAML steps: `phase` says where (run = the `.ts` run() hook). */
export class CueRunError extends Error {
  constructor(
    readonly phase: Phase,
    override readonly cause: unknown,
    readonly partialVideo?: string,
  ) {
    const msg = cause instanceof Error ? cause.message.split('\n')[0] : String(cause);
    // User code: point at the first stack frame so the failing line is visible.
    const at = phase === 'run' && cause instanceof Error ? cause.stack?.split('\n').find((l) => /^\s+at /.test(l))?.trim() : undefined;
    super(`${phase} failed: ${msg}${at ? `\n  ${at}` : ''}${partialVideo ? `\n  partial video: ${partialVideo}` : ''}`);
    this.name = 'CueRunError';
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

/** System ffmpeg: FFMPEG_PATH, else `ffmpeg` on PATH. */
export function ffmpegPath(): string | null {
  const env = process.env.FFMPEG_PATH;
  if (env) return existsSync(env) ? env : null;
  return Bun.which('ffmpeg');
}

/** Whether a Playwright-managed executable (chromium, ffmpeg…) is installed; undefined when it can't be told. */
export function playwrightInstalled(name: 'chromium' | 'chromium-headless-shell' | 'ffmpeg'): boolean | undefined {
  try {
    // NOTE: internal registry API; any failure means "unknown" and Playwright is tried as usual.
    const { registry } = createRequire(import.meta.url)('playwright-core/lib/coreBundle').registry;
    const path: string | undefined = registry.findExecutable(name)?.executablePath();
    return path ? existsSync(path) : undefined;
  } catch {
    return undefined;
  }
}

/** Playwright's own ffmpeg, used by page.screencast. */
export const playwrightFfmpeg = () => playwrightInstalled('ffmpeg');

export type Capture = { mode: 'screencast' | 'pipe' | 'hq'; ffmpeg: string | null };

/**
 * Pick how video is captured. screencast needs Playwright's ffmpeg; without it, frames are piped
 * into the system ffmpeg (VP9 .webm). --hq / mp4 always need the system ffmpeg.
 */
export function chooseCapture(o: { hq?: boolean; mp4?: boolean; bundled: boolean | undefined; system: string | null }): Capture {
  const mode = o.hq ? 'hq' : o.bundled === false ? 'pipe' : 'screencast';
  if (o.system || (mode === 'screencast' && !o.mp4)) return { mode, ffmpeg: o.system };
  if (mode === 'pipe')
    throw new Error(
      "video recording needs ffmpeg: Playwright's ffmpeg is not installed and no system ffmpeg was found. Run `npx playwright install ffmpeg`, or install ffmpeg (e.g. `brew install ffmpeg`) / set FFMPEG_PATH.",
    );
  throw new Error(`${o.hq ? '--hq' : 'mp4 output'} needs ffmpeg on PATH (or FFMPEG_PATH), but it was not found. Install it (e.g. \`brew install ffmpeg\`) or drop --hq/--mp4.`);
}

/** Init script source, wrapped so a throw is reported (window.__cueInitError) instead of vanishing. */
export function initScriptSource(init: InitScript): string {
  let code: string;
  if (typeof init === 'function') code = `(${init.toString()})();`;
  else if (typeof init === 'string') code = init;
  else {
    const file = resolvePath(init.path);
    if (!existsSync(file)) throw new Error(`initScript: file not found: ${file}`);
    code = readFileSync(file, 'utf8');
  }
  return `try {\n${code}\n} catch (e) { window.__cueInitError = String((e && e.stack) || e); throw e; }`;
}

async function checkInitScript(page: Page) {
  const err = await page.evaluate(() => (window as { __cueInitError?: string }).__cueInitError).catch(() => undefined);
  if (err) throw new Error(`initScript threw: ${err.split('\n')[0]}`);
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

const HQ_ARGS = ['-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
// Close to Playwright's own screencast encoding (VP9, realtime).
const WEBM_ARGS = ['-c:v', 'libvpx-vp9', '-crf', '8', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1'];

/** JPEG screencast frames piped into ffmpeg at a constant frame rate (hq: H.264 .mp4, else VP9 .webm). */
async function startFramePipe(page: Page, bin: string, outFile: string, size: Viewport, fps: number, hq: boolean) {
  const ff = spawn(bin, [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', '-',
    ...(hq ? HQ_ARGS : WEBM_ARGS), outFile,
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
    quality: hq ? 95 : 90,
    onFrame: async ({ data }) => {
      const now = performance.now();
      if (!last) t0 = now;
      await fillTo(now);
      last = data;
    },
  });
  return async () => {
    await page.screencast.stop();
    // A static page on a busy machine may not emit any frame: use a screenshot so the file is valid.
    if (!last) [t0, last] = [performance.now(), await page.screenshot({ type: 'jpeg', quality: hq ? 95 : 90 }).catch(() => null)];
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
  const fps = data.fps ?? 60;
  const executablePath = launchOptions?.executablePath ?? (data.executablePath ? resolvePath(data.executablePath) : undefined);
  if (executablePath && !existsSync(executablePath))
    throw new Error(`executablePath not found: ${executablePath} (or use \`channel: chrome\` for an installed Chrome)`);
  // Fail before launching anything when no ffmpeg can produce the video.
  const capture = chooseCapture({ hq: data.hq, mp4: output.mp4, bundled: playwrightFfmpeg(), system: ffmpegPath() });
  const init = data.initScript !== undefined ? initScriptSource(data.initScript) : undefined;
  const server = data.serve ? serveStatic(data.serve) : undefined;
  const origin = server?.url.href;
  const url = data.url !== undefined || origin ? new URL(data.url ?? '/', origin).href : undefined;
  const baseUrl = data.baseUrl ? new URL(data.baseUrl, origin).href : url;
  const stageOpts = { speed, pacing: data.pacing, baseUrl, cursor: data.cursor, accent: data.accent, log };

  const tmp = mkdtempSync(join(tmpdir(), 'cue-'));
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let stop: (() => Promise<void>) | undefined;
  let phase: Phase = 'launch';
  const rawVideo = join(tmp, data.hq ? 'raw.mp4' : 'raw.webm');
  const finish = async () => {
    if (stop) await stop();
    stop = undefined;
    mkdirSync(dirname(output.path), { recursive: true });
  };
  const newContext = async (opts: BrowserContextOptions) => {
    const ctx = await browser!.newContext(opts);
    if (init) await ctx.addInitScript(init);
    return ctx;
  };
  const toMp4 = (from: string, to: string) =>
    ffmpegRun(capture.ffmpeg!, ['-y', '-i', from, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', to]);

  try {
    browser = await chromium.launch({ headless: !data.headed, channel: data.channel, ...launchOptions, executablePath });

    // Login: run unrecorded in its own context, carry the session over.
    let storageState: BrowserContextOptions['storageState'] = data.storageState;
    if (parsed.loginSteps.length) {
      phase = 'login';
      log?.('login (not recorded)');
      const ctx = await newContext({ viewport, storageState, bypassCSP: true });
      const page = await ctx.newPage();
      const s = await Stage.attach(page, { ...stageOpts, speed: 20, cursor: false, log: undefined });
      const loginUrl = data.login?.url ?? url;
      if (loginUrl) await page.goto(new URL(loginUrl, baseUrl).toString());
      if (init) await checkInitScript(page);
      for (const [i, step] of parsed.loginSteps.entries()) {
        try {
          await s.run(step);
        } catch (e) {
          throw new CueStepError(i, stepLabel(step), e);
        }
      }
      storageState = await ctx.storageState();
      await ctx.close();
    }

    phase = 'setup';
    context = await newContext({ viewport, storageState, bypassCSP: true, ...contextOptions });
    const page = await context.newPage();
    const stage = await Stage.attach(page, stageOpts);
    if (url) await page.goto(url, { waitUntil: 'load' });
    if (init && url) await checkInitScript(page);

    // Start capturing only once the first page is ready: no blank leading frames.
    if (capture.mode !== 'screencast') stop = await startFramePipe(page, capture.ffmpeg!, rawVideo, viewport, fps, capture.mode === 'hq');
    else {
      await page.screencast.start({ path: rawVideo, size: viewport, fps, quality: 90 });
      stop = () => page.screencast.stop();
    }
    await sleep(Math.min(400, stage.pacing.step));

    phase = 'run';
    for (const [i, step] of parsed.steps.entries()) {
      try {
        await stage.run(step);
      } catch (e) {
        throw new CueStepError(i, stepLabel(step), e);
      }
    }
    for (const fn of [scenarioRun, run]) if (fn) await fn(stage);
    await sleep(Math.round(stage.pacing.step * 1.5));
    phase = 'encode';
    await finish();
    await context.close();

    if (output.mp4 && !data.hq) await toMp4(rawVideo, output.path);
    else moveFile(rawVideo, output.path);
    (globalThis as { __cueLastOutput?: string }).__cueLastOutput = output.path;
    return output.path;
  } catch (e) {
    // Keep what was recorded so far as evidence for debugging.
    let partial: string | undefined;
    await finish().catch(() => {});
    await context?.close().catch(() => {});
    try {
      if (existsSync(rawVideo)) {
        partial = output.path.replace(/(\.\w+)?$/, `.failed${extname(rawVideo)}`);
        moveFile(rawVideo, partial);
        if (output.mp4 && !data.hq && phase !== 'encode') {
          const mp4 = output.path.replace(/(\.\w+)?$/, '.failed.mp4');
          await toMp4(partial, mp4);
          partial = mp4;
        }
      }
    } catch {
      // best effort
    }
    if (e instanceof CueStepError) throw phase === 'login' ? new CueRunError('login', e) : new CueStepError(e.index, e.step, e.cause, partial);
    throw new CueRunError(phase, e, partial);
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
