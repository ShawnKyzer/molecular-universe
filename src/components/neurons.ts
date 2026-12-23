import {
  AdditiveBlending,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LatheGeometry,
  Mesh,
  Points,
  type ShaderMaterial,
  Sphere,
  Vector2,
  Vector3,
} from 'three';
import { createShaderMaterial, type Uniforms } from '../engine/materials';
import type { Rng } from '../engine/rng';
import type { SceneContext } from '../types';
import { meshField, smin } from './isosurface';
import { buildTubes, type TubePath } from './tubes';

export interface NeuronSite {
  position: Vector3;
  /** Direction of the apical dendrite, a unit vector. */
  up: Vector3;
}

export interface NeuronOptions {
  sites: readonly NeuronSite[];
  /** Reach of the dendrites in world units. */
  extent?: number;
  somaRadius?: number;
  /** 1 for neurons seen close up, about 0.3 for a distant field. Scales the mesh and the branch count. */
  detail?: number;
  /** Synapses per axon, one of them at the end of the trunk; 0 leaves the axons out. */
  synapses?: number;
  /** Dendritic spines per neuron, 0 for none. */
  spines?: number;
  /** Balls that growth keeps clear of, for example along a camera path. */
  avoid?: readonly Sphere[];
  /** Cell colours; each neuron mixes two of them. */
  colors?: readonly [Color, Color, Color];
  /** Colour of the travelling impulse and of an active synapse. */
  pulse?: Color;
  synapse?: Color;
  /** Overall light of the cells, 1 for the foreground. */
  brightness?: number;
}

export interface NeuronField {
  root: Group;
  uniforms: {
    /** Unit direction of the activity wave (xyz) and position of its crest along it (w). */
    uWave: { value: Vector3 };
    uWaveFront: { value: number };
    uWaveWidth: { value: number };
    uWaveLevel: { value: number };
    /** Strength of the impulses. */
    uFiring: { value: number };
  };
  /** Points on the cells, weighted to those near `focus`. */
  surfacePoints(n: number, rng: Rng, focus?: Vector3): Float32Array;
}

/** Growing tree: node positions, parents, radii. Node 0 is the centre of the soma. */
interface Tree {
  p: number[];
  parent: number[];
  children: number[][];
  radius: number[];
  /** Path length from the soma. */
  along: number[];
}

interface Synapse {
  position: Vector3;
  distance: number;
  cell: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const TIP = 0.045;

/**
 * Neurons grown by space colonisation: branches compete for scattered attractors, so they fill space the way
 * dendrites do. The tubes, the somas and the synapses share one shader in which light runs along the signed
 * path length from the soma: in through the dendrites (negative), out through the axon (positive).
 */
export async function growNeurons(ctx: SceneContext, options: NeuronOptions): Promise<NeuronField> {
  const { track, palette } = ctx;
  const rng = ctx.rng.fork();
  const { sites } = options;
  const extent = options.extent ?? 17;
  const soma = options.somaRadius ?? 1.5;
  const detail = options.detail ?? 1;
  const synapses = options.synapses ?? 4;
  const avoid = options.avoid ?? [];
  const near = detail > 0.6;

  const uniforms: NeuronField['uniforms'] = {
    uWave: { value: new Vector3(1, 0, 0) },
    uWaveFront: { value: 0 },
    uWaveWidth: { value: 16 },
    uWaveLevel: { value: 0 },
    uFiring: { value: 1 },
  };
  const [a, b, c] = options.colors ?? [
    palette.protein,
    palette.genetic.clone().lerp(palette.text, 0.1),
    // Pure cyan sinks to a muddy green in the navy distance.
    palette.bond.clone().lerp(palette.protein, 0.3),
  ];
  const all: Uniforms = {
    ...uniforms,
    uColorA: { value: a },
    uColorB: { value: b },
    uColorC: { value: c },
    uPulse: { value: options.pulse ?? palette.bond.clone().lerp(palette.text, 0.18) },
    uSynapse: { value: options.synapse ?? palette.reaction },
    uSeed: { value: rng.range(0, 90) },
    uBright: { value: options.brightness ?? 1 },
    uNucleus: { value: soma * 0.5 },
  };
  const material = (defines: Record<string, string>): ShaderMaterial =>
    track.add(
      createShaderMaterial(ctx.uniforms, {
        defines: near ? { ...defines, FINE: '' } : defines,
        uniforms: all,
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
      }),
    );
  const tubeMaterial = material({ TUBE: '' });
  const somaMaterial = material({ SOMA: '' });

  const root = new Group();
  const solids: Mesh[] = [];
  const add = (geometry: BufferGeometry, surface: ShaderMaterial): void => {
    geometry.computeBoundingSphere();
    // Room for the sway in the vertex shader.
    geometry.boundingSphere!.radius += 0.5;
    const mesh = new Mesh(geometry, surface);
    root.add(mesh);
    solids.push(mesh);
  };

  // Dendrites first: every axon needs the others' branches as targets.
  const grid = new PointGrid(1.2);
  const trees: Tree[] = [];
  for (const [cell, site] of sites.entries()) {
    const tree = grow(rng, site, { extent, soma, detail, avoid, grid, cell });
    trees.push(tree);
    await ctx.yield();
  }

  const made: Synapse[] = [];
  const axonStarts: Vector3[] = [];
  const batch = near ? 1 : 8;
  let paths: TubePath[] = [];
  const flush = (sides: number, sign: number): void => {
    if (paths.length === 0) return;
    const geometry = track.add(buildTubes(paths, sides));
    const distance = geometry.getAttribute('aDistance').array as Float32Array;
    if (sign < 0) for (let i = 0; i < distance.length; i++) distance[i] = -distance[i]!;
    // Path length at the tip, so that a terminal knows when its impulse arrives.
    const end = new Float32Array(distance.length);
    let from = 0;
    for (const path of paths) {
      const to = from + path.radii.length * (sides + 1);
      end.fill(distance[to - 1]!, from, to);
      from = to;
    }
    geometry.setAttribute('aEnd', new BufferAttribute(end, 1));
    add(geometry, tubeMaterial);
    paths = [];
  };

  for (const [cell, site] of sites.entries()) {
    const tree = trees[cell]!;
    paths.push(...dendritePaths(tree, cell, near ? 2 : 1));
    if ((cell + 1) % batch === 0 || cell === sites.length - 1) flush(near ? 10 : 5, -1);
    await ctx.yield();

    // The axon leaves from the base of the pyramid, between the basal dendrites.
    const start = axonDirection(rng, tree, site);
    axonStarts.push(start);
    add(await somaGeometry(ctx, tree, site, start, soma, cell, near ? 0.125 : 0.3), somaMaterial);
    await ctx.yield();
  }

  if (synapses > 0) {
    for (const [cell, site] of sites.entries()) {
      paths.push(
        ...axonPaths({
          rng,
          cell,
          site,
          start: axonStarts[cell]!,
          sites,
          trees,
          soma,
          extent,
          synapses,
          avoid,
          near,
          made,
        }),
      );
      if ((cell + 1) % batch === 0 || cell === sites.length - 1) flush(near ? 8 : 4, 1);
      await ctx.yield();
    }
    root.add(synapseLights(ctx, made, all));
  }

  if (options.spines) {
    const spines = material({ SPINE: '' });
    const shape = track.add(spineShape());
    for (const [cell, tree] of trees.entries()) {
      root.add(new Mesh(track.add(spineGeometry(rng, shape, tree, cell, options.spines)), spines));
      await ctx.yield();
    }
  }

  return {
    root,
    uniforms,
    surfacePoints(n, random, focus) {
      const out = new Float32Array(n * 3);
      const weights = solids.map((mesh) => {
        const { center } = mesh.geometry.boundingSphere!;
        const vertices = mesh.geometry.getAttribute('position').count;
        return vertices * (focus ? Math.exp(-((center.distanceTo(focus) / 22) ** 2)) + 1e-5 : 1);
      });
      const total = weights.reduce((sum, w) => sum + w, 0);
      let at = 0;
      for (const [i, mesh] of solids.entries()) {
        const { array, count } = mesh.geometry.getAttribute('position');
        const share =
          i === solids.length - 1 ? n - at : Math.min(n - at, Math.round((n * weights[i]!) / total));
        for (let k = 0; k < share; k++, at++) {
          const v = random.int(count) * 3;
          out[at * 3] = array[v]!;
          out[at * 3 + 1] = array[v + 1]!;
          out[at * 3 + 2] = array[v + 2]!;
        }
      }
      return out;
    },
  };
}

/** Spreads neurons through a ball or a slab with a minimum distance; `up` leans at most `tilt` radians. */
export function scatterSites(
  rng: Rng,
  count: number,
  options: {
    inner?: number;
    outer: number;
    height?: number;
    gap: number;
    tilt?: number;
    avoid?: readonly Sphere[];
  },
): NeuronSite[] {
  const { inner = 0, outer, height = outer, gap, tilt = 0.5, avoid = [] } = options;
  const sites: NeuronSite[] = [];
  for (let tries = 0; sites.length < count && tries < count * 60; tries++) {
    const position = new Vector3(
      rng.range(-outer, outer),
      rng.range(-height, height),
      rng.range(-outer, outer),
    );
    const flat = Math.hypot(position.x, position.z);
    if (flat > outer || flat < inner) continue;
    // The gap relaxes, so the count is always reached in time.
    const need = gap * (1 - 0.6 * (tries / (count * 60)));
    if (sites.some((site) => site.position.distanceTo(position) < need)) continue;
    if (avoid.some((ball) => ball.center.distanceTo(position) < ball.radius)) continue;
    sites.push({ position, up: leaning(rng, tilt) });
  }
  return sites;
}

/** Unit vector within `tilt` radians of straight up. */
export function leaning(rng: Rng, tilt: number): Vector3 {
  const angle = tilt * Math.sqrt(rng.next());
  const turn = rng.range(0, Math.PI * 2);
  return new Vector3(Math.sin(angle) * Math.cos(turn), Math.cos(angle), Math.sin(angle) * Math.sin(turn));
}

/** Spatial hash of branch points with their owner. */
class PointGrid {
  #cells = new Map<number, number[]>();
  #size: number;

