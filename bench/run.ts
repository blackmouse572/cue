#!/usr/bin/env bun
// Agent-cost benchmark: same brief, fresh `claude -p` per run, with cue (arm "cue") vs Playwright + ffmpeg only (arm "nocue").
// Usage: bun bench/run.ts --task T1,T2,T3 --arm cue,nocue --reps 3 [--model sonnet] [--date YYYY-MM-DD]
//        bun bench/run.ts --reparse [--date …]   recompute usage of results/<date>.json from the kept transcripts
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkVideo, type Check } from './check.ts';

const BENCH = import.meta.dir;
const REPO = resolve(BENCH, '..');
const PORT = 4173;

const { values: args } = parseArgs({
  options: {
    task: { type: 'string', default: 'T1' },
    arm: { type: 'string', default: 'cue,nocue' },
    reps: { type: 'string', default: '1' },
    'rep-start': { type: 'string', default: '1' },
    model: { type: 'string', default: 'sonnet' },
    date: { type: 'string', default: new Date().toISOString().slice(0, 10) },
    'max-turns': { type: 'string', default: '80' },
    'max-budget': { type: 'string', default: '3' },
    'timeout-min': { type: 'string', default: '25' },
    reparse: { type: 'boolean', default: false },
  },
});

export type Arm = 'cue' | 'nocue';
export interface RunResult {
  id: string;
  task: string;
  arm: Arm;
  rep: number;
  model: string;
  claudeVersion: string;
  startedAt: string;
  /** result subtype from claude (success, error_max_turns, error_max_budget_usd, …) or "timeout" / "no-result" */
  status: string;
  tokens: { input: number; cacheCreation: number; cacheRead: number; output: number };
  costUsd: number;
  numTurns: number;
  /** wall clock of the claude process */
  durationMs: number;
  check: Check;
  pass: boolean;
}

const TOOLS: Record<Arm, (run: string) => string> = {
  cue: (run) =>
    `Tools on this machine: the \`cue\` CLI (scripted UI demo-video recorder) is on PATH — read its agent skill at ${run}/tools/cue-skill/SKILL.md before using it. ffmpeg and ffprobe are on PATH.`,
  nocue: () =>
    'Tools on this machine: Node.js with the `playwright` npm package already installed (resolvable from the current folder; Chromium is downloaded). ffmpeg and ffprobe are on PATH.',
};

/** Captions/text the video must show (OCR), and text it must not show. */
const EXPECT: Record<string, { must: string[]; mustNot?: string[] }> = {
  T1: { must: ['Open the settings page', 'Update your profile', 'Save and confirm', 'Settings saved'] },
  T2: { must: ['Update your profile', 'Save settings', 'Invite a teammate', 'New member added', 'Settings saved', 'grace@acme.test'] },
  T3: { must: ['Open the settings page', 'Edit name and theme', 'Save and confirm', 'Settings saved'], mustNot: ['Update your profile'] },
};

function cleanEnv(arm: Arm, run: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^(CLAUDE|ANTHROPIC_MODEL|AI_AGENT|ORCA_)/.test(k) || k === 'CLAUDECODE') continue;
    env[k] = v;
  }
  const bunDir = dirname(process.execPath);
  const path = (env.PATH ?? '').split(':').filter((p) => p && p !== bunDir && !p.includes('/.bun/'));
  const node = Bun.which('node');
  if (node) path.unshift(dirname(node));
  if (arm === 'cue') path.unshift(join(run, 'tools/bin'), bunDir);
  env.PATH = [...new Set(path)].join(':');
  return env;
}

function setupArm(arm: Arm, run: string) {
  if (arm === 'cue') {
    mkdirSync(join(run, 'tools/bin'), { recursive: true });
    const shim = join(run, 'tools/bin/cue');
    writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${REPO}/src/cli.ts" "$@"\n`, { mode: 0o755 });
    cpSync(join(REPO, 'skills/cue'), join(run, 'tools/cue-skill'), { recursive: true });
  } else {
    // Node walks up from work/ and finds <run>/node_modules/playwright
    symlinkSync(join(REPO, 'node_modules'), join(run, 'node_modules'));
  }
}

