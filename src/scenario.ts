import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { validateScenario, type Issue, type ScenarioData } from './schema.ts';

export interface LoadedScenario {
  data: ScenarioData;
  issues: Issue[];
}

/** Parse YAML (Bun built-in) or JSON text. Syntax errors become issues. */
export function parseText(text: string, format: 'yaml' | 'json'): { value?: unknown; issues: Issue[] } {
  try {
    return { value: format === 'json' ? JSON.parse(text) : Bun.YAML.parse(text), issues: [] };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const line = /line (\d+)/i.exec(msg)?.[1];
    return { issues: [{ path: '', message: `${format.toUpperCase()} syntax error: ${msg}`, line: line ? Number(line) : undefined }] };
  }
}

/**
 * Best-effort line lookup for an issue path like `steps[3].zoom` in block-style YAML.
 * Returns undefined when the layout is unusual (flow style, JSON, anchors...).
 */
export function lineOf(text: string, path: string): number | undefined {
  const lines = text.split('\n');
  const segs = [...path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((m) => (m[2] !== undefined ? Number(m[2]) : m[1]!));
  let from = 0;
  let to = lines.length;
  let indent = -1;
  let found: number | undefined;
  const ind = (l: string) => l.length - l.trimStart().length;
  const skip = (l: string) => !l.trim() || l.trimStart().startsWith('#');

  for (const seg of segs) {
    let hit = -1;
    if (typeof seg === 'number') {
      let count = -1;
      let itemIndent = -1;
      for (let i = from; i < to; i++) {
        const l = lines[i]!;
        if (skip(l)) continue;
        if (!/^\s*- ?/.test(l)) continue;
        if (itemIndent === -1) itemIndent = ind(l);
        if (ind(l) !== itemIndent) continue;
        if (++count === seg) {
          hit = i;
          break;
        }
      }
      if (hit === -1) return found;
      indent = ind(lines[hit]!);
      // Item spans until the next line at the same-or-lower indent that is not deeper content.
      let end = hit + 1;
      while (end < to && (skip(lines[end]!) || ind(lines[end]!) > indent)) end++;
      [from, to, found] = [hit, end, hit + 1];
    } else {
      const re = new RegExp(`^\\s*(- )?["']?${seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*:`);
      for (let i = from; i < to; i++) {
        const l = lines[i]!;
        if (!skip(l) && re.test(l) && (indent === -1 || ind(l) >= indent)) {
          hit = i;
          break;
        }
      }
      if (hit === -1) return found;
      const own = ind(lines[hit]!) + (lines[hit]!.trimStart().startsWith('- ') ? 2 : 0);
      const inside = (l: string) => skip(l) || ind(l) > own || (ind(l) === own && l.trimStart().startsWith('- '));
      let end = hit + 1;
      while (end < to && inside(lines[end]!)) end++;
      indent = own;
      [from, to, found] = [hit + 1, end, hit + 1];
    }
  }
  return found;
}

/** Parse + validate scenario text; issues carry line numbers when they can be found. */
export function loadScenarioText(text: string, format: 'yaml' | 'json'): LoadedScenario & { ok: boolean } {
  const parsed = parseText(text, format);
  if (parsed.issues.length) return { data: {} as ScenarioData, issues: parsed.issues, ok: false };
  const { scenario, issues } = validateScenario(parsed.value);
  const withLines = issues.map((i) => ({ ...i, line: i.line ?? (format === 'yaml' && i.path ? lineOf(text, i.path) : undefined) }));
  return { data: (scenario?.data ?? parsed.value) as ScenarioData, issues: withLines, ok: !!scenario };
}

export function formatOf(file: string): 'yaml' | 'json' | 'ts' | undefined {
  const ext = extname(file).toLowerCase();
  if (ext === '.yml' || ext === '.yaml') return 'yaml';
  if (ext === '.json') return 'json';
  if (['.ts', '.mts', '.js', '.mjs'].includes(ext)) return 'ts';
  return undefined;
}

/** Load a .yml/.yaml/.json scenario file. Name defaults to the file name. */
export function loadScenarioFile(file: string): LoadedScenario & { ok: boolean } {
  const format = formatOf(file);
  if (format !== 'yaml' && format !== 'json') throw new Error(`not a YAML/JSON scenario: ${file}`);
  const res = loadScenarioText(readFileSync(file, 'utf8'), format);
  if (res.ok && !res.data.name) res.data = { ...res.data, name: basename(file).replace(/\.(ya?ml|json)$/i, '') };
  if (res.ok && res.data.serve) res.data = { ...res.data, serve: resolve(dirname(file), res.data.serve) };
  const c = res.data.cursor;
  if (res.ok && typeof c === 'object' && c.src && !/^(data|https?):/i.test(c.src)) res.data = { ...res.data, cursor: { ...c, src: resolve(dirname(file), c.src) } };
  const init = res.data.initScript;
  if (res.ok && typeof init === 'object') res.data = { ...res.data, initScript: { path: resolvePath(init.path, dirname(file)) } };
  if (res.ok && res.data.executablePath) res.data = { ...res.data, executablePath: resolvePath(res.data.executablePath, dirname(file)) };
  return res;
}

/** Expand a leading `~` and resolve against `base` (default cwd). */
export function resolvePath(p: string, base = process.cwd()) {
  return resolve(base, p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p);
}

export function formatIssues(file: string, issues: Issue[]): string {
  return issues.map((i) => `${file}${i.line ? `:${i.line}` : ''}: ${i.path ? `${i.path}: ` : ''}${i.message}`).join('\n');
}