  constructor(size: number) {
    this.#size = size;
  }

  #key(x: number, y: number, z: number): number {
    return (x + 512) * 1048576 + (y + 512) * 1024 + (z + 512);
  }

  insert(x: number, y: number, z: number, owner: number): void {
    const s = this.#size;
    const key = this.#key(Math.floor(x / s), Math.floor(y / s), Math.floor(z / s));
    const cell = this.#cells.get(key);
    if (cell) cell.push(x, y, z, owner);
    else this.#cells.set(key, [x, y, z, owner]);
  }

  /** Whether a point of another owner lies within `r`, at most the cell size. */
  taken(x: number, y: number, z: number, r: number, owner: number): boolean {
    const s = this.#size;
    const cx = Math.floor(x / s);
    const cy = Math.floor(y / s);
    const cz = Math.floor(z / s);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (let k = -1; k <= 1; k++) {
          const cell = this.#cells.get(this.#key(cx + i, cy + j, cz + k));
          if (!cell) continue;
          for (let n = 0; n < cell.length; n += 4) {
            if (cell[n + 3] === owner) continue;
            if ((cell[n]! - x) ** 2 + (cell[n + 1]! - y) ** 2 + (cell[n + 2]! - z) ** 2 < r * r) return true;
          }
        }
      }
    }
    return false;
  }
}

function blocked(avoid: readonly Sphere[], x: number, y: number, z: number, margin = 0): boolean {
  for (const { center, radius } of avoid) {
    const r = radius + margin;
    if ((center.x - x) ** 2 + (center.y - y) ** 2 + (center.z - z) ** 2 < r * r) return true;
  }
  return false;
}

/** Two unit vectors that span the plane across `n`. */
function basis(n: Vector3): [Vector3, Vector3] {
  const u = new Vector3(Math.abs(n.y) < 0.9 ? 0 : 1, Math.abs(n.y) < 0.9 ? 1 : 0, 0);
  u.addScaledVector(n, -u.dot(n)).normalize();
  return [u, new Vector3().crossVectors(n, u)];
}

