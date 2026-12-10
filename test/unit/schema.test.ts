import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { lineOf, loadScenarioFile, loadScenarioText, resolvePath } from '../../src/scenario.ts';
import { validateScenario, type ScenarioData, type Step } from '../../src/schema.ts';
import { resolvePacing, zoomScale } from '../../src/pacing.ts';
import { chooseCapture, initScriptSource, resolveOutput } from '../../src/recorder.ts';

const ok = (raw: unknown) => validateScenario(raw);

describe('steps', () => {
  test('parses the documented forms', () => {
    const { scenario, issues } = ok({
      steps: [
        { caption: 'Hi' },
        { goto: '/x' },
        { click: '#a', zoom: 1.8, note: 'Pick', hold: 500 },
        { type: 'input', text: 'abc' },
        { note: '.p', text: 'Look', zoom: true },
        { zoom: '.p', scale: 2, caption: 'Zoomed' },
        { highlight: '.p', dim: false, note: 'n', placement: 'left' },
        'zoomOut',
        { pause: 100 },
        { scroll: 400 },
        { callout: '.p', text: 'alias' },
        { caption: null },
      ],
    });
    expect(issues).toEqual([]);
    expect(scenario!.steps.map((s) => s.name)).toEqual([
      'caption', 'goto', 'click', 'type', 'note', 'zoom', 'highlight', 'zoomOut', 'pause', 'scroll', 'note', 'caption',
    ]);
    expect(scenario!.steps[2]!.opts).toEqual({ zoom: 1.8, note: 'Pick', hold: 500 });
    expect(scenario!.steps[5]!).toMatchObject({ name: 'zoom', arg: '.p', opts: { scale: 2, caption: 'Zoomed' } });
  });

  test('rejects unknown steps and options with hints', () => {
    const { issues } = ok({ steps: [{ clik: '#a' }, { click: '#a', zom: 2 }, 'zoomout'] });
    expect(issues.map((i) => i.path)).toEqual(['steps[0]', 'steps[1].zom', 'steps[2]']);
    expect(issues[0]!.message).toContain('did you mean "click"');
    expect(issues[1]!.message).toContain('did you mean "zoom"');
    expect(issues[2]!.message).toContain('did you mean "zoomOut"');
  });

  test('checks required options, types and enums', () => {
    const { issues } = ok({ steps: [{ type: '#a' }, { click: 42 }, { highlight: '.p', placement: 'middle' }, { click: '#a', zoom: 9 }] });
    expect(issues.map((i) => i.message)).toEqual([
      'type requires "text"',
      'click needs a non-empty selector, got number',
      'placement must be one of "auto", "top", "bottom", "left", "right"',
      'zoom must be true/false or a scale between 1 and 6',
    ]);
  });

  test('rejects two real actions in one step', () => {
    const { issues } = ok({ steps: [{ click: '#a', hover: '#b' }] });
    expect(issues[0]!.message).toContain('several actions');
  });
});

describe('scenario', () => {
  test('top-level fields', () => {
    const { issues } = ok({
      url: 'http://x', viewport: { width: 50, height: 900 }, speed: 0, fps: 120, colour: 'red', pacing: { move: 100, glide: 3 }, steps: [],
    });
    expect(issues.map((i) => i.path).sort()).toEqual(['colour', 'fps', 'pacing.glide', 'speed', 'viewport']);
    expect(issues.find((i) => i.path === 'colour')!.message).toContain('unknown field');
  });

  test('steps are required for files', () => {
    expect(ok({ url: 'x' }).issues[0]!.message).toContain('missing required field "steps"');
  });

  test('login block', () => {
    const good = ok({ login: { url: '/login', steps: [{ fill: '#u', text: 'me' }, { click: 'button' }] }, steps: [] });
    expect(good.issues).toEqual([]);
    expect(good.scenario!.loginSteps).toHaveLength(2);
    expect(ok({ login: { steps: [{ fill: '#u' }], user: 1 }, steps: [] }).issues.map((i) => i.path)).toEqual(['login.user', 'login.steps[0]']);
  });

  test('SDK types match the YAML shape', () => {
    // Compile-time check: these must type-check against the derived types.
    const steps: Step[] = [{ click: '#a', zoom: 1.8, note: 'x' }, 'zoomOut', { caption: null }, { type: '#i', text: 'hi' }];
    const data: ScenarioData = { url: 'http://x', steps };
    // @ts-expect-error text is required for type
    const bad: Step = { type: '#i' };
    expect(ok({ ...data }).issues).toEqual([]);
    expect(bad).toBeTruthy();
  });
});

