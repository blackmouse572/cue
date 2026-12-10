# Bug repro

Goal: show the bug happening, deterministically, so a dev or client sees exactly what's wrong.

## Steps

1. Get exact repro steps + env (URL, account role, data). Unclear → investigate first, don't guess in a video.
2. Name `<ticket>-repro-<slug>`.
3. Captions: `"Steps: …"` while acting, then `"Expected: …"` and `"Actual: …"` at the result.
4. `highlight` the wrong result with a `note` stating actual vs expected, then `screenshot: actual` (inline still for the bug report).
5. If the bug is intermittent, a step may time out: exit 1 still leaves `<out>.failed.webm`, earlier shots and `<name>-failed.png` (the failing moment; paths on stderr); check them before re-running.
6. Optionally keep a `waitFor` on the *broken* state so the run fails if the bug is gone (useful to confirm a fix later: the same scenario becomes the "before" in `before-after.md`).

## Template

```yaml
name: PROJ-123-repro-variant-colour
url: https://staging.example.com/products/tee
viewport: { width: 1440, height: 900 }
steps:
  - caption: "Steps: open product page, pick colour Black"
  - click: "role=radio[name=\"Black\"]"
    zoom: 1.6
    note: Select Black
  - zoomOut
  - caption: "Expected: image turns black · Actual: stays white"
  - highlight: "[data-testid=product-image]"
    note: Image colour unchanged
    cursor: false
    hold: 2500
  - screenshot: actual
  - caption: null
```