/** One pyramidal cell: a thick apical trunk with a tuft, and a skirt of basal dendrites. */
function grow(
  rng: Rng,
  site: NeuronSite,
  options: {
    extent: number;
    soma: number;
    detail: number;
    avoid: readonly Sphere[];
    grid: PointGrid;
    cell: number;
  },
): Tree {
  const { extent, soma, detail, avoid, grid, cell } = options;
  const { position: o, up } = site;
  const step = extent / (15 + 20 * detail);
  const [u, w] = basis(up);
  const tree: Tree = { p: [o.x, o.y, o.z], parent: [-1], children: [[]], radius: [0], along: [0] };
  const d = new Vector3();
  const spread = (axial: number, across: number, turn: number): Vector3 =>
    d
      .set(0, 0, 0)
      .addScaledVector(up, axial)
      .addScaledVector(u, across * Math.cos(turn))
      .addScaledVector(w, across * Math.sin(turn));
  const push = (x: number, y: number, z: number, parent: number): number => {
    const at = tree.parent.length;
    tree.p.push(x, y, z);
    tree.parent.push(parent);
    tree.children.push([]);
    tree.children[parent]!.push(at);
    const length = Math.hypot(
      x - tree.p[parent * 3]!,
      y - tree.p[parent * 3 + 1]!,
      z - tree.p[parent * 3 + 2]!,
    );
    tree.along.push(tree.along[parent]! + length);
    return at;
  };

  // Stems leave the soma straight and bend gently, so the cell body can merge with them.
  const stem = (direction: Vector3, bend: Vector3, length: number): void => {
    const dir = direction.clone().normalize();
    let at = 0;
    const count = Math.ceil(length / step);
    for (let i = 1; i <= count; i++) {
      dir.addScaledVector(bend, step * 0.06).normalize();
      const q = at * 3;
      at = push(tree.p[q]! + dir.x * step, tree.p[q + 1]! + dir.y * step, tree.p[q + 2]! + dir.z * step, at);
    }
  };
  const bend = (): Vector3 => new Vector3(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1));
  stem(up, bend(), extent * rng.range(0.3, 0.4));
  const basal = 4 + rng.int(3);
  const first = rng.range(0, Math.PI * 2);
  for (let i = 0; i < basal; i++) {
    const turn = first + ((i + rng.range(-0.22, 0.22)) / basal) * Math.PI * 2;
    stem(spread(rng.range(-0.85, 0.12), 1, turn), bend(), soma * 2.3);
  }

  // Attractors: a flat bowl around the base, obliques along the trunk, and a tuft at the top.
  const wanted = Math.round(45 + 100 * detail);
  const cloud: number[] = [];
  for (let i = 0; i < wanted; i++) {
    const turn = rng.range(0, Math.PI * 2);
    const kind = rng.next();
    if (kind < 0.55) {
      const reach = extent * 0.8 * Math.cbrt(rng.range(0.03, 1));
      const tilt = rng.range(-0.95, 0.25);
      spread(reach * tilt, reach * Math.sqrt(1 - tilt * tilt), turn);
    } else if (kind < 0.68) {
      spread(extent * rng.range(0.15, 0.5), extent * rng.range(0.15, 0.42), turn);
    } else {
      const high = rng.range(0.5, 1.12);
      spread(extent * high, extent * 0.62 * (high - 0.25) * Math.sqrt(rng.next()), turn);
    }
    d.add(o);
    if (blocked(avoid, d.x, d.y, d.z) || grid.taken(d.x, d.y, d.z, 1.1, cell)) continue;
    cloud.push(d.x, d.y, d.z);
  }

  const n = cloud.length / 3;
  const nearest = new Int32Array(n).fill(-1);
  const gap = new Float32Array(n).fill(Infinity);
  const alive = new Uint8Array(n).fill(1);
  const kill = (step * 2.1) ** 2;
  const reach = (extent * 0.5) ** 2;
  const visit = (node: number): void => {
    const x = tree.p[node * 3]!;
    const y = tree.p[node * 3 + 1]!;
    const z = tree.p[node * 3 + 2]!;
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      const r = (cloud[i * 3]! - x) ** 2 + (cloud[i * 3 + 1]! - y) ** 2 + (cloud[i * 3 + 2]! - z) ** 2;
      if (r < kill) alive[i] = 0;
      else if (r < gap[i]!) {
        gap[i] = r;
        nearest[i] = node;
      }
    }
  };
  // Stems sprout only at their ends or well away from the soma, which keeps the cell body clean.
  for (let i = 1; i < tree.parent.length; i++) {
    if (tree.along[i]! > soma * 3 || tree.children[i]!.length === 0) visit(i);
  }
  const pull = new Map<number, [number, number, number]>();
  for (let round = 0; round < 80; round++) {
    pull.clear();
    for (let i = 0; i < n; i++) {
      if (!alive[i] || gap[i]! > reach) continue;
      const node = nearest[i]!;
      const r = Math.sqrt(gap[i]!);
      let sum = pull.get(node);
      if (!sum) pull.set(node, (sum = [0, 0, 0]));
      for (let k = 0; k < 3; k++) sum[k]! += (cloud[i * 3 + k]! - tree.p[node * 3 + k]!) / r;
    }
    if (pull.size === 0) break;
    for (const [node, sum] of pull) {
      const kids = tree.children[node]!;
      const back = tree.parent[node]!;
      d.fromArray(sum).normalize();
      // Inertia keeps branches from kinking towards each new attractor.
      const q = new Vector3(
        tree.p[node * 3]! - tree.p[back * 3]!,
        tree.p[node * 3 + 1]! - tree.p[back * 3 + 1]!,
        tree.p[node * 3 + 2]! - tree.p[back * 3 + 2]!,
      ).normalize();
      d.addScaledVector(q, kids.length === 0 ? 0.9 : 0.25);
      // And a branch leads away from its soma, or it would curl up.
      point(tree, node, q).sub(o).normalize();
      d.addScaledVector(q, 0.45);
      d.x += rng.range(-0.3, 0.3);
      d.y += rng.range(-0.3, 0.3);
      d.z += rng.range(-0.3, 0.3);
      d.normalize().multiplyScalar(step);
      const x = tree.p[node * 3]! + d.x;
      const y = tree.p[node * 3 + 1]! + d.y;
      const z = tree.p[node * 3 + 2]! + d.z;
      if (kids.length > 1 || blocked(avoid, x, y, z) || grid.taken(x, y, z, 0.7, cell)) {
        // Nothing can grow here, so its attractors would pull forever.
        for (let i = 0; i < n; i++) if (nearest[i] === node) alive[i] = 0;
        continue;
      }
      visit(push(x, y, z, node));
    }
  }

  const grown = prune(tree, Math.round(1 + 4 * detail));
  smooth(grown, soma * 2.2);
  thicken(grown, soma * 0.28);
  for (let i = 1; i < grown.parent.length; i++) {
    grid.insert(grown.p[i * 3]!, grown.p[i * 3 + 1]!, grown.p[i * 3 + 2]!, cell);
  }
  return grown;
}

/** Removes twigs too short to read as branches; they would look like thorns. */
function prune(tree: Tree, least: number): Tree {
  const height = tree.parent.map(() => 0);
  for (let i = height.length - 1; i > 0; i--) {
    height[tree.parent[i]!] = Math.max(height[tree.parent[i]!]!, height[i]! + 1);
  }
  const out: Tree = { p: tree.p.slice(0, 3), parent: [-1], children: [[]], radius: [0], along: [0] };
  const moved = new Int32Array(height.length).fill(-1);
  moved[0] = 0;
  for (let i = 1; i < height.length; i++) {
    const parent = tree.parent[i]!;
    const twig = parent > 0 && tree.children[parent]!.length > 1 && height[i]! < least;
    if (twig || moved[parent] === -1) continue;
    const at = out.parent.length;
    moved[i] = at;
    out.p.push(tree.p[i * 3]!, tree.p[i * 3 + 1]!, tree.p[i * 3 + 2]!);
    out.parent.push(moved[parent]!);
    out.children.push([]);
    out.children[moved[parent]!]!.push(at);
    out.along.push(tree.along[i]!);
  }
  return out;
}

/** Laplacian smoothing of everything beyond the stems. */
function smooth(tree: Tree, from: number): void {
  const next = tree.p.slice();
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i < tree.parent.length; i++) {
      const kids = tree.children[i]!;
      if (kids.length === 0 || tree.along[i]! < from) continue;
      const parent = tree.parent[i]!;
      for (let k = 0; k < 3; k++) {
        let ahead = 0;
        for (const kid of kids) ahead += tree.p[kid * 3 + k]!;
        next[i * 3 + k] = tree.p[i * 3 + k]! * 0.4 + (tree.p[parent * 3 + k]! + ahead / kids.length) * 0.3;
      }
    }
    for (let i = 0; i < next.length; i++) tree.p[i] = next[i]!;
  }
}

