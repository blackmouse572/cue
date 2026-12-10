import type { Locator, Page } from 'playwright';
import { center, glideDuration } from './geometry.ts';
import { overlayScript, type CueOverlayApi } from './overlay.ts';
import { resolvePacing, zoomScale, DEFAULT_ZOOM } from './pacing.ts';
import type { CursorOptions, Pacing, ParsedStep, StepName, StepOptions } from './schema.ts';
import { resolveCursor } from './cursor.ts';

/** A selector string or a Playwright Locator. */
export type Target = string | Locator;

export interface StageOptions {
  /** Pacing multiplier (2 = twice as fast). */
  speed?: number;
  pacing?: Partial<Pacing>;
  /** Base for relative `goto` URLs. */
  baseUrl?: string;
  /** false hides the ghost cursor; or style/size/hotspot/colour/click effect options. */
  cursor?: boolean | CursorOptions;
  accent?: string;
  /** Log each step to stderr. */
  log?: (msg: string) => void;
}

type Opts<N extends StepName> = StepOptions<N>;
type Api = CueOverlayApi;
type Method = keyof Api;
type ElMethod = { [M in Method]: Parameters<Api[M]>[0] extends Element ? M : never }[Method];
type Rest<F> = F extends (el: Element, ...rest: infer R) => unknown ? R : never;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function stepLabel(name: ParsedStep['name'], arg: unknown) {
  return arg === null || arg === undefined ? name : `${name} ${JSON.stringify(arg)}`;
}

/**
 * Step engine on top of a Playwright Page: ghost cursor, zoom, notes, captions.
 * Create with `Stage.attach(page)` (works on any page, e.g. inside Playwright tests).
 */
export class Stage {
  readonly pacing: Pacing;
  private cursor = { x: 0, y: 0 };
  private cursorHidden = false;

  private constructor(
    readonly page: Page,
    private readonly opts: StageOptions,
  ) {
    this.pacing = resolvePacing(opts.speed ?? 1, opts.pacing);
  }

  /** Install the overlay on the page's context (survives navigation) and the current document. */
  static async attach(page: Page, opts: StageOptions = {}): Promise<Stage> {
    const script = overlayScript({ cursor: resolveCursor(opts.cursor), accent: opts.accent ?? '#f59e0b' });
    await page.context().addInitScript({ content: script });
    if (page.url() !== 'about:blank') await page.evaluate(script).catch(() => {});
    const stage = new Stage(page, opts);
    const vp = page.viewportSize() ?? { width: 1280, height: 720 };
    stage.cursor = { x: Math.round(vp.width * 0.5), y: Math.round(vp.height * 0.6) };
    return stage;
  }

  // ---------- steps ----------

  async goto(url: string, o: Opts<'goto'> = {}) {
    await this.begin('goto', url, o);
    await this.zoomOut({ hold: 0 }, true);
    await this.page.goto(this.resolveUrl(url), { waitUntil: o.waitUntil ?? 'load' });
    await this.api('moveTo', this.cursor.x, this.cursor.y, 0).catch(() => {});
    await this.hold(o.hold, this.pacing.step);
  }

  async click(target: Target, o: Opts<'click'> = {}) {
    await this.begin('click', target, o);
    const loc = await this.approach(target, o);
    await sleep(this.pacing.preClick);
    await this.api('press');
    await loc.click();
    await this.hold(o.hold, o.note ? this.pacing.note : this.pacing.postClick);
  }

  async hover(target: Target, o: Opts<'hover'> = {}) {
    await this.begin('hover', target, o);
    const loc = await this.approach(target, o);
    await loc.hover();
    await this.hold(o.hold, o.note ? this.pacing.note : this.pacing.step);
  }

  async type(target: Target, text: string, o: Omit<Opts<'type'>, 'text'> = {}) {
    await this.begin('type', target, o);
    const loc = await this.approach(target, o);
    await sleep(this.pacing.preClick);
    await this.api('press');
    await loc.click();
    if (o.clear !== false) await loc.fill('');
    await loc.pressSequentially(text, { delay: o.delay ?? this.pacing.type });
    await this.hold(o.hold, o.note ? this.pacing.note : this.pacing.step);
  }

