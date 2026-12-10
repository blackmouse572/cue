// Single source of truth for steps + scenario fields.
// YAML/JSON validation and the SDK's TypeScript types are both derived from the specs below.

type Scalar = 'string' | 'number' | 'boolean' | 'zoom';
type Kind = Scalar | readonly string[];

interface FieldSpec {
  readonly kind: Kind;
  readonly required?: boolean;
  readonly doc: string;
}

/** Main argument of a step (the value under the step's key). */
type ArgKind = 'selector' | 'string' | 'number' | 'caption' | 'scroll' | 'name' | 'none';

interface StepSpec {
  readonly arg: ArgKind;
  readonly doc: string;
  readonly opts: Readonly<Record<string, FieldSpec>>;
}

const PLACEMENTS = ['auto', 'top', 'bottom', 'left', 'right'] as const;

const ZOOM = { kind: 'zoom', doc: 'Zoom into the target before acting: scale (e.g. 1.8) or true for the default scale.' } as const;
const NOTE = { kind: 'string', doc: 'Callout bubble pointing at the target.' } as const;
const HOLD = { kind: 'number', doc: 'Milliseconds to hold after the step (default: pacing.step, or pacing.note when a note is shown).' } as const;
const PLACEMENT = { kind: PLACEMENTS, doc: 'Callout side.' } as const;
const CAPTION = { kind: 'string', doc: 'Set the caption bar text before the step.' } as const;
const CURSOR = { kind: 'boolean', doc: 'false hides the cursor for this step (fades back on the next step).' } as const;

export const CURSOR_STYLES = ['macos', 'pointer', 'dot', 'custom'] as const;
export const CLICK_EFFECTS = ['ripple', 'pulse', 'none'] as const;

