import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { Stage } from '../../src/index.ts';
import { serveStatic } from '../../src/recorder.ts';

// Regression tests for on-screen smoothness: first zoom-in and cursor moves (incl. camera pan).
const site = resolve(import.meta.dir, '../../examples/site');
let server: ReturnType<typeof serveStatic>;
let browser: Browser;
beforeAll(async () => {
  server = serveStatic(site);
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  server.stop(true);
});

async function setup() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(server.url.href);
  const s = await Stage.attach(page);
  // Sample the composed on-screen cursor and the target element every frame.
  await page.evaluate(() => {
    const w = window as any;
    w.__cueTrace = [];
    w.__samples = [];
    w.__mark = '';
    const el = document.querySelector('[data-testid=primary-white]')!;
    const tick = (t: number) => {
      const r = el.getBoundingClientRect();
      w.__samples.push({ t, mark: w.__mark, cur: w.__cue.cursorPos(), el: [r.left + r.width / 2, r.top + r.height / 2] });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return { page, s, mark: (m: string) => page.evaluate((x) => ((window as any).__mark = x), m) };
}

type Sample = { t: number; mark: string; cur: { x: number; y: number }; el: [number, number] };
const speeds = (pts: { x: number; y: number }[]) => pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i]!.x, p.y - pts[i]!.y));

/** A single bell: no frame-to-frame speed jumps and no stall-then-jump in the middle of a move. */
function expectSmooth(sp: number[], label: string) {
  const moving = sp.filter((v) => v > 0.05);
  expect(moving.length, `${label}: should move`).toBeGreaterThan(10);
  // Normal spring acceleration stays well under 40% of peak speed per frame; a stall or jump doesn't.
  const limit = Math.max(4, 0.4 * Math.max(...sp));
  for (let i = 1; i < sp.length; i++) expect(Math.abs(sp[i]! - sp[i - 1]!), `${label}: speed change at frame ${i}`).toBeLessThan(limit);
  // At most one rise and one fall (ignoring sub-pixel noise).
  let dir = 0;
  let turns = 0;
  for (let i = 1; i < sp.length; i++) {
    const d = sp[i]! - sp[i - 1]!;
    if (Math.abs(d) < 0.8) continue;
    const nd = Math.sign(d);
    if (dir !== 0 && nd !== dir) turns++;
    dir = nd;
  }
  expect(turns, `${label}: speed curve should be a single bell`).toBeLessThanOrEqual(1);
}

describe('motion smoothness', () => {
  test(
    'first zoom-in: scale and window are monotonic, no overshoot, target moves without a kink',
    async () => {
      const { page, s } = await setup();
      await s.zoom('[data-testid=primary-white]', { scale: 1.8 });
      const tr: { mode: string; s: number; u: { x: number; y: number } }[] = await page.evaluate(() => (window as any).__cueTrace);
      expect(tr.length).toBeGreaterThan(10);
      for (let i = 1; i < tr.length; i++) {
        expect(tr[i]!.s).toBeGreaterThanOrEqual(tr[i - 1]!.s - 1e-9);
        expect(tr[i]!.u.x).toBeGreaterThanOrEqual(tr[i - 1]!.u.x - 1e-6);
        expect(tr[i]!.u.y).toBeGreaterThanOrEqual(tr[i - 1]!.u.y - 1e-6);
      }
      expect(Math.max(...tr.map((f) => f.s))).toBeLessThanOrEqual(1.8 + 1e-9);
      expect(tr.at(-1)!.s).toBe(1.8);
      const smp: Sample[] = await page.evaluate(() => (window as any).__samples);
      expectSmooth(speeds(smp.map((x) => ({ x: x.el[0], y: x.el[1] }))), 'zoom target');
      await page.close();
    },
    30_000,
  );

  test(
    'cursor moves (swatch → input, and a zoomed move that pans the camera) have no speed spikes',
    async () => {
      const { page, s, mark } = await setup();
      await s.click('[data-testid=primary-white]', { zoom: 1.8 });
      await mark('type');
      await s.hover('input[name=hex]');
      await mark('pan');
      await s.hover('[data-testid=save]'); // below the zoomed view: camera pans with the cursor
      await mark('');
      const smp: Sample[] = await page.evaluate(() => (window as any).__samples);
      for (const m of ['type', 'pan']) expectSmooth(speeds(smp.filter((x) => x.mark === m).map((x) => x.cur)), m);
      expect(await page.evaluate(() => document.body.style.transform)).toContain('scale(1.8)');
      await page.close();
    },
    30_000,
  );
});

describe('capture keep-alive', () => {
  const ka = (page: Page) =>
    page.evaluate(() => [...document.querySelector('cue-overlay')!.shadowRoot!.querySelectorAll<HTMLElement>('.ka')].some((k) => k.style.backdropFilter !== ''));

  test(
    'a note right after a zoom is captured (no ~270ms screencast freeze)',
    async () => {
      const { page } = await setup();
      let frames: number[] = [];
      await page.screencast.start({ size: { width: 1280, height: 800 }, quality: 80, onFrame: () => void frames.push(performance.now()) });
      const el = page.locator('[data-testid=primary-white]');
      await el.evaluate((e) => (window as any).__cue.zoomTo(e, 1.8, 500));
      frames = [];
      const t0 = performance.now();
      await el.evaluate((e) => (window as any).__cue.note(e, 'Pick white as the primary colour', {}));
      await new Promise((r) => setTimeout(r, 400));
      await page.screencast.stop();
      const f = frames.filter((t) => t - t0 <= 400);
      // Before the fix: 2-3 frames, then nothing for ~270ms (the whole note enter animation).
      const gaps = f.slice(1).map((t, i) => t - f[i]!);
      expect(f.length).toBeGreaterThanOrEqual(10);
      expect(Math.max(...gaps)).toBeLessThan(150);
      await page.close();
    },
    30_000,
  );

  test(
    'zoom settles in < 1s at default pacing, keep-alive runs only after it and leaves pixels unchanged',
    async () => {
      const { page } = await setup();
      const el = page.locator('[data-testid=primary-white]');
      expect(await ka(page)).toBe(false);
      await el.evaluate((e) => (window as any).__cue.zoomTo(e, 1.8, 500));
      const tr: { now: number }[] = await page.evaluate(() => (window as any).__cueTrace);
      expect(tr.at(-1)!.now - tr[0]!.now).toBeLessThan(1000); // was ~1030ms: sub-pixel spring tail
      expect(await ka(page)).toBe(true);
      const ticking = await page.screenshot();
      await new Promise((r) => setTimeout(r, 1200));
      expect(await ka(page)).toBe(false); // static: not repainted
      const idle = await page.screenshot();
      expect(Buffer.compare(ticking, idle)).toBe(0);
      await page.close();
    },
    30_000,
  );
});
