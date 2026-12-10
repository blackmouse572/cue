# Before / after

Goal: two videos with identical steps, so the only difference is the change.

## Steps

1. Write ONE scenario; only `out` (and maybe `url`) differ between runs. Never edit steps between runs.
2. Before: run against the base (base branch checkout, or the deployed env before merge).
   `cue run x.yml -o videos/<name>-before.mp4`
3. After: run against the fix branch (its dev server or preview env).
   `cue run x.yml -o videos/<name>-after.mp4`
4. Label the side in the first caption: copy to `<name>-before.yml` / `<name>-after.yml` differing ONLY in the `BEFORE —` / `AFTER —` caption prefix (diff them to confirm).
5. Same `viewport`, same data, same account. Seed data must exist on both envs (see `scripted-setup.md` if not).
6. Selectors must exist on both versions; if the fix changes the DOM, target a parent that exists on both.

## Optional: side-by-side

```sh
ffmpeg -i before.mp4 -i after.mp4 -filter_complex hstack=inputs=2 side-by-side.mp4
```
(Both must have the same height/fps; they do if viewport and fps are identical.)

## Deliver

Report both paths (+ side-by-side if made) and one frame from each at the same timestamp.