export const STEP_SPECS = {
  goto: {
    arg: 'string',
    doc: 'Navigate to a URL (relative to baseUrl/url).',
    opts: {
      waitUntil: { kind: ['load', 'domcontentloaded', 'networkidle', 'commit'], doc: 'Navigation wait condition (default load).' },
      caption: CAPTION,
      hold: HOLD,
    },
  },
  click: {
    arg: 'selector',
    doc: 'Glide the cursor to the element and click it.',
    opts: { zoom: ZOOM, note: NOTE, placement: PLACEMENT, caption: CAPTION, cursor: CURSOR, hold: HOLD },
  },
  hover: {
    arg: 'selector',
    doc: 'Glide the cursor to the element and hover it.',
    opts: { zoom: ZOOM, note: NOTE, placement: PLACEMENT, caption: CAPTION, cursor: CURSOR, hold: HOLD },
  },
  type: {
    arg: 'selector',
    doc: 'Click the field and type text visibly, one character at a time.',
    opts: {
      text: { kind: 'string', required: true, doc: 'Text to type.' },
      clear: { kind: 'boolean', doc: 'Clear the field first (default true).' },
      delay: { kind: 'number', doc: 'Per-character delay in ms (default pacing.type).' },
      zoom: ZOOM,
      note: NOTE,
      placement: PLACEMENT,
      caption: CAPTION,
      cursor: CURSOR,
      hold: HOLD,
    },
  },
  fill: {
    arg: 'selector',
    doc: 'Set a field value instantly (no cursor, no typing). Meant for login/setup.',
    opts: { text: { kind: 'string', required: true, doc: 'Value to fill.' } },
  },
  press: {
    arg: 'string',
    doc: 'Press a key or chord, e.g. Enter, Control+A.',
    opts: { caption: CAPTION, hold: HOLD },
  },
  highlight: {
    arg: 'selector',
    doc: 'Draw a highlight box around the element (optionally dimming the rest).',
    opts: {
      dim: { kind: 'boolean', doc: 'Dim everything except the element (default true).' },
      zoom: ZOOM,
      note: NOTE,
      placement: PLACEMENT,
      caption: CAPTION,
      cursor: CURSOR,
      hold: HOLD,
    },
  },
  note: {
    arg: 'selector',
    doc: 'Show a callout bubble with an arrow pointing at the element.',
    opts: {
      text: { kind: 'string', required: true, doc: 'Callout text.' },
      zoom: ZOOM,
      placement: PLACEMENT,
      caption: CAPTION,
      cursor: CURSOR,
      hold: HOLD,
    },
  },
  caption: {
    arg: 'caption',
    doc: 'Set the bottom caption bar (null or empty clears it). Stays until replaced.',
    opts: { hold: HOLD },
  },
  zoom: {
    arg: 'selector',
    doc: 'Smoothly zoom into the element. Stays zoomed until zoomOut, another zoom or goto.',
    opts: { scale: { kind: 'number', doc: 'Zoom scale (default 1.8).' }, caption: CAPTION, cursor: CURSOR, hold: HOLD },
  },
  zoomOut: {
    arg: 'none',
    doc: 'Smoothly restore the page to 1x.',
    opts: { hold: HOLD },
  },
  pause: {
    arg: 'number',
    doc: 'Wait for N milliseconds (not affected by speed).',
    opts: {},
  },
  scroll: {
    arg: 'scroll',
    doc: 'Smooth-scroll an element into view (selector) or by N pixels (number, negative = up).',
    opts: { caption: CAPTION, hold: HOLD },
  },
  screenshot: {
    arg: 'name',
    doc: 'Save a PNG of the viewport to <screenshots.dir>/<scenario>-<name>.png. Never shows up in the video.',
    opts: {
      selector: { kind: 'string', doc: 'Only this element (scrolled into view first).' },
      padding: { kind: 'number', doc: 'Extra px around the selector crop (default 0).' },
      fullPage: { kind: 'boolean', doc: 'The whole scrollable page instead of the viewport.' },
      overlays: { kind: 'boolean', doc: 'false = clean app UI: no cursor, highlight, note or caption (default true).' },
      caption: CAPTION,
      hold: { kind: 'number', doc: 'Milliseconds to hold after the shot (default 0).' },
    },
  },
  waitFor: {
    arg: 'selector',
    doc: 'Wait for an element to reach a state.',
    opts: {
      state: { kind: ['visible', 'attached', 'hidden', 'detached'], doc: 'Default visible.' },
      timeout: { kind: 'number', doc: 'Timeout in ms (default 15000).' },
    },
  },
} as const satisfies Record<string, StepSpec>;

/** Accepted alternative step keys. */
export const STEP_ALIASES: Record<string, StepName> = { callout: 'note', wait: 'pause', navigate: 'goto' };

