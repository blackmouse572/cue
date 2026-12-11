import { cubicBezier } from './easing.ts';
import { arcPoint, fitScale, glideDuration, inWindow, placeCallout, splitTravel, travelBow, travelPoint, windowError, windowFor, windowTransform, zoomPath } from './geometry.ts';
import { createKeepAlive } from './keepalive.ts';
import { bounceToDampingRatio, createFollower, createSpring, overdampedFreqScale, resolvePhysics, type Follower } from './spring.ts';

export interface ResolvedCursor {
  style: 'macos' | 'pointer' | 'dot' | 'custom';
  /** Image URL (data: URL) for style custom. */
  src?: string;
  size: number;
  hotspot: [number, number];
  color: string;
  clickEffect: 'ripple' | 'pulse' | 'none';
}

export interface OverlayConfig {
  cursor: ResolvedCursor | false;
  accent: string;
}

/** In-page API installed as `window.__cue`. */
export interface CueOverlayApi {
  /** Glide the cursor (spring along an arc) to a point. */
  moveTo(x: number, y: number, ms: number): Promise<void>;
  /** Glide to an element's centre, tracking it live (camera follows when zoomed). Returns the end point. */
  moveToEl(el: Element, ms: number): Promise<{ x: number; y: number }>;
  /** Click feedback: press-down scale + click effect at the cursor. */
  press(): void;
  cursorPos(): { x: number; y: number };
  setCursorVisible(visible: boolean): void;
  highlight(el: Element, opts: { dim?: boolean }): void;
  note(el: Element, text: string, opts: { placement?: string }): void;
  clearNotes(): void;
  caption(text: string | null): void;
  zoomTo(el: Element, scale: number, ms: number): Promise<number>;
  /**
   * While zoomed: one eased camera move (page scroll + window pan + scale on one spring, along a
   * gentle arc) that centres the element. `scale` 0 keeps the current scale. Returns the end scale.
   */
  travelTo(el: Element, scale: number, maxMs: number): Promise<number>;
  zoomOut(ms: number): Promise<void>;
  zoomed(): boolean;
  /** Element fully inside the visible camera window (the viewport at 1x); `page` ignores the camera. */
  inView(el: Element, page?: boolean): boolean;
  scrollIntoView(el: Element, ms: number): Promise<void>;
  scrollBy(dy: number, ms: number): Promise<void>;
  /** Resolves once enter/exit/fade animations are done (stills never catch a half-faded note). */
  settled(): Promise<void>;
  /** Show/hide the whole overlay (cursor, notes, highlights, caption) without changing its state. */
  setOverlayVisible(visible: boolean): void;
}

type Helpers = {
  placeCallout: typeof placeCallout;
  windowFor: typeof windowFor;
  windowTransform: typeof windowTransform;
  zoomPath: typeof zoomPath;
  fitScale: typeof fitScale;
  arcPoint: typeof arcPoint;
  inWindow: typeof inWindow;
  splitTravel: typeof splitTravel;
  travelBow: typeof travelBow;
  travelPoint: typeof travelPoint;
  glideDuration: typeof glideDuration;
  createFollower: typeof createFollower;
  cubicBezier: typeof cubicBezier;
  windowError: typeof windowError;
  createKeepAlive: typeof createKeepAlive;
};

type Pt = { x: number; y: number };

