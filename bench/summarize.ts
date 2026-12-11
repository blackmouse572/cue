#!/usr/bin/env bun
// Markdown table of medians per task × arm from bench/results/<date>.json.
// Usage: bun bench/summarize.ts [results/<date>.json]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunResult } from './run.ts';

const dir = join(import.meta.dir, 'results');
const file = process.argv[2] ?? join(dir, readdirSync(dir).filter((f) => f.endsWith('.json')).sort().at(-1)!);
const { date, runs } = JSON.parse(readFileSync(file, 'utf8')) as { date: string; runs: RunResult[] };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));
const tokensIn = (r: RunResult) => r.tokens.input + r.tokens.cacheCreation + r.tokens.cacheRead;

interface Row { n: number; pass: number; tin: number; tout: number; usd: number; turns: number; min: number }
const rows = new Map<string, Row>();
for (const task of [...new Set(runs.map((r) => r.task))].sort())
  for (const arm of ['cue', 'nocue'] as const) {
    const rs = runs.filter((r) => r.task === task && r.arm === arm);
    if (!rs.length) continue;
    rows.set(`${task}/${arm}`, {
      n: rs.length,
      pass: rs.filter((r) => r.pass).length,
      tin: median(rs.map(tokensIn)),
      tout: median(rs.map((r) => r.tokens.output)),
      usd: median(rs.map((r) => r.costUsd)),
      turns: median(rs.map((r) => r.numTurns)),
      min: median(rs.map((r) => r.durationMs / 60000)),
    });
  }

const models = [...new Set(runs.map((r) => r.model))].join(', ');
const total = runs.reduce((n, r) => n + r.costUsd, 0);
console.log(`Model: ${models} · Claude Code ${runs[0]?.claudeVersion ?? '?'} · ${date} · ${runs.length} runs, total $${total.toFixed(2)}\n`);
console.log('| Task | Arm | Success | Tokens in (incl. cache) | Tokens out | USD | Turns | Minutes |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
for (const [key, r] of rows) {
  const [task, arm] = key.split('/');
  console.log(`| ${task} | ${arm === 'cue' ? 'with cue' : 'without cue'} | ${r.pass}/${r.n} | ${k(r.tin)} | ${k(r.tout)} | $${r.usd.toFixed(2)} | ${r.turns} | ${r.min.toFixed(1)} |`);
}
console.log('\nRatio without / with cue (medians):\n');
console.log('| Task | Tokens in | Tokens out | USD | Turns | Minutes |');
console.log('| --- | --- | --- | --- | --- | --- |');
for (const task of [...new Set(runs.map((r) => r.task))].sort()) {
  const a = rows.get(`${task}/cue`);
  const b = rows.get(`${task}/nocue`);
  if (!a || !b) continue;
  const x = (p: number, q: number) => (q ? `${(p / q).toFixed(1)}×` : '–');
  console.log(`| ${task} | ${x(b.tin, a.tin)} | ${x(b.tout, a.tout)} | ${x(b.usd, a.usd)} | ${x(b.turns, a.turns)} | ${x(b.min, a.min)} |`);
}
