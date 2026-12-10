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
});
