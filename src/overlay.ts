import { placeCallout, zoomTransform } from './geometry.ts';

export interface OverlayConfig {
  cursor: boolean;
  accent: string;
}

/** In-page API installed as `window.__cue`. */
export interface CueOverlayApi {
  moveTo(x: number, y: number, ms: number): Promise<void>;
  press(x: number, y: number): void;
  cursorPos(): { x: number; y: number };
  highlight(el: Element, opts: { dim?: boolean }): void;
  note(el: Element, text: string, opts: { placement?: string }): void;
  clearNotes(): void;
  caption(text: string | null): void;
  zoomTo(el: Element, scale: number, ms: number): Promise<number>;
  zoomOut(ms: number): Promise<void>;
  zoomed(): boolean;
  scrollIntoView(el: Element, ms: number): Promise<void>;
  scrollBy(dy: number, ms: number): Promise<void>;
}

type Helpers = { zoomTransform: typeof zoomTransform; placeCallout: typeof placeCallout };

// NOTE: runs inside the page (stringified). Self-contained: only `helpers` and `config` from outside.
function installOverlay(helpers: Helpers, config: OverlayConfig) {
  const w = window as unknown as { __cue?: CueOverlayApi };
  if (window !== window.top || w.__cue) return;

  const STORE = '__cue_state';
  const EASE = 'cubic-bezier(.22,.61,.36,1)';
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const saved = (() => {
    try {
      return JSON.parse(sessionStorage.getItem(STORE) || 'null') as { x: number; y: number; caption: string | null } | null;
    } catch {
      return null;
    }
  })();
  const state = {
    x: saved?.x ?? Math.round(innerWidth * 0.5),
    y: saved?.y ?? Math.round(innerHeight * 0.6),
    caption: saved?.caption ?? null,
    zoom: null as null | { body: HTMLElement; style: string; fixed: { el: HTMLElement; translate: string }[] },
    tracked: [] as { el: Element; node: HTMLElement; kind: 'hl' | 'note'; placement?: string }[],
  };
  const persist = () => {
    try {
      sessionStorage.setItem(STORE, JSON.stringify({ x: state.x, y: state.y, caption: state.caption }));
    } catch {
      /* storage blocked */
    }
  };

  const CSS = `
    :host { all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; contain: strict; }
    * { box-sizing: border-box; }
    .cursor { position: absolute; left: 0; top: 0; width: 28px; height: 28px; will-change: transform;
      filter: drop-shadow(0 2px 3px rgba(0,0,0,.35)); transition-property: transform; transition-timing-function: ${EASE}; }
    .cursor svg { width: 100%; height: 100%; transform-origin: 3px 2px; transition: transform 120ms ease; }
    .cursor.down svg { transform: scale(.82); }
    .ripple { position: absolute; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%;
      border: 3px solid ${config.accent}; background: color-mix(in srgb, ${config.accent} 25%, transparent);
      animation: ripple 560ms ease-out forwards; }
    @keyframes ripple { from { transform: scale(.25); opacity: 1; } to { transform: scale(1.6); opacity: 0; } }
    .hl { position: absolute; border-radius: 10px; border: 3px solid ${config.accent}; transition: opacity 200ms ease; }
    .hl.dim { box-shadow: 0 0 0 200vmax rgba(10,10,10,.45); }
    .note { position: absolute; left: 0; top: 0; max-width: 340px; padding: 10px 14px; border-radius: 10px;
      background: #111; color: #fff; font: 500 16px/1.35 Geist, "Open Sans", -apple-system, "Segoe UI", sans-serif;
      box-shadow: 0 8px 24px rgba(0,0,0,.3); border: 2px solid ${config.accent}; animation: pop 220ms ${EASE}; }
    .note::after { content: ''; position: absolute; width: 12px; height: 12px; background: #111;
      border: 2px solid ${config.accent}; transform: rotate(45deg); }
    .note[data-side=top]::after { bottom: -8px; left: calc(var(--arrow) - 6px); border-top: 0; border-left: 0; }
    .note[data-side=bottom]::after { top: -8px; left: calc(var(--arrow) - 6px); border-bottom: 0; border-right: 0; }
    .note[data-side=left]::after { right: -8px; top: calc(var(--arrow) - 6px); border-bottom: 0; border-left: 0; }
    .note[data-side=right]::after { left: -8px; top: calc(var(--arrow) - 6px); border-top: 0; border-right: 0; }
    @keyframes pop { from { opacity: 0; scale: .92; } to { opacity: 1; scale: 1; } }
    .caption { position: absolute; left: 50%; bottom: 28px; transform: translateX(-50%); max-width: min(80%, 960px);
      padding: 12px 22px; border-radius: 12px; background: rgba(17,17,17,.86); color: #fff; text-align: center;
      font: 500 20px/1.4 Geist, "Open Sans", -apple-system, "Segoe UI", sans-serif; letter-spacing: .01em;
      box-shadow: 0 6px 20px rgba(0,0,0,.25); transition: opacity 220ms ease; }
    .caption:empty { opacity: 0; }
  `;
  const ARROW =
    '<svg viewBox="0 0 28 28" xmlns="http://www.w3.org/2000/svg"><path d="M3 2 L3 22 L8.6 17 L12.4 25.4 L16 23.8 L12.3 15.6 L19.8 15.2 Z" fill="#111" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>';

  let host: HTMLElement | null = null;
  let root: ShadowRoot;
  let cursor: HTMLElement;
  let captionEl: HTMLElement;

  const mount = () => {
    if (host && host.isConnected) return true;
    const parent = document.documentElement;
    if (!parent) return false;
    if (!host) {
      host = document.createElement('cue-overlay');
      root = host.attachShadow({ mode: 'open' });
      // Constructable sheet: not blocked by the page's CSP style-src.
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
      root.innerHTML = `<div class="caption"></div><div class="cursor">${ARROW}</div>`;
      cursor = root.querySelector('.cursor') as HTMLElement;
      captionEl = root.querySelector('.caption') as HTMLElement;
      cursor.style.display = config.cursor ? '' : 'none';
      cursor.style.transform = `translate(${state.x}px, ${state.y}px)`;
      captionEl.textContent = state.caption ?? '';
    }
    // Sibling of <body> so zooming the body never scales the overlay.
    parent.appendChild(host);
    return true;
  };
  if (!mount()) document.addEventListener('DOMContentLoaded', mount, { once: true });
  // Re-attach if a framework replaces <html> children.
  new MutationObserver(() => host && !host.isConnected && mount()).observe(document, { childList: true, subtree: true });

  const vp = () => ({ width: document.documentElement.clientWidth || innerWidth, height: document.documentElement.clientHeight || innerHeight });

  const layout = () => {
    for (const t of state.tracked) {
      if (!t.el.isConnected) {
        t.node.style.opacity = '0';
        continue;
      }
      const r = t.el.getBoundingClientRect();
      if (t.kind === 'hl') {
        const pad = 6;
        Object.assign(t.node.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
      } else {
        const p = helpers.placeCallout(
          { x: r.left, y: r.top, width: r.width, height: r.height },
          { width: t.node.offsetWidth, height: t.node.offsetHeight },
          vp(),
          (t.placement as 'auto') || 'auto',
        );
        t.node.style.transform = `translate(${p.x}px, ${p.y}px)`;
        t.node.dataset.side = p.side;
        t.node.style.setProperty('--arrow', `${p.arrow}px`);
      }
    }
    if (state.tracked.length) requestAnimationFrame(layout);
  };
  const track = (t: (typeof state.tracked)[number]) => {
    mount();
    root.appendChild(t.node);
    if (state.tracked.push(t) === 1) requestAnimationFrame(layout);
    layout();
  };

  const smoothScroll = async (dx: number, dy: number, ms: number) => {
    const sx = scrollX;
    const sy = scrollY;
    const start = performance.now();
    await new Promise<void>((done) => {
      const tick = (now: number) => {
        const k = ms <= 0 ? 1 : Math.min(1, (now - start) / ms);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        scrollTo(sx + dx * e, sy + dy * e);
        if (k < 1) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
  };

  const api: CueOverlayApi = {
    async moveTo(x, y, ms) {
      mount();
      cursor.style.transitionDuration = `${ms}ms`;
      cursor.style.transform = `translate(${x}px, ${y}px)`;
      state.x = x;
      state.y = y;
      persist();
      if (ms > 0) await sleep(ms);
    },
    press(x, y) {
      mount();
      const r = document.createElement('div');
      r.className = 'ripple';
      r.style.left = `${x}px`;
      r.style.top = `${y}px`;
      root.appendChild(r);
      cursor.classList.add('down');
      setTimeout(() => cursor.classList.remove('down'), 160);
      setTimeout(() => r.remove(), 700);
    },
    cursorPos: () => ({ x: state.x, y: state.y }),
    highlight(el, opts) {
      const node = document.createElement('div');
      node.className = opts.dim === false ? 'hl' : 'hl dim';
      track({ el, node, kind: 'hl' });
    },
    note(el, text, opts) {
      const node = document.createElement('div');
      node.className = 'note';
      node.textContent = text;
      track({ el, node, kind: 'note', placement: opts.placement });
    },
    clearNotes() {
      for (const t of state.tracked) t.node.remove();
      state.tracked = [];
    },
    caption(text) {
      mount();
      state.caption = text || null;
      captionEl.textContent = text ?? '';
      persist();
    },
    async zoomTo(el, scale, ms) {
      const body = document.body;
      if (state.zoom && state.zoom.body !== body) state.zoom = null;
      if (!state.zoom) {
        const fixed: { el: HTMLElement; translate: string }[] = [];
        for (const n of body.querySelectorAll<HTMLElement>('*')) {
          const cs = getComputedStyle(n);
          if (cs.position === 'fixed' && cs.translate === 'none') fixed.push({ el: n, translate: n.style.translate });
        }
        state.zoom = { body, style: body.getAttribute('style') ?? '', fixed };
      }
      // Measure untransformed geometry (same task, so nothing is painted in between).
      const prev = body.style.transform;
      body.style.transition = 'none';
      body.style.transform = 'none';
      const b = body.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const origin = { x: b.left + body.clientLeft, y: b.top + body.clientTop };
      // A transformed body becomes the containing block of position:fixed descendants; shift them back.
      for (const f of state.zoom.fixed) f.el.style.translate = `${-origin.x}px ${-origin.y}px`;
      body.style.transformOrigin = '0 0';
      body.style.transform = prev || 'translate(0px, 0px) scale(1)';
      void body.offsetWidth;
      const z = helpers.zoomTransform({ x: r.left, y: r.top, width: r.width, height: r.height }, { x: b.left, y: b.top }, vp(), scale);
      body.style.transition = `transform ${ms}ms ${EASE}`;
      body.style.transform = `translate(${z.tx}px, ${z.ty}px) scale(${z.scale})`;
      await sleep(ms + 30);
      return z.scale;
    },
    async zoomOut(ms) {
      const z = state.zoom;
      if (!z) return;
      if (z.body.isConnected && ms > 0) {
        z.body.style.transition = `transform ${ms}ms ${EASE}`;
        z.body.style.transform = 'translate(0px, 0px) scale(1)';
        await sleep(ms + 30);
      }
      // Restore exactly what the page had.
      if (z.style) z.body.setAttribute('style', z.style);
      else z.body.removeAttribute('style');
      for (const f of z.fixed) f.el.style.translate = f.translate;
      state.zoom = null;
    },
    zoomed: () => !!state.zoom,
    async scrollIntoView(el, ms) {
      const r = el.getBoundingClientRect();
      const v = vp();
      const inView = r.top >= 0 && r.left >= 0 && r.bottom <= v.height && r.right <= v.width;
      if (inView) return;
      const dy = r.top + r.height / 2 - v.height / 2;
      const dx = r.left < 0 || r.right > v.width ? r.left + r.width / 2 - v.width / 2 : 0;
      await smoothScroll(dx, dy, ms);
    },
    scrollBy: (dy, ms) => smoothScroll(0, dy, ms),
  };
  w.__cue = api;
}

/** Init script source: overlay + the pure helpers it needs. */
export function overlayScript(config: OverlayConfig): string {
  // `__name` shim: some transpilers (esbuild keepNames) inject it into stringified functions.
  return `(() => { const __name = (f) => f; (${installOverlay.toString()})({ zoomTransform: ${zoomTransform.toString()}, placeCallout: ${placeCallout.toString()} }, ${JSON.stringify(config)}); })();`;
}
