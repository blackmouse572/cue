import { cubicBezier } from './easing.ts';
import { arcPoint, cameraTransform, fitScale, placeCallout } from './geometry.ts';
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
  zoomOut(ms: number): Promise<void>;
  zoomed(): boolean;
  /** Element fully inside the viewport at 1x (ignoring the camera). */
  inView(el: Element): boolean;
  scrollIntoView(el: Element, ms: number): Promise<void>;
  scrollBy(dy: number, ms: number): Promise<void>;
}

type Helpers = {
  placeCallout: typeof placeCallout;
  cameraTransform: typeof cameraTransform;
  fitScale: typeof fitScale;
  arcPoint: typeof arcPoint;
  createFollower: typeof createFollower;
  cubicBezier: typeof cubicBezier;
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
    .caption { position: absolute; left: 50%; bottom: 28px; translate: -50% 0; max-width: min(80%, 960px);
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
  const centerOf = (el: Element): Pt => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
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
  const glide = (target: () => Pt, ms: number, el?: Element) =>
    new Promise<Pt>((done) => {
      mount();
      const id = ++moveId;
      const from = { x: state.x, y: state.y };
      gliding = true;
      const hand = el && cur && cur.style === 'macos' ? clickable(el) : false;
      if (!hand) setHand(false);
      if (ms <= 0) {
        const t = target();
        gliding = false;
        anchor = toPage(t);
        Object.assign(state, t);
        placeCursor(t.x, t.y);
        setHand(hand);
        persist();
        return done(t);
      }
      // Motion-style 2D follower (retargeted every frame while the element moves), plus a sideways
      // bow so the path arcs like a wrist movement instead of a ruler-straight line.
      // Slightly underdamped: natural accel/decel and a tiny settle before the click.
      const f = h.createFollower([from.x, from.y], { visualDuration: ms / 1000, bounce: 0.12, restDelta: 0.5, restSpeed: 12 });
      run((now) => {
        if (id !== moveId) return true;
        const t = target();
        if (t.x !== f.targets[0] || t.y !== f.targets[1]) f.setTarget([t.x, t.y]);
        const at = f.step(now);
        const pos = { x: f.values[0]!, y: f.values[1]! };
        const pt = at ? t : h.arcPoint(from, t, pos);
        const q = Math.hypot(pos.x - from.x, pos.y - from.y) / Math.max(Math.hypot(t.x - from.x, t.y - from.y), 1);
        state.x = pt.x;
        state.y = pt.y;
        placeCursor(pt.x, pt.y);
        if (hand && q > 0.75) setHand(true);
        if (at) {
          setHand(hand);
          gliding = false;
          anchor = toPage(t);
          persist();
          done(t);
        }
        return at;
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

  // ---------- camera: springs on scale + focus, applied every frame ----------
  type Cam = {
    body: HTMLElement;
    style: string | null;
    fixed: { el: HTMLElement; translate: string }[];
    doc: Pt; // body border-box origin in document coords (untransformed)
    /** [scale, focusX, focusY], one spring per channel (Cap-style). */
    f: Follower;
    waiters: (() => void)[];
    z: { scale: number; tx: number; ty: number };
  };
  let cam: Cam | null = null;
  const camOrigin = (c: Cam): Pt => ({ x: c.doc.x - scrollX, y: c.doc.y - scrollY });
  const applyCam = (c: Cam) => {
    const o = camOrigin(c);
    c.z = h.cameraTransform({ x: c.f.values[1]!, y: c.f.values[2]! }, o, vp(), c.f.values[0]!);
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
  let camRest = true;
  const camTask: Task = (now) => {
    const c = cam;
    if (!c) return true;
    camRest = c.f.step(now);
    applyCam(c);
    if (!gliding && anchor && cur) {
      const o = camOrigin(c);
      state.x = o.x + c.z.tx + c.z.scale * (anchor.x - o.x);
      state.y = o.y + c.z.ty + c.z.scale * (anchor.y - o.y);
      placeCursor(state.x, state.y);
    }
    if (camRest) for (const r of c.waiters.splice(0)) r();
    return camRest;
  };
  const camSettled = (c: Cam) =>
    new Promise<void>((r) => {
      camRest = false;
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
    body.style.transformOrigin = '0 0';
    body.style.willChange = 'transform';
    const mid = { x: vp().width / 2, y: vp().height / 2 };
    cam = {
      body, style, fixed, doc: { x: b.left + scrollX, y: b.top + scrollY },
      // Critically damped camera (no bounce on zoom); granular rest thresholds kick in for scale.
      f: h.createFollower([1, mid.x, mid.y], { visualDuration: ms / 1000, bounce: 0 }),
      waiters: [], z: { scale: 1, tx: 0, ty: 0 },
    };
    applyCam(cam);
    // At 1x screen == page coords: pin the cursor to the content it is over.
    anchor = { x: state.x, y: state.y };
    addEventListener('scroll', onScroll, { passive: true });
    return cam;
  };
  /** Element rect without the camera transform (viewport coords). */
  const untransformed = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (!cam) return { x: r.left, y: r.top, width: r.width, height: r.height };
    const o = camOrigin(cam);
    const { scale: s, tx, ty } = cam.z;
    return { x: o.x + (r.left - o.x - tx) / s, y: o.y + (r.top - o.y - ty) / s, width: r.width / s, height: r.height / s };
  };
  /** While zoomed, pan the camera when the element leaves the comfortable middle of the view. */
  const follow = (el: Element) => {
    const c = cam;
    if (!c || c.f.targets[0]! <= 1.01) return;
    const r = untransformed(el);
    const p = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    const v = vp();
    const [ts, tfx, tfy] = c.f.targets as [number, number, number];
    const visW = v.width / ts;
    const visH = v.height / ts;
    const ux = Math.min(Math.max(tfx - visW / 2, 0), v.width - visW);
    const uy = Math.min(Math.max(tfy - visH / 2, 0), v.height - visH);
    const mx = visW * 0.18;
    const my = visH * 0.18;
    if (p.x > ux + mx && p.x < ux + visW - mx && p.y > uy + my && p.y < uy + visH - my) return;
    c.f.setTarget([undefined, p.x, p.y]);
    camRest = false;
    run(camTask);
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
    moveTo: async (x, y, ms) => void (await glide(() => ({ x, y }), ms)),
    moveToEl(el, ms) {
      follow(el);
      return glide(() => centerOf(el), ms, el).then(async (p) => {
        if (cam && !camRest) {
          await camSettled(cam);
          return glide(() => centerOf(el), 120, el);
        }
        return p;
      });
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
      // Pre-aim: at 1x the focus is invisible, so jump it and scale straight toward the target.
      if (c.f.values[0]! < 1.0005) {
        c.f.jump(1, focus.x);
        c.f.jump(2, focus.y);
      }
      c.f.setTarget([target, focus.x, focus.y]);
      await camSettled(c);
      return target;
    },
    async zoomOut(ms) {
      const c = cam;
      if (!c) return;
      if (c.body.isConnected && ms > 0) {
        c.f.setTarget([1, undefined, undefined]);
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
    inView(el) {
      const r = untransformed(el);
      const v = vp();
      return r.x >= 0 && r.y >= 0 && r.x + r.width <= v.width && r.y + r.height <= v.height;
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
  };
  w.__cue = api;
}

/** Init script source: overlay + the pure helpers it needs. */
export function overlayScript(config: OverlayConfig): string {
  const helpers = { placeCallout, cameraTransform, fitScale, arcPoint, createFollower, cubicBezier };
  // Dependencies of the helpers, declared by name in the same scope.
  const deps = { bounceToDampingRatio, overdampedFreqScale, resolvePhysics, createSpring };
  const decls = Object.entries({ ...deps, ...helpers })
    .map(([k, f]) => `const ${k} = ${f.toString()};`)
    .join('\n');
  // `__name` shim: some transpilers (esbuild keepNames) inject it into stringified functions.
  return `(() => { const __name = (f) => f;\n${decls}\n(${installOverlay.toString()})({ ${Object.keys(helpers).join(', ')} }, ${JSON.stringify(config)}); })();`;
}