/** Radii from the tips inwards: a parent carries the cross-sections of its branches. */
function thicken(tree: Tree, most: number): void {
  const E = 1.75;
  tree.radius = tree.parent.map(() => 0);
  // Children always follow their parent in the arrays.
  for (let i = tree.parent.length - 1; i > 0; i--) {
    const kids = tree.children[i]!;
    let sum = 0;
    for (const kid of kids) sum += tree.radius[kid]! ** E;
    tree.radius[i] = kids.length === 0 ? TIP : Math.min(most, sum ** (1 / E) + 0.0025);
  }
  tree.radius[0] = most;
}

function point(tree: Tree, i: number, out: Vector3): Vector3 {
  return out.set(tree.p[i * 3]!, tree.p[i * 3 + 1]!, tree.p[i * 3 + 2]!);
}

/** Chains along the thickest child; side branches start inside their parent and leave along it, like a fork. */
function dendritePaths(tree: Tree, cell: number, fine: number): TubePath[] {
  const paths: TubePath[] = [];
  const starts: number[] = [...tree.children[0]!];
  const p = new Vector3();
  while (starts.length > 0) {
    let at = starts.pop()!;
    const parent = tree.parent[at]!;
    const points: number[] = [];
    const radii: number[] = [];
    let distance = tree.along[parent]!;
    const own = tree.radius[at]!;
    if (parent > 0) {
      const before = tree.parent[parent]!;
      const wide = tree.radius[parent]!;
      if (before > 0) {
        point(tree, before, p).toArray(points, 0);
        radii.push(Math.min(wide * 0.8, own * 1.3));
        distance = tree.along[before]!;
      }
      point(tree, parent, p).toArray(points, points.length);
      radii.push(Math.min(wide * 0.92, own * 1.45));
    } else {
      point(tree, 0, p).toArray(points, 0);
      radii.push(own);
    }
    for (;;) {
      point(tree, at, p).toArray(points, points.length);
      radii.push(tree.radius[at]!);
      const kids = tree.children[at]!;
      if (kids.length === 0) break;
      let main = kids[0]!;
      for (const kid of kids) if (tree.radius[kid]! > tree.radius[main]!) main = kid;
      for (const kid of kids) if (kid !== main) starts.push(kid);
      at = main;
    }
    radii[radii.length - 1] = 0.008;
    paths.push({ ...refine(points, radii, fine), distance, branch: cell });
  }
  return paths;
}

/** Catmull–Rom subdivision. */
function refine(points: number[], radii: number[], parts: number): { points: number[]; radii: number[] } {
  if (parts <= 1) return { points, radii };
  const last = radii.length - 1;
  const outP: number[] = [];
  const outR: number[] = [];
  for (let i = 0; i < last; i++) {
    for (let j = 0; j < parts; j++) {
      const t = j / parts;
      for (let k = 0; k < 3; k++) outP.push(spline(points, i, t, k));
      outR.push(radii[i]! + (radii[i + 1]! - radii[i]!) * t);
    }
  }
  outP.push(points[last * 3]!, points[last * 3 + 1]!, points[last * 3 + 2]!);
  outR.push(radii[last]!);
  return { points: outP, radii: outR };
}

/** Component `k` of the curve through xyz packed points, between points `i` and `i + 1`. */
function spline(points: ArrayLike<number>, i: number, t: number, k: number): number {
  const last = points.length / 3 - 1;
  const b = points[i * 3 + k]!;
  const c = points[(i + 1) * 3 + k]!;
  const a = i > 0 ? points[(i - 1) * 3 + k]! : 2 * b - c;
  const d = i + 1 < last ? points[(i + 2) * 3 + k]! : 2 * c - b;
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

/** Largest gap between the basal dendrites, looking down from the soma. */
function axonDirection(rng: Rng, tree: Tree, site: NeuronSite): Vector3 {
  const best = new Vector3();
  const d = new Vector3();
  const q = new Vector3();
  const [u, w] = basis(site.up);
  let score = -Infinity;
  const first = rng.range(0, 6);
  for (let i = 0; i < 16; i++) {
    const across = 0.75 * Math.sqrt(i / 16);
    d.copy(site.up)
      .multiplyScalar(-Math.sqrt(1 - across * across))
      .addScaledVector(u, across * Math.cos(first + i * GOLDEN))
      .addScaledVector(w, across * Math.sin(first + i * GOLDEN));
    let closest = -1;
    for (const kid of tree.children[0]!) {
      closest = Math.max(closest, point(tree, kid, q).sub(site.position).normalize().dot(d));
    }
    if (-closest > score) {
      score = -closest;
      best.copy(d);
    }
  }
  return best;
}

/** Tapered limbs of one process, relative to the soma, with a ball around them for quick rejection. */
interface Process {
  /** Per limb: start, axis, inverse squared length, radius and its change along the limb. */
  limbs: Float64Array;
  x: number;
  y: number;
  z: number;
  reach: number;
}

function createProcess(points: readonly Vector3[], radii: readonly number[]): Process {
  const limbs = new Float64Array((points.length - 1) * 9);
  const axis = new Vector3();
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i]!;
    axis.subVectors(points[i + 1]!, from);
    const inverse = 1 / Math.max(1e-9, axis.lengthSq());
    limbs.set([...from.toArray(), ...axis.toArray(), inverse, radii[i]!, radii[i + 1]! - radii[i]!], i * 9);
  }
  const { center } = new Sphere().setFromPoints([...points]);
  const reach = Math.max(...points.map((p, i) => p.distanceTo(center) + radii[i]!));
  return { limbs, x: center.x, y: center.y, z: center.z, reach };
}

/** Distance to the skin of a process, or `limit` when it is certainly farther. */
function processDistance(process: Process, x: number, y: number, z: number, limit: number): number {
  const cx = x - process.x;
  const cy = y - process.y;
  const cz = z - process.z;
  const away = limit + process.reach;
  if (away < 0 || cx * cx + cy * cy + cz * cz > away * away) return limit;
  const { limbs } = process;
  let best = limit;
  for (let i = 0; i < limbs.length; i += 9) {
    const px = x - limbs[i]!;
    const py = y - limbs[i + 1]!;
    const pz = z - limbs[i + 2]!;
    const ax = limbs[i + 3]!;
    const ay = limbs[i + 4]!;
    const az = limbs[i + 5]!;
    const t = Math.min(1, Math.max(0, (px * ax + py * ay + pz * az) * limbs[i + 6]!));
    const dx = px - ax * t;
    const dy = py - ay * t;
    const dz = pz - az * t;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - limbs[i + 7]! - limbs[i + 8]! * t;
    if (d < best) best = d;
  }
  return best;
}

