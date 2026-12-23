varying vec3 vMuPosition;
// Camera in object space, for a model matrix of rotation, translation and uniform scale.
flat varying vec3 vEye;
void main() {
  vMuPosition = position;
  mat3 m = mat3(modelMatrix);
  vEye = ((cameraPosition - modelMatrix[3].xyz) * m) / dot(m[0], m[0]);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
