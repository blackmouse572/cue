# cue

Lightweight scripted demo / evidence video recorder. Write a short scenario, `cue` plays it in Chromium and records a video with a **ghost cursor**, smooth **zoom**, **callouts**, **highlights** and **captions** — plus PNG **screenshots** at the moments you pick (or only screenshots, with `--no-video`).

- CLI first (`cue run demo.yml`), typed SDK second (`import { record } from '@blackmouse572/cue'`) — one core.
- Runtime: [Bun](https://bun.sh) + Playwright. That's the only dependency. ffmpeg is optional (`--mp4`, `--hq`, or when Playwright's own ffmpeg is not installed).

| Zoom + callout + hand cursor | Camera follows the cursor | Highlight (dim) + callout, cursor hidden |
| --- | --- | --- |
| ![zoom](docs/img/zoom-callout.jpg) | ![follow](docs/img/camera-follow.jpg) | ![highlight](docs/img/highlight.jpg) |

▶ Demo videos recorded with cue: [app walkthrough](docs/videos/walkthrough.mp4) · [settings walkthrough](docs/videos/settings.mp4) (also on the [docs site](https://blackmouse572-cue.docs7.io)).

## Install

Requires [Bun](https://bun.sh) ≥ 1.3 (the package ships TypeScript run by Bun; Node isn't supported yet).

```sh
bunx @blackmouse572/cue --help          # one-off
bun add -g @blackmouse572/cue           # global: `cue` (alias `cue-video` if `cue` clashes)
bun add -d @blackmouse572/cue           # per project (CLI + SDK)
cue setup                               # once per machine: Chromium + ffmpeg (cue setup --check = report only)
```

No build step: the `cue` bin is `src/cli.ts`, run by Bun directly (`cue --help` starts in ~20 ms).
Optional standalone binary: `bun run compile` → `dist/cue` (~90 MB, uses the browsers in `~/Library/Caches/ms-playwright`).

## Agent skill

`skills/cue/` is an agent skill (Claude Code, Codex, Cursor, …) that teaches a coding agent to record evidence, before/after, demo and bug-repro videos with `cue`. Install it with the [`skills`](https://github.com/vercel-labs/skills) CLI:

```sh
npx skills add blackmouse572/cue                        # this project, pick agents interactively
npx skills add blackmouse572/cue -g -a claude-code -y   # global, one agent, no prompts
```

The skill expects the `cue` CLI on `PATH` (see Install above); agents also read [docs/AGENTS.md](docs/AGENTS.md).

## Agent cost

What does it cost a coding agent to turn "make me a demo video of this flow, with captions, zooms and the result highlighted" into a video file, with cue vs. without it (Playwright + ffmpeg, any approach)? We ran a fresh `claude -p` in an empty folder for each run, with the same brief for both arms: 3 tasks × 2 arms × 3 reps. Model `claude-sonnet-5-5`, Claude Code 2.1.309, 2026-12-11. Medians:

| Task | Arm | Success | Tokens in (incl. cache) | Tokens out | USD | Turns | Minutes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T1 short (5 steps) | with cue | 3/3 | 131k | 1k | $0.08 | 6 | 0.5 |
| | without cue | 3/3 | 94k | 2k | $0.06 | 6 | 0.6 |
| T2 long (12 steps, 2 pages, 2 zooms) | with cue | 3/3 | 137k | 2k | $0.09 | 6 | 1.0 |
| | without cue | 3/3 | 233k | 6k | $0.14 | 12 | 2.8 |
| T3 retake of T1 (1 caption + 1 highlight) | with cue | 3/3 | 77k | 727 | $0.05 | 5 | 0.6 |
| | without cue | 3/3 | 217k | 3k | $0.10 | 14 | 0.9 |

Without cue ÷ with cue: **T1 0.7× USD** (cue costs a bit more: reading the skill outweighs the tiny script), **T2 1.5× USD, 2× turns, 2.8× minutes**, **T3 2× USD, 2.8× turns**. The whole benchmark cost $1.69.

What this does and doesn't show:

- **Both arms passed every run.** A current model can script Playwright + ffmpeg for a flow this size on its own. cue's advantage grows with the length of the flow and on retakes: editing a YAML file is cheap, while reworking a recording script isn't.
- **The videos aren't equivalent.** With cue they get a moving cursor, spring zoom and a dimmed highlight with a callout. Without cue, every run had no visible cursor, and highlights were CSS outlines or fills. In one retake the agent rewrote its script and moved the captions into the header bar. The pass check is OCR of the captions and the result text, so it doesn't score these differences. We reviewed them by hand from contact sheets.
- The sample is small: one model, a toy 3-page app and 3 reps per cell. Method, the pass check, caveats and how to rerun are in [bench/README.md](bench/README.md). Raw per-run numbers are in [bench/results/](bench/results/).

## CLI

```sh
cue init brand                    # writes brand.yml, a commented starter
cue validate brand.yml            # schema check, errors with line numbers
cue run brand.yml                 # records, prints the video path (then one line per screenshot)
cue run brand.yml --no-video      # screenshots only: no recording, faster
cue run brand.yml --out videos/x.mp4 --speed 1.5 --headed
cue steps                         # every step, option and scenario field
```

| `cue run` flag | |
| --- | --- |
| `-o, --out <path>` | Output file (default `videos/<name>.webm`; `.mp4` implies `--mp4`) |
| `--no-video` | Screenshots only: nothing recorded (no ffmpeg needed), default speed 4 |
| `--shots-dir <dir>` | Screenshot directory (default: next to the video) |
| `--headed` | Show the browser |
| `--speed <n>` | Pacing multiplier (2 = twice as fast) |
| `--fps <n>` | Frame rate (default 60) |
| `--mp4` | Convert to H.264 mp4 (needs ffmpeg) |
| `--hq` | JPEG q95 frames → x264 CRF 14 mp4 (needs ffmpeg) |
| `--executable-path <path>` | Browser binary to launch (overrides `executablePath`) |
| `--channel <name>` | Installed browser channel, e.g. `chrome` (overrides `channel`) |
| `-q, --quiet` | Don't log steps |

Exit codes: `0` ok (stdout = absolute video path, then one PNG path per line), `1` recording failed (message names the step or phase; a `<out>.failed.webm` with what was recorded is kept, plus `.failed.mp4` with `--mp4`; screenshots taken so far are kept and `<name>-failed.png` shows the failing moment, listed on stderr), `2` usage error / invalid scenario.

Frames are piped into Playwright's ffmpeg (installed by `cue setup`), or the system ffmpeg (`PATH` or `FFMPEG_PATH`) when it is missing; with neither, `cue run` fails before launching.

## Scenario (YAML or JSON)

```yaml
name: brand
url: http://localhost:3000/account/brand   # opened before recording starts
viewport: { width: 1440, height: 900 }
# serve: ./dist                            # or serve a static dir; url/goto resolve against it
# executablePath: ~/bin/chrome             # or channel: chrome — use an installed browser
# initScript: |                            # runs in every page before the app (or { path: init.js })
#   localStorage.setItem('cookie-consent', 'yes');
# storageState: .auth/state.json           # reuse a logged-in session, or:
login:                                     # runs first, NOT recorded; session carries over
  url: /login
  steps:
    - fill: input[name=email]
      text: demo@example.com
    - fill: input[name=password]
      text: secret
    - click: button[type=submit]
    - waitFor: "[data-testid=dashboard]"

steps:
  - caption: Change brand colour to white
  - click: "[data-testid=primary-colour]"
    zoom: 1.8
    note: Pick primary
  - type: input[name=hex]
    text: "#FFFFFF"
  - highlight: .price
    note: Price keeps default colour
    hold: 2000
  - screenshot: price                      # videos/brand-price.png, as the video shows it
  - zoomOut
  - pause: 1000
```

Each list item has exactly one step key (its value is the main argument) plus options:

| Step | Argument | Options |
| --- | --- | --- |
| `goto` | URL (relative to `url`/`baseUrl`) | `waitUntil` |
| `click`, `hover` | selector | `zoom`, `note`, `placement`, `caption`, `cursor`, `hold` |
| `type` | selector | `text` (required), `clear`, `delay`, `zoom`, `note`, `cursor`, … |
| `fill` | selector | `text` — instant, no cursor (login/setup) |
| `press` | key, e.g. `Enter` | `caption`, `hold` |
| `highlight` | selector | `dim` (default true), `zoom`, `note`, `placement`, … |
| `note` (alias `callout`) | selector | `text` (required), `zoom`, `placement`, … |
| `caption` | text, or `null` to clear | `hold` |
| `zoom` | selector | `scale` (default 1.8), `cursor` |
| `zoomOut` | — | `hold` |
| `pause` | ms (not scaled by speed) | |
| `scroll` | selector, or pixels (negative = up) | |
| `screenshot` | name (file-safe, unique) | `selector`, `padding`, `fullPage`, `overlays` (default true), `caption`, `hold` |
| `waitFor` | selector | `state`, `timeout` |

`cursor: false` on a step hides the cursor for that step only (it fades back on the next one).

### Screenshots

`- screenshot: <name>` saves `<screenshots.dir>/<scenario>-<name>.png` (default dir: next to the video). It keeps the previous step's notes/highlights on screen, so put it right after the result you want to show. `overlays: false` hides cursor, notes, highlights and caption (clean app UI), `selector` crops to one element, `fullPage: true` takes the whole page. Taking a shot never shows in the video and takes no video time: page animations pause and the video continues from the same frame. `video: false` (or `--no-video`) runs the same scenario without recording. Scenario field `screenshots: { dir, failure }` sets the directory and turns off the `<name>-failed.png` failure shot.

### Cursor

```yaml
cursor:
  style: macos        # macos (arrow → hand over clickables, default) | pointer (arrow only) | dot | custom
  src: ./cursor.svg   # custom image (.svg/.png, relative to the scenario file, or a data: URL)
  size: 26            # px (dot default 20)
  hotspot: [3, 2]     # click point inside the image at `size` (default: arrow tip / dot centre / [0, 0])
  color: "#111"       # arrow / dot fill
  clickEffect: ripple # ripple | pulse | none
# cursor: false       # no cursor at all
```

SDK: `record({ cursor: { style: 'dot', clickEffect: 'pulse' } })` or `Stage.attach(page, { cursor: { ... } })`.

### Motion

The cursor and the camera are computed for every display frame with `requestAnimationFrame` (not CSS transitions) and recorded at 60 fps by default. Overlays use WAAPI with strong ease-out curves.
- **Cursor**: a Motion-style spring follower (analytic, slightly underdamped: natural acceleration, a small settle before the click) along a gentle arc computed in page space (stable when the camera moves). Press-down scale + ripple/pulse on click. With `style: macos` it turns into a hand over clickable elements. While zoomed, the cursor scales with the camera and rides with the content.
- **Zoom camera**: one critically damped scale spring (`visualDuration` = `pacing.zoom`, 0.5 s). The visible window follows the fixed-point path between the start and end windows, so the zoom is a pure scale about one point: everything moves radially and monotonically, with no clamp kinks at the viewport edges. For `click`/`hover`/`type` with `zoom`, the cursor glides to the target first and then rides the zoom with the content. While zoomed, a move to an element outside the middle of the view pans the camera, driven by the cursor's own spring, so the on-screen motion is one smooth bell. Panning is locked while a zoom runs. While zoomed, `highlight`/`note`/`zoom` on a target outside the visible window (or with their own `zoom`) travel there in one move: page scroll, window pan and scale share one spring along a gentle arc. The camera stays zoomed until `zoomOut`, a `goto`, or a `click`/`hover`/`type` target that is off the page's viewport. `position: fixed` elements are re-compensated on every frame and scroll (no drift), and `zoomOut` restores the body's inline style exactly.
- **Callouts / highlights / captions** (following [Emil Kowalski's animation guidelines](https://github.com/emilkowalski/skills)): enter with opacity + scale (0.96 → 1, origin at the arrow tip) + a slight blur and translate from the anchor, using `cubic-bezier(0.23, 1, 0.32, 1)` over 260–320 ms. Exits are faster (160–180 ms). The highlight ring settles from 1.06x and the dim layer fades separately. Caption text changes crossfade. Notes and highlights follow their element every frame and auto-hide at the start of the next step. Captions persist (also across navigation) until replaced or cleared.
- `hold` = how long to stay on the step (default: short, or longer when a note is shown). Selectors are Playwright selectors (CSS, `text=`, `role=`, `data-testid` …); the first match is used.

Relative paths: `serve`, `initScript.path` and `executablePath` are relative to the scenario file (`~` works); `out` and `storageState` to the current directory.

## SDK

```ts
import { record, runScenario, defineScenario, Stage } from '@blackmouse572/cue';

// 1. Scenario object (same schema/types as YAML: Step, ScenarioData are derived from one spec)
const path = await record({
  url: 'http://localhost:3000',
  out: 'videos/brand.webm',
  viewport: { width: 1440, height: 900 },
  steps: [{ caption: 'Change brand colour' }, { click: '[data-testid=primary]', zoom: 1.8, note: 'Pick primary' }, 'zoomOut'],
});

// 2. Step callback (selectors or Playwright Locators; s.page is the raw Page)
await record({ url: 'http://localhost:3000', out: 'videos/brand.webm' }, async (s) => {
  await s.caption('Change brand colour to white');
  await s.goto('/account/brand');
  await s.click(s.page.getByTestId('primary-colour'), { zoom: 1.8, note: 'Pick primary' });
  await s.type('input[name=hex]', '#FFFFFF');
  await s.highlight('.price', { note: 'Price keeps default colour', hold: 2000 });
  await s.zoomOut();
  await s.pause(1000);
});

// 3. Video + screenshots: s.screenshot() resolves to the PNG path, runScenario() to every artifact
const { video, screenshots } = await runScenario({ name: 'brand', url: 'http://localhost:3000' }, async (s) => {
  await s.click('[data-testid=save]');
  await s.screenshot('saved');                                         // videos/brand-saved.png
  await s.screenshot('price', { selector: '.price', overlays: false }); // element only, clean
});

// 4. Inside Playwright tests: decorate an existing page, video handled by Playwright's own recordVideo
test('brand', async ({ page }) => {
  const s = await Stage.attach(page, { speed: 1.5 });
  await page.goto('/account/brand');
  await s.click('[data-testid=save]', { note: 'Save' });
});
```

`.ts` scenarios (escape hatch for custom logic): `cue run demo.ts` imports the file with Bun. Either `export default defineScenario({ ..., steps, async run(s) { ... } })` (CLI flags override its fields) or call `record()` yourself. `initScript` also takes a function there (serialized, runs in the page; paths are relative to the current directory). If `run()` throws, the partial video is kept and the error says `run failed: …` with the failing line.

Exports: `record`, `runScenario` (`{ video?, screenshots }`), `defineScenario`, `Stage`, `loadScenarioFile`, `validateScenario`, `STEP_SPECS`, `SCENARIO_SPECS`, types `Step`, `StepObject`, `StepOptions<N>`, `ScenarioData`, `Scenario`, `Pacing`, errors `CueValidationError`, `CueStepError`, `CueRunError` (`phase`: launch/login/setup/run/encode, `partialVideo`, `screenshots`).

## Example

`examples/demo.yml` records the self-contained fixture in `examples/site` (served locally, no external sites):

```sh
bun run demo        # → videos/demo.webm, videos/demo-saved.png, videos/demo-price.png
```

`examples/demo.ts` shows the same with typed steps + a custom `run` callback.

## Develop

From source:

```sh
git clone https://github.com/blackmouse572/cue && cd cue
bun install && bun src/cli.ts setup
bun test            # unit (schema, geometry, pacing) + integration (CLI run, SDK, overlay)
bun run typecheck
```

How it works: `src/overlay.ts` is one function stringified into an init script (`context.addInitScript`), mounting a shadow-root `<cue-overlay>` as a sibling of `<body>` (so zoom never scales it) and exposing `window.__cue`. `src/stage.ts` drives steps; `src/recorder.ts` pipes Playwright's `page.screencast` frames into ffmpeg at a constant frame rate (started after the first page loads, so no blank frames; screenshots freeze the pipe so they never show in the video). Pure math is shared by Node and the page: `src/geometry.ts` (camera, callout placement, arc), `src/spring.ts` (Motion-style analytic springs: physics or `visualDuration`/`bounce`, rest thresholds, follower with velocity-preserving retarget) and `src/easing.ts` (`cubicBezier`). See [NOTICE](NOTICE) for attributions.

## Release

Bump `version` in `package.json`, merge to `main`, then tag — CI (`.github/workflows/release.yml`) tests and publishes to npm with provenance:

```sh
git tag vX.Y.Z && git push --tags     # tag must equal package.json version
```

## Limitations

- Bun runtime: the package ships TypeScript sources and uses Bun APIs (`Bun.YAML`, `Bun.serve`, `Bun.which`); Node/`@playwright/test` under Node can't import it yet.
- Chromium only. `--hq` frames are at viewport (CSS-pixel) size — headless screencast doesn't deliver device-pixel frames.
- Zoom transforms `<body>`: pages that render into `<html>` outside `<body>` aren't zoomed, and `position: fixed` elements that already have a CSS `translate` aren't compensated.
- Notes/highlights track one element each; shadow-DOM-only overlays of the page can sit above the dim layer.
- YAML line numbers are best-effort for block style (flow-style YAML and JSON report paths only).