const readdirSyncSafe = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

/** Top-level /tmp entries the agent created during the run (e.g. /tmp/demo_s), so they can be moved out between runs. */
function tmpEntries(transcript: string, since: number): string[] {
  const names = [...transcript.matchAll(/(?:\/private)?\/tmp\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]!);
  return [...new Set(names)].filter((n) => {
    const st = statSync(join('/tmp', n), { throwIfNoEntry: false });
    return !!st && (st.isDirectory() || st.isFile()) && st.birthtimeMs >= since;
  });
}

/**
 * Usage from a stream-json transcript. A session that waits on background tasks emits one `result` per
 * wake-up: cost and modelUsage are cumulative (take the last), num_turns is per segment (sum them).
 */
export function usage(transcript: string) {
  const results = transcript
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l))
    .filter((e) => e.type === 'result');
  const last = results.at(-1);
  const mu = last?.modelUsage as Record<string, any> | undefined;
  return {
    status: (last?.subtype as string | undefined) ?? 'no-result',
    model: Object.keys(mu ?? {}).join('+'),
    tokens: {
      input: sum(mu, 'inputTokens'),
      cacheCreation: sum(mu, 'cacheCreationInputTokens'),
      cacheRead: sum(mu, 'cacheReadInputTokens'),
      output: sum(mu, 'outputTokens'),
    },
    costUsd: (last?.total_cost_usd as number | undefined) ?? 0,
    numTurns: results.reduce((n, e) => n + (e.num_turns ?? 0), 0),
  };
}

function sum(model: Record<string, any> | undefined, key: string): number {
  return Object.values(model ?? {}).reduce((n, m) => n + (m?.[key] ?? 0), 0);
}

async function runOne(task: string, arm: Arm, rep: number, claudeVersion: string): Promise<RunResult> {
  const id = `${task}-${arm}-${rep}`;
  const keep = join(BENCH, '.runs', args.date!, id);
  rmSync(keep, { recursive: true, force: true });
  mkdirSync(keep, { recursive: true });
  const run = mkdtempSync(join(tmpdir(), `cue-bench-${id}-`));
  const work = join(run, 'work');
  if (task === 'T3') {
    const from = join(BENCH, '.runs', args.date!, `T1-${arm}-${rep}`, 'work');
    if (!existsSync(join(from, 'demo.mp4'))) throw new Error(`${id}: needs a finished ${from}/demo.mp4 (run T1 first)`);
    cpSync(from, work, { recursive: true, verbatimSymlinks: true });
    // Restore what T1 left in /tmp, as a retake right after the first take would find it
    const tmp = join(dirname(from), 'tmp');
    if (existsSync(tmp)) for (const n of readdirSync(tmp)) cpSync(join(tmp, n), join('/tmp', n), { recursive: true, verbatimSymlinks: true });
  } else mkdirSync(work);
  setupArm(arm, run);

  const brief = readFileSync(join(BENCH, 'tasks', `${task}.md`), 'utf8');
  const cmd = [
    'claude', '-p', brief,
    '--output-format', 'stream-json', '--verbose',
    '--model', args.model!,
    '--safe-mode', '--strict-mcp-config', '--no-session-persistence',
    '--dangerously-skip-permissions',
    '--max-turns', args['max-turns']!,
    '--max-budget-usd', args['max-budget']!,
    '--append-system-prompt', TOOLS[arm](run),
  ];
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  console.error(`▶ ${id} (${run})`);
  const proc = Bun.spawn(cmd, { cwd: work, env: cleanEnv(arm, run), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill('SIGKILL');
  }, Number(args['timeout-min']) * 60_000);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  await proc.exited;
  clearTimeout(timer);
  const wallMs = Date.now() - t0;
  writeFileSync(join(keep, 'transcript.jsonl'), out);
  if (err.trim()) writeFileSync(join(keep, 'stderr.txt'), err);

  const check = await checkVideo(join(work, 'demo.mp4'), EXPECT[task]!, keep);
  const u = usage(out);
  const status = timedOut ? 'timeout' : u.status;
  // Work dir (minus deps) is kept for T3 and for review
  cpSync(work, join(keep, 'work'), { recursive: true, verbatimSymlinks: true, filter: (src) => !src.includes('/node_modules') });
  // Move /tmp leftovers into the run's artifacts so the next run can't reuse them
  const restored = task === 'T3' ? readdirSyncSafe(join(BENCH, '.runs', args.date!, `T1-${arm}-${rep}`, 'tmp')) : [];
  for (const n of new Set([...tmpEntries(out, t0), ...restored])) {
    const src = join('/tmp', n);
    if (!existsSync(src)) continue;
    cpSync(src, join(keep, 'tmp', n), { recursive: true, verbatimSymlinks: true, filter: (p) => !p.includes('/node_modules') });
    rmSync(src, { recursive: true, force: true });
  }
  rmSync(run, { recursive: true, force: true });

  const r: RunResult = {
    id,
    task,
    arm,
    rep,
    model: u.model || args.model!,
    claudeVersion,
    startedAt,
    status,
    tokens: u.tokens,
    costUsd: u.costUsd,
    numTurns: u.numTurns,
    durationMs: wallMs,
    check,
    pass: status === 'success' && check.pass,
  };
  console.error(`  ${r.pass ? 'PASS' : 'FAIL'} ${status} $${r.costUsd.toFixed(3)} ${r.numTurns} turns ${(r.durationMs / 60000).toFixed(1)} min ${check.reason}`);
  return r;
}

