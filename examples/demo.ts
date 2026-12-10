// Escape hatch: a .ts scenario for custom logic. Run: cue run examples/demo.ts
import { defineScenario } from '../src/index.ts'; // from '@blackmouse572/cue' in your project

export default defineScenario({
  name: 'demo-ts',
  serve: new URL('./site', import.meta.url).pathname,
  url: '/',
  viewport: { width: 1280, height: 800 },
  out: 'videos/demo-ts.webm',
  steps: [
    { caption: 'Typed steps, same schema as YAML' },
    { click: '[data-testid=primary-white]', zoom: 1.8, note: 'Pick white' },
    'zoomOut',
  ],
  // Custom logic with the raw Playwright page, after `steps`.
  async run(s) {
    const hex = await s.page.inputValue('#hex');
    await s.caption(`Hex is now ${hex}`);
    await s.highlight('#hex', { hold: 1200 });
    await s.screenshot('hex', { selector: '#hex', padding: 12 }); // videos/demo-ts-hex.png
  },
});