export const SCENARIO_SPECS = {
  name: { kind: 'string', doc: 'Scenario name (default: file name). Used for the default output path.' },
  serve: { kind: 'string', doc: 'Serve this directory over a local static server (path relative to the scenario file); url/goto resolve against it.' },
  url: { kind: 'string', doc: 'Start URL, opened before recording starts. Also the base for relative goto.' },
  baseUrl: { kind: 'string', doc: 'Base for relative goto when it differs from url.' },
  viewport: { kind: 'viewport', doc: 'Viewport and video size, e.g. { width: 1440, height: 900 } (default 1280x720).' },
  out: { kind: 'string', doc: 'Output video path (default videos/<name>.webm, or .mp4 with mp4/hq).' },
  video: { kind: 'boolean', doc: 'false = screenshots only: nothing recorded, faster default pacing (speed 4). CLI: --no-video.' },
  screenshots: { kind: 'screenshots', doc: '{ dir, failure }: PNG directory (default: next to the video) and whether to save <name>-failed.png on failure (default true).' },
  speed: { kind: 'number', doc: 'Pacing multiplier: 2 = twice as fast, 0.5 = slower (default 1).' },
  fps: { kind: 'number', doc: 'Frames per second (default 60: motion is integrated per display frame).' },
  headed: { kind: 'boolean', doc: 'Show the browser window.' },
  executablePath: { kind: 'string', doc: 'Browser binary to launch instead of Playwright\'s Chromium (~ and paths relative to the scenario file work).' },
  channel: { kind: 'string', doc: 'Installed browser channel instead of Playwright\'s Chromium, e.g. chrome, msedge.' },
  initScript: { kind: 'initScript', doc: 'JS run in every page before app scripts (login + recording): code string or { path: file.js }. E.g. set localStorage, stub Date, hide banners.' },
  hq: { kind: 'boolean', doc: 'High quality: JPEG q95 frames encoded by ffmpeg to H.264 .mp4, CRF 14 (requires ffmpeg).' },
  mp4: { kind: 'boolean', doc: 'Convert the .webm to .mp4 with ffmpeg (requires ffmpeg).' },
  storageState: { kind: 'string', doc: 'Playwright storageState JSON (cookies/localStorage) for authenticated pages.' },
  login: { kind: 'login', doc: 'Steps run before recording (not recorded), e.g. goto + fill + click. Session carries over.' },
  cursor: { kind: 'cursor', doc: 'false hides the ghost cursor; or { style, src, size, hotspot, color, clickEffect } (see README).' },
  accent: { kind: 'string', doc: 'Accent colour for highlights (default #f59e0b).' },
  pacing: { kind: 'pacing', doc: 'Fine-tune timings in ms: move, preClick, postClick, type, zoom, scroll, step, note.' },
  steps: { kind: 'steps', required: true, doc: 'Steps to perform, in order.' },
} as const;

export const PACING_KEYS = ['move', 'preClick', 'postClick', 'type', 'zoom', 'scroll', 'step', 'note'] as const;

export const CURSOR_SPECS = {
  style: { kind: CURSOR_STYLES, doc: 'macos (arrow, hand over clickables; default) | pointer (arrow only) | dot | custom (needs src).' },
  src: { kind: 'string', doc: 'Image for style custom: .svg/.png path (relative to the scenario file) or data: URL.' },
  size: { kind: 'number', doc: 'Cursor size in px (default 26; dot 20).' },
  hotspot: { kind: 'point', doc: 'Click point inside the image, [x, y] in px at `size` (default arrow tip / dot centre).' },
  color: { kind: 'string', doc: 'Fill colour (arrow/hand/dot; default #111, dot #111 at 55%).' },
  clickEffect: { kind: CLICK_EFFECTS, doc: 'ripple (default) | pulse | none.' },
} as const;

// ---------- derived types ----------

export type StepName = keyof typeof STEP_SPECS;
type Specs = typeof STEP_SPECS;

type FieldType<K> = K extends 'string'
  ? string
  : K extends 'number'
    ? number
    : K extends 'boolean'
      ? boolean
      : K extends 'zoom'
        ? number | boolean
        : K extends readonly (infer E)[]
          ? E
          : never;

type ArgType<A> = A extends 'selector' | 'string' | 'name'
  ? string
  : A extends 'number'
    ? number
    : A extends 'caption'
      ? string | null
      : A extends 'scroll'
        ? string | number
        : A extends 'none'
          ? true | null
          : never;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type OptsOf<O> = Simplify<
  { -readonly [K in keyof O as O[K] extends { required: true } ? K : never]: FieldType<O[K] extends FieldSpec ? O[K]['kind'] : never> } & {
    -readonly [K in keyof O as O[K] extends { required: true } ? never : K]?: FieldType<O[K] extends FieldSpec ? O[K]['kind'] : never>;
  }
>;

/** Options for step `N` (everything except the main argument). */
export type StepOptions<N extends StepName> = OptsOf<Specs[N]['opts']>;

/** The main argument of step `N`. */
export type StepArg<N extends StepName> = ArgType<Specs[N]['arg']>;

/** One step as written in YAML/JSON or a scenario object, e.g. `{ click: '#save', zoom: 1.8 }`. */
export type StepObject = { [N in StepName]: Simplify<{ [P in N]: StepArg<N> } & StepOptions<N>> }[StepName];

