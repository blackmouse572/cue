import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { CueRunError, Stage, record, runScenario } from '../../src/index.ts';
import { serveStatic } from '../../src/recorder.ts';

const site = resolve(import.meta.dir, '../../examples/site');
const tmp = mkdtempSync(join(tmpdir(), 'cue-sdk-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('sdk', () => {
  test(
    'record() with steps + callback returns the output path',
    async () => {
      const out = join(tmp, 'sdk.webm');
      let hex = '';
      const path = await record(
        { serve: site, url: '/', out, speed: 6, viewport: { width: 800, height: 600 }, steps: [{ caption: 'SDK' }, { click: '[data-testid=primary-white]' }] },
        async (s) => {
          hex = await s.page.inputValue('#hex');
          await s.type('#hex', '#0EA5E9');
        },
      );
      expect(path).toBe(out);
      expect(hex).toBe('#FFFFFF');
      expect(statSync(out).size).toBeGreaterThan(1000);
    },
    60_000,
  );

  test(
    'Stage.attach on an existing page: overlay survives navigation, zoomOut restores exactly',
    async () => {
      const server = serveStatic(site);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
        await page.goto(server.url.href);
        await page.evaluate(() => document.body.setAttribute('style', 'color: rgb(1, 2, 3);'));
        const s = await Stage.attach(page, { speed: 10 });
        const headerBefore = await page.locator('header').boundingBox();

        await s.zoom('[data-testid=save]', { scale: 2 });
        expect(await page.evaluate(() => document.body.style.transform)).toContain('scale(2)');
        // Fixed header is compensated, not dragged with the body origin.
        expect(await page.evaluate(() => getComputedStyle(document.querySelector('header')!).translate)).not.toBe('none');
        await s.note('[data-testid=save]', 'Save', {});
        expect(await page.evaluate(() => document.querySelector('cue-overlay')!.shadowRoot!.querySelectorAll('.note').length)).toBe(1);

        await s.zoomOut();
        expect(await page.evaluate(() => document.body.getAttribute('style'))).toBe('color: rgb(1, 2, 3);');
        expect(await page.locator('header').boundingBox()).toEqual(headerBefore);

        await s.caption('persist me');
        await s.click('[data-testid=nav-report]');
        await page.waitForURL(/report/);
        const caption = await page.evaluate(() => document.querySelector('cue-overlay')?.shadowRoot?.querySelector('.caption')?.textContent);
        expect(caption).toBe('persist me');
      } finally {
        await browser.close();
        server.stop(true);
      }
    },
    60_000,
  );

  test(
    'camera follows the cursor while zoomed; fixed header does not drift on scroll',
    async () => {
      const server = serveStatic(site);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
        await page.goto(server.url.href);
        const s = await Stage.attach(page, { speed: 4 });
        await s.zoom('[data-testid=primary-white]', { scale: 2.5 });
        const before = await page.evaluate(() => document.body.style.transform);
        await s.hover('.price'); // outside the zoomed view: camera pans instead of zooming out
        expect(await page.evaluate(() => document.body.style.transform)).not.toBe(before);
        expect(await page.evaluate(() => (window as any).__cue.zoomed())).toBe(true);
        const box = (await page.locator('.price').boundingBox())!;
        const pos = await page.evaluate(() => (window as any).__cue.cursorPos());
        expect(pos.x).toBeCloseTo(box.x + box.width / 2, 0);
        expect(pos.x).toBeLessThan(1000);

        const header = async () => (await page.locator('header').boundingBox())!.y;
        const y0 = await header();
        await page.mouse.wheel(0, 300);
        await page.waitForTimeout(150);
        expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
        expect(Math.abs((await header()) - y0)).toBeLessThan(1);
        await s.zoomOut();
      } finally {
        await browser.close();
        server.stop(true);
      }
    },
    60_000,
  );

  test(
    'caption is the top layer: above dim, notes and cursor, never zoomed or dimmed',
    async () => {
      const server = serveStatic(site);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
        await page.goto(server.url.href);
        const s = await Stage.attach(page, { speed: 10 });
        await s.caption('Caption stays on top');
        await page.evaluate(() => Promise.all(document.querySelector('cue-overlay')!.shadowRoot!.querySelector('.caption')!.getAnimations().map((a) => a.finished)));
        const box = () =>
          page.evaluate(() => {
            const r = document.querySelector('cue-overlay')!.shadowRoot!.querySelector('.caption')!.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          });
        const before = await box();
        // Brightest pixel in the caption: white text, ~130 if a dim covers it.
        const peak = async () => {
          const png = (await page.screenshot({ clip: await box() })).toString('base64');
          return page.evaluate(async (b64) => {
            const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
            const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d')!;
            ctx.drawImage(img, 0, 0);
            const d = ctx.getImageData(0, 0, img.width, img.height).data;
            let max = 0;
            for (let i = 0; i < d.length; i += 4) max = Math.max(max, Math.min(d[i]!, d[i + 1]!, d[i + 2]!));
            return max;
          }, png);
        };
        expect(await peak()).toBeGreaterThan(200);

        await s.highlight('[data-testid=save]', { dim: true, zoom: 1.6, note: 'Save' });
        expect(await page.evaluate(() => document.body.style.transform)).toContain('scale(1.6)');
        expect(await box()).toEqual(before);
        expect(await peak()).toBeGreaterThan(200);

        const order = await page.evaluate(() => {
          const host = document.querySelector('cue-overlay') as HTMLElement;
          const root = host.shadowRoot!;
          const cap = root.querySelector('.caption')!;
          const r = cap.getBoundingClientRect();
          (window as any).__cue.moveTo(r.x + r.width / 2, r.y + r.height / 2, 0);
          host.style.pointerEvents = 'auto'; // hit-test the overlay (pointer-events: none otherwise)
          const hit = root.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          host.style.pointerEvents = '';
          return { inBody: document.body.contains(host), dims: root.querySelectorAll('.dim').length, onTop: !!hit && cap.contains(hit) };
        });
        expect(order).toEqual({ inBody: false, dims: 1, onTop: true });
      } finally {
        await browser.close();
        server.stop(true);
      }
    },
    60_000,
  );

  test(
    'cursor styles: macos switches to a hand over clickables, dot and custom render',
    async () => {
      const server = serveStatic(site);
      const browser = await chromium.launch();
      try {
        for (const [cursor, check] of [
          [{ style: 'macos' }, '.glyph:nth-child(2)'],
          [{ style: 'dot', clickEffect: 'pulse' }, '.glyph.dot'],
          [{ style: 'custom', src: 'data:image/svg+xml;base64,PHN2Zy8+' }, '.glyph img'],
        ] as const) {
          const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
          const page = await ctx.newPage();
          await page.goto(server.url.href);
          const s = await Stage.attach(page, { speed: 6, cursor });
          await s.click('[data-testid=save]');
          const shadow = (sel: string) => page.evaluate((q) => document.querySelector('cue-overlay')!.shadowRoot!.querySelector(q) as HTMLElement | null, sel);
          expect(await shadow(check)).not.toBeNull();
          if (cursor.style === 'macos')
            expect(await page.evaluate(() => (document.querySelector('cue-overlay')!.shadowRoot!.querySelectorAll('.glyph')[1] as HTMLElement).style.opacity)).toBe('1');
          await ctx.close();
        }
      } finally {
        await browser.close();
        server.stop(true);
      }
    },
    60_000,
  );
  test(
    'initScript (string, file, function) runs before app scripts',
    async () => {
      const file = join(tmp, 'init.js');
      writeFileSync(file, 'window.__fromFile = document.readyState;');
      const base = { serve: site, url: '/', speed: 8, viewport: { width: 800, height: 600 }, steps: [] };
      const seen: unknown[] = [];
      const check = async (s: Stage) => void seen.push(await s.page.evaluate(() => [(window as any).__fromInit, localStorage.getItem('flag')]));
      await record({ ...base, out: join(tmp, 'i1.webm'), initScript: "window.__fromInit = document.readyState; localStorage.setItem('flag', 'on');" }, check);
      await record({ ...base, out: join(tmp, 'i2.webm'), initScript: { path: file } }, async (s) => void seen.push(await s.page.evaluate(() => (window as any).__fromFile)));
      await record({ ...base, out: join(tmp, 'i3.webm'), initScript: () => ((window as any).__fromInit = 'fn') }, check);
      expect(seen).toEqual([['loading', 'on'], 'loading', ['fn', null]]);
    },
    60_000,
  );

  test(
    'run() throwing keeps the partial video and names the phase',
    async () => {
      const out = join(tmp, 'boom.webm');
      const err = await record({ serve: site, url: '/', out, speed: 8, steps: [{ caption: 'hi' }] }, async () => {
        throw new Error('boom');
      }).catch((e) => e);
      expect(err).toBeInstanceOf(CueRunError);
      expect(err).toMatchObject({ phase: 'run', partialVideo: join(tmp, 'boom.failed.webm') });
      expect(err.message).toStartWith('run failed: boom');
      expect(statSync(join(tmp, 'boom.failed.webm')).size).toBeGreaterThan(1000);
      expect(existsSync(out)).toBe(false);
    },
    60_000,
  );

  test(
    's.screenshot() returns the path; runScenario() lists every shot; duplicate names fail',
    async () => {
      const dir = join(tmp, 'shots');
      const res = await runScenario(
        { name: 'api', serve: site, url: '/', speed: 8, video: false, screenshots: { dir }, steps: [{ screenshot: 'first' }] },
        async (s) => {
          expect(await s.screenshot('hex', { selector: s.page.locator('#hex'), padding: 4 })).toBe(join(dir, 'api-hex.png'));
          expect(s.screenshot('first')).rejects.toThrow('already taken');
        },
      );
      expect(res).toEqual({ video: undefined, screenshots: [join(dir, 'api-first.png'), join(dir, 'api-hex.png')] });
      expect(statSync(join(dir, 'api-hex.png')).size).toBeGreaterThan(100);
    },
    60_000,
  );

  test(
    'initScript that throws fails in setup',
    async () => {
      const err = await record({ serve: site, url: '/', out: join(tmp, 'bad-init.webm'), steps: [], initScript: "throw new Error('nope')" }).catch((e) => e);
      expect(err).toMatchObject({ name: 'CueRunError', phase: 'setup' });
      expect(err.message).toContain('initScript threw: Error: nope');
    },
    60_000,
  );
});
