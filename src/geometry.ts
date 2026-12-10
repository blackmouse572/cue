// Pure math shared by Node and the in-page overlay.
// NOTE: these functions are stringified into the page, so they must stay self-contained
// (no imports, no references to module scope).

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface ZoomTransform {
  /** Effective scale (may be lower than requested so the target fits). */
  scale: number;
  tx: number;
  ty: number;
}

export type Side = 'top' | 'bottom' | 'left' | 'right';

export interface CalloutPlacement {
  x: number;
  y: number;
  side: Side;
  /** Arrow offset along the bubble edge facing the target, in px from the bubble's left/top. */
  arrow: number;
}

/**
 * Transform (origin 0 0) for the zoomed element (body) so `target` is magnified around its centre,
 * clamped so only content of the current viewport is shown (no empty edges).
 * `target` and `origin` (body's top-left) are untransformed viewport coordinates.
 */
export function zoomTransform(
  target: Rect,
  origin: { x: number; y: number },
  viewport: Size,
  scale: number,
  maxFill = 0.9,
): ZoomTransform {
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  const fit = Math.min(
    target.width > 0 ? (maxFill * viewport.width) / target.width : scale,
    target.height > 0 ? (maxFill * viewport.height) / target.height : scale,
  );
  const s = clamp(Math.min(scale, fit), 1, Math.max(scale, 1));
  const visW = viewport.width / s;
  const visH = viewport.height / s;
  const ux = clamp(target.x + target.width / 2 - visW / 2, 0, viewport.width - visW);
  const uy = clamp(target.y + target.height / 2 - visH / 2, 0, viewport.height - visH);
  return { scale: s, tx: (s - 1) * origin.x - s * ux, ty: (s - 1) * origin.y - s * uy };
}

/** Where a point (untransformed viewport coords) lands after applying `zoomTransform` to the body. */
export function applyZoom(p: { x: number; y: number }, origin: { x: number; y: number }, z: ZoomTransform) {
  return { x: origin.x + z.tx + z.scale * (p.x - origin.x), y: origin.y + z.ty + z.scale * (p.y - origin.y) };
}

/** Place a callout bubble next to `target`, preferring `prefer`, falling back to the side with room. */
export function placeCallout(
  target: Rect,
  bubble: Size,
  viewport: Size,
  prefer: Side | 'auto' = 'auto',
  gap = 14,
  margin = 8,
): CalloutPlacement {
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const cx = target.x + target.width / 2;
  const cy = target.y + target.height / 2;
  const room: Record<Side, number> = {
    top: target.y - gap - margin,
    bottom: viewport.height - (target.y + target.height) - gap - margin,
    left: target.x - gap - margin,
    right: viewport.width - (target.x + target.width) - gap - margin,
  };
  const need: Record<Side, number> = { top: bubble.height, bottom: bubble.height, left: bubble.width, right: bubble.width };
  const order: Side[] = ['top', 'bottom', 'right', 'left'];
  const opposite: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  const sides = prefer === 'auto' ? order : [prefer, opposite[prefer], ...order.filter((s) => s !== prefer && s !== opposite[prefer])];
  let side = sides.find((s) => room[s] >= need[s]);
  if (!side) side = sides.reduce((a, b) => (room[b] - need[b] > room[a] - need[a] ? b : a));

  let x: number;
  let y: number;
  if (side === 'top' || side === 'bottom') {
    x = clamp(cx - bubble.width / 2, margin, viewport.width - bubble.width - margin);
    y = side === 'top' ? target.y - gap - bubble.height : target.y + target.height + gap;
    y = clamp(y, margin, viewport.height - bubble.height - margin);
    return { x, y, side, arrow: clamp(cx - x, 12, bubble.width - 12) };
  }
  y = clamp(cy - bubble.height / 2, margin, viewport.height - bubble.height - margin);
  x = side === 'left' ? target.x - gap - bubble.width : target.x + target.width + gap;
  x = clamp(x, margin, viewport.width - bubble.width - margin);
  return { x, y, side, arrow: clamp(cy - y, 12, bubble.height - 12) };
}

