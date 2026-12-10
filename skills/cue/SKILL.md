---
name: cue
description: Record short evidence/demo videos of a web UI flow (ghost cursor, spring zoom, callouts, highlights, captions) with the `cue` CLI (Bun + Playwright). Use when a ticket, PR or reviewer asks for video evidence, a before/after comparison, a demo walkthrough, a bug repro video or a screen recording of a web UI.
---

# cue — evidence videos

`cue` plays a short YAML (or `.ts`) scenario in Chromium and records a video. Repo: https://github.com/blackmouse572/cue.

## Install (once per machine)

Check first: `cue setup --check` (prints ok/missing; run `cue setup` to install). If `cue` is missing, needs [Bun](https://bun.sh) >= 1.3:

```sh
git clone https://github.com/blackmouse572/cue && cd cue
bun install && bun link          # global `cue` command
cue setup                        # Chromium + ffmpeg; `cue setup --check` reports only
cue --help
```

Per project instead of global: `bun add -d github:blackmouse572/cue`, then `bunx cue --help`. ffmpeg is optional (`--mp4` / `--hq`, or fallback when Playwright's ffmpeg is missing). No Playwright Chromium: use `--channel chrome` or `--executable-path <bin>`.

`cue steps` lists every step, option and scenario field of the installed version; use it instead of guessing. Full guide for agents: [`docs/AGENTS.md`](https://github.com/blackmouse572/cue/blob/main/docs/AGENTS.md) (also in the clone).

## Pick the use case, then read only its reference

| Request | Read |
|---|---|
| Prove a fix/feature works for a ticket or PR | `references/ticket-evidence.md` |
| Compare old vs new (layout, colour, behaviour change) | `references/before-after.md` |
| Walkthrough for client / QA / stakeholder | `references/demo.md` |
| Show a bug happening (repro) | `references/bug-repro.md` |
| Needs seeded data, API calls, loops or assertions | `references/scripted-setup.md` |
| Page behind sign-in (any of the above) | `references/auth.md` |

Combine when needed (e.g. before-after + auth). Not for: regression tests (use e2e), non-UI work, flows > ~60s (split them).

## Core workflow (all use cases)

1. App running (local dev server or deployed env).
2. `cue init <ticket>-<slug>` → `<ticket>-<slug>.yml`. Keep scenarios in a scratch folder (`mktemp -d`) or a `cue/` folder in the repo; never commit videos.
3. Fill `url`, `viewport` (`{ width: 1440, height: 900 }` for desktop), `steps`.
4. `cue validate <file>.yml`, fix every issue.
5. Dry run `cue run <file>.yml --speed 2` (`--headed` to debug), then record `cue run <file>.yml [--mp4]`. Stdout = absolute video path. Exit 1 = step/phase failed (`<out>.failed.webm` = partial), 2 = invalid scenario.
6. Watch it: extract 2-3 frames (`ffmpeg -ss <t> -i <video> -frames:v 1 f<t>.png`), check captions/zoom/result are visible. Report the absolute path + frames.

## Rules of thumb

- One flow, one point, < ~60s.
- `caption` per phase (what the video proves), `caption: null` at the end.
- `note` on the step that matters; `highlight` + `note` for the result; `cursor: false` on result-only steps.
- Zoom once into a working area (1.6-2x), act inside it; `zoomOut` before showing the whole page.
- App state on load (cookie banner, flags, fixed `Date`, no animations): `initScript:` (runs before app scripts), not a visible reload.
- Stable selectors: `[data-testid=…]`, `role=button[name="Save"]`, `input[name=…]`. Wait for state (`waitFor`), not long `pause`.
- Never put real credentials in scenario files or reports.
