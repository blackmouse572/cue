# Changelog

## Unreleased

## 0.2.1

- Fix: while zoomed, moving to another target is one eased, gently curved camera move (scroll + pan on one spring) instead of a scroll then a pan; `note`/`highlight` on a target outside the zoomed window pans to it instead of pointing off-screen.
- Fix: the caption bar is the top layer: `highlight` dim, notes, click effects and the cursor no longer cover or dim it (it was never scaled by zoom; now covered by a test).
- Fix: `screenshot` steps no longer freeze the video then jump: the shot takes no video time, and CSS/Web Animations pause while it runs (#13).
- Fix: video no longer freezes then jumps on the first motion after a still hold (dim fade, zoom start), worst on heavy pages: the frame pipe no longer waits for ffmpeg before acking Chrome's screencast frame (#12).
- Docs: agent skill lists selector traps (shadow-DOM text, `text=` matching prose, `scroll` in inner panels, slow async results) and seeding for demo takes (#15).

## 0.2.0

- `screenshot` step and `s.screenshot()` SDK API: PNGs at chosen moments, paths printed after the video path (#7).
- `--no-video`: screenshots only, no recording, faster pacing (#7).
- `runScenario` documented; agent skill uses screenshots instead of ffmpeg frame grabs (#7).
- Fix: notes, clicks and cursor right after a zoom no longer freeze in the video: zoom snaps at the end, capture keep-alive after long camera moves (#8).
- Demo videos (send flow, settings walkthrough) in README and docs (#6).
- Install from npm: `bunx @blackmouse572/cue` / `bun add -g @blackmouse572/cue`; MIT `LICENSE` file.

## 0.1.0

- Core recorder, SDK (`record`, `defineScenario`) and CLI (`run`, `validate`, `init`, `steps`) on Bun + Playwright: ghost cursor, spring zoom/camera, callouts, highlights, captions (#1).
- Agent skill `skills/cue`, installable with `npx skills add blackmouse572/cue` (#2).
- Docs7 docs site in `docs/` (#3).
- `initScript`, `executablePath` / `channel`, system ffmpeg fallback, partial video kept on `run()` errors (#4).
- `cue setup`: check and install Chromium + ffmpeg (#4).
- npm publishing via GitHub Actions with provenance (#5).