  /** Instant fill, no cursor (for login/setup). */
  async fill(target: Target, text: string) {
    await this.begin('fill', target, {});
    await this.loc(target).fill(text);
  }

  async press(key: string, o: Opts<'press'> = {}) {
    await this.begin('press', key, o);
    await this.page.keyboard.press(key);
    await this.hold(o.hold, this.pacing.step);
  }

  async highlight(target: Target, o: Opts<'highlight'> = {}) {
    await this.begin('highlight', target, o);
    const loc = await this.prepare(target, o.zoom);
    await this.elApi(loc, 'highlight', { dim: o.dim });
    if (o.note) await this.showNote(loc, o.note, o.placement);
    await this.hold(o.hold, this.pacing.note);
  }

  async note(target: Target, text: string, o: Omit<Opts<'note'>, 'text'> = {}) {
    await this.begin('note', target, o);
    const loc = await this.prepare(target, o.zoom);
    await this.showNote(loc, text, o.placement);
    await this.hold(o.hold, this.pacing.note);
  }

  /** Set (or clear with null) the caption bar. */
  async caption(text: string | null, o: Opts<'caption'> = {}) {
    this.log('caption', text);
    await this.api('caption', text);
    await this.hold(o.hold, text ? this.pacing.step : 0);
  }

  async zoom(target: Target, o: Opts<'zoom'> = {}) {
    await this.begin('zoom', target, o);
    await this.prepare(target, o.scale ?? DEFAULT_ZOOM);
    await this.hold(o.hold, this.pacing.step);
  }

  async zoomOut(o: Opts<'zoomOut'> = {}, quiet = false) {
    if (!quiet) await this.begin('zoomOut', null, o);
    const zoomed = await this.api('zoomed').catch(() => false);
    if (!zoomed) return;
    await this.api('zoomOut', this.pacing.zoom);
    if (!quiet) await this.hold(o.hold, this.pacing.step);
  }

  /** Wait N ms (not scaled by speed). */
  async pause(ms: number) {
    this.log('pause', ms);
    await sleep(ms);
  }

  /** Smooth-scroll an element into view, or by N pixels. */
  async scroll(target: Target | number, o: Opts<'scroll'> = {}) {
    await this.begin('scroll', target, o);
    if (typeof target === 'number') await this.api('scrollBy', target, this.pacing.scroll);
    else await this.scrollTo(this.loc(target));
    await this.hold(o.hold, this.pacing.step);
  }

  async waitFor(target: Target, o: Opts<'waitFor'> = {}) {
    this.log('waitFor', target);
    await this.loc(target).waitFor({ state: o.state ?? 'visible', timeout: o.timeout ?? 15_000 });
  }

  /** Run a normalised step (from a scenario file). */
  async run(step: ParsedStep) {
    const { name, arg, opts: o } = step;
    const s = arg as string;
    switch (name) {
      case 'goto': return this.goto(s, o);
      case 'click': return this.click(s, o);
      case 'hover': return this.hover(s, o);
      case 'type': return this.type(s, o.text as string, o);
      case 'fill': return this.fill(s, o.text as string);
      case 'press': return this.press(s, o);
      case 'highlight': return this.highlight(s, o);
      case 'note': return this.note(s, o.text as string, o);
      case 'caption': return this.caption(arg as string | null, o);
      case 'zoom': return this.zoom(s, o);
      case 'zoomOut': return this.zoomOut(o);
      case 'pause': return this.pause(arg as number);
      case 'scroll': return this.scroll(arg as string | number, o);
      case 'waitFor': return this.waitFor(s, o);
      default: {
        const never: never = name;
        throw new Error(`unknown step ${String(never)}`);
      }
    }
  }

  // ---------- internals ----------

  private log(name: ParsedStep['name'], arg: unknown) {
    this.opts.log?.(stepLabel(name, typeof arg === 'object' && arg !== null ? String(arg) : arg));
  }

