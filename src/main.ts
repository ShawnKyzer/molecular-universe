import './ui/styles.css';
import { App } from './app';

declare global {
  interface Window {
    /** Test hook, present only with `?debug`. */
    __mu?: unknown;
  }
}

const root = document.querySelector<HTMLElement>('#app')!;
const renderer = rendererName();
window.desktop?.reportRenderer(renderer);
if (renderer === null) {
  const message = document.createElement('p');
  message.className = 'mu-unsupported';
  message.textContent = 'Molecular Universe needs WebGL 2. Turn on hardware acceleration and reload.';
  root.append(message);
} else {
  const app = new App(root, new URLSearchParams(location.search));
  import.meta.hot?.dispose(() => app.dispose());
}

/** Unmasked name of the GPU, or null without WebGL 2. */
function rendererName(): string | null {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return null;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
}
