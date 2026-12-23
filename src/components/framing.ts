import { shared } from '../engine/shared';

/**
 * 0 on displays of 16:9 and wider, 1 on 9:16. The camera rig frames a sphere of radius 10; a subject that is
 * wider than that needs more distance as the picture gets narrower.
 */
export function narrowness(): number {
  const { x, y } = shared.uResolution.value;
  return Math.min(1, Math.max(0, (16 / 9 - x / y) / (16 / 9 - 9 / 16)));
}