/** Cell body as one smooth skin over the soma and the first stretch of every process. */
async function somaGeometry(
  ctx: SceneContext,
  tree: Tree,
  site: NeuronSite,
  axon: Vector3,
  soma: number,
  cell: number,
  resolution: number,
): Promise<BufferGeometry> {
  const o = site.position;
  const processes: Process[] = [];
  const reach = soma * 2.6;
  const box = new Box3();
  for (const [i, kid] of tree.children[0]!.entries()) {
    const points = [new Vector3()];
    const radii = [i === 0 ? soma * 0.7 : Math.min(tree.radius[kid]! * 1.7, soma * 0.4)];
    let at: number | undefined = kid;
    while (at !== undefined) {
      // Flared at the root; ends slightly inside the tube that carries on from there.
      const k = Math.min(1, tree.along[at]! / reach);
      points.push(point(tree, at, new Vector3()).sub(o));
      radii.push(tree.radius[at]! * (1 + 0.5 * (1 - k) ** 2 - 0.14 * k ** 4));
      if (k === 1) break;
      at = tree.children[at]![0];
    }
    processes.push(createProcess(points, radii));
    for (const p of points) box.expandByPoint(p);
  }
  processes.push(
    createProcess(
      [axon.clone().multiplyScalar(soma * 0.6), axon.clone().multiplyScalar(soma * 1.9)],
      [soma * 0.36, 0.09],
    ),
  );
  // The pyramid: a round base that narrows into the apical trunk.
  const body = createProcess(
    [site.up.clone().multiplyScalar(-soma * 0.12), site.up.clone().multiplyScalar(soma * 1.25)],
    [soma * 0.94, soma * 0.4],
  );
  box.expandByScalar(soma * 0.5);
  box.union(new Box3().setFromCenterAndSize(new Vector3(), new Vector3().setScalar(soma * 2.5)));
  const blend = soma * 0.45;
  const geometry = await meshField(ctx, {
    min: box.min,
    max: box.max,
    cell: resolution * soma,
    slack: 1.05,
    block: 4,
    occlusion: soma * 0.8,
    field(x, y, z) {
      let f = processDistance(body, x, y, z, 1e3);
      for (const process of processes) f = smin(f, processDistance(process, x, y, z, f + blend), blend);
      return f;
    },
  });
  const position = geometry.getAttribute('position').array as Float32Array;
  const count = position.length / 3;
  const distance = new Float32Array(count);
  const center = new Float32Array(count * 3);
  const p = new Vector3();
  for (let i = 0; i < count; i++) {
    p.fromArray(position, i * 3);
    const r = Math.max(p.length(), 1e-4);
    // Positive towards the axon, negative towards the dendrites, continuous in between.
    const k = Math.min(1, Math.max(0, (p.dot(axon) / r - 0.45) / 0.5));
    distance[i] = r * (2 * k * k * (3 - 2 * k) - 1);
    p.add(o).toArray(position, i * 3);
    o.toArray(center, i * 3);
  }
  geometry.setAttribute('aDistance', new BufferAttribute(distance, 1));
  geometry.setAttribute('aBranch', new BufferAttribute(new Float32Array(count).fill(cell), 1));
  geometry.setAttribute('aCenter', new BufferAttribute(center, 3));
  return geometry;
}

interface AxonContext {
  rng: Rng;
  cell: number;
  site: NeuronSite;
  start: Vector3;
  sites: readonly NeuronSite[];
  trees: readonly Tree[];
  soma: number;
  extent: number;
  synapses: number;
  avoid: readonly Sphere[];
  near: boolean;
  made: Synapse[];
}

/** A long trunk to one dendrite, with thinner collaterals to others on the way. */
function axonPaths(context: AxonContext): TubePath[] {
  const { rng, cell, site, start, soma, extent, synapses, near } = context;
  const paths: TubePath[] = [];
  const o = site.position;
  const lead = o.clone().addScaledVector(start, soma * 1.7);
  const target = findTarget(context, lead, start, extent * 0.9, extent * 2.4);
  if (!target) return paths;
  const trunk = [o.x, o.y, o.z, lead.x, lead.y, lead.z];
  route(context, trunk, start.clone(), target.approach);
  trunk.push(...target.end);
  const length = arcLengths(trunk);
  const total = length.at(-1)!;
  const sheathed = near && rng.next() < 0.6;
  paths.push({
    ...axonTube(trunk, length, { rng, near, radius: 0.085, sheathed }),
    distance: 0,
    branch: cell,
  });
  context.made.push({ position: target.contact, distance: total, cell });

  for (let i = 1; i < synapses; i++) {
    const at = Math.max(3, Math.floor((trunk.length / 3 - 6) * rng.range(0.12, 0.8)));
    const from = new Vector3().fromArray(trunk, at * 3);
    // Shares two points with the trunk, so it leaves along it.
    const side = trunk.slice((at - 1) * 3, (at + 1) * 3);
    const dir = new Vector3(side[3]! - side[0]!, side[4]! - side[1]!, side[5]! - side[2]!).normalize();
    const branch = findTarget(context, from, dir, extent * 0.25, extent * 0.9);
    if (!branch) continue;
    dir.lerp(branch.approach.clone().sub(from).normalize(), 0.45).normalize();
    route(context, side, dir, branch.approach);
    side.push(...branch.end);
    const own = arcLengths(side);
    const offset = length[at - 1]!;
    paths.push({
      ...axonTube(side, own, { rng, near, radius: 0.055, sheathed: false }),
      distance: offset,
      branch: cell,
    });
    context.made.push({ position: branch.contact, distance: offset + own.at(-1)!, cell });
  }
  return paths;
}

interface Target {
  approach: Vector3;
  end: number[];
  contact: Vector3;
}

/** A dendrite of another cell at a suitable distance, and the way to come in on it from the side. */
function findTarget(
  context: AxonContext,
  from: Vector3,
  heading: Vector3,
  least: number,
  most: number,
): Target | null {
  const { rng, cell, trees, soma, avoid } = context;
  const p = new Vector3();
  const tangent = new Vector3();
  const side = new Vector3();
  let best: Target | null = null;
  let score = Infinity;
  for (let tries = 0; tries < 90; tries++) {
    const owner = rng.int(trees.length);
    if (owner === cell) continue;
    const tree = trees[owner]!;
    const at = 1 + rng.int(tree.parent.length - 1);
    if (tree.along[at]! < soma * 2.6 || tree.children[at]!.length !== 1) continue;
    point(tree, at, p);
    const distance = p.distanceTo(from);
    // An axon that had to turn back would loop.
    const turn = 7 * (1 - side.subVectors(p, from).dot(heading) / Math.max(distance, 1e-3));
    const miss = Math.max(0, least - distance) * 2 + Math.max(0, distance - most) + rng.next() * 3 + turn;
    if (miss >= score) continue;
    point(tree, tree.children[at]![0]!, tangent).sub(p).normalize();
    side.subVectors(from, p);
    side.addScaledVector(tangent, -side.dot(tangent));
    if (side.lengthSq() < 1e-4) continue;
    side.normalize();
    const r = tree.radius[at]!;
    const approach = p.clone().addScaledVector(side, r + 1.7);
    if (blocked(avoid, approach.x, approach.y, approach.z)) continue;
    score = miss;
    best = {
      approach,
      end: [0.8, 0.07].flatMap((away) =>
        p
          .clone()
          .addScaledVector(side, r + away)
          .toArray(),
      ),
      contact: p.clone().addScaledVector(side, r + 0.05),
    };
  }
  return best;
}

