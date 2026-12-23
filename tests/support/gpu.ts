/** Launch options that put headless Chrome on the NVIDIA GPU (see docs/plan.md, Machine facts). */
export const GPU_ARGS = ['--use-angle=gl-egl', '--ignore-gpu-blocklist'];

export const GPU_ENV: Record<string, string> = {
  __NV_PRIME_RENDER_OFFLOAD: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'nvidia',
  __EGL_VENDOR_LIBRARY_FILENAMES: '/usr/share/glvnd/egl_vendor.d/10_nvidia.json',
};

export function gpuEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  return { ...env, ...GPU_ENV };
}
