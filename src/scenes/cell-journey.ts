import { CatmullRomCurve3, MathUtils, Vector3 } from 'three';
import type { Rng } from '../engine/rng';
import type { CameraPose } from '../types';

export interface Stop {
  /** What the camera looks at. */
  center: Vector3;
  /** Where it stands when it is right in front of it. */
  view: Vector3;
  /** Distance from `center` to the parts that should be sharp, towards the camera. */
  front: number;
}

/** One complete circuit at the natural duration, even when the last leg is short. */
export const LAP = 60;

/** Slots clockwise on two decks. */
export const SLOTS = [
  [-33, 12.5],
  [0, 13.5],
  [33, 12.5],
  [33, -12.5],
  [0, -13.5],
  [-33, -12.5],
] as const;
const STOPS = SLOTS.length;

/** Puts the stops into the slots in flight order: from a random slot, either way round. */
export function layoutStops(rng: Rng, subjects: readonly { depth: number; front: number }[]): Stop[] {
  const direction = rng.sign();
  const first = rng.int(STOPS);
  return subjects.map(({ depth, front }, i) => {
    const [x, y] = SLOTS[(first + direction * i + STOPS) % STOPS]!;
    return {
      center: new Vector3(x + rng.range(-1.5, 1.5), y + rng.range(-1, 1), rng.range(-1, 1) - depth),
      view: new Vector3(x * 0.66 + rng.range(-1.2, 1.2), y * 0.6 + rng.range(-1, 1), 10.5 + rng.range(-1, 1)),
      front,
    };
  });
}

/**
 * Closed flight past six stops at constant speed. The gaze runs along the ring of centres and lingers on
 * each one; the view turns to and fro but never all the way round, which keeps the motion calm.
 */
export class Journey {
  readonly #path: CatmullRomCurve3;
  readonly #gaze: CatmullRomCurve3;
  readonly #stops: readonly Stop[];
  /** Arc fraction of every stop, rising, the first at 0. */
  readonly #marks: number[] = [];

  /** `stops` in flight order; time 0 is at the first. */
  constructor(stops: readonly Stop[], rng: Rng) {
    this.#stops = stops;
    const points: Vector3[] = [];
    for (const [i, stop] of stops.entries()) {
      const next = stops[(i + 1) % STOPS]!;
      points.push(
        stop.view,
        new Vector3()
          .addVectors(stop.view, next.view)
          .multiplyScalar(0.5)
          .add(new Vector3(0, rng.range(-1.2, 1.2), rng.range(1.5, 3.5))),
      );
    }
    this.#path = new CatmullRomCurve3(points, true, 'centripetal');
    this.#path.arcLengthDivisions = 1200;
    this.#gaze = new CatmullRomCurve3(
      stops.map((stop) => stop.center),
      true,
      'catmullrom',
      0.35,
    );
    // Every second control point is a stop; its arc fraction follows from the length table.
    const lengths = this.#path.getLengths();
    const total = lengths.at(-1)!;
    for (let i = 0; i < STOPS; i++) this.#marks.push(lengths[(i * 1200) / STOPS]! / total);
  }

  /** Flight position in stops: 2.5 is half way between the third and the fourth. */
  progress(t: number): number {
    const u = MathUtils.euclideanModulo(t / LAP, 1);
    let i = STOPS - 1;
    while (this.#marks[i]! > u) i--;
    const from = this.#marks[i]!;
    const to = i === STOPS - 1 ? 1 : this.#marks[i + 1]!;
    return i + (u - from) / (to - from);
  }

  pose(t: number, out: CameraPose): void {
    this.#path.getPointAt(MathUtils.euclideanModulo(t / LAP, 1), out.position);
    const progress = this.progress(t);
    const i = Math.floor(progress);
    const k = progress - i;
    // The gaze arrives before the camera and leaves after it.
    const eased = k - (LINGER * Math.sin(k * Math.PI * 2)) / (Math.PI * 2);
    this.#gaze.getPoint((i + eased) / STOPS, out.target);
    const front = MathUtils.lerp(this.#stops[i]!.front, this.#stops[(i + 1) % STOPS]!.front, eased);
    out.focus = out.position.distanceTo(out.target) - front;
    out.fov = 35;
    out.aperture = 0.6;
    out.fit = 0;
  }
}

/** 0 follows the camera evenly, 1 rests completely at every stop. */
const LINGER = 0.36;