if (args.reparse) {
  const file = join(BENCH, 'results', `${args.date}.json`);
  const data = JSON.parse(readFileSync(file, 'utf8')) as { runs: RunResult[] };
  for (const r of data.runs) {
    const t = join(BENCH, '.runs', args.date!, r.id, 'transcript.jsonl');
    const u = usage(readFileSync(t, 'utf8'));
    Object.assign(r, { tokens: u.tokens, costUsd: u.costUsd, numTurns: u.numTurns });
    // Transcript is written right when claude exits
    r.durationMs = statSync(t).mtimeMs - Date.parse(r.startedAt);
  }
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  console.error(`reparsed ${data.runs.length} runs in ${file}`);
  process.exit(0);
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    let path = new URL(req.url).pathname;
    if (path.endsWith('/')) path += 'index.html';
    const file = Bun.file(join(BENCH, 'app', path));
    return (await file.exists()) ? new Response(file) : new Response('Not found', { status: 404 });
  },
});

const claudeVersion = (await new Response(Bun.spawn(['claude', '--version']).stdout).text()).trim();
const resultsFile = join(BENCH, 'results', `${args.date}.json`);
const results: RunResult[] = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')).runs : [];
const tasks = args.task!.split(',');
const arms = args.arm!.split(',') as Arm[];
const start = Number(args['rep-start']);
try {
  for (let rep = start; rep < start + Number(args.reps); rep++)
    for (const task of tasks)
      for (const arm of arms) {
        const r = await runOne(task, arm, rep, claudeVersion);
        const i = results.findIndex((x) => x.id === r.id);
        if (i >= 0) results[i] = r;
        else results.push(r);
        results.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
        mkdirSync(dirname(resultsFile), { recursive: true });
        writeFileSync(resultsFile, JSON.stringify({ date: args.date, runs: results }, null, 2) + '\n');
      }
} finally {
  server.stop(true);
}
console.error(`results: ${resultsFile} (${readdirSync(join(BENCH, '.runs', args.date!)).length} runs kept in bench/.runs/${args.date})`);
