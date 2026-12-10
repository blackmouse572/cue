# cue

Lightweight scripted demo / evidence video recorder. Write a short scenario, `cue` plays it in Chromium and records a video with a **ghost cursor**, smooth **zoom**, **callouts**, **highlights** and **captions**.

- CLI first (`cue run demo.yml`), typed SDK second (`import { record } from 'cue'`) — one core.
- Runtime: [Bun](https://bun.sh) + Playwright. That's the only dependency. ffmpeg is optional (`--mp4`, `--hq`).

| Zoom + callout + caption | Highlight (dim) + callout |
| --- | --- |
| ![zoom](docs/img/zoom-callout.jpg) | ![highlight](docs/img/highlight.jpg) |

## Install

```sh
bun add -d github:blackmouse572/cue     # or: bun link (from a clone), then `bun link cue`
bunx playwright install chromium        # once per machine
bunx cue --help
```

No build step: the `cue` bin is `src/cli.ts`, run by Bun directly (`cue --help` starts in ~20 ms).
Optional standalone binary: `bun run compile` → `dist/cue` (~90 MB, uses the browsers in `~/Library/Caches/ms-playwright`).

## CLI

```sh
cue init brand                    # writes brand.yml, a commented starter
cue validate brand.yml            # schema check, errors with line numbers
cue run brand.yml                 # records, prints the video path
cue run brand.yml --out videos/x.mp4 --speed 1.5 --headed
cue steps                         # every step, option and scenario field
```

| `cue run` flag | |
| --- | --- |
| `-o, --out <path>` | Output file (default `videos/<name>.webm`; `.mp4` implies `--mp4`) |
| `--headed` | Show the browser |
| `--speed <n>` | Pacing multiplier (2 = twice as fast) |
| `--fps <n>` | Frame rate (default 25, hq 30) |
| `--mp4` | Convert to H.264 mp4 (needs ffmpeg) |
| `--hq` | JPEG q95 frames → x264 CRF 14 mp4 (needs ffmpeg) |
| `-q, --quiet` | Don't log steps |

Exit codes: `0` ok (stdout = absolute video path), `1` recording failed (a `<out>.failed.webm` with what was recorded is kept), `2` usage error / invalid scenario.

## Scenario (YAML or JSON)

```yaml
name: brand
url: http://localhost:3000/account/brand   # opened before recording starts
viewport: { width: 1440, height: 900 }
# serve: ./dist                            # or serve a static dir; url/goto resolve against it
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
  - zoomOut
  - pause: 1000
```

Each list item has exactly one step key (its value is the main argument) plus options:

| Step | Argument | Options |
| --- | --- | --- |
| `goto` | URL (relative to `url`/`baseUrl`) | `waitUntil` |
| `click`, `hover` | selector | `zoom`, `note`, `placement`, `caption`, `hold` |
| `type` | selector | `text` (required), `clear`, `delay`, `zoom`, `note`, … |
| `fill` | selector | `text` — instant, no cursor (login/setup) |
| `press` | key, e.g. `Enter` | `caption`, `hold` |
| `highlight` | selector | `dim` (default true), `zoom`, `note`, `placement`, … |
| `note` (alias `callout`) | selector | `text` (required), `zoom`, `placement`, … |
| `caption` | text, or `null` to clear | `hold` |
| `zoom` | selector | `scale` (default 1.8) |
| `zoomOut` | — | `hold` |
| `pause` | ms (not scaled by speed) | |
| `scroll` | selector, or pixels (negative = up) | |
| `waitFor` | selector | `state`, `timeout` |

Behaviour:
- **Cursor** glides (eased, distance-scaled) to the element centre before `click`/`hover`/`type`; clicks ripple. The real mouse follows, so hover styles trigger.
- **Zoom** scales `<body>` with a CSS transform around the target (clamped so no empty edges show), stays until `zoomOut`, the next `zoom`, a `goto`, or a step whose target is off-screen. Fixed headers are compensated; `zoomOut` restores the body's original inline style exactly.
- **Notes/highlights** follow their element every frame and auto-hide at the start of the next step. **Captions** persist (also across navigation) until replaced or cleared.
- `hold` = how long to stay on the step (default: short, or longer when a note is shown). Selectors are Playwright selectors (CSS, `text=`, `role=`, `data-testid` …); the first match is used.

Relative paths: `serve` is relative to the scenario file; `out` and `storageState` to the current directory.

## SDK

```ts
import { record, defineScenario, Stage } from 'cue';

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

// 3. Inside Playwright tests: decorate an existing page, video handled by Playwright's own recordVideo
test('brand', async ({ page }) => {
  const s = await Stage.attach(page, { speed: 1.5 });
  await page.goto('/account/brand');
  await s.click('[data-testid=save]', { note: 'Save' });
});
```

`.ts` scenarios (escape hatch for custom logic): `cue run demo.ts` imports the file with Bun. Either `export default defineScenario({ ..., steps, async run(s) { ... } })` (CLI flags override its fields) or call `record()` yourself.

Exports: `record`, `defineScenario`, `Stage`, `loadScenarioFile`, `validateScenario`, `STEP_SPECS`, `SCENARIO_SPECS`, types `Step`, `StepObject`, `StepOptions<N>`, `ScenarioData`, `Scenario`, `Pacing`, errors `CueValidationError`, `CueStepError`.

## Example

`examples/demo.yml` records the self-contained fixture in `examples/site` (served locally, no external sites):

```sh
bun run demo        # → videos/demo.webm
```

`examples/demo.ts` shows the same with typed steps + a custom `run` callback.

## Develop

```sh
bun install && bunx playwright install chromium
bun test            # unit (schema, geometry, pacing) + integration (CLI run, SDK, overlay)
bun run typecheck
```

How it works: `src/overlay.ts` is one function stringified into an init script (`context.addInitScript`), mounting a shadow-root `<cue-overlay>` as a sibling of `<body>` (so zoom never scales it) and exposing `window.__cue`. `src/stage.ts` drives steps; `src/recorder.ts` records with Playwright's `page.screencast` (started after the first page loads, so no blank frames). Pure math (`src/geometry.ts`) is shared by Node and the page.

## Limitations

- Bun runtime: the package ships TypeScript sources and uses Bun APIs (`Bun.YAML`, `Bun.serve`, `Bun.which`); Node/`@playwright/test` under Node can't import it yet.
- Chromium only. `--hq` frames are at viewport (CSS-pixel) size — headless screencast doesn't deliver device-pixel frames.
- Zoom transforms `<body>`: fixed elements are compensated at zoom time, but scrolling while zoomed drifts them; pages that render into `<html>` outside `<body>` aren't zoomed.
- Notes/highlights track one element each; shadow-DOM-only overlays of the page can sit above the dim layer.
- YAML line numbers are best-effort for block style (flow-style YAML and JSON report paths only).
