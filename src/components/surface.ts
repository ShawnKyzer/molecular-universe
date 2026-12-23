import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  Vector3,
} from 'three';
import type { Baked } from '../data/format';
import { createDepthMaterial, type MaterialPatch, patchMaterial } from '../engine/materials';
import type { Rng } from '../engine/rng';
import type { SceneContext } from '../types';
import { field } from './fields';

export interface SurfaceOptions {
  /** World units per ångström. */
  scale?: number;
  color: Color;
  /** Second colour, mixed in along soft patches. */
  accent?: Color;
  /** Colour of tagged vertices (interface or pocket). */
  tagColor?: Color;
  shadows?: boolean;
}

/** Baked molecular surface with ambient occlusion, a soft scattering look and a wipe. */
export class Surface {
  readonly root = new Group();
  readonly material: MeshPhysicalMaterial;
  readonly geometry: BufferGeometry;
  readonly #mesh: Mesh;
  #extent: number;
  #uniforms = {
    uOpacity: { value: 1 },
    uReveal: { value: 1 },
    uRevealAxis: { value: new Vector3(0, 1, 0) },
    uRevealSpan: { value: 1 },
    uAccent: { value: new Color() },
    uTagColor: { value: new Color() },
    uTagGlow: { value: 0 },
    uBreath: { value: 0 },
  };

  constructor(ctx: SceneContext, mesh: Baked, options: SurfaceOptions) {
    const { track, uniforms, palette } = ctx;
    this.#extent = mesh.meta.extent as number;
    this.#uniforms.uAccent.value.copy(options.accent ?? options.color);
    this.#uniforms.uTagColor.value.copy(options.tagColor ?? palette.reaction);
    const geometry = track.add(new BufferGeometry());
    geometry.setAttribute('position', new BufferAttribute(field(mesh, 'position'), 3, true));
    geometry.setAttribute('normal', new BufferAttribute(field(mesh, 'normal'), 3, true));
    geometry.setAttribute('aAo', new BufferAttribute(field(mesh, 'ao'), 1, true));
    geometry.setAttribute('aTag', new BufferAttribute(field(mesh, 'tag'), 1));
    geometry.setIndex(new BufferAttribute(field(mesh, 'index'), 1));
    this.geometry = geometry;

    const reveal = `
float muSide = dot(vMuLocal, uRevealAxis) / uRevealSpan;
float muCut = mix(-1.25, 1.25, uReveal) - muSide - 0.10 * mu_snoise(vMuLocal * 5.0);
if (uReveal < 0.999 && muCut < 0.0) discard;`;
    const pars = `
uniform float uOpacity;
uniform float uReveal;
uniform vec3 uRevealAxis;
uniform float uRevealSpan;`;
    const deform = `
// Slow breathing: soft regions of a protein move by a few ångström at most.
p += n * uBreath * uMotion * sin(uTime * 0.7 + dot(p, vec3(5.1, 4.3, 6.7)));`;
    const patch: MaterialPatch = {
      key: 'surface',
      uniforms: this.#uniforms,
      vertexPars: `
uniform float uBreath;
attribute float aAo;
attribute float aTag;
varying float vAo;
varying float vTag;`,
      deform: `${deform}\nvAo = aAo;\nvTag = aTag;`,
      fragmentPars: `${pars}
uniform vec3 uAccent;
uniform vec3 uTagColor;
uniform float uTagGlow;
varying float vAo;
varying float vTag;`,
      fragmentColor: `${reveal}
float muPatch = smoothstep(-0.35, 0.55, mu_snoise(vMuLocal * 1.7 + 3.0));
diffuseColor.rgb = mix(diffuseColor.rgb, uAccent, muPatch * 0.6);
diffuseColor.rgb = mix(diffuseColor.rgb, uTagColor, vTag * min(uTagGlow, 1.0) * 0.85);
float muAo = vAo * vAo;
// Occluded creases keep some colour, as light bleeds through soft matter.
diffuseColor.rgb *= mix(diffuseColor.rgb * 0.35 + 0.02, vec3(1.0), muAo);`,
      fragmentEmissive: `
float muNdv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
float muRim = pow(1.0 - muNdv, 3.0);
totalEmissiveRadiance += mix(uAccent, diffuseColor.rgb, 0.4) * muRim * 0.55 * vAo;
totalEmissiveRadiance += diffuseColor.rgb * 0.05;
totalEmissiveRadiance += uTagColor * vTag * uTagGlow * (0.22 + 0.5 * muRim);
if (uReveal < 0.999) totalEmissiveRadiance += uGlow * (1.0 - smoothstep(0.0, 0.10, muCut)) * 1.2;`,
      fragmentEnd: `
gl_FragColor.rgb *= mix(0.55, 1.0, vAo);
gl_FragColor.a = mix(uOpacity, 1.0, (1.0 - uOpacity) * muRim * 0.9 * step(0.001, uOpacity)) * step(0.001, uOpacity);`,
    };
    this.material = track.add(
      patchMaterial(
        new MeshPhysicalMaterial({
          color: options.color,
          roughness: 0.42,
          clearcoat: 0.35,
          clearcoatRoughness: 0.35,
          transparent: true,
        }),
        uniforms,
        patch,
      ),
    );
    const prepass = track.add(
      patchMaterial(new MeshBasicMaterial({ colorWrite: false }), uniforms, {
        key: 'surface-depth',
        uniforms: this.#uniforms,
        vertexPars: 'uniform float uBreath;',
        deform,
        fragmentPars: pars,
        fragmentColor: reveal,
      }),
    );
    const scale = (options.scale ?? 1) * this.#extent;
    this.root.scale.setScalar(scale);
    this.#mesh = new Mesh(geometry, this.material);
    const depth = new Mesh(geometry, prepass);
    depth.renderOrder = 9;
    this.#mesh.renderOrder = 10;
    this.#mesh.receiveShadow = true;
    if (options.shadows ?? true) {
      this.#mesh.castShadow = true;
      this.#mesh.customDepthMaterial = track.add(
        createDepthMaterial(uniforms, {
          key: 'surface-shadow',
          uniforms: this.#uniforms,
          vertexPars: 'uniform float uBreath;',
          deform,
        }),
      );
    }
    this.root.add(depth, this.#mesh);
  }

  /** 1 solid, lower values show the inside with a glassy edge. */
  set opacity(value: number) {
    this.#uniforms.uOpacity.value = value;
    this.root.visible = value > 0.002;
    this.#mesh.castShadow &&= value > 0.5;
  }

  /** Wipe: 0 hidden, 1 complete. */
  set reveal(value: number) {
    this.#uniforms.uReveal.value = value;
    this.root.visible = value > 0.002;
  }

  setRevealAxis(axis: Vector3): void {
    this.#uniforms.uRevealAxis.value.copy(axis).normalize();
  }

  /** Light on the tagged region, 0..1. */
  set tagGlow(value: number) {
    this.#uniforms.uTagGlow.value = value;
  }

  /** Breathing amplitude in ångström. */
  set breath(value: number) {
    this.#uniforms.uBreath.value = value / this.#extent;
  }

  /** Random vertices in the parent's space. */
  surfacePoints(n: number, rng: Rng): Float32Array {
    const position = this.geometry.getAttribute('position');
    const out = new Float32Array(n * 3);
    const p = new Vector3();
    this.root.updateMatrix();
    for (let i = 0; i < n; i++) {
      p.fromBufferAttribute(position, rng.int(position.count))
        .applyMatrix4(this.root.matrix)
        .toArray(out, i * 3);
    }
    return out;
  }
}

export function createSurface(ctx: SceneContext, mesh: Baked, options: SurfaceOptions): Surface {
  return new Surface(ctx, mesh, options);
}
