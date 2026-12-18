# Demo / walkthrough

Goal: explain a feature to a client, QA or stakeholder who has not seen it.

## Steps

1. List the story in 3-5 phases (e.g. open → configure → preview → save → result). Each phase = one `caption`.
2. > 60s → split into several scenarios (`<feature>-1-setup`, `<feature>-2-preview`, …).
3. Use a deployed env (or a clean local seed) with realistic data, no test-junk names. Charts and history pages need weeks of seeded data to look real. Reset the seed before every take, so the run starts from the same state.
4. Slower pacing reads better for non-devs: `speed: 0.8` or raise `pacing.note`.
5. Use `type` (visible typing) instead of `fill` for anything the viewer should see entered.
6. Captions in the audience's language, plain words, no ticket IDs unless internal.
7. `--hq` for client-facing output.

## Template

```yaml
name: brand-settings-demo
url: https://staging.example.com/admin/brand
viewport: { width: 1440, height: 900 }
speed: 0.8
steps:
  - caption: "1/3 — Upload your logo"
  - click: "role=button[name=\"Upload logo\"]"
    zoom: 1.6
    note: Pick a PNG or SVG
  - caption: "2/3 — Choose your brand colour"
  - click: "[data-testid=colour-primary]"
    note: Applied to buttons and links
  - zoomOut
  - caption: "3/3 — Preview on products"
  - highlight: "[data-testid=product-grid]"
    cursor: false
    hold: 2500
  - caption: null
```
