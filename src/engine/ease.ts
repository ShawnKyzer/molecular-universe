/** 0 to 1 and back, period 2. */
export function pingpong(x: number): number {
  return 1 - Math.abs((x % 2) - 1);
}

/** Smooth step from 0 at `a` to 1 at `b`. */
export function ramp(x: number, a: number, b: number): number {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
}

/** Rises over `a..b`, stays, and falls over `c..d`. */
export function hold(x: number, a: number, b: number, c: number, d: number): number {
  return ramp(x, a, b) * (1 - ramp(x, c, d));
}

export function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}
