export const TRANSITION_SECONDS = 5;

export const BRIDGE_STYLES = ['dissolve', 'helix', 'plunge'] as const;
export type BridgeStyle = (typeof BRIDGE_STYLES)[number];

export interface TransitionPhase {
  /** Presence of the scene that leaves, 1 to 0. */
  outgoing: number;
  /** Presence of the scene that arrives, 0 to 1. */
  incoming: number;
  /** Progress of the bridge particles from the old surface to the new one. */
  bridge: number;
  /** Blend factor for camera pose and lights. */
  ease: number;
}

/** Everything about a transition `s` seconds after it began. Pass `out` to avoid an allocation. */
export function transitionAt(
  s: number,
  out: TransitionPhase = { outgoing: 1, incoming: 0, bridge: 0, ease: 0 },
): TransitionPhase {
  out.outgoing = 1 - ramp(s, 0, 2.6);
  out.incoming = ramp(s, 2.2, TRANSITION_SECONDS);
  out.bridge = ramp(s, 0.4, 4.4);
  const x = ramp(s, 0, TRANSITION_SECONDS);
  out.ease = x * x * x * (x * (x * 6 - 15) + 10);
  return out;
}

function ramp(s: number, from: number, to: number): number {
  return Math.min(1, Math.max(0, (s - from) / (to - from)));
}