describe('YAML loading', () => {
  const yml = `name: t
url: http://localhost
steps:
  - caption: Hello
  - click: "#a"
    zom: 2
  - type: input
  # comment
  - bogus: 1
`;

  test('issues carry line numbers', () => {
    const res = loadScenarioText(yml, 'yaml');
    expect(res.ok).toBe(false);
    expect(res.issues.map((i) => [i.path, i.line])).toEqual([
      ['steps[1].zom', 6],
      ['steps[2]', 7],
      ['steps[3]', 9],
    ]);
  });

  test('lineOf handles top-level keys and nested items', () => {
    expect(lineOf(yml, 'url')).toBe(2);
    expect(lineOf(yml, 'steps[0]')).toBe(4);
    expect(lineOf(yml, 'steps[1].zom')).toBe(6);
  });

  test('syntax errors are reported, not thrown', () => {
    const res = loadScenarioText('steps: [\n  - a', 'yaml');
    expect(res.ok).toBe(false);
    expect(res.issues[0]!.message).toContain('YAML syntax error');
  });

  test('JSON works too', () => {
    expect(loadScenarioText('{"steps":[{"pause":10}]}', 'json').ok).toBe(true);
  });
});

describe('options', () => {
  test('pacing scales with speed and overrides', () => {
    const p = resolvePacing(2, { move: 1000 });
    expect(p.move).toBe(500);
    expect(p.type).toBe(Math.round(65 / 2));
    expect(() => resolvePacing(0)).toThrow();
  });

  test('zoom option', () => {
    expect(zoomScale(undefined)).toBeUndefined();
    expect(zoomScale(false)).toBeUndefined();
    expect(zoomScale(true)).toBe(1.8);
    expect(zoomScale(2.5)).toBe(2.5);
    expect(zoomScale(1)).toBeUndefined();
  });

  test('output path and format', () => {
    expect(resolveOutput('demo', undefined).path).toEndWith('videos/demo.webm');
    expect(resolveOutput('demo', undefined, false, true)).toMatchObject({ mp4: true });
    expect(resolveOutput('demo', undefined, true).path).toEndWith('videos/demo.mp4');
    expect(resolveOutput('demo', 'x/out.mp4').mp4).toBe(true);
  });
});

describe('setup options', () => {
  test('initScript, executablePath, channel validate', () => {
    expect(ok({ steps: [], initScript: 'localStorage.x = 1', executablePath: '/bin/chrome', channel: 'chrome' }).issues).toEqual([]);
    expect(ok({ steps: [], initScript: { path: 'init.js' } }).issues).toEqual([]);
    expect(ok({ steps: [], initScript: () => {} }).issues).toEqual([]);
    for (const bad of [1, { path: 1 }, { path: 'a.js', extra: true }, ['x']])
      expect(ok({ steps: [], initScript: bad }).issues[0]).toMatchObject({ path: 'initScript' });
    expect(ok({ steps: [], executablePath: 1 }).issues[0]!.message).toContain('must be a string');
  });

  test('loadScenarioFile resolves initScript.path and executablePath against the file; ~ is home', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cue-paths-'));
    try {
      const file = join(dir, 's.yml');
      writeFileSync(file, 'initScript: { path: init.js }\nexecutablePath: bin/chrome\nsteps: []\n');
      const { data } = loadScenarioFile(file);
      expect(data.initScript).toEqual({ path: join(dir, 'init.js') });
      expect(data.executablePath).toBe(join(dir, 'bin/chrome'));
      expect(resolvePath('~/x', '/base')).toBe(join(homedir(), 'x'));
      expect(resolvePath('/abs', '/base')).toBe('/abs');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('initScriptSource: string, function, file; wrapped to report throws', () => {
    expect(initScriptSource('window.a = 1')).toContain('window.a = 1');
    expect(initScriptSource('x')).toContain('__cueInitError');
    expect(initScriptSource(() => 42)).toContain('42');
    expect(() => initScriptSource({ path: '/nope/init.js' })).toThrow('initScript: file not found');
  });

  test('chooseCapture: falls back to system ffmpeg, fails early without any', () => {
    expect(chooseCapture({ bundled: true, system: null })).toEqual({ mode: 'screencast', ffmpeg: null });
    expect(chooseCapture({ bundled: undefined, system: null }).mode).toBe('screencast');
    expect(chooseCapture({ bundled: false, system: '/usr/bin/ffmpeg' })).toEqual({ mode: 'pipe', ffmpeg: '/usr/bin/ffmpeg' });
    expect(chooseCapture({ hq: true, bundled: false, system: '/f' }).mode).toBe('hq');
    expect(() => chooseCapture({ bundled: false, system: null })).toThrow('npx playwright install ffmpeg');
    expect(() => chooseCapture({ mp4: true, bundled: true, system: null })).toThrow('mp4 output needs ffmpeg');
  });
});
