interface TimerExtension {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

/** Measures GPU time of whole frames. Results arrive a few frames late. */
export class GpuTimer {
  #gl: WebGL2RenderingContext;
  #ext: TimerExtension | null;
  #pending: WebGLQuery[] = [];
  #free: WebGLQuery[] = [];
  #active: WebGLQuery | null = null;

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null;
  }

  get supported(): boolean {
    return this.#ext !== null;
  }

  begin(): void {
    if (!this.#ext || this.#active || this.#pending.length > 4) return;
    this.#active = this.#free.pop() ?? this.#gl.createQuery();
    if (this.#active) this.#gl.beginQuery(this.#ext.TIME_ELAPSED_EXT, this.#active);
  }

  end(): void {
    if (!this.#ext || !this.#active) return;
    this.#gl.endQuery(this.#ext.TIME_ELAPSED_EXT);
    this.#pending.push(this.#active);
    this.#active = null;
  }

  /** Milliseconds of the oldest finished frame, or null. */
  poll(): number | null {
    const query = this.#pending[0];
    if (!this.#ext || !query) return null;
    const gl = this.#gl;
    if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return null;
    this.#pending.shift();
    this.#free.push(query);
    if (gl.getParameter(this.#ext.GPU_DISJOINT_EXT)) return null;
    return (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6;
  }

  /** Forget everything after a lost context. */
  reset(): void {
    this.#pending.length = 0;
    this.#free.length = 0;
    this.#active = null;
    this.#ext = this.#gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null;
  }
}