  /** Clear previous notes, apply the step's caption. */
  private async begin(name: ParsedStep['name'], arg: unknown, o: { caption?: string; hold?: number; cursor?: boolean }) {
    this.log(name, arg);
    await this.api('clearNotes').catch(() => {});
    const hide = o.cursor === false;
    if (hide !== this.cursorHidden) {
      this.cursorHidden = hide;
      await this.api('setCursorVisible', !hide).catch(() => {});
    }
    if (o.caption !== undefined) await this.api('caption', o.caption);
  }

  private loc(t: Target): Locator {
    return typeof t === 'string' ? this.page.locator(t).first() : t;
  }

  private resolveUrl(url: string) {
    const base = this.opts.baseUrl ?? (this.page.url() !== 'about:blank' ? this.page.url() : undefined);
    return base ? new URL(url, base).toString() : url;
  }

  /** Call `window.__cue[method]` in the page. */
  private api<M extends Method>(method: M, ...args: Parameters<Api[M]>): Promise<Awaited<ReturnType<Api[M]>>> {
    return this.page.evaluate(
      ([m, a]) => ((window as unknown as { __cue: Record<string, (...x: unknown[]) => unknown> }).__cue[m]!(...a)),
      [method, args] as [string, unknown[]],
    ) as Promise<Awaited<ReturnType<Api[M]>>>;
  }

  /** Call `window.__cue[method](element, ...args)` for the locator's element. */
  private elApi<M extends ElMethod>(loc: Locator, method: M, ...args: Rest<Api[M]>): Promise<Awaited<ReturnType<Api[M]>>> {
    return loc.evaluate(
      (el, [m, a]) => ((window as unknown as { __cue: Record<string, (...x: unknown[]) => unknown> }).__cue[m]!(el, ...a)),
      [method, args] as [string, unknown[]],
    ) as Promise<Awaited<ReturnType<Api[M]>>>;
  }

  /** Wait until visible, scroll into view, zoom if asked. Returns the locator. */
  private async prepare(target: Target, zoom: number | boolean | undefined) {
    const loc = this.loc(target);
    await loc.waitFor({ state: 'visible' });
    const scale = zoomScale(zoom);
    // Off-screen even at 1x: zoom out before scrolling (otherwise the camera just follows).
    if (!scale && (await this.api('zoomed')) && !(await this.elApi(loc, 'inView'))) await this.zoomOut({}, true);
    await this.scrollTo(loc);
    if (scale) await this.elApi(loc, 'zoomTo', scale, this.pacing.zoom);
    return loc;
  }

  /**
   * Glide the cursor to the element, then zoom (if asked) so the cursor is already on the target
   * and rides the zoom with it; then the optional note.
   */
  private async approach(target: Target, o: { zoom?: number | boolean; note?: string; placement?: string }) {
    const loc = await this.prepare(target, undefined);
    const glide = async (maxMs: number) => {
      const box = await loc.boundingBox();
      if (!box) throw new Error(`element has no box: ${String(target)}`);
      const ms = this.cursorHidden ? 0 : glideDuration(this.cursor, center(box), maxMs);
      this.cursor = await this.elApi(loc, 'moveToEl', ms);
    };
    await glide(this.pacing.move);
    const scale = zoomScale(o.zoom);
    if (scale) {
      await this.elApi(loc, 'zoomTo', scale, this.pacing.zoom);
      await glide(Math.round(this.pacing.move / 3)); // tiny correction if the zoom was clamped
    }
    await this.page.mouse.move(this.cursor.x, this.cursor.y);
    if (o.note) await this.showNote(loc, o.note, o.placement);
    return loc;
  }

  private async showNote(loc: Locator, text: string, placement?: string) {
    await this.elApi(loc, 'note', text, { placement });
  }

  private async scrollTo(loc: Locator) {
    await this.elApi(loc, 'scrollIntoView', this.pacing.scroll);
  }


  /** Explicit `hold` is scaled by speed like everything else. */
  private async hold(explicit: number | undefined, fallback: number) {
    const speed = this.opts.speed ?? 1;
    await sleep(explicit !== undefined ? explicit / speed : fallback);
  }
}
