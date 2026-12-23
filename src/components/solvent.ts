import {
  BufferAttribute,
  type BufferGeometry,
  Color,
  CylinderGeometry,
  IcosahedronGeometry,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { element } from '../data/elements';
import type { SceneContext } from '../types';
import type { MoleculeData } from './molecule';

const UP = new Vector3(0, 1, 0);

/** One small ball-and-stick molecule as plain geometry with vertex colours, to instance by the hundred. */
export function moleculeShape(
  ctx: SceneContext,
  data: MoleculeData,
  options: { atom?: number; bond?: number; detail?: number } = {},
): BufferGeometry {
  const { atom = 0.34, bond = 0.13, detail = 2 } = options;
  const parts: BufferGeometry[] = [];
  const color = new Color();
  const add = (part: BufferGeometry) => {
    part.deleteAttribute('uv');
    const colors = new Float32Array(part.getAttribute('position').count * 3);
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
    part.setAttribute('color', new BufferAttribute(colors, 3));
    parts.push(part);
  };
  for (let i = 0; i < data.element.length; i++) {
    const info = element(data.element[i]!);
    color.set(info.color);
    // Hydrogen is almost white and would sparkle.
    if (info.symbol === 'H') color.multiplyScalar(0.45);
    const ball = new IcosahedronGeometry(info.vdw * atom, detail);
    ball.translate(data.position[i * 3]!, data.position[i * 3 + 1]!, data.position[i * 3 + 2]!);
    add(ball);
  }
  const a = new Vector3();
  const b = new Vector3();
  const turn = new Quaternion();
  color.copy(ctx.palette.bond).multiplyScalar(0.5);
  for (let i = 0; i < data.bonds.length; i += 2) {
    a.fromArray(data.position as number[], data.bonds[i]! * 3);
    b.fromArray(data.position as number[], data.bonds[i + 1]! * 3);
    const axis = b.clone().sub(a);
    // Spheres have no index, and a merge needs all parts alike.
    const rod = new CylinderGeometry(bond, bond, axis.length(), 7, 1, true).toNonIndexed();
    rod.applyQuaternion(turn.setFromUnitVectors(UP, axis.normalize()));
    rod.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    add(rod);
  }
  return ctx.track.add(mergeGeometries(parts));
}
