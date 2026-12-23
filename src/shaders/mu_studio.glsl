#ifndef MU_STUDIO
#define MU_STUDIO
uniform vec3 uStudioKey;
uniform vec3 uStudioCool;
uniform vec3 uStudioViolet;
float mu_panel(vec3 d, vec3 c, vec3 up, vec2 size, float soft) {
  float k = dot(d, c);
  if (k <= 0.0) return 0.0;
  vec3 r = normalize(cross(up, c));
  vec3 u = cross(c, r);
  vec2 q = abs(vec2(dot(d, r), dot(d, u)) / k) - size;
  return 1.0 - smoothstep(-soft, soft, max(q.x, q.y));
}
// Same three softboxes as the baked environment in environment.ts.
vec3 mu_studio(vec3 d) {
  vec3 c = mix(vec3(0.002, 0.004, 0.010), vec3(0.008, 0.018, 0.040), smoothstep(-0.6, 1.0, d.y));
  c += uStudioKey * 7.0 * mu_panel(d, vec3(-0.4851, 0.7276, 0.4851), vec3(0.0, 1.0, 0.0), vec2(0.62, 0.34), 0.05);
  c += uStudioCool * 3.0 * mu_panel(d, vec3(0.9428, 0.2357, 0.2357), vec3(0.0, 1.0, 0.0), vec2(0.22, 0.85), 0.05);
  c += uStudioViolet * 2.6 * mu_panel(d, vec3(-0.6667, 0.0667, -0.7423), vec3(0.0, 1.0, 0.0), vec2(0.45, 0.6), 0.05);
  return c;
}
#endif