/** Centre of a rect. */
export function center(r: Rect) {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** Glide duration scaled by distance: short hops are quicker, long moves capped at `max`. */
export function glideDuration(from: { x: number; y: number }, to: { x: number; y: number }, max: number) {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  if (d < 1) return 0;
  return Math.round(Math.min(max, Math.max(max * 0.5, max * Math.sqrt(d / 900))));
}

// ---------- paths & camera ----------

/**
 * Bow a straight-line position `pos` (between `from` and `to`) sideways so the path arcs gently,
 * like a wrist pivot. Offset is 0 at both ends, max (bend × distance, capped) in the middle.
 */
export function arcPoint(from: { x: number; y: number }, to: { x: number; y: number }, pos: { x: number; y: number }, bend = 0.12, maxPx = 90) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return { x: pos.x, y: pos.y };
  const q = Math.min(Math.max(((pos.x - from.x) * dx + (pos.y - from.y) * dy) / (len * len), 0), 1);
  const off = Math.min(len * bend, maxPx) * (dx >= 0 ? -1 : 1) * 4 * q * (1 - q);
  return { x: pos.x + (-dy / len) * off, y: pos.y + (dx / len) * off };
}

/**
 * Camera transform for the body (origin 0 0): magnify by `scale` around `focus` (untransformed
 * viewport coords), clamped so only content of the viewport is shown.
 */
export function cameraTransform(focus: { x: number; y: number }, origin: { x: number; y: number }, viewport: Size, scale: number): ZoomTransform {
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  const s = Math.max(scale, 1);
  const visW = viewport.width / s;
  const visH = viewport.height / s;
  const ux = clamp(focus.x - visW / 2, 0, viewport.width - visW);
  const uy = clamp(focus.y - visH / 2, 0, viewport.height - visH);
  return { scale: s, tx: (s - 1) * origin.x - s * ux, ty: (s - 1) * origin.y - s * uy };
}

/** Largest scale ≤ `scale` (and ≥ 1) at which `target` still fits in `maxFill` of the viewport. */
export function fitScale(target: Rect, viewport: Size, scale: number, maxFill = 0.9) {
  const fit = Math.min(
    target.width > 0 ? (maxFill * viewport.width) / target.width : scale,
    target.height > 0 ? (maxFill * viewport.height) / target.height : scale,
  );
  return Math.min(Math.max(Math.min(scale, fit), 1), Math.max(scale, 1));
}

// ---------- camera window (visible rect at 1x coords) ----------

/** Visible window's top-left (1x viewport coords) for `scale`, centred on `focus`, clamped to the viewport. */
export function windowFor(focus: { x: number; y: number }, viewport: Size, scale: number) {
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  const s = Math.max(scale, 1);
  return {
    x: clamp(focus.x - viewport.width / s / 2, 0, viewport.width - viewport.width / s),
    y: clamp(focus.y - viewport.height / s / 2, 0, viewport.height - viewport.height / s),
  };
}

/** Body transform (origin 0 0) showing window `u` at `scale`; `origin` = body's untransformed top-left. */
export function windowTransform(u: { x: number; y: number }, origin: { x: number; y: number }, scale: number): ZoomTransform {
  return { scale, tx: (scale - 1) * origin.x - scale * u.x, ty: (scale - 1) * origin.y - scale * u.y };
}

/**
 * Zoom path from window (s0, u0) to (s1, u1) as a pure scale about their fixed point: returns u(s).
 * Every point moves radially (no clamp kinks), the window stays inside the viewport for any s
 * between s0 and s1, and u is monotonic in s. Requires s1 !== s0 (pans use their own spring).
 */
export function zoomPath(s0: number, u0: { x: number; y: number }, s1: number, u1: { x: number; y: number }) {
  const axis = (a0: number, a1: number) => {
    if (Math.abs(s1 - s0) < 1e-9) return () => a1;
    const P = (s1 * a1 - s0 * a0) / (s1 - s0); // fixed point (page coords)
    const X = s0 * (P - a0); // its screen offset, constant during the zoom
    return (s: number) => P - X / s;
  };
  const fx = axis(u0.x, u1.x);
  const fy = axis(u0.y, u1.y);
  return (s: number) => ({ x: fx(s), y: fy(s) });
}

/** Largest on-screen offset (px, over the viewport corners) between window (s, u) and the final window (s1, u1). */
export function windowError(s: number, u: { x: number; y: number }, s1: number, u1: { x: number; y: number }, viewport: Size) {
  let err = 0;
  for (const qx of [0, viewport.width])
    for (const qy of [0, viewport.height]) {
      // Page point shown at screen corner q in the final window, and where it is on screen now.
      const px = u1.x + qx / s1;
      const py = u1.y + qy / s1;
      err = Math.max(err, Math.abs(s * (px - u.x) - qx), Math.abs(s * (py - u.y) - qy));
    }
  return err;
}
