#!/usr/bin/env bun
import { existsSync, writeFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pkg from '../package.json' with { type: 'json' };
import { formatIssues, formatOf, loadScenarioFile, resolvePath } from './scenario.ts';
import { SCENARIO_SPECS, STEP_ALIASES, STEP_SPECS } from './schema.ts';
import { STARTER } from './starter.ts';

const VERSION = pkg.version;

/** Exit codes: 0 ok, 1 recording failed, 2 usage / invalid scenario. */
const EXIT = { ok: 0, failed: 1, usage: 2 } as const;

const HELP = {
  main: `cue ${VERSION} — scripted demo / evidence videos (ghost cursor, zoom, callouts, captions)

Usage:
  cue setup [--check]                               Install/check requirements (Chromium, ffmpeg)
  cue run <file.yml|file.json|file.ts> [options]   Record a scenario (video + screenshots)
  cue init [name] [--force]                         Write a commented starter scenario (<name>.yml)
  cue validate <file.yml|file.json>                 Check a scenario without recording
  cue steps                                         List steps, options and scenario fields

Run \`cue <command> --help\` for command options.`,
  run: `Usage: cue run <file> [options]

Records the scenario in Chromium and prints the output paths: the video first, then one line
per screenshot (\`screenshot\` steps).

Options:
  -o, --out <path>     Output file (default videos/<name>.webm; .mp4 implies --mp4)
  --no-video           Screenshots only: don't record (no ffmpeg needed), default speed 4
  --shots-dir <dir>    Screenshot directory (default: next to the video)
  --headed             Show the browser window
  --speed <n>          Pacing multiplier (2 = twice as fast)
  --fps <n>            Frames per second (default 60)
  --mp4                Convert to H.264 .mp4 (needs ffmpeg)
  --hq                 High quality: q95 frames encoded with ffmpeg to H.264 .mp4 (needs ffmpeg)
  --executable-path <path>  Browser binary to launch (overrides executablePath)
  --channel <name>     Installed browser channel, e.g. chrome (overrides channel)
  -q, --quiet          Don't log steps
  -h, --help           Show this help

Video: Playwright's ffmpeg (\`npx playwright install ffmpeg\`) or, when missing, the system ffmpeg
(PATH or FFMPEG_PATH). On failure the partial video is kept as <out>.failed.webm, screenshots
taken so far are kept and the failing moment is saved as <name>-failed.png (paths on stderr).

Exit codes: 0 ok, 1 recording failed, 2 usage error / invalid scenario.`,
  setup: `Usage: cue setup [--check]

Checks Bun, Playwright Chromium, Playwright ffmpeg and the system ffmpeg, then installs what is
missing with cue's own Playwright (\`playwright install chromium ffmpeg\`). The system ffmpeg is
never installed: the report prints the command for your OS.

Options:
  --check      Only check, install nothing (exit 1 when something required is missing)
  -h, --help   Show this help`,
  init: `Usage: cue init [name] [--force]

Writes <name>.yml (default demo.yml) with every step type commented. --force overwrites.`,
  validate: `Usage: cue validate <file.yml|file.json>

Validates the scenario (fields, steps, options) and prints issues with line numbers.
Exit code 0 when valid, 2 when not.`,
  steps: `Usage: cue steps

Lists every step with its options, plus top-level scenario fields.`,
};

function fail(msg: string, code: number = EXIT.usage): never {
  process.stderr.write(`cue: ${msg}\n`);
  process.exit(code);
}

function stepsReference() {
  const out = ['Steps (one key per list item, e.g. `- click: "#save"` + options):', ''];
  for (const [name, spec] of Object.entries(STEP_SPECS)) {
    const arg = { selector: '<selector>', string: '<text>', number: '<ms>', caption: '<text|null>', scroll: '<selector|px>', name: '<name>', none: '' }[spec.arg];
    out.push(`  ${name}${arg ? `: ${arg}` : ''}`.padEnd(34) + spec.doc);
    for (const [k, f] of Object.entries(spec.opts as Record<string, { kind: unknown; required?: boolean; doc: string }>))
      out.push(`      ${k}${f.required ? ' (required)' : ''}`.padEnd(34) + f.doc);
  }
  const aliases = Object.entries(STEP_ALIASES).map(([a, n]) => `${a} → ${n}`);
  out.push('', `Aliases: ${aliases.join(', ')}`, '', 'Scenario fields:', '');
  for (const [k, f] of Object.entries(SCENARIO_SPECS)) out.push(`  ${k}${'required' in f ? ' (required)' : ''}`.padEnd(34) + f.doc);
  return out.join('\n');
}

async function cmdRun(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      headed: { type: 'boolean' },
      speed: { type: 'string' },
      fps: { type: 'string' },
      mp4: { type: 'boolean' },
      hq: { type: 'boolean' },
      'no-video': { type: 'boolean' },
      'shots-dir': { type: 'string' },
      'executable-path': { type: 'string' },
      channel: { type: 'string' },
      quiet: { type: 'boolean', short: 'q' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(HELP.run);
  const file = positionals[0];
  if (!file) fail(`missing scenario file\n\n${HELP.run}`);
  if (!existsSync(file)) fail(`file not found: ${file}`);
  const format = formatOf(file);
  if (!format) fail(`unsupported file type "${extname(file)}" (use .yml, .yaml, .json or .ts)`);

  const num = (k: 'speed' | 'fps') => {
    const v = values[k];
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) fail(`--${k} must be a positive number, got "${v}"`);
    return n;
  };
  const overrides = Object.fromEntries(
    Object.entries({
      out: values.out,
      headed: values.headed,
      speed: num('speed'),
      fps: num('fps'),
      mp4: values.mp4,
      hq: values.hq,
      executablePath: values['executable-path'] && resolvePath(values['executable-path']),
      channel: values.channel,
      video: values['no-video'] ? false : undefined,
      screenshots: values['shots-dir'] !== undefined ? { dir: resolvePath(values['shots-dir']) } : undefined,
    }).filter(([, v]) => v !== undefined),
  );
  const log = values.quiet ? undefined : (m: string) => process.stderr.write(`  › ${m}\n`);

  const { runScenario, mergeScenario, CueValidationError } = await import('./recorder.ts');
  type Result = Awaited<ReturnType<typeof runScenario>>;
  try {
    let res: Result | undefined;
    if (format === 'ts') {
      // Escape hatch: default-export a scenario, or call record() yourself (overrides come via env).
      process.env.CUE_OVERRIDES = JSON.stringify(overrides);
      const mod = (await import(pathToFileURL(resolve(file)).href)) as { default?: unknown };
      const def = mod.default as Parameters<typeof runScenario>[0] | undefined;
      if (def && typeof def === 'object') {
        res = await runScenario(mergeScenario({ name: basename(file).replace(/\.[mc]?[tj]s$/, ''), log, ...def }, overrides));
      } else res = (globalThis as { __cueLastResult?: Result }).__cueLastResult;
      if (!res) fail(`${file} neither default-exported a scenario nor called record()`, EXIT.failed);
    } else {
      const loaded = loadScenarioFile(file);
      if (!loaded.ok) fail(`invalid scenario\n${formatIssues(file, loaded.issues)}`);
      res = await runScenario({ ...mergeScenario(loaded.data, overrides), log });
    }
    // Video first (existing consumers read line 1), then one line per screenshot.
    for (const p of [res.video, ...res.screenshots]) if (p) console.log(p);
  } catch (e) {
    if (e instanceof CueValidationError) fail(e.message, EXIT.usage);
    fail(e instanceof Error ? e.message : String(e), EXIT.failed);
  }
}

async function cmdSetup(argv: string[]) {
  const { values } = parseArgs({ args: argv, options: { check: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) return console.log(HELP.setup);
  const { evaluate, formatRows, gatherFacts, installPlaywright } = await import('./setup.ts');
  let facts = gatherFacts();
  if (!values.check && (facts.chromium === false || facts.bundledFfmpeg === false)) {
    process.stderr.write('Installing Playwright Chromium + ffmpeg...\n');
    if (!installPlaywright()) fail('playwright install failed (see output above)', EXIT.failed);
    facts = gatherFacts();
  }
  const { rows, ok } = evaluate(facts);
  console.log(formatRows(rows));
  if (!ok) fail(values.check ? 'missing requirements (run `cue setup` to install)' : 'missing requirements', EXIT.failed);
}

function cmdInit(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { force: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) return console.log(HELP.init);
  const name = positionals[0] ?? 'demo';
  const file = /\.(ya?ml)$/i.test(name) ? name : `${name}.yml`;
  if (existsSync(file) && !values.force) fail(`${file} already exists (use --force to overwrite)`);
  writeFileSync(file, STARTER.replaceAll('{{name}}', basename(file).replace(/\.ya?ml$/i, '')));
  console.log(resolve(file));
}

function cmdValidate(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { help: { type: 'boolean', short: 'h' } } });
  if (values.help) return console.log(HELP.validate);
  const file = positionals[0];
  if (!file) fail(`missing scenario file\n\n${HELP.validate}`);
  if (!existsSync(file)) fail(`file not found: ${file}`);
  const format = formatOf(file);
  if (format !== 'yaml' && format !== 'json') fail('validate supports .yml, .yaml and .json (.ts scenarios are type-checked by TypeScript)');
  const res = loadScenarioFile(file);
  if (!res.ok) {
    process.stderr.write(`${formatIssues(file, res.issues)}\n`);
    process.exit(EXIT.usage);
  }
  console.log(`${file}: ok (${res.data.steps.length} steps)`);
}

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'setup':
      return cmdSetup(rest);
    case 'run':
      return cmdRun(rest);
    case 'init':
      return cmdInit(rest);
    case 'validate':
      return cmdValidate(rest);
    case 'steps':
      return console.log(stepsReference());
    case '-v':
    case '--version':
      return console.log(VERSION);
    case undefined:
    case '-h':
    case '--help':
    case 'help':
      return console.log(rest[0] && rest[0] in HELP ? HELP[rest[0] as keyof typeof HELP] : HELP.main);
    default:
      fail(`unknown command "${cmd}"\n\n${HELP.main}`);
  }
}

try {
  await main(process.argv.slice(2));
} catch (e) {
  // parseArgs errors (unknown flag etc.)
  fail(e instanceof Error ? e.message : String(e));
}
