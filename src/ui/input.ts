const CURSOR_DELAY = 2500;
const HIDDEN_CLASS = 'mu-cursor-hidden';

export interface InputActions {
  toggleFullscreen(): void;
  togglePause(): void;
  next(): void;
  previous(): void;
  toggleInfo(): void;
  toggleSettings(): void;
  random(): void;
  toggleSound(): void;
  /** Closes the settings if they are open, otherwise leaves fullscreen. */
  escape(): void;
}

const KEYS: Readonly<Record<string, keyof InputActions>> = {
  f: 'toggleFullscreen',
  ' ': 'togglePause',
  arrowright: 'next',
  arrowleft: 'previous',
  i: 'toggleInfo',
  s: 'toggleSettings',
  r: 'random',
  m: 'toggleSound',
  escape: 'escape',
};

/** Keyboard shortcuts, and a cursor that hides when it rests. */
export class Input {
  #actions: InputActions;
  #enabled = true;
  #cursorTimer: ReturnType<typeof setTimeout> | undefined;
  #x = Number.NaN;
  #y = Number.NaN;

  constructor(actions: InputActions) {
    this.#actions = actions;
    addEventListener('keydown', this.#onKey);
    addEventListener('pointermove', this.#onMove);
    this.#showCursor();
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  /** Off in screensaver mode: no shortcuts, and the cursor is hidden at once and stays hidden. */
  set enabled(on: boolean) {
    this.#enabled = on;
    if (on) this.#showCursor();
    else this.#hideCursor();
  }

  dispose(): void {
    removeEventListener('keydown', this.#onKey);
    removeEventListener('pointermove', this.#onMove);
    clearTimeout(this.#cursorTimer);
    document.documentElement.classList.remove(HIDDEN_CLASS);
  }

  #onKey = (event: KeyboardEvent): void => {
    if (!this.#enabled || event.defaultPrevented) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const action = KEYS[event.key.toLowerCase()];
    if (!action) return;
    if (event.repeat && action !== 'next' && action !== 'previous') return;
    if (action !== 'escape' && isFormControl(event.target)) return;
    event.preventDefault();
    this.#actions[action]();
  };

  #onMove = (event: PointerEvent): void => {
    // Browsers also send moves when the page changes under a cursor that rests.
    if (event.screenX === this.#x && event.screenY === this.#y) return;
    this.#x = event.screenX;
    this.#y = event.screenY;
    if (this.#enabled) this.#showCursor();
  };

  #showCursor(): void {
    document.documentElement.classList.remove(HIDDEN_CLASS);
    clearTimeout(this.#cursorTimer);
    this.#cursorTimer = setTimeout(() => this.#hideCursor(), CURSOR_DELAY);
  }

  #hideCursor(): void {
    clearTimeout(this.#cursorTimer);
    document.documentElement.classList.add(HIDDEN_CLASS);
  }
}

function isFormControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('input, select, textarea, button') !== null;
}
