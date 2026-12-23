#include <mu_light>
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uTime;
uniform float uMotion;
uniform float uPresence;
uniform float uRadius;
uniform float uOpacity;
uniform float uThickness;
uniform float uGrain;
// Tiling cells of white noise, 32 to a side.
uniform sampler3D uNoise;
varying vec3 vMuPosition;
flat varying vec3 vEye;

#ifdef ATOMS
uniform vec3 uAtomPosition[ATOMS];
// x: decay per unit, y: amplitude.
uniform vec4 uAtomShape[ATOMS];
uniform vec3 uAtomColor[ATOMS];

float wave(vec3 p, out vec3 gradient, out vec3 tint) {
  float psi = 0.0;
  gradient = vec3(0.0);
  tint = vec3(0.0);
  for (int i = 0; i < ATOMS; i++) {
    vec3 d = p - uAtomPosition[i];
    float r = length(d);
    float part = uAtomShape[i].y * exp(-uAtomShape[i].x * r);
    psi += part;
    gradient -= d * (uAtomShape[i].x * part / max(r, 1e-3));
    tint += uAtomColor[i] * part;
  }
  tint /= max(psi, 1e-6);
  return psi * 2.5;
}
#else
// Per orbital: six vectors of the angular polynomial, the radial polynomial, and the scales (see orbital.ts).
uniform vec4 uOrbital[16];
uniform vec4 uWeights;
uniform vec3 uPositive;
uniform vec3 uNegative;

float state(vec3 position, int at, out vec3 gradient) {
  vec4 scales = uOrbital[at + 7];
  vec3 p = position * scales.x;
  float q = length(p);
  vec4 a0 = uOrbital[at];
  vec4 a1 = uOrbital[at + 1];
  vec3 a2 = uOrbital[at + 2].xyz;
  vec3 a3 = uOrbital[at + 3].xyz;
  vec3 a4 = uOrbital[at + 4].xyz;
  vec3 a5 = uOrbital[at + 5].xyz;
  vec4 l = uOrbital[at + 6];
  vec3 p2 = p * p;
  vec3 mixed = p.yzx * p.zxy;
  float angular = a0.x + dot(a0.yzw, p) + dot(a1.xyz, p2) + a1.w * p.x * mixed.x + dot(a2, mixed)
    + dot(a3, p2 * p) + dot(a4, p2 * p.yzx) + dot(a5, p2 * p.zxy);
  vec3 slope = a0.yzw + 2.0 * a1.xyz * p + a1.w * mixed + a2.yzx * p.zxy + a2.zxy * p.yzx
    + 3.0 * a3 * p2 + 2.0 * a4 * p * p.yzx + a4.zxy * p2.zxy + 2.0 * a5 * p * p.zxy + a5.yzx * p2.yzx;
  float radial = l.x + q * (l.y + q * (l.z + q * l.w));
  float radialSlope = l.y + q * (2.0 * l.z + q * 3.0 * l.w) - 0.5 * radial;
  float decay = exp(-0.5 * q) * scales.y;
  gradient = decay * scales.x * (radialSlope * angular * p / max(q, 1e-3) + radial * slope);
  return decay * radial * angular;
}

float wave(vec3 p, out vec3 gradient, out vec3 tint) {
  gradient = vec3(0.0);
  float psi = 0.0;
  vec3 g;
  if (uWeights.x > 0.001) {
    psi += uWeights.x * state(p, 0, g);
    gradient += uWeights.x * g;
  }
  if (uWeights.y > 0.001) {
    psi += uWeights.y * state(p, 8, g);
    gradient += uWeights.y * g;
  }
  tint = mix(uNegative, uPositive, smoothstep(-0.12, 0.12, psi));
  return psi;
}
#endif

float cells(vec3 p) {
  vec3 i = floor(p);
  vec3 f = p - i;
  return texture(uNoise, (i + f * f * (3.0 - 2.0 * f) + 0.5) / 32.0).r;
}

