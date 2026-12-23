/** What the preload script exposes to the web app. Absent in a plain browser. */
export interface DesktopBridge {
  readonly mode: 'manual' | 'screensaver';
  /**
   * Call once at startup: the unmasked WebGL renderer, or null without WebGL2. The window stays hidden until then and
   * `requestAnimationFrame` barely runs, so do not wait for a frame. 20 s of silence counts as null.
   */
  reportRenderer(name: string | null): void;
  /** Does nothing in screensaver mode. */
  toggleFullscreen(): void;
  /** Quits the app. Does nothing in screensaver mode, which the idle helper ends. */
  exit(): void;
}

declare global {
  interface Window {
    readonly desktop?: DesktopBridge;
  }
}
