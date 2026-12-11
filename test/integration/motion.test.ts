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

describe('zoomed camera travel (long page)', () => {
  type Frame = { now: number; mode: string; s: number; u: { x: number; y: number }; scroll: [number, number]; rest: boolean };
  /** Travels in the trace: window centre (document coords) per frame, plus the scale. */
  const travels = (tr: Frame[]) => {
    const out: Frame[][] = [];
    let cur: Frame[] = [];
    for (const f of tr) {
      if (f.mode === 'travel' || (cur.length && f.rest)) cur.push(f);
      if (f.rest && cur.length) (out.push(cur), (cur = []));
    }
    return out.map((sg) => sg.map((f) => ({ now: f.now, s: f.s, x: f.scroll[0] + f.u.x + 640 / f.s, y: f.scroll[1] + f.u.y + 400 / f.s })));
  };

  test(
    'note below the zoomed window pans to it; highlight A → B is one eased, curved move',
    async () => {
      const fixtures = serveStatic(resolve(import.meta.dir, 'fixtures'));
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(new URL('long.html', fixtures.url).href);
      const s = await Stage.attach(page, { cursor: false });
      await page.evaluate(() => ((window as any).__cueTrace = []));
      const inView = (sel: string) => page.locator(sel).evaluate((e) => (window as any).__cue.inView(e));

      await s.zoom('#hero', { scale: 1.6, hold: 0 });
      // On the page at 1x, outside the 1.6x window.
      expect(await inView('#process')).toBe(false);
      expect(await page.locator('#process').evaluate((e) => (window as any).__cue.inView(e, true))).toBe(true);
      await s.note('#process', 'Process', { hold: 0 });
      expect(await inView('#process')).toBe(true);
      expect(await page.evaluate(() => (window as any).__cue.zoomed())).toBe(true); // kept the zoom
      await s.highlight('#faq', { zoom: 1.6, hold: 0 });
      await s.highlight('#contact', { zoom: 1.6, hold: 0 });
      expect(await inView('#contact')).toBe(true);

      const tr: Frame[] = await page.evaluate(() => (window as any).__cueTrace);
      const moves = travels(tr);
      expect(moves.length).toBe(3);
      for (const [i, c] of moves.entries()) {
        // Speed in screen px per 60Hz frame (frame time normalised: dropped frames aren't kinks).
        const sp = c.slice(1).map((p, j) => (Math.hypot(p.x - c[j]!.x, p.y - c[j]!.y) * p.s * (1000 / 60)) / (p.now - c[j]!.now));
        expectSmooth(sp, `travel ${i + 1}`);
        const peak = Math.max(...sp);
        expect(sp[0]!).toBeLessThan(peak * 0.25);
        expect(sp.at(-1)!).toBeLessThan(peak * 0.05);
        // Curved: the path leaves the straight chord.
        const a = c[0]!;
        const b = c.at(-1)!;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const dev = Math.max(...c.map((p) => Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / len));
        expect(dev, `travel ${i + 1} off-chord`).toBeGreaterThan(20);
      }
      // A → B scrolled the page inside the same move (not a scroll then a pan).
      expect(tr.filter((f) => f.mode === 'travel').some((f, i, all) => i > 0 && f.scroll[1] !== all[i - 1]!.scroll[1])).toBe(true);
      await page.close();
      fixtures.stop(true);
    },
    30_000,
  );
});
