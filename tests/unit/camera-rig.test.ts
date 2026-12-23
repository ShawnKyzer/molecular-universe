import { MathUtils, PerspectiveCamera, Vector3 } from 'three';
import { expect, test } from 'vitest';
import { CameraRig, createPose, fitDistance, fitFov, lerpPose } from '../../src/engine/camera-rig';

test.each([0.5, 1.78, 2.39])('fitDistance frames a radius-10 sphere at aspect %f', (aspect) => {
  const camera = new PerspectiveCamera(fitFov(35, aspect), aspect, 0.1, 500);
  const distance = fitDistance(10, aspect);
  const v = MathUtils.degToRad(camera.fov / 2);
  const h = Math.atan(Math.tan(v) * aspect);
  const reach = Math.asin(10 / distance);
  expect(reach).toBeLessThanOrEqual(Math.min(v, h) + 1e-9);
  expect(reach).toBeGreaterThan(Math.min(v, h) * 0.98);
});

test('never turns faster than 6 degrees per second, 2 when motion is reduced', () => {
  for (const [reduced, limit] of [
    [false, 6],
    [true, 2],
  ] as const) {
    const rig = new CameraRig();
    const pose = createPose();
    rig.update(pose, 0, 0, reduced);
    pose.target.set(200, 0, 0);
    const before = rig.camera.getWorldDirection(new Vector3());
    for (let i = 0; i < 60; i++) rig.update(pose, i / 60, 1 / 60, reduced);
    const angle = MathUtils.radToDeg(before.angleTo(rig.camera.getWorldDirection(new Vector3())));
    expect(angle).toBeLessThanOrEqual(limit + 0.01);
    expect(angle).toBeGreaterThan(limit * 0.9);
  }
});

test('settles on a still pose without overshoot', () => {
  const rig = new CameraRig();
  const pose = createPose();
  rig.update(pose, 0, 0, false);
  pose.position.set(0, 0, 20);
  let last = rig.camera.position.z;
  for (let i = 0; i < 300; i++) {
    rig.update(pose, 0, 1 / 60, false);
    expect(rig.camera.position.z).toBeLessThanOrEqual(last + 1e-9);
    last = rig.camera.position.z;
  }
  const rest = new CameraRig();
  rest.update(pose, 0, 0, false);
  expect(last).toBeCloseTo(rest.camera.position.z, 3);
});

test('blending two poses goes around the subject, never through it', () => {
  const a = createPose();
  const b = createPose();
  a.position.set(0, 0, 30);
  b.position.set(5, 3, -26);
  const out = createPose();
  for (let k = 0; k <= 1; k += 0.05) {
    lerpPose(a, b, k, out);
    expect(out.position.length()).toBeGreaterThan(25);
  }
  lerpPose(a, b, 1, out);
  expect(out.position.distanceTo(b.position)).toBeLessThan(1e-6);
});
