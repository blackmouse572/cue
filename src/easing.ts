// cubicBezier — adapted from Motion (MIT) © Motion B.V., itself modified from
// bezier-easing (MIT) © Gaëtan Renaudeau. Newton with a bisection bracket.
// NOTE: stringified into the page — self-contained.

export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (p: number) => number {
  if (x1 === y1 && x2 === y2) return (p) => p;
  const bez = (t: number, a: number, b: number) => (((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t + 3 * a) * t;
  const solveT = (x: number) => {
    let lo = 0;
    let hi = 1;
    let t = x;
    for (let i = 0; i < 40; i++) {
      const err = bez(t, x1, x2) - x;
      if (err * err < 1e-28) return t;
      if (err > 0) hi = t;
      else lo = t;
      const slope = (bez(t + 1e-7, x1, x2) - bez(t, x1, x2)) / 1e-7;
      let next = slope !== 0 ? t - err / slope : NaN;
      if (!(next > lo && next < hi)) next = (lo + hi) / 2; // bisection safeguard
      t = next;
    }
    return t;
  };
  return (p) => (p <= 0 ? 0 : p >= 1 ? 1 : bez(solveT(p), y1, y2));
}

/** Strong UI curves (Emil Kowalski): enter/exit and on-screen movement. */
export const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];
export const EASE_IN_OUT: [number, number, number, number] = [0.77, 0, 0.175, 1];
/** CSS keywords, for reference/tests. */
export const CSS_EASE: [number, number, number, number] = [0.25, 0.1, 0.25, 1];
