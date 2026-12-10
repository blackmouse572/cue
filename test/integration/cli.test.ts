import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const root = resolve(import.meta.dir, '../..');
const cli = join(root, 'src/cli.ts');
const tmp = mkdtempSync(join(tmpdir(), 'cue-test-'));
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
      expect(r.out).toBe(out);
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