// Two counter-flowing layers, so the grain boils without ever shearing apart.
float flowingGrain(vec3 p) {
  float flow = uTime * (0.35 + 0.65 * uMotion) * 0.22;
  // Turned off the axes, so the noise lattice never lines up with a shell or the view.
  const mat3 TURN = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);
  vec3 q = TURN * p / uRadius;
  float coarse = cells(q * 12.0 + vec3(flow, -flow * 0.7, 40.0));
  // Cells stay longer than a step at 72 steps; finer grain would only show the jitter pattern.
  float fine = cells(TURN * q * 28.0 + vec3(-flow * 1.7, 60.0, flow * 1.3) + coarse * 2.2);
  float mass = coarse * 0.5 + fine * 0.8;
  return max(1.0 + uGrain * (4.4 * mass * mass - 2.0), 0.0);
}

void main() {
  float shown = uOpacity * smoothstep(0.0, 1.0, uPresence);
  vec3 ray = normalize(vMuPosition - vEye);
  float b = dot(vEye, ray);
  float h = b * b - dot(vEye, vEye) + uRadius * uRadius;
  if (h <= 0.0 || shown <= 0.0) discard;
  h = sqrt(h);
  float near = max(-b - h, 0.0);
  float far = -b + h;
  if (far <= near) discard;

  mat3 rotation = mat3(modelMatrix) / length(modelMatrix[0].xyz);
  // Equal steps for every ray: short chords cost less, and grain looks the same everywhere.
  float stride = 2.0 * uRadius / float(STEPS);
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 view = -(rotation * ray);
  vec3 light = vec3(0.0);
  float through = 1.0;
  for (int i = 0; i < STEPS; i++) {
    float t = near + (float(i) + jitter) * stride;
    if (t > far) break;
    vec3 p = vEye + ray * t;
    vec3 gradient;
    vec3 tint;
    float psi = wave(p, gradient, tint);
    // The offset ends the cloud at zero instead of on a visible edge.
    float density = psi * psi - 0.025;
    if (density < 0.0) continue;
    // Compressed: the density at a nucleus is a thousand times that of an outer lobe.
    // The faint tail drops faster than the density, which keeps lobes apart.
    float seen = density * density / ((0.16 + density) * (0.5 + abs(psi) + 0.12 * density));
    // Faint contour shells of equal probability give the eye a depth cue.
    float shell = 0.5 + 0.5 * cos(log(density + 0.025) * 3.6 - uTime * 0.25 * uMotion);
    seen *= 0.84 + 0.4 * shell * shell;
    seen *= 1.0 - smoothstep(0.82, 1.0, length(p) / uRadius);
    seen *= flowingGrain(p);
    float alpha = 1.0 - exp(-seen * uThickness * 4.4 * stride / uRadius);

    // The density falls outwards, so its slope acts as a soft surface.
    vec3 outward = -sign(psi) * gradient;
    vec3 n = rotation * outward / max(length(outward), 1e-5);
    vec3 lit = mu_wrapLight(n, 0.25);
    float rim = 1.0 - abs(dot(n, view));
    float core = smoothstep(1.0, 5.0, density);
    vec3 color = tint * (0.07 + 1.05 * lit + 0.75 * rim * rim * rim);
    color += mix(tint, vec3(1.0), 0.35) * core * 0.6;
    light += through * alpha * color;
    through *= 1.0 - alpha;
    if (through < 0.02) break;
  }

  vec4 entry = modelViewMatrix * vec4(vEye + ray * near, 1.0);
  vec4 clip = projectionMatrix * entry;
  gl_FragDepth = near > 0.0 ? clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0) : 0.0;
  float alpha = (1.0 - through) * shown;
  float middle = -(modelViewMatrix * vec4(vEye + ray * 0.5 * (near + far), 1.0)).z;
  gl_FragColor = vec4(mix(light * shown, uFogColor * alpha, mu_fogAmount(middle)), alpha);
}