// NOTE: runs inside the page (stringified). Self-contained: only `h` and `config` from outside.
function installOverlay(h: Helpers, config: OverlayConfig) {
  const w = window as unknown as { __cue?: CueOverlayApi };
  if (window !== window.top || w.__cue) return;

  // Motion tokens (Emil Kowalski): strong ease-out for enter/exit, exits faster than enters.
  const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
  const STORE = '__cue_state';
  const cur = config.cursor;

  const saved = (() => {
    try {
      return JSON.parse(sessionStorage.getItem(STORE) || 'null') as { x: number; y: number; caption: string | null; hidden?: boolean } | null;
    } catch {
      return null;
    }
  })();
  const state = {
    x: saved?.x ?? Math.round(innerWidth * 0.5),
    y: saved?.y ?? Math.round(innerHeight * 0.6),
    caption: saved?.caption ?? null,
    hidden: saved?.hidden ?? false,
  };
  const persist = () => {
    try {
      sessionStorage.setItem(STORE, JSON.stringify(state));
    } catch {
      /* storage blocked */
    }
  };

  // ---------- frame loop: every animated value is integrated per display frame ----------
  // Tasks get the frame timestamp; springs are sampled at that time (frame-rate independent).
  type Task = (now: number) => boolean; // true = finished
  const tasks = new Set<Task>();
  let running = false;
  const frame = (now: number) => {
    for (const t of [...tasks]) if (t(now)) tasks.delete(t);
    if (tasks.size) requestAnimationFrame(frame);
    else running = false;
  };
  const run = (t: Task) => {
    tasks.add(t);
    if (!running) {
      running = true;
      requestAnimationFrame(frame);
    }
  };

  // ---------- DOM ----------
  const ARROW = (fill: string) =>
    `<svg viewBox="0 0 28 28" xmlns="http://www.w3.org/2000/svg"><path d="M3 2 L3 22.5 L8.4 17.4 L12.2 26 L16.1 24.3 L12.4 15.8 L19.9 15.4 Z" fill="${fill}" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/></svg>`;
  const HAND =
    '<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg"><path d="M11 4.6a2 2 0 0 1 4 0V13l.5-.1a2 2 0 0 1 3.5 1.3v.4a2 2 0 0 1 3.5 1.3v.6a2 2 0 0 1 3.5 1.4V22c0 4.4-3.1 7.6-7.6 7.6h-1.6c-2.6 0-4.4-1-5.9-3l-4.3-5.8a2 2 0 0 1 3.1-2.5l1.3 1.6Z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/><path d="M15 13.4v5.2M19 14.6v4M22.5 16.3v2.9" stroke="#111" stroke-width="1.3" stroke-linecap="round"/></svg>';

  const CSS = `
    :host { all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; contain: strict; }
    * { box-sizing: border-box; }
    .cursor { position: absolute; left: 0; top: 0; will-change: transform; transition: opacity 180ms ease; }
    .cursor.hidden { opacity: 0; }
    .press { position: absolute; left: 0; top: 0; }
    .glyph { position: absolute; transition: opacity 120ms ease; filter: drop-shadow(0 2px 3px rgba(0,0,0,.3)); }
    .glyph svg, .glyph img { display: block; width: 100%; height: 100%; }
    .dot { border-radius: 50%; border: 2px solid rgba(255,255,255,.9); }
    .fx { position: absolute; left: 0; top: 0; border-radius: 50%; pointer-events: none; }
    .fx.ripple { width: 46px; height: 46px; margin: -23px 0 0 -23px; border: 3px solid ${config.accent}; }
    .fx.pulse { width: 40px; height: 40px; margin: -20px 0 0 -20px; background: ${config.accent}; }
    .pos { position: absolute; left: 0; top: 0; }
    .ka { position: absolute; width: 1px; height: 1px; }
    .ka.tl { left: 0; top: 0; }
    .ka.br { right: 0; bottom: 0; }
    .ring { position: absolute; border-radius: 10px; border: 3px solid ${config.accent}; }
    .dim { position: absolute; border-radius: 10px; box-shadow: 0 0 0 200vmax rgba(10,10,10,.45); }
    .note { max-width: 340px; padding: 10px 14px; border-radius: 10px; background: #111; color: #fff; position: relative;
      font: 500 16px/1.35 Geist, "Open Sans", -apple-system, "Segoe UI", sans-serif;
      box-shadow: 0 8px 24px rgba(0,0,0,.28); border: 2px solid ${config.accent}; }
    .note::after { content: ''; position: absolute; width: 12px; height: 12px; background: #111;
      border: 2px solid ${config.accent}; transform: rotate(45deg); }
    .note[data-side=top]::after { bottom: -8px; left: calc(var(--arrow) - 6px); border-top: 0; border-left: 0; }
    .note[data-side=bottom]::after { top: -8px; left: calc(var(--arrow) - 6px); border-bottom: 0; border-right: 0; }
    .note[data-side=left]::after { right: -8px; top: calc(var(--arrow) - 6px); border-bottom: 0; border-left: 0; }
    .note[data-side=right]::after { left: -8px; top: calc(var(--arrow) - 6px); border-top: 0; border-right: 0; }
    /* Top layer: above dim, highlights, notes, click fx and cursor (all z-index auto). */
    .caption { position: absolute; z-index: 1; left: 50%; bottom: 28px; translate: -50% 0; max-width: min(80%, 960px);
      padding: 12px 22px; border-radius: 12px; background: rgba(17,17,17,.86); color: #fff; text-align: center;
      font: 500 20px/1.4 Geist, "Open Sans", -apple-system, "Segoe UI", sans-serif; letter-spacing: .01em;
      box-shadow: 0 6px 20px rgba(0,0,0,.25); white-space: pre-line; }
  `;

  let host: HTMLElement | null = null;
  let root: ShadowRoot;
  let cursorEl: HTMLElement;
  let pressEl: HTMLElement;
  let zoomEl: HTMLElement;
  let arrowEl: HTMLElement | null = null;
  let handEl: HTMLElement | null = null;
  let captionEl: HTMLElement | null = null;
  const kaEls: HTMLElement[] = [];

  const glyph = (html: string, size: number, hot: [number, number], extra = '') => {
    const g = document.createElement('div');
    g.className = `glyph ${extra}`;
    g.innerHTML = html;
    Object.assign(g.style, { width: `${size}px`, height: `${size}px`, left: `${-hot[0]}px`, top: `${-hot[1]}px` });
    return g;
  };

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
      cursorEl = document.createElement('div');
      cursorEl.className = 'cursor';
      // cursor > zoom (scales with the camera) > press (click feedback) > glyphs
      zoomEl = document.createElement('div');
      zoomEl.className = 'press';
      zoomEl.style.transformOrigin = '0 0';
      pressEl = document.createElement('div');
      pressEl.className = 'press';
      zoomEl.appendChild(pressEl);
      cursorEl.appendChild(zoomEl);
      if (cur) {
        const s = cur.size;
        if (cur.style === 'dot') {
          const d = glyph('', s, cur.hotspot, 'dot');
          d.style.background = cur.color;
          pressEl.appendChild((arrowEl = d));
        } else if (cur.style === 'custom') {
          pressEl.appendChild((arrowEl = glyph(`<img src="${cur.src ?? ''}" alt="">`, s, cur.hotspot)));
        } else {
          pressEl.appendChild((arrowEl = glyph(ARROW(cur.color), s, cur.hotspot)));
          if (cur.style === 'macos') {
            const hs = Math.round(s * 1.15);
            handEl = glyph(HAND, hs, [Math.round((13 / 32) * hs), Math.round((3 / 32) * hs)]);
            handEl.style.opacity = '0';
            pressEl.appendChild(handEl);
          }
        }
        pressEl.style.transformOrigin = '0 0';
      } else cursorEl.style.display = 'none';
      cursorEl.classList.toggle('hidden', state.hidden);
      root.appendChild(cursorEl);
      for (const c of ['tl', 'br']) {
        const k = document.createElement('i');
        k.className = `ka ${c}`;
        root.appendChild(k);
        kaEls.push(k);
      }
      placeCursor(state.x, state.y);
      if (state.caption) showCaption(state.caption, false);
    }
    // Sibling of <body> so zooming the body never scales the overlay.
    parent.appendChild(host);
    return true;
  };
  const placeCursor = (x: number, y: number) => {
    cursorEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  };
  if (!mount()) document.addEventListener('DOMContentLoaded', mount, { once: true });
  // Re-attach if a framework replaces <html> children.
  new MutationObserver(() => host && !host.isConnected && mount()).observe(document, { childList: true, subtree: true });

  const vp = () => ({ width: document.documentElement.clientWidth || innerWidth, height: document.documentElement.clientHeight || innerHeight });
  const clickable = (el: Element) =>
    !!el.closest('a[href], button, [role=button], [role=link], [role=tab], [role=menuitem], label, select, summary, input[type=checkbox], input[type=radio], input[type=submit], input[type=button]') ||
    getComputedStyle(el).cursor === 'pointer';
  const setHand = (on: boolean) => {
    if (!handEl || !arrowEl) return;
    handEl.style.opacity = on ? '1' : '0';
    arrowEl.style.opacity = on ? '0' : '1';
  };

  // ---------- cursor: spring-driven progress along a gentle arc ----------
  let moveId = 0;
  let gliding = false;
  /** Cursor point in page (1x) coords: while the camera moves, the cursor rides with the content. */
  let anchor: Pt | null = null;
  /** Page (1x) point → screen point under the current camera. */
  const toScreen = (p: Pt): Pt => {
    if (!cam) return { ...p };
    const o = camOrigin(cam);
    return { x: o.x + cam.z.tx + cam.z.scale * (p.x - o.x), y: o.y + cam.z.ty + cam.z.scale * (p.y - o.y) };
  };
  /**
   * Glide in PAGE space (path frozen relative to the content, not the screen). An optional camera
   * pan is driven by the same spring progress, so the on-screen motion is one bell curve instead
   * of the sum of two springs with different timing.
   */
  const glide = (targetPage: () => Pt, ms: number, el?: Element, pan?: { from: Pt; to: Pt } | null) =>
    new Promise<Pt>((done) => {
      mount();
      const id = ++moveId;
      const from = toPage({ x: state.x, y: state.y });
      gliding = true;
      const hand = el && cur && cur.style === 'macos' ? clickable(el) : false;
      if (!hand) setHand(false);
      const place = (page: Pt) => {
        const sp = toScreen(page);
        state.x = sp.x;
        state.y = sp.y;
        placeCursor(sp.x, sp.y);
        return sp;
      };
      const finish = (t: Pt) => {
        if (pan && cam) {
          cam.u = { ...pan.to };
          applyCam(cam);
        }
        const sp = place(t);
        setHand(hand);
        gliding = false;
        anchor = { ...t };
        persist();
        done(sp);
      };
      if (ms <= 0) return finish(targetPage());
      // Motion-style 2D follower (retargeted if the element moves in the page), plus a sideways bow
      // so the path arcs like a wrist movement. Slightly underdamped: a tiny settle before the click.
      const f = h.createFollower([from.x, from.y], { visualDuration: ms / 1000, bounce: 0.12, restDelta: 0.5, restSpeed: 12 });
      run((now) => {
        if (id !== moveId) return true;
        const t = targetPage();
        if (t.x !== f.targets[0] || t.y !== f.targets[1]) f.setTarget([t.x, t.y]);
        const at = f.step(now);
        if (at) {
          finish(t);
          return true;
        }
        const pos = { x: f.values[0]!, y: f.values[1]! };
        const dx = t.x - from.x;
        const dy = t.y - from.y;
        const q = ((pos.x - from.x) * dx + (pos.y - from.y) * dy) / Math.max(dx * dx + dy * dy, 1);
        if (pan && cam) {
          const k = Math.min(Math.max(q, 0), 1);
          cam.u = { x: pan.from.x + (pan.to.x - pan.from.x) * k, y: pan.from.y + (pan.to.y - pan.from.y) * k };
          applyCam(cam);
          cameraFrame(now);
        }
        place(h.arcPoint(from, t, pos));
        if (hand && q > 0.75) setHand(true);
        return false;
      });
    });

  const press = () => {
    mount();
    if (!cur) return;
    pressEl.animate([{ transform: 'scale(1)' }, { transform: 'scale(0.82)', offset: 0.35 }, { transform: 'scale(1)' }], {
      duration: 300,
      easing: EASE_OUT,
    });
    if (cur.clickEffect === 'none') return;
    const fx = document.createElement('div');
    fx.className = `fx ${cur.clickEffect}`;
    fx.style.left = `${state.x}px`;
    fx.style.top = `${state.y}px`;
    root.insertBefore(fx, cursorEl);
    const frames =
      cur.clickEffect === 'ripple'
        ? [{ transform: 'scale(0.3)', opacity: 0.9 }, { transform: 'scale(1.5)', opacity: 0 }]
        : [{ transform: 'scale(0.5)', opacity: 0.45 }, { transform: 'scale(1.25)', opacity: 0 }];
    fx.animate(frames, { duration: 520, easing: EASE_OUT, fill: 'forwards' }).finished.then(() => fx.remove(), () => fx.remove());
  };

  // ---------- notes & highlights: positioned every frame, WAAPI enter/exit ----------
  type Tracked = { el: Element; pos: HTMLElement; kind: 'hl' | 'note'; placement?: string; parts: HTMLElement[] };
  let tracked: Tracked[] = [];
  const layoutOne = (t: Tracked) => {
    if (!t.el.isConnected) return void (t.pos.style.opacity = '0');
    const r = t.el.getBoundingClientRect();
    if (t.kind === 'hl') {
      const pad = 6;
      for (const p of t.parts)
        Object.assign(p.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
      return;
    }
    const note = t.parts[0]!;
    const p = h.placeCallout(
      { x: r.left, y: r.top, width: r.width, height: r.height },
      { width: note.offsetWidth, height: note.offsetHeight },
      vp(),
      (t.placement as 'auto') || 'auto',
    );
    t.pos.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
    note.dataset.side = p.side;
    note.style.setProperty('--arrow', `${p.arrow}px`);
    // Scale from the arrow tip (the anchor), not the bubble centre.
    note.style.transformOrigin =
      p.side === 'top' ? `${p.arrow}px 100%` : p.side === 'bottom' ? `${p.arrow}px 0` : p.side === 'left' ? `100% ${p.arrow}px` : `0 ${p.arrow}px`;
  };
  const layoutTask: Task = () => {
    for (const t of tracked) layoutOne(t);
    return tracked.length === 0;
  };
  // ---------- capture keep-alive (see keepalive.ts) ----------
  // Two corner pixels with a no-op backdrop-filter: full-viewport damage, identical pixels.
  const ka = h.createKeepAlive();
  let kaFlip = false;
  const kaTask: Task = (now) => {
    const animating = [...tasks].some((t) => t !== layoutTask && t !== kaTask) || root.getAnimations().length > 0;
    const on = ka.frame(now, animating);
    kaFlip = !kaFlip;
    for (const k of kaEls) k.style.backdropFilter = on ? (kaFlip ? 'opacity(1)' : 'opacity(0.9999)') : '';
    return !ka.armed;
  };
  const cameraFrame = (now: number) => {
    ka.camera(now);
    if (ka.armed) run(kaTask);
  };
  const track = (t: Tracked) => {
    mount();
    root.insertBefore(t.pos, cursorEl);
    tracked.push(t);
    layoutOne(t);
    run(layoutTask);
  };
  // Enter offsets: start slightly toward the anchor.
  const towardAnchor = (side?: string) =>
    side === 'top' ? '0 6px' : side === 'bottom' ? '0 -6px' : side === 'left' ? '6px 0' : side === 'right' ? '-6px 0' : '0 0';

  // ---------- caption ----------
  function showCaption(text: string, animate = true) {
    const old = captionEl;
    if (old) {
      captionEl = null;
      old.animate([{ opacity: 1, transform: 'translateY(0)', filter: 'blur(0)' }, { opacity: 0, transform: 'translateY(6px)', filter: 'blur(2px)' }], {
        duration: 180,
        easing: EASE_OUT,
        fill: 'forwards',
      }).finished.then(() => old.remove(), () => old.remove());
    }
    if (!text) return;
    const c = document.createElement('div');
    c.className = 'caption';
    c.textContent = text;
    root.insertBefore(c, cursorEl);
    captionEl = c;
    if (animate)
      c.animate([{ opacity: 0, transform: 'translateY(10px)', filter: 'blur(6px)' }, { opacity: 1, transform: 'translateY(0)', filter: 'blur(0)' }], {
        duration: 320,
        easing: EASE_OUT,
        delay: old ? 60 : 0,
        fill: 'backwards',
      });
  }

  // ---------- camera: window (scale + visible top-left at 1x), applied every frame ----------
  // Zoom = one critically damped scale spring; the window follows the fixed-point path between
  // the start and end windows, so content moves radially with no clamp kinks (see zoomPath).
  // Pan (follow while zoomed) = a separate 2D spring at constant scale.
  // Travel (zoomed, to another target) = one progress spring drives scroll, window and scale.
  type Cam = {
    body: HTMLElement;
    style: string | null;
    fixed: { el: HTMLElement; translate: string }[];
    doc: Pt; // body border-box origin in document coords (untransformed)
    s: number;
    u: Pt;
    ms: number;
    mode: 'rest' | 'zoom' | 'pan' | 'travel';
    zoomF: Follower | null;
    path: ((s: number) => Pt) | null;
    panF: Follower | null;
    trip: Trip | null;
    maxScroll: Pt; // untransformed (a scaled body adds scrollable overflow)
    waiters: (() => void)[];
    z: { scale: number; tx: number; ty: number };
  };
  /** Window centres in document coords, scales and page scroll at both ends. */
  type Trip = { f: Follower; c0: Pt; c1: Pt; bow: number; s0: number; s1: number; sc0: Pt; sc1: Pt; d: number };
  let cam: Cam | null = null;
  const camOrigin = (c: Cam): Pt => ({ x: c.doc.x - scrollX, y: c.doc.y - scrollY });
  const applyCam = (c: Cam) => {
    const o = camOrigin(c);
    c.z = h.windowTransform(c.u, o, c.s);
    c.body.style.transform = `translate(${c.z.tx}px, ${c.z.ty}px) scale(${c.z.scale})`;
    // The cursor is part of the "screen": it grows with the camera, like a real zoomed recording.
    if (zoomEl) zoomEl.style.transform = `scale(${Math.sqrt(c.z.scale)})`;
    // A transformed body is the containing block of position:fixed descendants: shift them back,
    // recomputed every frame/scroll so they don't drift.
    const fx = -(o.x + c.body.clientLeft);
    const fy = -(o.y + c.body.clientTop);
    for (const f of c.fixed) f.el.style.translate = `${fx}px ${fy}px`;
  };
  const onScroll = () => cam && applyCam(cam);
  /** Screen point → page (1x) point under the current camera. */
  function toPage(p: Pt): Pt {
    if (!cam) return { ...p };
    const o = camOrigin(cam);
    const { scale: s, tx, ty } = cam.z;
    return { x: o.x + (p.x - o.x - tx) / s, y: o.y + (p.y - o.y - ty) / s };
  }
  const camTask: Task = (now) => {
    const c = cam;
    if (!c) return true;
    let rest = true;
    if (c.mode === 'zoom' && c.zoomF && c.path) {
      rest = c.zoomF.step(now);
      c.s = c.zoomF.values[0]!;
      c.u = c.path(c.s);
      // Snap once within 0.5px of the end: the spring's sub-pixel tail would add ~0.5s of repaints.
      const s1 = c.zoomF.targets[0]!;
      if (!rest && h.windowError(c.s, c.u, s1, c.path(s1), vp()) < 0.5) {
        c.zoomF.jump(0, s1);
        c.s = s1;
        c.u = c.path(s1);
        rest = true;
      }
    } else if (c.mode === 'pan' && c.panF) {
      rest = c.panF.step(now);
      c.u = { x: c.panF.values[0]!, y: c.panF.values[1]! };
    } else if (c.mode === 'travel' && c.trip) {
      const t = c.trip;
      rest = t.f.step(now);
      // Snap the sub-pixel tail (as the zoom does): it would only add repaints.
      if (!rest && (1 - t.f.values[0]!) * t.d < 0.5) {
        t.f.jump(0, 1);
        rest = true;
      }
      const p = rest ? 1 : t.f.values[0]!;
      const lerp = (a: number, b: number) => a + (b - a) * p;
      c.s = lerp(t.s0, t.s1);
      const centre = h.travelPoint(t.c0, t.c1, p, t.bow);
      scrollTo(Math.round(lerp(t.sc0.x, t.sc1.x)), Math.round(lerp(t.sc0.y, t.sc1.y)));
      // Whole-pixel scroll (or clamped by the page): the window takes up the rest.
      c.u = h.windowFor({ x: centre.x - scrollX, y: centre.y - scrollY }, vp(), c.s);
    }
    applyCam(c);
    if (c.mode !== 'rest') cameraFrame(now);
    // Debug/test hook: set `window.__cueTrace = []` to log camera frames.
    const tr = (window as unknown as { __cueTrace?: unknown[] }).__cueTrace;
    if (tr) tr.push({ now, mode: c.mode, s: c.s, u: { ...c.u }, z: { ...c.z }, rest, cursor: [state.x, state.y], scroll: [scrollX, scrollY] });
    if (!gliding && anchor && cur) {
      const o = camOrigin(c);
      state.x = o.x + c.z.tx + c.z.scale * (anchor.x - o.x);
      state.y = o.y + c.z.ty + c.z.scale * (anchor.y - o.y);
      placeCursor(state.x, state.y);
    }
    if (rest) {
      c.mode = 'rest';
      c.trip = null;
      for (const r of c.waiters.splice(0)) r();
    }
    return rest;
  };
  const camSettled = (c: Cam) =>
    new Promise<void>((r) => {
      if (c.mode === 'rest') return r();
      c.waiters.push(r);
      run(camTask);
    });
  const startCam = (ms: number): Cam => {
    const body = document.body;
    if (cam && cam.body === body) return cam;
    const fixed: Cam['fixed'] = [];
    for (const n of body.querySelectorAll<HTMLElement>('*')) {
      const cs = getComputedStyle(n);
      if (cs.position === 'fixed' && cs.translate === 'none') fixed.push({ el: n, translate: n.style.translate });
    }
    const style = body.getAttribute('style');
    body.style.transition = 'none';
    body.style.transform = 'none';
    const b = body.getBoundingClientRect();
    const se = document.scrollingElement ?? document.documentElement;
    const maxScroll = { x: se.scrollWidth - se.clientWidth, y: se.scrollHeight - se.clientHeight };
    body.style.transformOrigin = '0 0';
    // No will-change: let Chrome re-raster each frame so text stays crisp while scaling.
    cam = {
      body, style, fixed, doc: { x: b.left + scrollX, y: b.top + scrollY },
      // Initialised from the rendered state: identity (1x, window at 0,0), at rest.
      s: 1, u: { x: 0, y: 0 }, ms, mode: 'rest', zoomF: null, path: null, panF: null, trip: null, maxScroll,
      waiters: [], z: { scale: 1, tx: 0, ty: 0 },
    };
    applyCam(cam);
    // At 1x screen == page coords: pin the cursor to the content it is over.
    anchor = { x: state.x, y: state.y };
    addEventListener('scroll', onScroll, { passive: true });
    return cam;
  };
  /** Start (or retarget, carrying scale velocity) a zoom to scale `s1` showing window `u1`. */
  const zoomCam = (c: Cam, s1: number, u1: Pt, ms: number) => {
    if (Math.abs(s1 - c.s) < 1e-4) {
      panCam(c, u1, ms);
      return;
    }
    // All channels change on the same frame: one scale spring, window derived from it.
    // Retargeting a running zoom reuses its follower so scale velocity carries over.
    if (c.mode !== 'zoom' || !c.zoomF)
      c.zoomF = h.createFollower([c.s], { visualDuration: ms / 1000, bounce: 0, restDelta: 0.0002, restSpeed: 0.002 });
    c.zoomF.setTarget([s1]);
    c.path = h.zoomPath(c.s, c.u, s1, u1);
    c.panF = null;
    c.trip = null;
    c.mode = 'zoom';
    run(camTask);
  };
  const panCam = (c: Cam, u1: Pt, ms: number) => {
    if (c.mode !== 'pan' || !c.panF) c.panF = h.createFollower([c.u.x, c.u.y], { visualDuration: ms / 1000, bounce: 0, restDelta: 0.2, restSpeed: 2 });
    c.panF.setTarget([u1.x, u1.y]);
    c.trip = null;
    c.mode = 'pan';
    run(camTask);
  };
  /** Element rect without the camera transform (viewport coords). */
  const untransformed = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (!cam) return { x: r.left, y: r.top, width: r.width, height: r.height };
    const o = camOrigin(cam);
    const { scale: s, tx, ty } = cam.z;
    return { x: o.x + (r.left - o.x - tx) / s, y: o.y + (r.top - o.y - ty) / s, width: r.width / s, height: r.height / s };
  };
  /**
   * While zoomed, the window pan needed to bring page point `p` into the comfortable middle of the
   * view (null if it's already there). Locked while a zoom is running.
   */
  const panFor = (p: Pt): { from: Pt; to: Pt } | null => {
    const c = cam;
    if (!c || c.mode === 'zoom' || c.s <= 1.01) return null;
    const v = vp();
    const visW = v.width / c.s;
    const visH = v.height / c.s;
    const mx = visW * 0.18;
    const my = visH * 0.18;
    if (p.x > c.u.x + mx && p.x < c.u.x + visW - mx && p.y > c.u.y + my && p.y < c.u.y + visH - my) return null;
    c.mode = 'rest'; // the glide drives the window now
    c.panF = null;
    c.trip = null;
    return { from: { ...c.u }, to: h.windowFor(p, v, c.s) };
  };

  const smoothScroll = (dx: number, dy: number, ms: number) =>
    new Promise<void>((done) => {
      const sx = scrollX;
      const sy = scrollY;
      const ease = h.cubicBezier(0.77, 0, 0.175, 1); // strong ease-in-out: on-screen movement
      let t0 = -1;
      run((now) => {
        if (t0 < 0) t0 = now;
        const k = ms <= 0 ? 1 : Math.min(1, (now - t0) / ms);
        const e = ease(k);
        scrollTo(sx + dx * e, sy + dy * e);
        if (k >= 1) done();
        return k >= 1;
      });
    });

  const api: CueOverlayApi = {
    moveTo: async (x, y, ms) => {
      const p = toPage({ x, y });
      await glide(() => p, ms);
    },
    moveToEl(el, ms) {
      const pageCenter = () => {
        const r = untransformed(el);
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      };
      return glide(pageCenter, ms, el, panFor(pageCenter()));
    },
    press,
    cursorPos: () => ({ x: state.x, y: state.y }),
    setCursorVisible(visible) {
      mount();
      state.hidden = !visible;
      cursorEl.classList.toggle('hidden', !visible);
      persist();
    },
    highlight(el, opts) {
      const pos = document.createElement('div');
      pos.className = 'pos';
      const ring = document.createElement('div');
      ring.className = 'ring';
      const parts = [ring];
      if (opts.dim !== false) {
        const dim = document.createElement('div');
        dim.className = 'dim';
        pos.appendChild(dim);
        parts.unshift(dim);
        dim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease' });
      }
      pos.appendChild(ring);
      track({ el, pos, kind: 'hl', parts });
      ring.animate([{ opacity: 0, transform: 'scale(1.06)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 280, easing: EASE_OUT });
    },
    note(el, text, opts) {
      const pos = document.createElement('div');
      pos.className = 'pos';
      const note = document.createElement('div');
      note.className = 'note';
      note.textContent = text;
      pos.appendChild(note);
      track({ el, pos, kind: 'note', placement: opts.placement, parts: [note] });
      note.animate(
        [
          { opacity: 0, translate: towardAnchor(note.dataset.side), scale: '0.96', filter: 'blur(4px)' },
          { opacity: 1, translate: '0 0', scale: '1', filter: 'blur(0)' },
        ],
        { duration: 260, easing: EASE_OUT },
      );
    },
    clearNotes() {
      const gone = tracked;
      tracked = [];
      for (const t of gone) {
        // Exit faster than enter; keep following the element while fading.
        const follow: Task = () => (layoutOne(t), !t.pos.isConnected);
        run(follow);
        const side = t.parts[0]!.dataset.side;
        const anims = t.parts.map((p) =>
          p.animate(
            t.kind === 'note'
              ? [{ opacity: 1, scale: '1' }, { opacity: 0, translate: towardAnchor(side), scale: '0.97', filter: 'blur(2px)' }]
              : [{ opacity: 1 }, { opacity: 0 }],
            { duration: 160, easing: EASE_OUT, fill: 'forwards' },
          ).finished,
        );
        Promise.allSettled(anims).then(() => t.pos.remove());
      }
    },
    caption(text) {
      mount();
      if ((text || null) === state.caption) return;
      state.caption = text || null;
      showCaption(text ?? '');
      persist();
    },
    async zoomTo(el, scale, ms) {
      const c = startCam(ms);
      const r = untransformed(el);
      const target = h.fitScale(r, vp(), scale);
      const focus = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      zoomCam(c, target, h.windowFor(focus, vp(), target), ms);
      await camSettled(c);
      return target;
    },
    async travelTo(el, scale, maxMs) {
      const c = cam;
      if (!c) return api.zoomTo(el, scale || 1, maxMs);
      const v = vp();
      const r = untransformed(el);
      const s1 = scale ? h.fitScale(r, v, scale) : c.s;
      const sc0 = { x: scrollX, y: scrollY };
      const centreOf = (s: number, u: Pt, sc: Pt) => ({ x: sc.x + u.x + v.width / s / 2, y: sc.y + u.y + v.height / s / 2 });
      const c0 = centreOf(c.s, c.u, sc0);
      const focus = { x: sc0.x + r.x + r.width / 2, y: sc0.y + r.y + r.height / 2 };
      const end = h.splitTravel(focus, sc0, v, s1, c.maxScroll);
      // Whole-pixel end scroll (the page rounds it): the window takes the fraction.
      const sc1 = { x: Math.round(end.scroll.x), y: Math.round(end.scroll.y) };
      const c1 = centreOf(s1, h.windowFor({ x: focus.x - sc1.x, y: focus.y - sc1.y }, v, s1), sc1);
      // On-screen distance (px) decides the duration, like a cursor glide.
      const d = Math.hypot(c1.x - c0.x, c1.y - c0.y) * Math.max(c.s, s1) + Math.abs(s1 - c.s) * Math.max(v.width, v.height) / 2;
      const ms = h.glideDuration({ x: 0, y: 0 }, { x: d, y: 0 }, maxMs);
      if (ms <= 0) return s1;
      // Progress 0 → 1 on one critically damped spring: a single bell-shaped speed curve.
      const tol = 0.25 / Math.max(d, 1);
      const f = h.createFollower([0], { visualDuration: ms / 1000, bounce: 0, restDelta: tol, restSpeed: tol * 8 });
      f.setTarget([1]);
      const bow = h.travelBow(c0, c1, { x: c0.x - sc0.x, y: c0.y - sc0.y }, { x: c1.x - sc1.x, y: c1.y - sc1.y }, c.s, s1, v);
      c.trip = { f, c0, c1, bow, s0: c.s, s1, sc0, sc1, d };
      c.zoomF = null;
      c.panF = null;
      c.mode = 'travel';
      run(camTask);
      await camSettled(c);
      return s1;
    },
    async zoomOut(ms) {
      const c = cam;
      if (!c) return;
      if (c.body.isConnected && ms > 0) {
        zoomCam(c, 1, { x: 0, y: 0 }, ms);
        await camSettled(c);
      }
      // Restore exactly what the page had.
      removeEventListener('scroll', onScroll);
      if (c.style !== null) c.body.setAttribute('style', c.style);
      else c.body.removeAttribute('style');
      for (const f of c.fixed) f.el.style.translate = f.translate;
      zoomEl.style.transform = '';
      cam = null;
      anchor = { x: state.x, y: state.y };
      persist();
    },
    zoomed: () => !!cam,
    inView(el, page) {
      const r = untransformed(el);
      const v = vp();
      return cam && !page ? h.inWindow(r, cam.u, v, cam.s) : h.inWindow(r, { x: 0, y: 0 }, v, 1);
    },
    async scrollIntoView(el, ms) {
      // While zoomed, measure at 1x: if it's on the page's viewport the camera pans to it instead.
      const u = untransformed(el);
      const r = { left: u.x, top: u.y, right: u.x + u.width, bottom: u.y + u.height, width: u.width, height: u.height };
      const v = vp();
      if (r.top >= 0 && r.left >= 0 && r.bottom <= v.height && r.right <= v.width) return;
      const dy = r.top + r.height / 2 - v.height / 2;
      const dx = r.left < 0 || r.right > v.width ? r.left + r.width / 2 - v.width / 2 : 0;
      await smoothScroll(dx, dy, ms);
    },
    scrollBy: (dy, ms) => smoothScroll(0, dy, ms),
    async settled() {
      if (!mount()) return;
      await Promise.all(root.getAnimations().map((a) => a.finished.catch(() => {})));
    },
    setOverlayVisible(visible) {
      if (mount()) host!.style.visibility = visible ? '' : 'hidden';
    },
  };
  w.__cue = api;
}

/** Init script source: overlay + the pure helpers it needs. */
export function overlayScript(config: OverlayConfig): string {
  const helpers = { placeCallout, windowFor, windowTransform, zoomPath, fitScale, arcPoint, inWindow, splitTravel, travelBow, travelPoint, glideDuration, createFollower, cubicBezier, windowError, createKeepAlive };
  // Dependencies of the helpers, declared by name in the same scope.
  const deps = { bounceToDampingRatio, overdampedFreqScale, resolvePhysics, createSpring };
  const decls = Object.entries({ ...deps, ...helpers })
    .map(([k, f]) => `const ${k} = ${f.toString()};`)
    .join('\n');
  // `__name` shim: some transpilers (esbuild keepNames) inject it into stringified functions.
  return `(() => { const __name = (f) => f;\n${decls}\n(${installOverlay.toString()})({ ${Object.keys(helpers).join(', ')} }, ${JSON.stringify(config)}); })();`;
}