/** Walks from the last point of `points` to `goal`: smooth wander, drawn in more and more. */
function route(context: AxonContext, points: number[], dir: Vector3, goal: Vector3): void {
  const { rng, sites, soma, avoid, near } = context;
  const p = new Vector3().fromArray(points, points.length - 3);
  const step = near ? 0.75 : 1.8;
  const plan = p.distanceTo(goal) * 1.25;
  const phase = [rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)] as const;
  const rate = rng.range(0.28, 0.5);
  const pull = new Vector3();
  const push = new Vector3();
  const limit = Math.ceil((plan * 1.8) / step);
  for (let i = 0; i < limit; i++) {
    const left = pull.subVectors(goal, p).length();
    if (left < step * 1.4) break;
    const s = i * step;
    const progress = Math.min(1, s / plan);
    const wander = 0.6 * Math.min(1, left / 7) * (1 - 0.6 * progress);
    pull.multiplyScalar((0.35 + 1.3 * progress ** 2 + Math.max(0, 1 - left / 8)) / left);
    pull.x += wander * Math.sin(s * rate + phase[0]);
    pull.y += wander * Math.sin(s * rate * 0.83 + phase[1]);
    pull.z += wander * Math.sin(s * rate * 1.17 + phase[2]);
    // Round cell bodies and whatever else has to stay clear.
    for (const other of sites) {
      const r = push.subVectors(p, other.position).length();
      if (r < soma * 3 && r > soma * 0.1 && i > 3) pull.addScaledVector(push, (3 - r / soma) / r);
    }
    for (const ball of avoid) {
      const r = push.subVectors(p, ball.center).length();
      const room = ball.radius + 1.5;
      if (r < room && r > 0.01) pull.addScaledVector(push, (1.1 * (room - r)) / r);
    }
    dir.addScaledVector(pull, 0.42 * Math.min(1, step)).normalize();
    p.addScaledVector(dir, step);
    points.push(p.x, p.y, p.z);
  }
}

function arcLengths(points: readonly number[]): number[] {
  const out = [0];
  for (let i = 3; i < points.length; i += 3) {
    out.push(
      out.at(-1)! +
        Math.hypot(
          points[i]! - points[i - 3]!,
          points[i + 1]! - points[i - 2]!,
          points[i + 2]! - points[i - 1]!,
        ),
    );
  }
  return out;
}

/** Axon skin: slight swellings, optional myelin with its gaps, and a terminal bouton. All in one tube. */
function axonTube(
  points: readonly number[],
  length: readonly number[],
  options: { rng: Rng; near: boolean; radius: number; sheathed: boolean },
): { points: number[]; radii: number[] } {
  const { rng, near, radius, sheathed } = options;
  const total = length.at(-1)!;
  const internode = rng.range(3.6, 4.8);
  const myelinFrom = 4.5;
  const myelinTo = myelinFrom + Math.max(0, Math.floor((total - 11) / internode)) * internode;
  const swell = rng.range(4, 6);
  const offset = rng.range(0, swell);
  const head = near ? 0.27 : 0.3;
  const outP: number[] = [];
  const radii: number[] = [];
  let i = 0;
  let at = 0;
  for (;;) {
    while (i < length.length - 2 && length[i + 1]! < at) i++;
    const t = Math.min(1, (at - length[i]!) / Math.max(1e-5, length[i + 1]! - length[i]!));
    for (let k = 0; k < 3; k++) outP.push(spline(points, i, t, k));

    let r = radius * (1 - 0.35 * (at / total)) + 0.16 * Math.exp(-at / 0.9);
    let next = near ? 0.36 : 1.5;
    if (sheathed && at > myelinFrom && at < myelinTo) {
      const along = (at - myelinFrom) % internode;
      const edge = Math.min(along, internode - along);
      r += 0.115 * Math.sqrt(1 - Math.max(0, 1 - edge / 0.42) ** 2);
      next = edge < 0.55 ? 0.07 : 0.36;
    } else if (near) {
      const from = ((at + offset) % swell) - swell / 2;
      r += 0.075 * Math.exp(-((from / 0.24) ** 2));
      if (Math.abs(from) < 0.8) next = 0.13;
    }
    const left = total - at;
    const bulb = 1 - ((left - head) / head) ** 2;
    if (left < head * 3) next = near ? 0.055 : 0.2;
    if (left < head) r *= left / head;
    if (bulb > 0) r = Math.hypot(r, head * 0.82 * Math.sqrt(bulb));
    radii.push(Math.max(0.004, r));
    if (at >= total) break;
    at = Math.min(total, at + next);
  }
  return { points: outP, radii };
}

/** Mushroom spine along +y: a foot that flares into the dendrite, a thin neck, a round head. */
function spineShape(): LatheGeometry {
  const profile = [
    [0.44, -0.12],
    [0.27, 0.06],
    [0.15, 0.24],
    [0.13, 0.48],
    [0.22, 0.62],
    [0.3, 0.76],
    [0.29, 0.92],
    [0.17, 1.05],
    [0.001, 1.09],
  ] as const;
  return new LatheGeometry(
    profile.map(([x, y]) => new Vector2(x, y)),
    8,
  );
}

function spineGeometry(
  rng: Rng,
  shape: LatheGeometry,
  tree: Tree,
  cell: number,
  count: number,
): InstancedBufferGeometry {
  const place: number[] = [];
  const axis: number[] = [];
  const p = new Vector3();
  const q = new Vector3();
  const bounds = new Sphere();
  for (let i = 0; i < count; i++) {
    const at = 1 + rng.int(tree.parent.length - 1);
    const back = tree.parent[at]!;
    if (back === 0 || tree.along[at]! < 5.2 || tree.children[at]!.length === 0) continue;
    const t = rng.next();
    point(tree, back, p).lerp(point(tree, at, q), t);
    const tangent = q.sub(point(tree, back, new Vector3())).normalize();
    const [u, w] = basis(tangent);
    const turn = rng.range(0, Math.PI * 2);
    const out = u.multiplyScalar(Math.cos(turn)).addScaledVector(w, Math.sin(turn));
    const r = tree.radius[back]! + (tree.radius[at]! - tree.radius[back]!) * t;
    p.addScaledVector(out, r * 0.8);
    place.push(p.x, p.y, p.z, -(tree.along[back]! + t * (tree.along[at]! - tree.along[back]!)));
    out.addScaledVector(tangent, rng.range(-0.35, 0.35)).normalize();
    axis.push(out.x, out.y, out.z, rng.range(0.2, 0.34));
    bounds.expandByPoint(p);
  }
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(shape.getIndex());
  geometry.setAttribute('position', shape.getAttribute('position'));
  geometry.setAttribute('normal', shape.getAttribute('normal'));
  geometry.setAttribute('aPlace', new InstancedBufferAttribute(new Float32Array(place), 4));
  geometry.setAttribute('aAxis', new InstancedBufferAttribute(new Float32Array(axis), 4));
  geometry.setAttribute(
    'aBranch',
    new InstancedBufferAttribute(new Float32Array(place.length / 4).fill(cell), 1),
  );
  geometry.instanceCount = place.length / 4;
  bounds.radius += 1;
  geometry.boundingSphere = bounds;
  return geometry;
}

