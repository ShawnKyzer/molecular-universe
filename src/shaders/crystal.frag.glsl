#include <mu_presence>
#include <mu_light>
#include <mu_studio>
uniform mat4 modelMatrix;
// xyz: outward unit normal, w: distance from the origin.
uniform vec4 uPlanes[PLANES];
uniform vec3 uTint;
uniform float uClarity;
uniform float uGrowth;
uniform float uSize;
uniform float uSeed;
uniform float uOpacity;
// Only its rotation counts.
uniform mat4 uStudio;
#ifdef REFLECTION
uniform float uFloor;
#endif
varying float vDepth;
flat varying float vFace;
flat varying vec3 vEye;

const int BOUNCES = 5;
const vec3 IOR = vec3(1.62, 1.64, 1.66);

mat3 gRotation;

// The studio, wide glows around the scene's lights, and the navy room behind everything.
vec3 surroundings(vec3 d) {
  d = gRotation * d;
  vec3 k = max(vec3(dot(d, uKeyDir), dot(d, uFillDir), dot(d, uRimDir)), 0.0);
  k *= k * k;
  d = d * mat3(uStudio);
  // Real softboxes fall off and drift in hue; an even panel would turn a whole facet into flat paint.
  vec3 wave = sin(d * vec3(9.3, 11.1, 8.7) + d.yzx * 4.3 + vec3(0.4, 2.1, 4.4));
  float falloff = 0.52 + 0.27 * (wave.x + wave.y * wave.z);
  vec3 panels = mu_studio(d);
  panels = mix(panels, vec3(dot(panels, vec3(0.3, 0.5, 0.2))) * vec3(0.92, 1.0, 1.08), 0.5);
  vec3 c = panels * falloff * falloff * uEnv + uFogColor * (1.4 + 0.8 * d.y);
  c += (uKeyColor * k.x * 0.22 + uFillColor * k.y * 0.24 + uRimColor * k.z * 0.08) * (0.25 + 1.1 * falloff);
  return c;
}

float fresnel(float cosI, float cosT, float n1, float n2) {
  float s = (n1 * cosI - n2 * cosT) / (n1 * cosI + n2 * cosT);
  float p = (n1 * cosT - n2 * cosI) / (n1 * cosT + n2 * cosI);
  return 0.5 * (s * s + p * p);
}

// Where a ray from inside leaves the solid.
float leave(vec3 p, vec3 d, int from, out int plane) {
  float t = 1e9;
  plane = from;
  for (int i = 0; i < PLANES; i++) {
    float c = dot(uPlanes[i].xyz, d);
    if (i == from || c < 1e-5) continue;
    float s = (uPlanes[i].w - dot(uPlanes[i].xyz, p)) / c;
    if (s < t) {
      t = s;
      plane = i;
    }
  }
  return max(t, 0.0);
}

// Distance from a point on face k to its nearest edge, and the face beyond that edge.
float edgeDistance(vec3 p, int k, out int other) {
  float nearest = 1e9;
  other = k;
  for (int i = 0; i < PLANES; i++) {
    if (i == k) continue;
    float c = dot(uPlanes[i].xyz, uPlanes[k].xyz);
    float e = (uPlanes[i].w - dot(uPlanes[i].xyz, p)) * inversesqrt(max(1.0 - c * c, 1e-6));
    if (e < nearest) {
      nearest = e;
      other = i;
    }
  }
  return max(nearest, 0.0);
}

// One wavelength through up to five internal reflections.
float trace(vec3 p, vec3 d, vec3 view, int plane, float ior, vec3 channel, float absorb) {
  float light = 0.0;
  float energy = 1.0;
  for (int i = 0; i < BOUNCES; i++) {
    int next;
    float t = leave(p, d, plane, next);
    p += d * t;
    plane = next;
    energy *= exp(-absorb * t);
    vec3 n = uPlanes[plane].xyz;
    float cosI = clamp(dot(n, d), 0.0, 1.0);
    float sin2 = ior * ior * (1.0 - cosI * cosI);
    float reflected = 1.0;
    if (sin2 < 1.0) {
      float cosT = sqrt(1.0 - sin2);
      reflected = fresnel(cosI, cosT, ior, 1.0);
      vec3 o = d * ior + n * (cosT - ior * cosI);
      // A ray that passes almost straight sees the dark set behind the crystal, where no lamp stands.
      float bent = 1.0 - 0.9 * smoothstep(0.82, 0.97, dot(o, view));
      light += energy * (1.0 - reflected) * dot(surroundings(o), channel) * bent;
    }
    energy *= reflected;
    if (energy < 0.04) break;
    d = reflect(d, n);
  }
  return light;
}

// Healed fractures: curved sheets of tiny bubbles that catch the light.
vec3 veils(vec3 p, vec3 d, float reach) {
  float sum = 0.0;
  for (int i = 0; i < 3; i++) {
    vec3 h = mu_hash31(uSeed + float(i) * 7.7);
    vec3 n = normalize(h * 2.0 - 1.0 + vec3(0.01, 0.02, 0.03));
    float c = dot(n, d);
    float t = ((h.y - 0.5) * 0.9 * uSize - dot(n, p)) / (abs(c) < 0.05 ? 0.05 : c);
    if (t <= 0.0 || t >= reach) continue;
    vec3 q = (p + d * t) / uSize;
    float patchy = smoothstep(0.1, 0.75, mu_snoise(q * 1.7 + h * 19.0));
    float wisps = 0.5 + 0.5 * mu_snoise(q * vec3(5.0, 9.0, 5.0) + h * 31.0);
    float specks = smoothstep(0.45, 0.9, mu_snoise(q * 34.0 + h * 11.0));
    sum += patchy * wisps * wisps * (0.35 + 1.3 * specks) * smoothstep(0.0, 0.12 * uSize, min(t, reach - t));
  }
  return (uKeyColor + uRimColor * 0.6) * sum;
}

