# Agent cost benchmark

How much does it cost a coding agent to turn a plain request ("make me a demo video of this flow, with captions, zooms and the result highlighted") into a video file — **with** `cue` vs **without** it (Playwright + ffmpeg, by any means)?

Latest results: [`results/`](results/) · summary in the main [README](../README.md#agent-cost).

## Rerun

Needs: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`, logged in), Bun, Node.js, ffmpeg/ffprobe and [tesseract](https://github.com/tesseract-ocr/tesseract) (`brew install tesseract`) on `PATH`, and the Playwright Chromium (`bun install && bun src/cli.ts setup`).

```sh
bun bench/run.ts --task T1 --arm cue,nocue --reps 1            # sanity check (~2 runs)
bun bench/run.ts --task T1,T2,T3 --arm cue,nocue --reps 3      # full run (18 runs)
bun bench/summarize.ts                                         # markdown table of the latest results/<date>.json
```

Flags: `--model` (default `sonnet`), `--date` (results file name, default today), `--reparse`, `--rep-start`, `--max-turns` (80), `--max-budget` (USD per run, 3), `--timeout-min` (25). Runs are sequential (one app server on port 4173). Re-running a run id (`T1-cue-1`) replaces its entry.

Per run, `bench/.runs/<date>/<id>/` (gitignored) keeps `transcript.jsonl` (the full stream-json transcript), `work/` (what the agent left: scripts, `demo.mp4`), `ocr.txt` and `contact.jpg` (16-frame contact sheet). Only `results/<date>.json` is committed.

## Method

- **App**: `bench/app/` — a static 3-page app (dashboard, settings form, team list with invite form), served by the harness at `http://localhost:4173/`. No external requests. Choices are segmented buttons and checkboxes, not native `<select>` (cue has no select step; Playwright would have the edge there).
- **Tasks** (`tasks/*.md`, sent verbatim as the prompt, identical for both arms):
  - **T1 short** — 5 steps on one page, 3 captions, toast highlighted.
  - **T2 long** — 12 steps across 2 pages, 4 captions, 2 zoom-ins, zoom out, new table row highlighted.
  - **T3 retake** — a fresh session gets the T1 folder of the same arm and rep (its `demo.mp4` plus whatever the agent wrote) and asks for one changed caption plus one extra highlight, then a re-record.
- **Arms** — only the appended system prompt and `PATH` differ:
  - `cue`: a `cue` shim (this checkout's `src/cli.ts`) on `PATH`, and the prompt points at a copy of the agent skill (`skills/cue/SKILL.md` + references).
  - `nocue`: no `cue`, no Bun on `PATH`; the `playwright` npm package resolves from the work folder (Chromium already downloaded). No Playwright MCP.
  - Both: ffmpeg/ffprobe on `PATH`.
- **Isolation**: each run is a fresh `claude -p '<brief>' --output-format stream-json --verbose --safe-mode --strict-mcp-config --no-session-persistence --dangerously-skip-permissions` in an empty temp dir outside any git repo. `--safe-mode` drops the user's CLAUDE.md, skills, plugins, hooks and MCP servers, so both arms start from stock Claude Code. Same `--model` for every run.
- **Caps**: `--max-turns 80`, `--max-budget-usd 3`, 25 min wall clock. Hitting any cap = failed run (its spend still counts).
- **Numbers** come from the transcript's `result` events. A session that waits on its own background tasks emits one `result` per wake-up: tokens (summed over `modelUsage`, all models used) and `total_cost_usd` (list price as reported by Claude Code) are cumulative, so the last event is used. `num_turns` counts each segment separately, so it's summed across events. Minutes are the wall clock of the `claude` process. `bun bench/run.ts --reparse` recomputes these from the kept transcripts.
- **/tmp leftovers**: agents sometimes write their scripts to `/tmp/<dir>`. After each run, top-level `/tmp` entries that the transcript mentions and that were created during the run are moved into `.runs/<date>/<id>/tmp/`, so the next rep starts clean. T3 puts T1's leftovers back first, the same as a retake soon after the first take would find them.
- **Pass** = claude ended with `success` **and** `demo.mp4` exists in the work folder **and** it's longer than 3 s **and** OCR finds every expected text in some frame (`check.ts`): frames at 2 fps, upscaled, OCR'd by tesseract three times (grayscale + two "keep only near-white text" thresholds, for light-on-dark captions and toasts). Expected texts: every caption from the brief plus a result text (`Settings saved`, or `grace@acme.test` for T2). T3 also fails if the old caption `Update your profile` still shows.

## Caveats

- Small sample (3 reps per cell); agent runs vary a lot, so read medians as ballpark, not precision.
- The OCR check proves captions and the result made it into the video; it does **not** check that zooms or highlights happened or look good. Contact sheets were reviewed by hand; findings are noted in the results section of the main README.
- The `cue` arm gets an agent skill written for this tool; the `nocue` arm gets no equivalent recipe. That's the point of the comparison (a packaged tool + its instructions vs building it from scratch), not a measure of Playwright itself.
- USD is Claude Code's list-price estimate (`total_cost_usd`), not an invoice. Prompt caching makes "tokens in" mostly cache reads, which are cheap.
- One model, one machine (macOS, Apple Silicon), one Claude Code version — all recorded per run in the results JSON.
