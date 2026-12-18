# cue — guide for agents

Use `cue` to record short evidence/demo videos and screenshots of a UI change (for a ticket, PR or review).

## Workflow

0. First time on a machine: `cue` missing? `bun add -g @blackmouse572/cue` (Bun >= 1.3; alias `cue-video`), or `bunx @blackmouse572/cue …` one-off. Then `cue setup --check` (and `cue setup` if anything is missing).
1. `cue init <ticket>-<slug>` → writes `<ticket>-<slug>.yml` (commented starter). Put it in `cue/` (or `scripts/cue/`) of the repo.
2. Edit: set `url` (or `serve`), `viewport`, `steps`.
3. `cue validate <file>.yml` → fix every issue (messages include line numbers and "did you mean").
4. `cue run <file>.yml` → stdout line 1 is the absolute video path, then one line per `screenshot` PNG. Exit `1` = a step or phase failed (message names it, e.g. `step 3 (click …) failed` or `run failed: …`; `<out>.failed.webm` holds the partial video, `screenshot: …` lines list the kept PNGs and `<name>-failed.png`), `2` = invalid scenario/usage.
5. Check the PNGs (open/read them), then attach the paths (or upload the files) to the ticket/PR.

Stills only? `cue run <file>.yml --no-video` (no recording, faster pacing, PNGs only).

`cue steps` prints every step, option and top-level field — use it instead of guessing.

## Conventions

- **One scenario per ticket**, named `<ticket>-<slug>.yml` (e.g. `43-brand-white.yml`), `name:` the same.
- **Keep it under ~60 s.** One flow, one point. Split long stories into several files.
- **Caption every step group**: start with a `caption` saying what the video proves, update it at each phase, clear it (`caption: null`) at the end. Captions are what reviewers read.
- Use `note` on the step that matters (the click that changes things, the value that proves it). Use `highlight` + `note` for the *result*; `zoom` when the element is small (< ~200 px).
- Prefer stable selectors: `[data-testid=…]`, `role=button[name="Save"]`, `input[name=…]`. Avoid nth-child/CSS-module class names.
- Wait for app state, not time: `waitFor: ".toast"` instead of long `pause`.
- Selector traps:
  - Text inside a shadow root or an animated-number widget (e.g. NumberFlow) never matches `text=`: target the container instead (`ul:has-text('Coffee')`, `div.card:has-text('Total')`).
  - `text=Undo` also matches a sentence that contains "Undo": use `role=button[name="Undo"]` or `button:has-text('Undo') >> nth=0`.
  - `scroll: <pixels>` scrolls the page; an app that scrolls inside a panel needs `scroll: <selector>` for an element below the fold (one already in view doesn't move).
  - Async results (a chat reply, a queued job): `waitFor:` text that only the result shows, with `timeout:` above the default when it can be slow.
- Screenshots: add `- screenshot: <name>` right after the step that shows the proof (it keeps notes/highlights on screen). `overlays: false` for the clean app, `selector:` for one element, `fullPage: true` for the whole page. Don't extract frames from the video with ffmpeg.
- Outputs go to `videos/<name>.webm` and `videos/<name>-<shot>.png` (gitignored; `--shots-dir` to change). Use `--mp4` when the target (Jira, Slack, GitHub) needs mp4. Don't commit videos.
- Auth: use `login:` (steps run before recording, not shown) or `storageState:`. Never put real credentials in committed files — read them from a local, gitignored state file.
- Cursor: leave the default (`macos`: arrow, hand over clickables) unless the product calls for a `dot` (touch/mobile demos). Use `cursor: false` on a step that only shows a result (`highlight`, `note`), so the cursor doesn't distract.
- Zoom: zoom once into a working area (`zoom: 1.6`–`2`) and keep acting inside it. The camera follows the cursor, so don't `zoomOut`/re-zoom between neighbouring elements. `zoomOut` before showing the whole page again.
- App needs a known state on load (cookie banner, onboarding flag, fixed date, no animations)? Use `initScript:` (JS run before the app, also during `login`), not a reload in the video.
- No Playwright browser on the machine: `channel: chrome` or `executablePath:` (or `--channel` / `--executable-path`). Missing Playwright ffmpeg falls back to the system ffmpeg.
- Run headless by default; `--headed` only to debug. `--speed 2` for a quick dry-run, then record at speed 1.

## Template

```yaml
name: 43-brand-white
url: http://localhost:3000/account/brand
viewport: { width: 1440, height: 900 }
steps:
  - caption: "#43 — primary colour can be set to white"
  - click: "[data-testid=primary-white]"
    zoom: 1.8
    note: Pick white
  - type: input[name=hex]
    text: "#FFFFFF"
  - zoomOut
  - highlight: .price
    note: Price keeps its default colour
    hold: 2000
  - screenshot: price
  - caption: null
```

## Escape hatch

Need loops, API calls or assertions? Write `<name>.ts`:

```ts
import { defineScenario } from '@blackmouse572/cue';
export default defineScenario({
  url: 'http://localhost:3000',
  steps: [{ caption: 'Seeded order shows up' }],
  async run(s) {
    await fetch('http://localhost:3000/api/seed', { method: 'POST' });
    await s.page.reload();
    await s.highlight('[data-testid=order-1]', { note: 'New order' });
  },
});
```

`cue run <name>.ts` works the same way (flags override fields).