void main() {
  mu_presenceDiscard();
  gRotation = mat3(modelMatrix) / length(modelMatrix[0].xyz);
  #ifdef REFLECTION
  // The mirror image shows light that met the real crystal, so directions flip back.
  gRotation = mat3(1.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 1.0) * gRotation;
  #endif
  int face = int(vFace + 0.5);
  vec3 flatNormal = uPlanes[face].xyz;
  vec3 dx = dFdx(vMuPosition);
  vec3 dy = dFdy(vMuPosition);
  float pixel = max(length(dx), length(dy));

  // Growth steps: shallow terraces that keep the place where the neighbouring face once stood.
  int neighbour;
  float edge = edgeDistance(vMuPosition, face, neighbour);
  vec3 across = uPlanes[neighbour].xyz;
  float wobble = mu_snoise(vMuPosition * (2.2 / uSize) + uSeed) * 0.35;
  float zone = dot(across, vMuPosition) / uSize * 26.0 + wobble;
  float zoneFade = 1.0 - smoothstep(0.15, 0.6, pixel / uSize * 26.0);
  float terrace = fract(zone);
  float riser = smoothstep(0.0, 0.12, terrace) * (1.0 - smoothstep(0.12, 0.45, terrace));
  float strength = uGrowth * zoneFade * (0.35 + 0.65 * mu_hash11(floor(zone) + uSeed));
  vec3 relief = (across - flatNormal * dot(across, flatNormal)) * riser * strength * 0.05;
  relief += mu_snoiseGrad(vMuPosition * (3.0 / uSize) + uSeed).xyz * 0.0016;

  // A worn edge a little wider than a pixel gives the glint that a perfect solid lacks.
  float bevel = max(uSize * 0.006, pixel * 1.7);

  // Longest wavelengths cross the crystal almost unchanged.
  vec3 absorb = -log(clamp(uTint, 0.01, 1.0)) / (2.0 * uSize);
  float body = 1.0 - uClarity;

  vec3 color = vec3(0.0);
  vec3 firstView;
  vec3 firstNormal;
  for (int s = 0; s < SAMPLES; s++) {
    // Rotated grid inside the pixel: facet edges seen through the crystal have no geometry for MSAA.
    vec2 offset = vec2(0.0);
    #if SAMPLES == 2
    offset = s == 0 ? vec2(-0.25, -0.25) : vec2(0.25, 0.25);
    #elif SAMPLES == 4
    offset = s == 0 ? vec2(-0.125, -0.375) : s == 1 ? vec2(0.375, -0.125) : s == 2 ? vec2(-0.375, 0.125) : vec2(0.125, 0.375);
    #endif
    vec3 p = vMuPosition + dx * offset.x + dy * offset.y;
    vec3 view = normalize(p - vEye);
    int other;
    float e = edgeDistance(p, face, other);
    float worn = 1.0 - smoothstep(0.0, bevel, e);
    vec3 n = normalize(flatNormal + relief + uPlanes[other].xyz * worn * 0.8);
    // The full relief would saw notches into every edge seen through the face.
    vec3 bent = normalize(n - relief * 0.75);
    float cosI = max(-dot(n, view), 0.02);
    float cosT = sqrt(1.0 - (1.0 - cosI * cosI) / (IOR.y * IOR.y));
    float mirrored = fresnel(cosI, cosT, 1.0, IOR.y);
    vec3 c = surroundings(reflect(view, n)) * mirrored;
    vec3 inside;
    for (int w = 0; w < 3; w++) {
      vec3 channel = vec3(w == 0, w == 1, w == 2);
      vec3 d = normalize(refract(view, bent, 1.0 / IOR[w]));
      inside[w] = trace(p, d, view, face, IOR[w], channel, absorb[w]);
    }
    c += inside * (1.0 - mirrored);
    c += (uKeyColor * 0.05 + uRimColor * 0.09) * worn;
    // Compressed per sample, so one hot sample cannot leave a jagged edge.
    float peak = max(c.r, max(c.g, c.b));
    color += c / (1.0 + peak * 0.6);
    if (s == 0) {
      firstView = view;
      firstNormal = n;
    }
  }
  color /= float(SAMPLES);

  // Matter inside: veils, a faint milky body and growth zones seen as slight changes of density.
  vec3 d = normalize(refract(firstView, firstNormal, 1.0 / IOR.y));
  int back;
  float reach = leave(vMuPosition, d, face, back);
  vec3 milk = mu_wrapLight(gRotation * flatNormal, 0.8) * uTint;
  color += veils(vMuPosition, d, reach) * (0.02 + body * 0.35);
  color += milk * body * 0.25 * (1.0 - exp(-reach / uSize));
  vec3 q = vMuPosition + d * reach;
  int beyond;
  edgeDistance(q, back, beyond);
  float inner = dot(uPlanes[beyond].xyz, q) / uSize * 15.0 + wobble;
  float band = smoothstep(0.35, 0.5, abs(fract(inner) - 0.5)) * mu_hash11(floor(inner) + uSeed + 3.0);
  color += milk * band * uGrowth * 0.07 * zoneFade;

  #ifdef REFLECTION
  float below = uFloor - (modelMatrix * vec4(vMuPosition, 1.0)).y;
  color *= exp(-0.14 * max(below, 0.0));
  #endif
  color = mu_applyFog(color, vDepth);
  mu_presenceGlow(color);
  gl_FragColor = vec4(color, uOpacity);
}