/** Soft light in each synaptic cleft, lit when the impulse of its axon arrives. */
function synapseLights(ctx: SceneContext, made: readonly Synapse[], uniforms: Uniforms): Points {
  const position = new Float32Array(made.length * 3);
  const look = new Float32Array(made.length * 2);
  for (const [i, synapse] of made.entries()) {
    synapse.position.toArray(position, i * 3);
    look.set([synapse.distance, synapse.cell], i * 2);
  }
  const geometry = ctx.track.add(new BufferGeometry());
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('aLook', new BufferAttribute(look, 2));
  const material = ctx.track.add(
    createShaderMaterial(ctx.uniforms, {
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms,
      vertexShader: /* glsl */ `
#include <mu_noise>
${ACTIVITY}
uniform float uPresence;
uniform float uFogDensity;
uniform vec3 uSynapse;
uniform vec2 uResolution;
attribute vec2 aLook;
varying vec3 vColor;
void main() {
  vec3 p = mu_sway(position);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float depth = -mv.z;
  float glow = mu_arrival(aLook.x, aLook.y) + 0.35 * mu_wave(p);
  // In front of the bouton that covers the cleft.
  mv.xyz *= 1.0 - 0.6 / max(depth, 1.0);
  gl_Position = projectionMatrix * mv;
  float pixels = 2.2 * projectionMatrix[1][1] * uResolution.y * 0.5 / max(depth, 0.1);
  gl_PointSize = clamp(pixels, 2.0, 400.0);
  float fog = exp(-uFogDensity * depth * uFogDensity * depth);
  vColor = uSynapse * glow * 0.6 * fog * smoothstep(2.0, 6.0, depth) * uPresence;
}`,
      fragmentShader: /* glsl */ `
varying vec3 vColor;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = max(1.0 - d, 0.0);
  gl_FragColor = vec4(vColor * (a * a * a * 0.5 + pow(a, 14.0)), 1.0);
}`,
    }),
  );
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 30;
  return points;
}

/** Everything about the electrical activity, as a closed form of time. */
const ACTIVITY = /* glsl */ `
uniform float uTime;
uniform float uMotion;
uniform float uSeed;
uniform float uFiring;
uniform vec3 uWave;
uniform float uWaveFront;
uniform float uWaveWidth;
uniform float uWaveLevel;
const float SPEED = 5.5;

vec3 mu_sway(vec3 p) {
  float t = uTime * 0.33;
  vec3 a = vec3(p.y * 0.17 + p.z * 0.11 + t, p.z * 0.13 + p.x * 0.15 + t * 0.83 + 1.7, p.x * 0.12 + p.y * 0.16 + t * 0.71 + 4.0);
  return p + 0.2 * uMotion * sin(a);
}
// Distance behind the last wave front in x, its strength in y. One front runs per cell, S units apart.
vec2 mu_front(float s, float cell) {
  vec3 h = mu_hash31(cell * 1.618 + uSeed);
  float spacing = 30.0 + 22.0 * h.x;
  float x = uTime * SPEED + h.y * 400.0 + 200.0 - s;
  // No two in a row are equally strong, some hardly show.
  float strength = 0.3 + 0.7 * mu_hash12(vec2(floor(x / spacing), cell + uSeed));
  return vec2(mod(x, spacing), strength * uFiring);
}
float mu_impulse(float s, float cell) {
  vec2 f = mu_front(s, cell);
  return f.y * smoothstep(0.0, 1.3, f.x) * exp(-f.x / 3.0);
}
float mu_arrival(float s, float cell) {
  vec2 f = mu_front(s, cell);
  return f.y * smoothstep(0.0, 3.5, f.x) * exp(-f.x / 6.0) * 1.5;
}
float mu_wave(vec3 p) {
  float d = (dot(p, uWave) + 4.0 * sin(p.y * 0.12 + p.z * 0.07) - uWaveFront) / uWaveWidth;
  return uWaveLevel * exp(-d * d);
}`;

