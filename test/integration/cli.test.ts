import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');
const cli = join(root, 'src/cli.ts');
const tmp = mkdtempSync(join(tmpdir(), 'cue-test-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function cue(...args: string[]) {
  const p = Bun.spawnSync(['bun', cli, ...args], { cwd: tmp, stdout: 'pipe', stderr: 'pipe' });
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
});
