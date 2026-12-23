import { MathUtils, Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import type { CameraPose } from '../types';

export const BASE_ASPECT = 16 / 9;
export const BASE_FOV = 35;
/** Degrees per second the view may turn. */
const MAX_TURN = 6;
const MAX_TURN_REDUCED = 2;
const DRIFT = 0.15;
const SMOOTHING = 4;

/** Vertical field of view for a display narrower than 16:9; half of the loss is covered by the lens. */
export function fitFov(fov: number, aspect: number): number {
  if (aspect >= BASE_ASPECT) return fov;
  return MathUtils.radToDeg(
    2 * Math.atan(Math.tan(MathUtils.degToRad(fov / 2)) * Math.sqrt(BASE_ASPECT / aspect)),
  );
}

/** Distance at which a sphere touches the nearest edge of the frame. */
export function fitDistance(radius: number, aspect: number, fov = BASE_FOV): number {
  const vertical = MathUtils.degToRad(fitFov(fov, aspect) / 2);
  const horizontal = Math.atan(Math.tan(vertical) * aspect);
  return radius / Math.sin(Math.min(vertical, horizontal));
}

export function createPose(): CameraPose {
  return {
    position: new Vector3(0, 0, 32),
    target: new Vector3(),
    fov: BASE_FOV,
    focus: 32,
    aperture: 0.3,
    fit: 1,
  };
}

const from = new Vector3();
const to = new Vector3();
const arc = new Quaternion();
const still = new Quaternion();

export function lerpPose(a: CameraPose, b: CameraPose, k: number, out: CameraPose): CameraPose {
  // The way around the subject, not the chord, which would pass through it.
  from.subVectors(a.position, a.target);
  to.subVectors(b.position, b.target);
  const distance = MathUtils.lerp(from.length(), to.length(), k);
  arc.setFromUnitVectors(from.normalize(), to.normalize());
  still.identity().slerp(arc, k);
  out.target.lerpVectors(a.target, b.target, k);
  out.position.copy(from).applyQuaternion(still).multiplyScalar(distance).add(out.target);
  out.fov = MathUtils.lerp(a.fov, b.fov, k);
  out.focus = MathUtils.lerp(a.focus, b.focus, k);
  out.aperture = MathUtils.lerp(a.aperture, b.aperture, k);
  out.fit = MathUtils.lerp(a.fit, b.fit, k);
  return out;
}

const goal = new Vector3();
const look = new Matrix4();
const turn = new Quaternion();
const UP = new Vector3(0, 1, 0);

/** Turns scene poses into smooth camera motion on any aspect ratio. */
export class CameraRig {
  readonly camera = new PerspectiveCamera(BASE_FOV, BASE_ASPECT, 0.1, 400);
  /** Distance to the focus plane and lens strength after smoothing, for the depth of field effect. */
  focus = 32;
  aperture = 0.3;
  #velocity = new Vector3();
  #started = false;

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** The next update jumps to its pose: used at start and after a seek. */
  snap(): void {
    this.#started = false;
  }

  update(pose: CameraPose, time: number, dt: number, reduced: boolean): void {
    const { camera } = this;
    const dolly =
      1 + (fitDistance(1, camera.aspect, pose.fov) / fitDistance(1, BASE_ASPECT, pose.fov) - 1) * pose.fit;
    goal.copy(pose.position).sub(pose.target).multiplyScalar(dolly).add(pose.target);
    const drift = reduced ? DRIFT * 0.35 : DRIFT;
    goal.x +=
      drift * (Math.sin(time * 0.31) + Math.sin(time * 0.173 + 1.7) + Math.sin(time * 0.0897 + 4.1)) * 0.5;
    goal.y +=
      drift * (Math.sin(time * 0.27 + 2.3) + Math.sin(time * 0.151 + 0.4) + Math.sin(time * 0.0791)) * 0.5;
    goal.z +=
      drift *
      (Math.sin(time * 0.23 + 5.2) + Math.sin(time * 0.139 + 3.3) + Math.sin(time * 0.0713 + 2)) *
      0.5;

    const focus = pose.focus * dolly;
    const fov = fitFov(pose.fov, camera.aspect);
    if (!this.#started) {
      this.#started = true;
      this.#velocity.set(0, 0, 0);
      camera.position.copy(goal);
      camera.quaternion.setFromRotationMatrix(look.lookAt(goal, pose.target, UP));
      this.focus = focus;
      this.aperture = pose.aperture;
      this.#setFov(fov);
      return;
    }
    // Critically damped spring, exact for a fixed goal and stable at any step.
    const decay = Math.exp(-SMOOTHING * dt);
    const { position } = camera;
    for (const axis of ['x', 'y', 'z'] as const) {
      const offset = position[axis] - goal[axis];
      const push = (this.#velocity[axis] + SMOOTHING * offset) * dt;
      this.#velocity[axis] = (this.#velocity[axis] - SMOOTHING * push) * decay;
      position[axis] = goal[axis] + (offset + push) * decay;
    }
    turn.setFromRotationMatrix(look.lookAt(position, pose.target, UP));
    camera.quaternion.rotateTowards(turn, MathUtils.degToRad(reduced ? MAX_TURN_REDUCED : MAX_TURN) * dt);
    this.focus += (focus - this.focus) * (1 - decay);
    this.aperture += (pose.aperture - this.aperture) * (1 - decay);
    this.#setFov(camera.fov + (fov - camera.fov) * (1 - decay));
  }

  #setFov(fov: number): void {
    if (Math.abs(this.camera.fov - fov) < 1e-4) return;
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
  }
}
