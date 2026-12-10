// SDK entry: core (overlay + step engine + recorder) for scripts and Playwright tests.
export { record, runScenario, defineScenario, CueValidationError, CueStepError, CueRunError, resolveOutput, type Scenario, type CueResult, type InitScript, type Phase } from './recorder.ts';
export { Stage, type StageOptions, type ShotOptions, type Target } from './stage.ts';
export { loadScenarioFile, loadScenarioText, formatIssues } from './scenario.ts';
export { overlayScript, type OverlayConfig, type CueOverlayApi } from './overlay.ts';
export { DEFAULT_PACING, resolvePacing } from './pacing.ts';
export {
  STEP_SPECS,
  SCENARIO_SPECS,
  validateScenario,
  type Step,
  type StepObject,
  type StepName,
  type StepOptions,
  type StepArg,
  type ScenarioData,
  type LoginBlock,
  type ScreenshotsOptions,
  type InitScriptFile,
  type Pacing,
  type Viewport,
  type Issue,
} from './schema.ts';
