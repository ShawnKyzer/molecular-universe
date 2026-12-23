import {
  BackSide,
  Color,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  type Texture,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import type { Palette } from '../types';

/** Panel directions, half sizes and radiances match `mu_studio` in mu_studio.glsl. */
const PANELS = [
  { role: 'text', radiance: 7, direction: [-0.4851, 0.7276, 0.4851], size: [0.62, 0.34] },
  { role: 'bond', radiance: 3, direction: [0.9428, 0.2357, 0.2357], size: [0.22, 0.85] },
  { role: 'genetic', radiance: 2.6, direction: [-0.6667, 0.0667, -0.7423], size: [0.45, 0.6] },
] as const;

/** Procedural softbox studio, prefiltered for image-based lighting. */
export class StudioEnvironment {
  #target: WebGLRenderTarget | null = null;

  build(renderer: WebGLRenderer, palette: Palette): Texture {
    this.dispose();
    const scene = new Scene();
    const room = new Mesh(
      new SphereGeometry(20, 32, 16),
      new MeshBasicMaterial({ color: new Color(0.006, 0.012, 0.028), side: BackSide }),
    );
    scene.add(room);
    const meshes: Mesh<PlaneGeometry | SphereGeometry, MeshBasicMaterial>[] = [room];
    for (const panel of PANELS) {
      const mesh = new Mesh(
        new PlaneGeometry(panel.size[0] * 20, panel.size[1] * 20),
        new MeshBasicMaterial({ color: palette[panel.role].clone().multiplyScalar(panel.radiance) }),
      );
      mesh.position.fromArray(panel.direction).multiplyScalar(10);
      mesh.lookAt(0, 0, 0);
      scene.add(mesh);
      meshes.push(mesh);
    }
    const generator = new PMREMGenerator(renderer);
    this.#target = generator.fromScene(scene, 0.02, 0.1, 50);
    generator.dispose();
    for (const mesh of meshes) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    return this.#target.texture;
  }

  dispose(): void {
    this.#target?.dispose();
    this.#target = null;
  }
}
