import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, realpathSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const root = resolve(import.meta.dir, '../..');
const cli = join(root, 'src/cli.ts');
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cue-test-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function cue(...args: string[]) {
  return cueEnv({}, ...args);
}

function cueEnv(env: Record<string, string>, ...args: string[]) {
  const p = Bun.spawnSync([process.execPath, cli, ...args], { cwd: tmp, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...env } });
  return { code: p.exitCode, out: p.stdout.toString().trim(), err: p.stderr.toString() };
}

describe('cli', () => {
  test('--help and unknown command', () => {
    expect(cue('--help').out).toContain('cue run <file');
    expect(cue('run', '--help').out).toContain('--hq');
    const bad = cue('nope');
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('unknown command');
  });

  test('init writes a starter that validates', () => {
    const r = cue('init', 'starter');
    expect(r.code).toBe(0);
    expect(existsSync(join(tmp, 'starter.yml'))).toBe(true);
    expect(cue('init', 'starter').code).toBe(2); // no overwrite
    expect(cue('validate', 'starter.yml').code).toBe(0);
  });

  test('validate reports issues with line numbers', () => {
    writeFileSync(join(tmp, 'bad.yml'), 'url: http://x\nsteps:\n  - clik: "#a"\n');
    const r = cue('validate', 'bad.yml');
    expect(r.code).toBe(2);
    expect(r.err).toContain('bad.yml:3: steps[0]');
    expect(r.err).toContain('did you mean "click"');
  });

  test('steps lists the schema', () => {
    expect(cue('steps').out).toContain('zoomOut');
  });

  test(
    'run records the example headless',
    () => {
      const out = join(tmp, 'demo.webm');
      const r = cue('run', join(root, 'examples/demo.yml'), '--out', out, '--speed', '4', '--quiet');
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      // Video first, then the example's screenshot steps.
      expect(r.out.split('\n')).toEqual([out, join(tmp, 'demo-saved.png'), join(tmp, 'demo-price.png')]);
      expect(statSync(out).size).toBeGreaterThan(10_000);
      expect(readFileSync(out).subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])); // EBML/WebM
    },
    120_000,
  );

  test(
    'run fails with exit 1 and keeps a partial video on a broken step',
    () => {
      writeFileSync(
        join(tmp, 'broken.yml'),
        `serve: ${join(root, 'examples/site')}\nurl: /\nspeed: 8\nsteps:\n  - caption: hi\n  - waitFor: "#missing"\n    timeout: 500\n`,
      );
      const r = cue('run', 'broken.yml', '--quiet', '--out', join(tmp, 'broken.webm'));
      expect(r.code).toBe(1);
      expect(r.err).toContain('step 2 (waitFor "#missing") failed');
      expect(existsSync(join(tmp, 'broken.failed.webm'))).toBe(true);
    },
    60_000,
  );
  test(
    'run() error in a .ts scenario keeps the partial video, exit 1',
    () => {
      writeFileSync(
        join(tmp, 'boom.ts'),
        `export default { serve: ${JSON.stringify(join(root, 'examples/site'))}, url: '/', speed: 8, steps: [{ caption: 'hi' }], run: async () => { throw new Error('boom'); } };\n`,
      );
      const r = cue('run', 'boom.ts', '--quiet', '--out', join(tmp, 'boom.webm'));
      expect(r.code).toBe(1);
      expect(r.err).toContain('run failed: boom');
      expect(r.err).toContain('boom.ts:1');
      expect(existsSync(join(tmp, 'boom.failed.webm'))).toBe(true);
    },
    60_000,
  );

  const site = join(root, 'examples/site');
  const png = (file: string) => {
    const b = readFileSync(file);
    expect(b.subarray(1, 4).toString()).toBe('PNG');
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  };

  test(
    'screenshot steps: video first, then one line per PNG; --no-video prints only PNGs',
    () => {
      writeFileSync(
        join(tmp, 'shots.yml'),
        `name: shots\nserve: ${site}\nurl: /\nspeed: 8\nviewport: { width: 800, height: 600 }\nsteps:\n` +
          `  - caption: hi\n  - screenshot: view\n  - screenshot: price\n    selector: .price\n    overlays: false\n  - screenshot: page\n    fullPage: true\n`,
      );
      const r = cue('run', 'shots.yml', '--quiet', '--out', join(tmp, 'v/shots.webm'));
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(r.out.split('\n')).toEqual([join(tmp, 'v/shots.webm'), ...['view', 'price', 'page'].map((n) => join(tmp, `v/shots-${n}.png`))]);
      expect(png(join(tmp, 'v/shots-view.png'))).toEqual({ width: 800, height: 600 });
      const price = png(join(tmp, 'v/shots-price.png'));
      expect(price.width).toBeLessThan(800);
      expect(price.height).toBeLessThan(100);
      expect(png(join(tmp, 'v/shots-page.png')).height).toBeGreaterThan(600);

      const nv = cue('run', 'shots.yml', '--quiet', '--no-video', '--shots-dir', 'stills');
      expect(nv.code).toBe(0);
      expect(nv.out.split('\n')).toEqual(['view', 'price', 'page'].map((n) => join(tmp, `stills/shots-${n}.png`)));
      expect(existsSync(join(tmp, 'videos'))).toBe(false);
    },
    60_000,
  );

  test(
    'failing step keeps earlier screenshots and saves <name>-failed.png',
    () => {
      writeFileSync(
        join(tmp, 'shotfail.yml'),
        `serve: ${site}\nurl: /\nspeed: 8\nsteps:\n  - screenshot: before\n  - waitFor: "#missing"\n    timeout: 300\n`,
      );
      const r = cue('run', 'shotfail.yml', '--quiet', '--no-video', '--shots-dir', 'fail');
      expect(r.code).toBe(1);
      expect(r.out).toBe('');
      expect(r.err).toContain(`screenshot: ${join(tmp, 'fail/shotfail-before.png')}`);
      expect(r.err).toContain(`screenshot: ${join(tmp, 'fail/shotfail-failed.png')}`);
      expect(png(join(tmp, 'fail/shotfail-failed.png')).width).toBe(1280);
    },
    60_000,
  );

  // Clean / full-page shots change the page for a moment: the video must hold the last frame instead.
  test.skipIf(!Bun.which('ffmpeg'))(
    'overlays:false and fullPage shots never show up in the video',
    () => {
      writeFileSync(
        join(tmp, 'freeze.yml'),
        `serve: ${site}\nurl: /\nviewport: { width: 800, height: 600 }\nspeed: 4\nsteps:\n  - caption: always on\n  - pause: 300\n` +
          `  - screenshot: clean\n    overlays: false\n  - screenshot: full\n    fullPage: true\n  - screenshot: both\n    overlays: false\n    fullPage: true\n  - pause: 300\n`,
      );
      const out = join(tmp, 'freeze.webm');
      expect(cue('run', 'freeze.yml', '--quiet', '--out', out).code).toBe(0);
      const raw = Bun.spawnSync(['ffmpeg', '-loglevel', 'error', '-i', out, '-vf', 'crop=200:2:300:556', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).stdout;
      // A 200px row through the caption bar per frame (crop height 2: yuv420): dark from the caption's first frame on.
      const dark = Array.from({ length: raw.length / 400 }, (_, i) => raw.subarray(i * 400, i * 400 + 200).filter((v) => v < 80).length > 60);
      const first = dark.indexOf(true);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(dark.slice(first).every(Boolean)).toBe(true);
    },
    60_000,
  );

  test('executablePath that does not exist fails clearly', () => {
    writeFileSync(join(tmp, 'exe.yml'), 'url: about:blank\nexecutablePath: ~/no-such-chrome\nsteps: []\n');
    const r = cue('run', 'exe.yml', '--quiet');
    expect(r.code).toBe(1);
    expect(r.err).toContain('executablePath not found');
  });

  // Empty PLAYWRIGHT_BROWSERS_PATH = no bundled ffmpeg (or browser): --executable-path + system ffmpeg must still record.
  test.skipIf(!Bun.which('ffmpeg'))(
    'falls back to system ffmpeg when Playwright ffmpeg is missing',
    () => {
      const empty = mkdtempSync(join(tmpdir(), 'cue-pw-'));
      const out = join(tmp, 'fallback.webm');
      const env = { PLAYWRIGHT_BROWSERS_PATH: empty };
      writeFileSync(join(tmp, 'fb.yml'), `serve: ${join(root, 'examples/site')}\nurl: /\nspeed: 8\nsteps:\n  - caption: hi\n`);
      const r = cueEnv(env, 'run', 'fb.yml', '--quiet', '--out', out, '--executable-path', chromium.executablePath());
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(readFileSync(out).subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
      const none = cueEnv({ ...env, PATH: '/nonexistent', FFMPEG_PATH: '' }, 'run', 'fb.yml', '--quiet', '--executable-path', chromium.executablePath());
      expect(none.code).toBe(1);
      expect(none.err).toContain('npx playwright install ffmpeg');
      rmSync(empty, { recursive: true, force: true });
    },
    60_000,
  );
  test('setup --check reports a table; exit 1 when browsers are missing', () => {
    const r = cue('setup', '--check');
    expect(r.out).toContain('bun');
    expect(r.out).toContain('ffmpeg (playwright)');
    const empty = mkdtempSync(join(tmpdir(), 'cue-pw-'));
    const miss = cueEnv({ PLAYWRIGHT_BROWSERS_PATH: empty }, 'setup', '--check');
    rmSync(empty, { recursive: true, force: true });
    expect(miss.code).toBe(1);
    expect(miss.out).toMatch(/missing\s+chromium/);
    expect(miss.err).toContain('run `cue setup` to install');
  });
});
