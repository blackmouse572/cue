import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { Stage, record } from '../../src/index.ts';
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
});
