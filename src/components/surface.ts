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
  /** Share of the accent patches, 0 to 1; low values keep chain colours clean. */
  accentMix?: number;
  /** Colour per residue, for example by chain; `color` then only tints it and should be white. */
  residueColor?: (residue: number) => Color;
  /** Light that travels through soft matter and softens the shadow side, 0 to 1. */
  scatter?: number;
  /** Fine grain of the skin, so a large surface does not look like moulded plastic. */
  relief?: number;
  /** Brightness of the glowing edge of the wipe. */
  edge?: number;
}

/** Vertices move in shadows too, so both use the same code. */
const DEFORM_PARS = `
uniform float uBreath;
uniform vec3 uGuestA;
uniform vec3 uGuestB;
uniform float uGuestRadius;`;

/** Baked molecular surface with ambient occlusion, a soft scattering look and a wipe. */
export class Surface {
  readonly root = new Group();
  readonly material: MeshPhysicalMaterial;
  readonly geometry: BufferGeometry;
  readonly #mesh: Mesh;
  #extent: number;
  #shadows: boolean;
  #opacity = 1;
  #reveal = 1;
  #uniforms = {
    uOpacity: { value: 1 },
    uReveal: { value: 1 },
    uRevealAxis: { value: new Vector3(0, 1, 0) },
    uRevealSpan: { value: 1 },
    uAccent: { value: new Color() },
    uTagColor: { value: new Color() },
    uTagGlow: { value: 0 },
    uBreath: { value: 0 },
    uAccentMix: { value: 0.6 },
    uScatter: { value: 0 },
    uRelief: { value: 0 },
    uEdge: { value: 1.2 },
    uGuestA: { value: new Vector3() },
    uGuestB: { value: new Vector3() },
    uGuestRadius: { value: 0 },
  };

  constructor(ctx: SceneContext, mesh: Baked, options: SurfaceOptions) {
    const { track, uniforms, palette } = ctx;
    this.#extent = mesh.meta.extent as number;
    this.#uniforms.uAccent.value.copy(options.accent ?? options.color);
    this.#uniforms.uTagColor.value.copy(options.tagColor ?? palette.reaction);
    this.#uniforms.uAccentMix.value = options.accentMix ?? 0.6;
    this.#uniforms.uScatter.value = options.scatter ?? 0;
    this.#uniforms.uRelief.value = options.relief ?? 0;
    this.#uniforms.uEdge.value = options.edge ?? 1.2;
    this.#shadows = options.shadows ?? true;
    const geometry = track.add(new BufferGeometry());
    geometry.setAttribute('position', new BufferAttribute(field(mesh, 'position'), 3, true));
    geometry.setAttribute('normal', new BufferAttribute(field(mesh, 'normal'), 3, true));
    geometry.setAttribute('aAo', new BufferAttribute(field(mesh, 'ao'), 1, true));
    geometry.setAttribute('aTag', new BufferAttribute(softTag(mesh), 1, true));
    geometry.setIndex(new BufferAttribute(field(mesh, 'index'), 1));
    if (options.residueColor) {
      geometry.setAttribute('color', new BufferAttribute(vertexColors(mesh, options.residueColor), 3, true));
    }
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
p += n * uBreath * uMotion * sin(uTime * 0.7 + dot(p, vec3(5.1, 4.3, 6.7)));
// Side chains make way for a guest molecule.
if (uGuestRadius > 0.0) {
  vec3 muAxis = uGuestB - uGuestA;
  vec3 muAway = p - uGuestA - muAxis * clamp(dot(p - uGuestA, muAxis) / max(dot(muAxis, muAxis), 1e-6), 0.0, 1.0);
  float muGap = max(length(muAway), 1e-4);
  p += muAway / muGap * uGuestRadius * exp(-muGap * muGap / (uGuestRadius * uGuestRadius));
}`;
    const patch: MaterialPatch = {
      key: 'surface',
      uniforms: this.#uniforms,
      vertexPars: `${DEFORM_PARS}
attribute float aAo;
attribute float aTag;
varying float vAo;
varying float vTag;`,
      deform: `${deform}\nvAo = aAo;\nvTag = aTag;`,
      fragmentPars: `${pars}
#include <mu_light>
uniform mat3 normalMatrix;
uniform float uAccentMix;
uniform float uScatter;
uniform float uRelief;
uniform float uEdge;
uniform vec3 uAccent;
uniform vec3 uTagColor;
uniform float uTagGlow;
varying float vAo;
varying float vTag;`,
      fragmentColor: `${reveal}
// With multisampling a varying is extrapolated past the edge of a triangle seen edge-on, and one such
// sample would bloom over the whole frame.
float muOpen = clamp(vAo, 0.0, 1.0);
diffuseColor.rgb = clamp(diffuseColor.rgb, 0.0, 1.0);
float muTag = smoothstep(0.25, 0.75, vTag);
float muPatch = smoothstep(-0.35, 0.55, mu_snoise(vMuLocal * 1.7 + 3.0));
diffuseColor.rgb = mix(diffuseColor.rgb, uAccent, muPatch * uAccentMix);
diffuseColor.rgb = mix(diffuseColor.rgb, uTagColor, muTag * smoothstep(0.0, 0.2, uTagGlow) * 0.9);
float muAo = muOpen * muOpen;
// Occluded creases keep some colour, as light bleeds through soft matter.
diffuseColor.rgb *= mix(diffuseColor.rgb * 0.35 + 0.02, vec3(1.0), muAo);`,
      fragmentNormal: `
if (uRelief > 0.0) {
  // Fades before the grain gets finer than a pixel.
  vec3 muGrain = vMuLocal * 42.0;
  float muSeen = 1.0 - smoothstep(0.25, 0.9, length(fwidth(muGrain)));
  if (muSeen > 0.0) {
    vec3 muBump = mu_snoiseGrad(muGrain).xyz + 0.6 * mu_snoiseGrad(muGrain * 0.43 + 7.0).xyz;
    muBump = normalMatrix * muBump / length(normalMatrix[0]);
    normal = normalize(normal - (muBump - normal * dot(muBump, normal)) * uRelief * 0.06 * muSeen);
  }
}`,
      fragmentEmissive: `
float muNdv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
float muRim = pow(1.0 - muNdv, 3.0);
totalEmissiveRadiance += mix(uAccent, diffuseColor.rgb, 0.4) * muRim * 0.55 * muOpen;
totalEmissiveRadiance += diffuseColor.rgb * 0.05;
if (uScatter > 0.0) {
  vec3 muWorld = inverseTransformDirection(normal, viewMatrix);
  // Only the part past the direct light: a warm terminator instead of a hard black one.
  vec3 muSoft = max(mu_wrapLight(muWorld, 0.7) - mu_wrapLight(muWorld, 0.0), 0.0);
  totalEmissiveRadiance += diffuseColor.rgb * muSoft * uScatter * muOpen;
}
totalEmissiveRadiance += uTagColor * muTag * uTagGlow * (0.22 + 0.5 * muRim);
if (uReveal < 0.999) totalEmissiveRadiance += uGlow * (1.0 - smoothstep(0.0, 0.10, muCut)) * uEdge;`,
      fragmentEnd: `
// Lights without shadows would leave sparks at the bottom of creases.
vec3 muShine = totalSpecular + (clearcoatSpecularDirect + clearcoatSpecularIndirect) * material.clearcoat;
gl_FragColor.rgb = max(gl_FragColor.rgb - muShine * (1.0 - smoothstep(0.35, 0.85, muOpen)), 0.0);
gl_FragColor.rgb *= mix(0.55, 1.0, muOpen);
gl_FragColor.a = mix(uOpacity, 1.0, (1.0 - uOpacity) * muRim * 0.9 * step(0.001, uOpacity)) * step(0.001, uOpacity);`,
    };
    this.material = track.add(
      patchMaterial(
        new MeshPhysicalMaterial({
          color: options.color,
          roughness: 0.42,
          clearcoat: 0.35,
          clearcoatRoughness: 0.35,
          vertexColors: options.residueColor !== undefined,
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
        vertexPars: DEFORM_PARS,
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
    if (this.#shadows) {
      this.#mesh.castShadow = true;
      this.#mesh.customDepthMaterial = track.add(
        createDepthMaterial(uniforms, {
          key: 'surface-shadow',
          uniforms: this.#uniforms,
          vertexPars: `${DEFORM_PARS}${pars}`,
          // The caster collapses where the wipe has passed and shrinks as the surface clears, so no shadow pops.
          deform: `${deform}
p *= smoothstep(0.3, 0.95, uOpacity)
  * step(0.0, max(uReveal - 0.999, mix(-1.25, 1.25, uReveal) - dot(p, uRevealAxis) / uRevealSpan));`,
        }),
      );
    }
    this.root.add(depth, this.#mesh);
  }

  /** 1 solid, lower values show the inside with a glassy edge. */
  set opacity(value: number) {
    this.#uniforms.uOpacity.value = this.#opacity = value;
    this.#mesh.castShadow = this.#shadows && value > 0.31;
    this.#show();
  }

  /** Wipe: 0 hidden, 1 complete. */
  set reveal(value: number) {
    this.#uniforms.uReveal.value = this.#reveal = value;
    this.#show();
  }

  setRevealAxis(axis: Vector3): void {
    this.#uniforms.uRevealAxis.value.copy(axis).normalize();
  }

  /** Light on the tagged region, 0..1. */
  set tagGlow(value: number) {
    this.#uniforms.uTagGlow.value = value;
  }

  /** Opens the surface around a rod from `a` to `b`, in the ångström frame of the data; radius 0 closes it. */
  setGuest(a: Vector3, b: Vector3, radius: number): void {
    this.#uniforms.uGuestA.value.copy(a).divideScalar(this.#extent);
    this.#uniforms.uGuestB.value.copy(b).divideScalar(this.#extent);
    this.#uniforms.uGuestRadius.value = radius / this.#extent;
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

  #show(): void {
    this.root.visible = this.#opacity > 0.002 && this.#reveal > 0.002;
  }
}

/** The baked tag is 0 or 1 per vertex; averaging over neighbours gives the glow a soft shore. */
function softTag(mesh: Baked): Uint8Array {
  const tag = field(mesh, 'tag');
  const index = field(mesh, 'index');
  let value = new Float32Array(tag);
  if (tag.includes(1 as never)) {
    for (let pass = 0; pass < 4; pass++) {
      const sum = value.slice();
      const count = new Float32Array(value.length).fill(1);
      for (let i = 0; i < index.length; i++) {
        const a = index[i]!;
        const b = index[i % 3 === 2 ? i - 2 : i + 1]!;
        sum[a]! += value[b]!;
        count[a]!++;
      }
      for (let i = 0; i < sum.length; i++) sum[i]! /= count[i]!;
      value = sum;
    }
  }
  return Uint8Array.from(value, (v) => Math.round(v * 255));
}

function vertexColors(mesh: Baked, colorOf: (residue: number) => Color): Uint8Array {
  const residue = field(mesh, 'residue');
  const out = new Uint8Array(residue.length * 3);
  for (let i = 0; i < residue.length; i++) {
    const { r, g, b } = colorOf(residue[i]!);
    out.set([r * 255, g * 255, b * 255], i * 3);
  }
  return out;
}

export function createSurface(ctx: SceneContext, mesh: Baked, options: SurfaceOptions): Surface {
  return new Surface(ctx, mesh, options);
}
