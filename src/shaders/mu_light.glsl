uniform vec3 uKeyDir;
uniform vec3 uKeyColor;
uniform vec3 uFillDir;
uniform vec3 uFillColor;
uniform vec3 uRimDir;
uniform vec3 uRimColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uEnv;

float mu_fogAmount(float depth) {
  float d = uFogDensity * depth;
  return 1.0 - exp(-d * d);
}
vec3 mu_applyFog(vec3 color, float depth) { return mix(color, uFogColor, mu_fogAmount(depth)); }
// Light that scatters inside soft matter reaches past the terminator.
vec3 mu_wrapLight(vec3 n, float wrap) {
  vec3 k = vec3(dot(n, uKeyDir), dot(n, uFillDir), dot(n, uRimDir));
  k = max((k + wrap) / (1.0 + wrap), 0.0);
  return uKeyColor * k.x + uFillColor * k.y + uRimColor * k.z;
}
vec3 mu_specular(vec3 n, vec3 v, float power) {
  vec3 k = vec3(dot(n, normalize(uKeyDir + v)), dot(n, normalize(uFillDir + v)), dot(n, normalize(uRimDir + v)));
  k = pow(max(k, 0.0), vec3(power));
  return uKeyColor * k.x + uFillColor * k.y + uRimColor * k.z;
}
