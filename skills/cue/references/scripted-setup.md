# Scripted setup (.ts escape hatch)

Use when YAML is not enough: seed data via API, loops, conditional steps, assertions.

## Rules

- File `<name>.ts`; run the same way: `cue run <name>.ts` (CLI flags override its fields).
- `import { defineScenario } from '@blackmouse572/cue'` must resolve: put the file in a project that has cue as a dev dependency (`bun add -d github:blackmouse572/cue`), or run `bun link @blackmouse572/cue` in that folder.
- Declarative steps go in `steps` (run first), imperative logic in `run(s)` (after `steps`). `s.page` is the raw Playwright page; `s.highlight`, `s.click`, … mirror the YAML steps (see `cue steps` for names/options).
- Page state before the app loads (localStorage, stubbed `Date`, no animations): `initScript` (string, `{ path }` or a function), not `s.page.reload()`.
- If `run()` throws, cue keeps `<out>.failed.webm` and prints `run failed: <msg>` + the failing line.
- Seed before the recording-worthy steps; prefer an API call over clicking through an admin UI.
- Use obvious test-data names (`cue-test-…`) and follow the env's cleanup rules.
- Secrets (API tokens) from env vars, never inline.

## Template

```ts
import { defineScenario } from '@blackmouse572/cue';

export default defineScenario({
  name: 'PROJ-123-seeded-order',
  url: 'http://localhost:3000/admin/orders',
  viewport: { width: 1440, height: 900 },
  steps: [{ caption: 'Seeded order shows in the list' }],
  async run(s) {
    await fetch('http://localhost:3000/api/seed/order', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.SEED_TOKEN}` },
    });
    await s.page.reload();
    await s.highlight('[data-testid=order-row]:first-child', { note: 'New order' });
  },
});
```
