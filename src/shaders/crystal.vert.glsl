attribute float face;
varying vec3 vMuPosition;
varying float vDepth;
flat varying float vFace;
// Camera in object space, for a model matrix of rotation, translation and uniform scale.
flat varying vec3 vEye;
void main() {
  vMuPosition = position;
  vFace = face;
  mat3 m = mat3(modelMatrix);
  vEye = ((cameraPosition - modelMatrix[3].xyz) * m) / dot(m[0], m[0]);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
