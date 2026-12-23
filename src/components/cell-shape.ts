import { DataTexture, FloatType, NearestFilter, RGBAFormat } from 'three';
import { lerp } from '../engine/ease';

/** Samples from the outer tip of a cell to the side that faces its twin. */
export const PROFILE_ROWS = 97;
/** Radius of a daughter with half the volume, relative to the parent. */
export const HALF_RADIUS = 0.5 ** (1 / 3);

export type Outline = (angle: number, out: { x: number; y: number }) => void;

const point = { x: 0, y: 0 };

/**
 * Outline of half a dividing cell, turned around the x axis: one half of a Cassini oval, blended into a sphere
 * and then into a specialised shape. Row: x, distance from the axis, and the unit normal in that plane.
 */
export class CellProfile {
  readonly rows = new Float32Array(PROFILE_ROWS * 4);
  readonly texture = new DataTexture(this.rows, PROFILE_ROWS, 1, RGBAFormat, FloatType);
  /** Middle of the lobe on the x axis. */
  core = 0;
  /** 1 while the neck is thin, to calm the membrane there. */
  pinch = 0;

  constructor() {
    this.texture.magFilter = this.texture.minFilter = NearestFilter;
  }

  sphere(radius: number): this {
    for (let i = 0; i < PROFILE_ROWS; i++) {
      const angle = (i / (PROFILE_ROWS - 1)) * Math.PI;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      this.rows.set([c * radius, s * radius, c, s], i * 4);
    }
    this.texture.needsUpdate = true;
    return this;
  }

  /**
   * `neck` runs from 1 (one round cell of `radius`) through 0 (the halves touch in a point) to -0.75 (apart).
   * It is the neck radius, and below 0 the half gap, of the oval with b = 1: both change evenly, so the moment
   * of separation has no jolt. `gap` is the distance the tips keep from the middle, `round` blends to a sphere.
   */
  divide(radius: number, neck: number, gap: number, round: number): this {
    const { rows } = this;
    const a2 = 1 - neck * Math.abs(neck);
    const inner = neck < 0 ? -neck : 0;
    const outer = Math.sqrt(1 + a2);
    const mouth = neck > 0 ? neck : 0;
    // Rays start here: the middle of the plane at first, the middle of the lobe at last.
    const k = Math.min(1, a2);
    const core = ((inner + outer) / 2) * k * (2 - k);
    const last = mouth > 0 ? Math.atan2(mouth, -core) : Math.PI;

    let volume = 0;
    let px = 0;
    let py = 0;
    for (let i = 0; i < PROFILE_ROWS; i++) {
      const angle = (i / (PROFILE_ROWS - 1)) * last;
      const c = Math.cos(angle);
      const s = i === PROFILE_ROWS - 1 && mouth === 0 ? 0 : Math.sin(angle);
      let low = 0;
      let high = c < -1e-6 ? Math.min(3, core / -c) : 3;
      for (let step = 0; step < 24; step++) {
        const middle = (low + high) / 2;
        const x = core + c * middle;
        const y = s * middle;
        const r2 = x * x + y * y;
        // (r² + a²)² - 4a²x² - b⁴ is negative inside the oval.
        if ((r2 + a2) ** 2 - 4 * a2 * x * x - 1 < 0) low = middle;
        else high = middle;
      }
      const x = core + c * low;
      const y = s * low;
      const r2 = x * x + y * y;
      let nx = x * (r2 - a2);
      let ny = y * (r2 + a2);
      const length = Math.hypot(nx, ny);
      if (length > 1e-6) {
        nx /= length;
        ny /= length;
      } else {
        nx = -Math.SQRT1_2;
        ny = Math.SQRT1_2;
      }
      if (i > 0) volume += Math.PI * 0.5 * (y * y + py * py) * (px - x);
      px = x;
      py = y;
      rows.set([x, y, nx, ny], i * 4);
    }

    const scale = (Math.cbrt((2 / 3) * Math.PI) / Math.cbrt(volume)) * radius;
    const tip = inner * scale;
    // Beyond separation the oval runs apart far faster than cells do, so the lobes are held together.
    const shift = gap * (1 - Math.exp(-tip / gap)) - tip;
    const size = radius * HALF_RADIUS;
    this.core = core * scale + shift;
    this.pinch = 1 - Math.min(1, Math.abs(neck) / 0.5);
    for (let i = 0; i < rows.length; i += 4) {
      rows[i] = rows[i]! * scale + shift;
      rows[i + 1] = rows[i + 1]! * scale;
    }
    if (round > 0) {
      this.#blend(round, (angle, out) => {
        out.x = this.core + size * Math.cos(angle);
        out.y = size * Math.sin(angle);
      });
    }
    this.texture.needsUpdate = true;
    return this;
  }

  /** Blends a separated half into another outline, given around the middle of the lobe. */
  morph(outline: Outline, k: number): this {
    if (k > 0) {
      this.#blend(k, (angle, out) => {
        outline(angle, out);
        out.x += this.core;
      });
    }
    return this;
  }

  #blend(k: number, outline: Outline): void {
    const { rows } = this;
    for (let i = 0; i < PROFILE_ROWS; i++) {
      outline((i / (PROFILE_ROWS - 1)) * Math.PI, point);
      rows[i * 4] = lerp(rows[i * 4]!, point.x, k);
      rows[i * 4 + 1] = lerp(rows[i * 4 + 1]!, point.y, k);
    }
    for (let i = 0; i < PROFILE_ROWS; i++) {
      const a = Math.max(0, i - 1) * 4;
      const b = Math.min(PROFILE_ROWS - 1, i + 1) * 4;
      const dx = rows[b]! - rows[a]!;
      const dy = rows[b + 1]! - rows[a + 1]!;
      const length = Math.hypot(dx, dy) || 1;
      rows[i * 4 + 2] = i === 0 ? 1 : i === PROFILE_ROWS - 1 ? -1 : dy / length;
      rows[i * 4 + 3] = i === 0 || i === PROFILE_ROWS - 1 ? 0 : -dx / length;
    }
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** Biconcave disc of a red blood cell around the x axis (Evans and Fung, 1972). */
export function bloodOutline(radius: number): Outline {
  return (angle, out) => {
    const r = Math.sin(angle);
    const r2 = r * r;
    out.x = 0.5 * Math.cos(angle) * (0.207 + 2.003 * r2 - 1.123 * r2 * r2) * radius;
    out.y = r * radius;
  };
}

/** Long cylinder with blunt ends. */
export function fibreOutline(halfLength: number, radius: number): Outline {
  return (angle, out) => {
    const c = Math.cos(angle);
    out.x = c * halfLength;
    out.y = radius * Math.sqrt(Math.max(0, 1 - c ** 6));
  };
}

export function sphereOutline(radius: number): Outline {
  return (angle, out) => {
    out.x = Math.cos(angle) * radius;
    out.y = Math.sin(angle) * radius;
  };
}