type NoArgSteps = { [N in StepName]: Specs[N]['arg'] extends 'none' ? N : never }[StepName];

/** A step: an object with exactly one step key, or a bare name for steps without arguments (`zoomOut`). */
export type Step = StepObject | NoArgSteps;

export type PacingKey = (typeof PACING_KEYS)[number];
export type Pacing = Record<PacingKey, number>;

export interface Viewport {
  width: number;
  height: number;
}

/** Ghost cursor appearance (scenario `cursor:` / SDK). */
export type CursorOptions = {
  -readonly [K in keyof typeof CURSOR_SPECS]?: (typeof CURSOR_SPECS)[K]['kind'] extends 'point' ? [number, number] : FieldType<(typeof CURSOR_SPECS)[K]['kind']>;
};

/** `initScript:` file form; path is relative to the scenario file. */
export interface InitScriptFile {
  path: string;
}

export interface LoginBlock {
  /** Optional start URL for the login steps (default: scenario url). */
  url?: string;
  steps: Step[];
}

/** `screenshots:` options. */
export interface ScreenshotsOptions {
  /** Directory for PNGs (default: the video's directory). CLI: --shots-dir. */
  dir?: string;
  /** Save `<name>-failed.png` when a step fails (default true). */
  failure?: boolean;
}

type ScenarioKind<K> = K extends 'viewport'
  ? Viewport
  : K extends 'cursor'
    ? boolean | CursorOptions
  : K extends 'login'
    ? LoginBlock
  : K extends 'screenshots'
    ? ScreenshotsOptions
  : K extends 'initScript'
    ? string | InitScriptFile
    : K extends 'pacing'
      ? Partial<Pacing>
      : K extends 'steps'
        ? Step[]
        : FieldType<K>;

type ScenarioSpecs = typeof SCENARIO_SPECS;

/** Scenario file contents (YAML/JSON) — also accepted by `record()`. */
export type ScenarioData = Simplify<
  { -readonly [K in keyof ScenarioSpecs as ScenarioSpecs[K] extends { required: true } ? K : never]: ScenarioKind<ScenarioSpecs[K]['kind']> } & {
    -readonly [K in keyof ScenarioSpecs as ScenarioSpecs[K] extends { required: true } ? never : K]?: ScenarioKind<ScenarioSpecs[K]['kind']>;
  }
>;

// ---------- validation ----------

export interface Issue {
  /** JSON-ish path, e.g. `steps[3].zoom`. */
  path: string;
  message: string;
  line?: number;
}

/** Normalised step: name + arg + options. */
export interface ParsedStep {
  name: StepName;
  arg: unknown;
  opts: Record<string, unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function typeName(v: unknown) {
  return v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
}

/** Closest candidate by edit distance, for "did you mean" hints. */
export function suggest(word: string, candidates: readonly string[]): string | undefined {
  const dist = (a: string, b: string) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0]![j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++)
        d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length]![b.length]!;
  };
  let best: string | undefined;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = dist(word.toLowerCase(), c.toLowerCase());
    if (d < bestD) [best, bestD] = [c, d];
  }
  return bestD <= Math.max(2, Math.floor(word.length / 3)) ? best : undefined;
}

const hint = (word: string, candidates: readonly string[]) => {
  const s = suggest(word, candidates);
  return s ? ` (did you mean "${s}"?)` : '';
};

function checkField(kind: Kind, v: unknown): string | undefined {
  if (Array.isArray(kind)) return kind.includes(v as string) ? undefined : `must be one of ${kind.map((k) => `"${k}"`).join(', ')}`;
  switch (kind) {
    case 'string':
      return typeof v === 'string' ? undefined : `must be a string, got ${typeName(v)}`;
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? undefined : `must be a number, got ${typeName(v)}`;
    case 'boolean':
      return typeof v === 'boolean' ? undefined : `must be true/false, got ${typeName(v)}`;
    case 'zoom':
      if (typeof v === 'boolean') return undefined;
      return typeof v === 'number' && v >= 1 && v <= 6 ? undefined : 'must be true/false or a scale between 1 and 6';
  }
  return undefined;
}