const VERTEX = /* glsl */ `
#include <mu_noise>
${ACTIVITY}
uniform vec2 uResolution;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uColorC;
#ifdef SPINE
attribute vec4 aPlace;
attribute vec4 aAxis;
#else
attribute float aDistance;
#endif
#ifdef TUBE
attribute float aRadius;
attribute float aEnd;
varying vec2 vEnd;
#endif
#ifdef SOMA
attribute vec3 aCenter;
attribute vec4 aPaint;
varying vec3 vCenter;
#endif
attribute float aBranch;
varying vec3 vMuPosition;
varying vec3 vNormalW;
varying vec3 vWorld;
varying float vDistance;
varying float vThin;
varying float vWidth;
varying float vOpen;
flat varying float vCell;
flat varying vec3 vTint;
flat varying vec3 vEdge;
void main() {
  vec3 p = position;
  vec3 n = normal;
  vWidth = 1.0;
  vOpen = 1.0;
  #ifdef SPINE
  vec3 y = aAxis.xyz;
  vec3 x = normalize(cross(y, abs(y.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 z = cross(x, y);
  p = aPlace.xyz + (x * p.x + y * p.y + z * p.z) * aAxis.w;
  n = x * n.x + y * n.y + z * n.z;
  vDistance = aPlace.w;
  vWidth = 0.1;
  #else
  vDistance = aDistance;
  #endif
  vMuPosition = p;
  vThin = 1.0;
  #ifdef TUBE
  vWidth = aRadius;
  // Thinner than about a pixel a tube keeps its width and loses light, so it cannot shimmer.
  float depth = max(-(modelViewMatrix * vec4(p, 1.0)).z, 0.1);
  float pixel = depth * 2.0 / (projectionMatrix[1][1] * uResolution.y);
  float least = pixel * 0.75;
  if (aRadius < least) {
    p += n * (least - aRadius);
    vThin = max(aRadius / least, 0.12);
  }
  vEnd = vec2(aEnd, aEnd - aDistance);
  #endif
  #ifdef SOMA
  vCenter = (modelMatrix * vec4(mu_sway(aCenter), 1.0)).xyz;
  vOpen = aPaint.x;
  #endif
  p = mu_sway(p);
  vec4 world = modelMatrix * vec4(p, 1.0);
  vWorld = world.xyz;
  vNormalW = mat3(modelMatrix) * n;
  vCell = aBranch;
  vec3 h = mu_hash31(aBranch * 2.71 + uSeed * 3.3);
  // Mostly blue, leaning to violet or to cyan from cell to cell.
  vTint = mix(uColorA, mix(uColorB, uColorC, step(0.5, h.x)), 0.08 + 0.84 * h.y);
  vEdge = mix(uColorC, uColorB, 0.75 * smoothstep(0.35, 0.8, h.z));
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const FRAGMENT = /* glsl */ `
#include <mu_presence>
#include <mu_light>
#include <mu_studio>
${ACTIVITY}
uniform vec3 uPulse;
uniform vec3 uSynapse;
uniform float uBright;
uniform float uNucleus;
#ifdef TUBE
varying vec2 vEnd;
#endif
uniform mat4 modelMatrix;
#ifdef SOMA
varying vec3 vCenter;
#endif
varying vec3 vNormalW;
varying vec3 vWorld;
varying float vDistance;
varying float vThin;
varying float vWidth;
varying float vOpen;
flat varying float vCell;
flat varying vec3 vTint;
flat varying vec3 vEdge;
void main() {
  mu_presenceDiscard();
  vec3 smoothNormal = normalize(vNormalW);
  vec3 n = smoothNormal;
  vec3 toEye = cameraPosition - vWorld;
  float depth = length(toEye);
  vec3 v = toEye / depth;
  float grain = 0.0;
  #ifdef FINE
  // Cytoskeleton and proteins under the skin, gone before they could alias.
  float fine = 1.0 - smoothstep(14.0, 34.0, depth);
  if (fine > 0.0) {
    vec4 a = mu_snoiseGrad(vMuPosition * 2.3);
    vec4 b = mu_snoiseGrad(vMuPosition * 7.5 + 11.0);
    vec3 g = a.xyz * 0.05 + b.xyz * 0.035;
    n = normalize(n - (g - n * dot(g, n)) * fine * smoothstep(0.02, 0.3, vWidth));
    grain = (0.45 * a.w + 0.55 * b.w) * fine;
  }
  #endif
  float ndv = clamp(dot(n, v), 0.0, 1.0);
  float rim = pow(1.0 - ndv, 2.4);
  float line = pow(1.0 - ndv, 5.0);

  // Soft matter: light wraps, enters from behind and leaves where the cell is thin.
  vec3 lit = mu_wrapLight(n, 0.4);
  vec3 through = uRimColor * pow(clamp(dot(-v, uRimDir) * 0.5 + 0.5, 0.0, 1.0), 2.0) + uFillColor * 0.35;
  float thin = exp(-ndv * vWidth * 2.2);
  #if defined(SOMA) && defined(FINE)
  // Granules and vesicles at two depths under the skin; they shift against it as the camera moves.
  vec3 into = normalize(refract(-v, smoothNormal, 0.75)) * mat3(modelMatrix);
  float g1 = mu_snoise((vMuPosition + into * 0.22) * 5.2);
  float g2 = mu_snoise((vMuPosition + into * 0.55) * 3.4 + 7.0);
  float granules = (0.85 * smoothstep(0.3, 0.85, g1) + 0.6 * smoothstep(0.25, 0.9, g2)) * fine * ndv;
  #else
  float granules = 0.0;
  #endif

  // Dark and saturated where one looks through much matter, light at the edges.
  vec3 deep = mix(vTint * vTint, vTint, 0.3) * 0.62;
  vec3 color = mix(deep, vTint, 0.12 + 0.88 * rim) * (lit * 0.24 + mu_wrapLight(n, 0.0) * 0.3) * (1.0 + 0.35 * grain);
  color += vTint * through * (0.02 + 0.13 * thin) * (1.0 + 0.4 * grain);
  color += mix(vTint, vEdge, 0.6) * granules * (0.05 + 0.16 * lit);
  color += vEdge * (rim * 0.55 + line * 0.9) * (0.2 + 1.05 * lit);
  color += mix(vEdge, vec3(1.0), 0.3) * mu_specular(n, v, 38.0) * 0.1;
  color *= 0.35 + 0.65 * vOpen;
  color += mu_studio(reflect(-v, smoothNormal)) * 0.25 * line * uEnv;

  float pulse = mu_impulse(vDistance, vCell);
  float wave = mu_wave(vMuPosition);
  // The charge sits inside the process, so it is brightest where one looks into the middle.
  float core = 0.16 + 0.84 * ndv * ndv * ndv;
  float narrow = 1.0 / (1.0 + vWidth * 3.2);

  #ifdef SOMA
  // Nucleus, seen through the skin: the bent view ray passes it at some distance.
  vec3 ray = normalize(refract(-v, smoothNormal, 0.8));
  vec3 q = vCenter - vWorld;
  float at = dot(q, ray);
  float miss = length(q - ray * at) / uNucleus;
  float body = 1.0 - smoothstep(0.2, 1.2, miss);
  float shell = smoothstep(0.55, 0.95, miss) * (1.0 - smoothstep(0.95, 1.2, miss));
  vec3 spot = vCenter + mat3(modelMatrix) * (uNucleus * vec3(0.24, 0.12, -0.2)) - vWorld;
  float nucleolus = 1.0 - smoothstep(0.08, 0.42, length(spot - ray * dot(spot, ray)) / uNucleus);
  float charge = mu_impulse(0.0, vCell);
  vec3 inner = mix(vEdge, uPulse, 0.35);
  color += inner * (body * 0.1 + shell * 0.05 + nucleolus * 0.2) * (1.0 + 0.3 * grain) * (1.0 + 2.2 * charge + 2.4 * wave) * (0.4 + 0.6 * ndv);
  color += inner * charge * 0.16 * core;
  pulse *= 0.4;
  #endif

  #ifdef TUBE
  // The terminal warms up as it releases its transmitter.
  float release = mu_arrival(vEnd.x, vCell) * exp(-vEnd.y * vEnd.y * 3.0) * step(0.0, vDistance);
  color = mix(color, uSynapse * (0.22 + 0.95 * core), clamp(release * 1.1, 0.0, 1.0));
  float cooled = 1.0 - clamp(release, 0.0, 1.0);
  #endif

  // Terminals and thin axons carry the light, thick dendrites only glow with it.
  float outward = smoothstep(-2.0, 2.0, vDistance);
  float strength = mix(2.0, 3.4, outward) * (0.35 + 0.65 * smoothstep(5.0, 11.0, depth)) * narrow;
  color += mix(uPulse, vEdge, 0.25 * (1.0 - outward)) * pulse * core * strength
  #ifdef TUBE
    * cooled
  #endif
    ;
  color += mix(vEdge, uPulse, 0.4) * wave * (0.035 + 0.6 * core * narrow * narrow + 0.45 * rim + 0.5 * granules);

  color *= uBright * vThin;
  color = mu_applyFog(color, depth);
  mu_presenceGlow(color);
  gl_FragColor = vec4(color, 1.0);
}`;
