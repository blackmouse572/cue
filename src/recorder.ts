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

const artifacts = (video: string | undefined, shots: string[]) =>
  `${video ? `\n  partial video: ${video}` : ''}${shots.map((p) => `\n  screenshot: ${p}`).join('')}`;

export class CueStepError extends Error {
  constructor(
    readonly index: number,
    readonly step: string,
    override readonly cause: unknown,
    readonly partialVideo?: string,
    /** Screenshots kept: the ones taken before the failure, then `<name>-failed.png`. */
    readonly screenshots: string[] = [],
  ) {
    const msg = cause instanceof Error ? cause.message.split('\n')[0] : String(cause);
    super(`step ${index + 1} (${step}) failed: ${msg}${artifacts(partialVideo, screenshots)}`);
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
    readonly screenshots: string[] = [],
  ) {
    const msg = cause instanceof Error ? cause.message.split('\n')[0] : String(cause);
    // User code: point at the first stack frame so the failing line is visible.
    const at = phase === 'run' && cause instanceof Error ? cause.stack?.split('\n').find((l) => /^\s+at /.test(l))?.trim() : undefined;
    super(`${phase} failed: ${msg}${at ? `\n  ${at}` : ''}${artifacts(partialVideo, screenshots)}`);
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

/** Path of a Playwright-managed executable (chromium, ffmpeg…): null when missing, undefined when it can't be told. */
export function playwrightExecutable(name: 'chromium' | 'chromium-headless-shell' | 'ffmpeg'): string | null | undefined {
  try {
    // NOTE: internal registry API; any failure means "unknown" and Playwright is tried as usual.
    const { registry } = createRequire(import.meta.url)('playwright-core/lib/coreBundle').registry;
    const path: string | undefined = registry.findExecutable(name)?.executablePath();
    return path ? (existsSync(path) ? path : null) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a Playwright-managed executable is installed; undefined when it can't be told. */
export function playwrightInstalled(name: 'chromium' | 'chromium-headless-shell' | 'ffmpeg'): boolean | undefined {
  const path = playwrightExecutable(name);
  return path === undefined ? undefined : path !== null;
}

/** Playwright's own ffmpeg (VP9 .webm). */
export const playwrightFfmpeg = () => playwrightExecutable('ffmpeg');

/** `ffmpeg`: encoder for pipe/hq; `system`: system ffmpeg for the .mp4 conversion. */
export type Capture = { mode: 'screencast' | 'pipe' | 'hq'; ffmpeg: string | null; system: string | null };

/**
 * Pick how video is captured. Frames are piped into ffmpeg (Playwright's, else the system one) so
 * screenshots can freeze the video. --hq / mp4 need the system ffmpeg. `screencast` (Playwright
 * writes the file itself) is the last resort when Playwright's ffmpeg path can't be resolved.
 */
export function chooseCapture(o: { hq?: boolean; mp4?: boolean; bundled: string | null | undefined; system: string | null }): Capture {
  const { system } = o;
  if ((o.hq || o.mp4) && !system)
    throw new Error(`${o.hq ? '--hq' : 'mp4 output'} needs ffmpeg on PATH (or FFMPEG_PATH), but it was not found. Install it (e.g. \`brew install ffmpeg\`) or drop --hq/--mp4.`);
  if (o.hq) return { mode: 'hq', ffmpeg: system, system };
  const ffmpeg = o.bundled || system;
  if (ffmpeg) return { mode: 'pipe', ffmpeg, system };
  if (o.bundled === undefined) return { mode: 'screencast', ffmpeg: null, system };
  throw new Error(
    "video recording needs ffmpeg: Playwright's ffmpeg is not installed and no system ffmpeg was found. Run `npx playwright install ffmpeg`, or install ffmpeg (e.g. `brew install ffmpeg`) / set FFMPEG_PATH.",
  );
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

/** Stops capture; `freeze` runs `fn` (a screenshot) outside video time: nothing captured meanwhile shows up in the video. */
export interface CaptureControl {
  stop(): Promise<void>;
  freeze?: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** Wait until frames rendered before now have reached the pipe. */
const drainFrames = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))))).catch(() => {});

/** Pauses and resumes CSS/Web Animations on the page through CDP; a no-op where CDP is unavailable. */
async function pausableAnimations(page: Page) {
  const cdp = await Promise.resolve()
    .then(() => page.context().newCDPSession(page))
    .then(async (s) => (await s.send('Animation.enable'), s))
    .catch(() => null);
  const rate = (playbackRate: number) => cdp?.send('Animation.setPlaybackRate', { playbackRate }).catch(() => {});
  return { pause: () => rate(0), resume: () => rate(1) };
}

/** JPEG screencast frames piped into ffmpeg at a constant frame rate (hq: H.264 .mp4, else VP9 .webm). */
export async function startFramePipe(page: Page, bin: string, outFile: string, size: Viewport, fps: number, hq: boolean) {
  const ff = spawn(bin, [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', 'pipe:0',
    ...(hq ? HQ_ARGS : WEBM_ARGS), outFile,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  let exited = false;
  ff.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
  ff.stdin.on('error', () => {}); // EPIPE when ffmpeg dies: reported by `done`
  const done = new Promise<void>((ok, fail) => {
    ff.on('error', fail);
    ff.on('close', (code) => {
      exited = true;
      ff.stdin.emit('drain');
      code === 0 ? ok() : fail(new Error(`ffmpeg exited with ${code}: ${err.trim()}`));
    });
  });
  done.catch(() => {}); // surfaced by stop()
  const write = (buf: Buffer) =>
    exited || ff.stdin.write(buf) ? Promise.resolve() : new Promise<void>((r) => ff.stdin.once('drain', () => r()));
  let t0 = 0;
  let written = 0;
  let last: Buffer | null = null;
  let frozen = 0;
  // Writes run in the background: Chrome sends no new screencast frame until onFrame returns
  // (ack), so blocking on ffmpeg there dropped the motion right after every still hold.
  let queue = Promise.resolve();
  const enqueue = (buf: Buffer, n: number) => {
    queue = queue.then(async () => {
      for (let i = 0; i < n; i++) await write(buf);
    });
  };
  // Screencast only emits frames on change; repeat the previous frame to keep wall-clock timing.
  const fillTo = (now: number) => {
    const target = Math.round(((now - t0) * fps) / 1000);
    if (last && written < target) enqueue(last, target - written);
    if (last) written = Math.max(written, target);
  };
  // NOTE: frames arrive at CSS-pixel size even with deviceScaleFactor 2 (headless), so hq = same
  // resolution, higher quality (JPEG q95 + x264 CRF 14) than the default VP8 webm.
  await page.screencast.start({
    size,
    quality: hq ? 95 : 90,
    onFrame: ({ data }) => {
      if (frozen) return;
      const now = performance.now();
      if (!last) t0 = now;
      fillTo(now);
      last = data;
    },
  });
  // A screenshot takes from tens of ms to seconds on a heavy page. Holding the last frame for that
  // long showed as a freeze, then a jump. Instead the shot takes no video time: the clock skips
  // the frozen span, and page animations pause so the video resumes where it left off.
  const animations = await pausableAnimations(page);
  let frozenAt = 0;
  const freeze = async <T>(fn: () => Promise<T>) => {
    if (!frozen++) {
      frozenAt = performance.now();
      await animations.pause();
    }
    try {
      return await fn();
    } finally {
      await drainFrames(page);
      if (!--frozen) {
        await animations.resume();
        if (last) t0 += performance.now() - frozenAt;
      }
    }
  };
  const stop = async () => {
    await page.screencast.stop();
    // A static page on a busy machine may not emit any frame: use a screenshot so the file is valid.
    if (!last) [t0, last] = [performance.now(), await page.screenshot({ type: 'jpeg', quality: hq ? 95 : 90 }).catch(() => null)];
    fillTo(performance.now());
    if (last) enqueue(last, 1);
    await queue;
    ff.stdin.end();
    await done;
  };
  return { stop, freeze } satisfies CaptureControl;
}

/** What a run produced: the video (absent with `video: false`) and every screenshot, in order. */
export interface CueResult {
  video?: string;
  screenshots: string[];
}

/** Merge overrides into a scenario; `screenshots` is merged one level deep. */
export function mergeScenario<T extends Partial<Scenario>>(base: T, over: Partial<Scenario>): T & Partial<Scenario> {
  const screenshots = base.screenshots || over.screenshots ? { ...base.screenshots, ...over.screenshots } : undefined;
  return { ...base, ...over, ...(screenshots && { screenshots }) };
}

/** Screenshot directory: `screenshots.dir`, else next to the video. */
export function resolveShotsDir(dir: string | undefined, videoPath: string) {
  return dir ? resolvePath(dir) : dirname(videoPath);
}

/**
 * Record a scenario to a video file. Returns the absolute output path.
 * With `video: false` nothing is recorded: use `runScenario()` to get the screenshots.
 *
 * @example
 * await record({ url: 'http://localhost:3000', steps: [{ click: '#save', zoom: 1.8, note: 'Save it' }] });
 * await record({ url }, async (s) => { await s.click('#save'); });
 */
export async function record(scenario: Scenario, run?: (s: Stage) => Promise<void>): Promise<string> {
  return (await runScenario(scenario, run)).video ?? '';
}

/**
 * Run a scenario: record the video (unless `video: false`) and take its screenshots.
 *
 * @example
 * const { video, screenshots } = await runScenario({ url, steps: [{ screenshot: 'saved' }] });
 */
export async function runScenario(scenario: Scenario, run?: (s: Stage) => Promise<void>): Promise<CueResult> {
  const merged = mergeScenario(scenario, envOverrides());
  const { run: scenarioRun, contextOptions, launchOptions, log, ...data } = merged;
  const { scenario: parsed, issues } = validateScenario(data, { requireSteps: false });
  if (!parsed) throw new CueValidationError(issues);

  const viewport = data.viewport ?? DEFAULT_VIEWPORT;
  const video = data.video !== false;
  // Screenshot-only runs need no real-time pacing.
  const speed = data.speed ?? (video ? 1 : 4);
  const name = data.name ?? 'cue';
  const output = resolveOutput(name, data.out, data.hq, data.mp4);
  const shotsDir = resolveShotsDir(data.screenshots?.dir, output.path);
  const fps = data.fps ?? 60;
  const executablePath = launchOptions?.executablePath ?? (data.executablePath ? resolvePath(data.executablePath) : undefined);
  if (executablePath && !existsSync(executablePath))
    throw new Error(`executablePath not found: ${executablePath} (or use \`channel: chrome\` for an installed Chrome)`);
  // Fail before launching anything when no ffmpeg can produce the video.
  const capture = video ? chooseCapture({ hq: data.hq, mp4: output.mp4, bundled: playwrightFfmpeg(), system: ffmpegPath() }) : undefined;
  const init = data.initScript !== undefined ? initScriptSource(data.initScript) : undefined;
  const server = data.serve ? serveStatic(data.serve) : undefined;
  const origin = server?.url.href;
  const url = data.url !== undefined || origin ? new URL(data.url ?? '/', origin).href : undefined;
  const baseUrl = data.baseUrl ? new URL(data.baseUrl, origin).href : url;
  const stageOpts = { speed, pacing: data.pacing, baseUrl, cursor: data.cursor, accent: data.accent, log };
  let ctl: CaptureControl | undefined;
  const shots = { dir: shotsDir, prefix: `${name}-`, freeze: <T>(fn: () => Promise<T>) => (ctl?.freeze ? ctl.freeze(fn) : fn()), taken: [] as string[] };

  const tmp = mkdtempSync(join(tmpdir(), 'cue-'));
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let stage: Stage | undefined;
  let phase: Phase = 'launch';
  const rawVideo = join(tmp, data.hq ? 'raw.mp4' : 'raw.webm');
  const finish = async () => {
    const c = ctl;
    ctl = undefined;
    if (c) await c.stop();
    if (video) mkdirSync(dirname(output.path), { recursive: true });
  };
  const newContext = async (opts: BrowserContextOptions) => {
    const ctx = await browser!.newContext(opts);
    if (init) await ctx.addInitScript(init);
    return ctx;
  };
  const toMp4 = (from: string, to: string) =>
    ffmpegRun(capture!.system!, ['-y', '-i', from, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', to]);

  try {
    browser = await chromium.launch({ headless: !data.headed, channel: data.channel, ...launchOptions, executablePath });

    // Login: run unrecorded in its own context, carry the session over.
    let storageState: BrowserContextOptions['storageState'] = data.storageState;
    if (parsed.loginSteps.length) {
      phase = 'login';
      log?.('login (not recorded)');
      const ctx = await newContext({ viewport, storageState, bypassCSP: true });
      const page = await ctx.newPage();
      const s = await Stage.attach(page, { ...stageOpts, speed: 20, cursor: false, log: undefined, screenshots: shots });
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
    stage = await Stage.attach(page, { ...stageOpts, screenshots: shots });
    if (url) await page.goto(url, { waitUntil: 'load' });
    if (init && url) await checkInitScript(page);

    // Start capturing only once the first page is ready: no blank leading frames.
    if (capture?.mode === 'screencast') {
      await page.screencast.start({ path: rawVideo, size: viewport, fps, quality: 90 });
      ctl = { stop: () => page.screencast.stop() };
    } else if (capture) ctl = await startFramePipe(page, capture.ffmpeg!, rawVideo, viewport, fps, capture.mode === 'hq');
    if (video) await sleep(Math.min(400, stage.pacing.step));

    phase = 'run';
    for (const [i, step] of parsed.steps.entries()) {
      try {
        await stage.run(step);
      } catch (e) {
        throw new CueStepError(i, stepLabel(step), e);
      }
    }
    for (const fn of [scenarioRun, run]) if (fn) await fn(stage);
    if (video) await sleep(Math.round(stage.pacing.step * 1.5));
    phase = 'encode';
    await finish();
    await context.close();

    let videoPath: string | undefined;
    if (video) {
      if (output.mp4 && !data.hq) await toMp4(rawVideo, output.path);
      else moveFile(rawVideo, output.path);
      videoPath = output.path;
    }
    const result: CueResult = { video: videoPath, screenshots: [...shots.taken] };
    (globalThis as { __cueLastResult?: CueResult }).__cueLastResult = result;
    return result;
  } catch (e) {
    // Keep what was recorded so far as evidence for debugging.
    let partial: string | undefined;
    const taken = [...shots.taken];
    // The moment of failure, as a still (overlays and all).
    if (stage && (phase === 'run' || phase === 'setup') && data.screenshots?.failure !== false) {
      const failed = join(shotsDir, `${name}-failed.png`);
      const ok = await shots.freeze(() => stage!.page.screenshot({ path: failed, timeout: 5000 })).then(() => true, () => false);
      if (ok) taken.push(failed);
    }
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
    if (e instanceof CueStepError)
      throw phase === 'login' ? new CueRunError('login', e, undefined, taken) : new CueStepError(e.index, e.step, e.cause, partial, taken);
    throw new CueRunError(phase, e, partial, taken);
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