function checkArg(kind: ArgKind, v: unknown): string | undefined {
  switch (kind) {
    case 'selector':
    case 'string':
      return typeof v === 'string' && v.trim() !== '' ? undefined : `needs a non-empty ${kind === 'selector' ? 'selector' : 'string'}, got ${typeName(v)}`;
    case 'number':
      return typeof v === 'number' && v >= 0 ? undefined : `needs a number of milliseconds, got ${typeName(v)}`;
    case 'caption':
      return typeof v === 'string' || v === null ? undefined : `needs text (or null to clear), got ${typeName(v)}`;
    case 'scroll':
      return (typeof v === 'string' && v.trim() !== '') || typeof v === 'number' ? undefined : `needs a selector or a pixel amount, got ${typeName(v)}`;
    case 'name':
      return typeof v === 'string' && SHOT_NAME.test(v) && v !== 'failed'
        ? undefined
        : typeof v === 'string'
          ? `name "${v}" must be letters, digits, ".", "_" or "-" (not "failed": reserved for the failure shot)`
          : `needs a name, got ${typeName(v)}`;
    case 'none':
      return v === null || v === true || v === undefined ? undefined : 'takes no value (write `- zoomOut`)';
  }
}

const STEP_NAMES = Object.keys(STEP_SPECS) as StepName[];

/** File-safe screenshot name. */
export const SHOT_NAME = /^[A-Za-z0-9][\w.-]*$/;

/** Screenshot name error (format), or undefined. */
export const shotNameError = (name: unknown) => checkArg('name', name);

/** Validate and normalise one step. */
export function parseStep(raw: unknown, path: string, issues: Issue[]): ParsedStep | undefined {
  const known = [...STEP_NAMES, ...Object.keys(STEP_ALIASES)];
  if (typeof raw === 'string') {
    const name = (STEP_ALIASES[raw] ?? raw) as StepName;
    const spec = STEP_SPECS[name] as StepSpec | undefined;
    if (!spec) {
      issues.push({ path, message: `unknown step "${raw}"${hint(raw, known)}` });
      return undefined;
    }
    if (spec.arg !== 'none') {
      issues.push({ path, message: `step "${name}" needs a value, e.g. \`- ${name}: ...\`` });
      return undefined;
    }
    return { name, arg: null, opts: {} };
  }
  if (!isObj(raw)) {
    issues.push({ path, message: `a step must be an object like \`{ click: "#id" }\`, got ${typeName(raw)}` });
    return undefined;
  }
  const keys = Object.keys(raw);
  const stepKeys = keys.filter((k) => k in STEP_SPECS || k in STEP_ALIASES);
  // Some names are both steps and options (caption, zoom, note): the action is the key whose
  // spec accepts every other key as an option; ties go to the first key written.
  const specOf = (k: string): StepSpec => STEP_SPECS[(STEP_ALIASES[k] ?? k) as StepName];
  const fits = stepKeys.filter((k) => keys.every((o) => o === k || o in specOf(k).opts));
  if (stepKeys.length === 0) {
    issues.push({ path, message: `no step name found in {${keys.join(', ')}}; expected one of: ${STEP_NAMES.join(', ')}${keys[0] ? hint(keys[0], known) : ''}` });
    return undefined;
  }
  const actionKeys = fits.length ? fits : stepKeys;
  // No clean fit: complain about several actions only if more than one key can't be read as an option.
  if (!fits.length && stepKeys.filter((k) => !stepKeys.some((o) => o !== k && k in specOf(o).opts)).length > 1) {
    issues.push({ path, message: `step has several actions (${stepKeys.join(', ')}); split them into separate steps` });
    return undefined;
  }
  const key = actionKeys[0]!;
  const name = (STEP_ALIASES[key] ?? key) as StepName;
  const spec: StepSpec = STEP_SPECS[name];
  const before = issues.length;
  const argErr = checkArg(spec.arg, raw[key]);
  if (argErr) issues.push({ path: `${path}.${key}`, message: `${name} ${argErr}` });
  const opts: Record<string, unknown> = {};
  const optNames = Object.keys(spec.opts);
  for (const k of keys) {
    if (k === key) continue;
    const field = spec.opts[k];
    if (!field) {
      issues.push({
        path: `${path}.${k}`,
        message: `unknown option "${k}" for ${name}${hint(k, optNames)}${optNames.length ? `; allowed: ${optNames.join(', ')}` : ''}`,
      });
      continue;
    }
    const err = checkField(field.kind, raw[k]);
    if (err) issues.push({ path: `${path}.${k}`, message: `${k} ${err}` });
    else opts[k] = raw[k];
  }
  for (const [k, field] of Object.entries(spec.opts))
    if (field.required && raw[k] === undefined) issues.push({ path, message: `${name} requires "${k}"` });
  if (name === 'screenshot' && raw.selector !== undefined && raw.fullPage === true)
    issues.push({ path, message: 'screenshot takes either selector or fullPage, not both' });
  return issues.length === before ? { name, arg: raw[key] ?? null, opts } : undefined;
}

