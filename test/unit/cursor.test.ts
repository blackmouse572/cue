import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveCursor } from '../../src/cursor.ts';
import { validateScenario } from '../../src/schema.ts';

describe('cursor options', () => {
  test('defaults per style', () => {
    expect(resolveCursor(undefined)).toMatchObject({ style: 'macos', size: 26, clickEffect: 'ripple' });
    expect(resolveCursor(false)).toBe(false);
    const dot = resolveCursor({ style: 'dot', size: 30 });
    expect(dot && dot.hotspot).toEqual([15, 15]);
  });

  test('custom src becomes a data URL; src alone implies custom', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cue-cursor-'));
    writeFileSync(join(dir, 'c.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const c = resolveCursor({ src: 'c.svg', hotspot: [2, 3] }, dir);
    expect(c && c.style).toBe('custom');
    expect(c && c.src).toStartWith('data:image/svg+xml;base64,');
    expect(c && c.hotspot).toEqual([2, 3]);
    expect(() => resolveCursor({ src: 'c.bmp' }, dir)).toThrow('unsupported');
  });

  test('schema validates the cursor block and per-step cursor flag', () => {
    expect(validateScenario({ cursor: { style: 'dot', color: '#f00', clickEffect: 'pulse' }, steps: [{ click: '#a', cursor: false }] }).issues).toEqual([]);
    const { issues } = validateScenario({ cursor: { style: 'blob', hotspot: [1], clik: 1 }, steps: [] });
    expect(issues.map((i) => i.path).sort()).toEqual(['cursor.clik', 'cursor.hotspot', 'cursor.style']);
    expect(validateScenario({ cursor: { style: 'custom' }, steps: [] }).issues[0]!.path).toBe('cursor.src');
  });
});
