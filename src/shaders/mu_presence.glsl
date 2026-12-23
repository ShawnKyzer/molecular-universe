#include <mu_noise>
uniform float uPresence;
uniform vec3 uGlow;
varying vec3 vMuPosition;
#if defined(MU_PRESENCE) || defined(MU_STAGE)
float mu_presenceField() {
  vec3 p = vMuPosition;
  return clamp(0.5 + 0.36 * mu_snoise(p * 0.32) + 0.16 * mu_snoise(p * 1.7), 0.0, 1.0);
}
#endif
// Dissolves the surface along object-space noise. The define is on only during transitions.
void mu_presenceDiscard() {
  #if defined(MU_PRESENCE) || defined(MU_STAGE)
  if (mu_presenceField() > mix(-0.01, 1.07, uPresence)) discard;
  #endif
}
void mu_presenceGlow(inout vec3 color) {
  #if defined(MU_PRESENCE) || defined(MU_STAGE)
  float edge = 1.0 - smoothstep(0.0, 0.06, mix(-0.01, 1.07, uPresence) - mu_presenceField());
  #ifdef MU_STAGE
  // A stage of the scale zoom dissolves across the whole frame, where full edges would add up to a flash.
  color += uGlow * edge * 0.4;
  #else
  color += uGlow * edge * 1.4;
  #endif
  #endif
}