export function parseSteps(raw: unknown, path: string, issues: Issue[]): ParsedStep[] {
  if (!Array.isArray(raw)) {
    issues.push({ path, message: `must be a list of steps, got ${typeName(raw)}` });
    return [];
  }
  return raw.flatMap((s, i) => parseStep(s, `${path}[${i}]`, issues) ?? []);
}

/** Screenshot names must be unique across login + steps (they name the files). */
function checkShotNames(lists: [unknown, string][], issues: Issue[]) {
  const seen = new Map<string, string>();
  for (const [raw, path] of lists) {
    if (!Array.isArray(raw)) continue;
    raw.forEach((s, i) => {
      if (!isObj(s) || typeof s.screenshot !== 'string') return;
      const at = `${path}[${i}].screenshot`;
      const first = seen.get(s.screenshot);
      if (first) issues.push({ path: at, message: `screenshot name "${s.screenshot}" is already used at ${first}` });
      else seen.set(s.screenshot, at);
    });
  }
}

export interface ParsedScenario {
  data: ScenarioData;
  steps: ParsedStep[];
  loginSteps: ParsedStep[];
}

/** Validate a scenario object (already parsed from YAML/JSON). Issues have no line numbers here. */
export function validateScenario(raw: unknown, opts: { requireSteps?: boolean } = {}): { scenario?: ParsedScenario; issues: Issue[] } {
  const issues: Issue[] = [];
  if (!isObj(raw)) return { issues: [{ path: '', message: `scenario must be a mapping/object, got ${typeName(raw)}` }] };
  const fields = Object.keys(SCENARIO_SPECS);
  let steps: ParsedStep[] = [];
  let loginSteps: ParsedStep[] = [];
  for (const [k, v] of Object.entries(raw)) {
    const spec = (SCENARIO_SPECS as Record<string, { kind: string }>)[k];
    if (!spec) {
      issues.push({ path: k, message: `unknown field "${k}"${hint(k, fields)}` });
      continue;
    }
    switch (spec.kind) {
      case 'steps':
        steps = parseSteps(v, 'steps', issues);
        break;
      case 'viewport':
        if (!isObj(v) || typeof v.width !== 'number' || typeof v.height !== 'number' || v.width < 100 || v.height < 100)
          issues.push({ path: k, message: 'viewport must be { width: number, height: number } (each >= 100)' });
        break;
      case 'pacing':
        if (!isObj(v)) issues.push({ path: k, message: 'pacing must be a mapping of timings in ms' });
        else
          for (const [pk, pv] of Object.entries(v)) {
            if (!(PACING_KEYS as readonly string[]).includes(pk))
              issues.push({ path: `pacing.${pk}`, message: `unknown pacing key "${pk}"${hint(pk, PACING_KEYS)}; allowed: ${PACING_KEYS.join(', ')}` });
            else if (typeof pv !== 'number' || pv < 0) issues.push({ path: `pacing.${pk}`, message: 'must be a number of ms >= 0' });
          }
        break;
      case 'cursor':
        if (typeof v === 'boolean') break;
        if (!isObj(v)) {
          issues.push({ path: k, message: 'cursor must be true/false or a mapping { style, src, size, hotspot, color, clickEffect }' });
          break;
        }
        for (const [ck, cv] of Object.entries(v)) {
          const f = (CURSOR_SPECS as Record<string, { kind: Kind | 'point' }>)[ck];
          if (!f) {
            issues.push({ path: `cursor.${ck}`, message: `unknown cursor option "${ck}"${hint(ck, Object.keys(CURSOR_SPECS))}; allowed: ${Object.keys(CURSOR_SPECS).join(', ')}` });
            continue;
          }
          const err =
            f.kind === 'point'
              ? Array.isArray(cv) && cv.length === 2 && cv.every((n) => typeof n === 'number') ? undefined : 'must be [x, y] numbers'
              : checkField(f.kind, cv);
          if (err) issues.push({ path: `cursor.${ck}`, message: `${ck} ${err}` });
        }
        if (v.style === 'custom' && typeof v.src !== 'string') issues.push({ path: 'cursor.src', message: 'style custom needs src (an .svg/.png path or data: URL)' });
        break;
      case 'initScript':
        // Functions only come from .ts scenarios / the SDK.
        if (typeof v === 'string' || typeof v === 'function') break;
        if (!isObj(v) || typeof v.path !== 'string' || Object.keys(v).length !== 1)
          issues.push({ path: k, message: 'initScript must be JavaScript code (a string) or { path: <file.js> }' });
        break;
      case 'screenshots':
        if (!isObj(v)) issues.push({ path: k, message: 'screenshots must be a mapping { dir, failure }' });
        else
          for (const [sk, sv] of Object.entries(v)) {
            const kind = ({ dir: 'string', failure: 'boolean' } as const)[sk as 'dir'];
            const err = kind ? checkField(kind, sv) : `unknown screenshots option "${sk}"; allowed: dir, failure`;
            if (err) issues.push({ path: `screenshots.${sk}`, message: kind ? `${sk} ${err}` : err });
          }
        break;
      case 'login':
        if (!isObj(v)) issues.push({ path: k, message: 'login must be a mapping with `steps` (and optional `url`)' });
        else {
          for (const lk of Object.keys(v))
            if (lk !== 'steps' && lk !== 'url') issues.push({ path: `login.${lk}`, message: `unknown login field "${lk}"; allowed: url, steps` });
          if (v.url !== undefined && typeof v.url !== 'string') issues.push({ path: 'login.url', message: 'must be a string' });
          loginSteps = parseSteps(v.steps, 'login.steps', issues);
        }
        break;
      default: {
        const err = checkField(spec.kind as Kind, v);
        if (err) issues.push({ path: k, message: `${k} ${err}` });
      }
    }
  }
  if (typeof raw.speed === 'number' && raw.speed <= 0) issues.push({ path: 'speed', message: 'speed must be > 0' });
  if (typeof raw.fps === 'number' && (raw.fps < 1 || raw.fps > 60)) issues.push({ path: 'fps', message: 'fps must be between 1 and 60' });
  checkShotNames([[isObj(raw.login) ? raw.login.steps : undefined, 'login.steps'], [raw.steps, 'steps']], issues);
  if (opts.requireSteps !== false && raw.steps === undefined) issues.push({ path: 'steps', message: 'missing required field "steps"' });
  if (issues.length) return { issues };
  return { scenario: { data: raw as ScenarioData, steps, loginSteps }, issues };
}
