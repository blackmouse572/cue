# Ticket / PR evidence

Goal: show the reviewer the acceptance criterion is met, in one short flow.

## Steps

1. Read the ticket's AC; pick the one AC (or tightly related set) the video proves. Several unrelated ACs → several videos.
2. Record against the branch that has the fix (local dev server, or a dev/preview env after deploy).
3. Name: `<ticket>-<slug>` (e.g. `PROJ-123-long-name-wrap`), `name:` the same.
4. Structure:
   - `caption: "<ticket> — <what it proves>"`
   - navigate / act to reach the state (zoom into the working area once)
   - the action that matters → `note`
   - `zoomOut` if the result is page-wide
   - `highlight: <result>` + `note` + `cursor: false` + `hold: 2000`
   - `caption: null`
5. `--mp4` when attaching to a ticket tracker, PR or chat (best compatibility).

## Template

```yaml
name: PROJ-123-long-name-wrap
url: http://localhost:3000/products/very-long-name
viewport: { width: 1440, height: 900 }
steps:
  - caption: "PROJ-123 — long product name wraps, no overflow"
  - waitFor: "[data-testid=product-title]"
  - highlight: "[data-testid=product-title]"
    note: Wraps to 2 lines, stays inside the card
    cursor: false
    hold: 2000
  - caption: null
```

## Deliver

- Attach the mp4 to the ticket/PR only when asked; otherwise report the absolute path + 2-3 frames.
