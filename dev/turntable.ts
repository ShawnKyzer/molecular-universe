/** Shows one component from dev/specimens: `turntable.html?specimen=molecule&seed=1`. */
import type { Object3D } from 'three';
import { Vector3 } from 'three';
import { PALETTES } from '../src/data/palettes';
import { createPose } from '../src/engine/camera-rig';
import { createSceneContext } from '../src/engine/context';
import { createLightPreset } from '../src/engine/light-rig';
import { TIERS } from '../src/engine/quality';
import { Stage } from '../src/engine/stage';
import type { CameraPose, SceneContext, TierName } from '../src/types';

export interface Specimen {
  root: Object3D;
  update?(t: number): void;
  pose?(t: number, out: CameraPose): void;
}
type SpecimenModule = { create(ctx: SceneContext): Promise<Specimen> };

const modules = import.meta.glob<SpecimenModule>('./specimens/*.ts');
const query = new URLSearchParams(location.search);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const tier = TIERS[(query.get('tier') ?? 'high') as TierName];
const stage = new Stage(canvas, PALETTES.signature, tier);
const resize = () => stage.setSize(innerWidth, innerHeight);
resize();
addEventListener('resize', resize);

const load = modules[`./specimens/${query.get('specimen')}.ts`];
if (!load) throw new Error(`Unknown specimen. Known: ${Object.keys(modules).join(', ')}`);
const ctx = createSceneContext({
  seed: Number(query.get('seed') ?? 1),
  seconds: 60,
  quality: tier,
  density: 1,
  palette: PALETTES.signature,
  signal: new AbortController().signal,
});
const memory = () => ({ ...stage.renderer.info.memory });

const lights = createLightPreset();
lights.key.set('#dcebff');
lights.fill.copy(PALETTES.signature.protein);
lights.rim.copy(PALETTES.signature.bond);
lights.keyDir.set(-0.5, 0.75, 0.55).normalize();
lights.fogDensity = 0.008;
lights.env = 0.5;
const pose = createPose();

let time = 0;
let presence = 1;
let specimen: Specimen | null = null;
const draw = (dt: number) => {
  ctx.uniforms.uTime.value = time;
  ctx.uniforms.uPresence.value = presence;
  specimen?.update?.(time);
  pose.position.set(Math.sin(time * 0.1) * 32, 8, Math.cos(time * 0.1) * 32);
  pose.target.copy(new Vector3());
  pose.focus = 32;
  specimen?.pose?.(time, pose);
  stage.render({ pose, lights, time, dt, shadow: 1, reducedMotion: false });
};
draw(0);
const before = memory();
specimen = await (await load()).create(ctx);
stage.scene.add(specimen.root);

const hook = {
  ready: true,
  renderer: stage.renderer,
  seek(t: number) {
    time = t;
    stage.rig.snap();
    draw(0);
  },
  setPresence(value: number) {
    presence = value;
    draw(0);
  },
  /** GPU milliseconds of the last measured frame. */
  gpu: null as number | null,
  /** Removes the specimen and reports what it left on the GPU. */
  leak() {
    if (specimen) stage.scene.remove(specimen.root);
    specimen = null;
    ctx.track.disposeAll();
    draw(0);
    return { before, after: memory() };
  },
};
window.__mu = hook;

if (!query.has('freeze')) {
  let last = performance.now();
  stage.renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    time += dt;
    draw(dt);
    hook.gpu = stage.timer.poll() ?? hook.gpu;
  });
}
