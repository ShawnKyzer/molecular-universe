import type { Card } from '../types';
import './styles.css';

const FADE = 1.2;
const HOLD = 14;
/** A new scene is seen on its own first; a new subject within a scene only waits for the old text to thin. */
const SCENE_DELAY = 3;
const SUBJECT_DELAY = 0.8;

/** Slow drift so no pixel shows the same text for hours. */
const DRIFT_PIXELS = 24;
const DRIFT_PERIOD = 11 * 60;

interface Layer {
  element: HTMLElement;
  delay: number;
  /** Time the fade begins; unknown until the first update. */
  start: number | null;
  opacity: number;
}

interface Leaving {
  layer: Layer;
  from: number;
  start: number | null;
}

/** Scientific information, the company logo and the error card. */
export class Overlay {
  #parent: HTMLElement;
  #info = document.createElement('div');
  #logo = document.createElement('img');
  #error: HTMLElement | null = null;
  #visible = true;
  #card: Card | null = null;
  #layer: Layer | null = null;
  #leaving = new Set<Leaving>();
  #drift = '';

  constructor(parent: HTMLElement) {
    this.#parent = parent;
    this.#info.className = 'mu-overlay';
    this.#logo.className = 'mu-logo';
    this.#logo.alt = '';
    this.#logo.hidden = true;
    parent.append(this.#info, this.#logo);
  }

  /** True while a card is on screen or about to appear. */
  get showing(): boolean {
    return this.#layer !== null;
  }

  /**
   * Shows a card.
   * @param sameScene True when the subject changes within a scene: the cards cross-fade, and repeating
   * the current card does nothing, so this may be called every frame.
   */
  show(card: Card, sameScene = false): void {
    if (sameScene && card.id === this.#card?.id) return;
    this.#card = card;
    if (this.#visible) this.#present(card, sameScene ? SUBJECT_DELAY : SCENE_DELAY);
  }

  /** Turns information on or off. Turning it on brings a card that already faded out back at once. */
  setVisible(on: boolean): void {
    this.#visible = on;
    if (!on) this.#dismiss();
    else if (this.#card && !this.#layer) this.#present(this.#card, 0);
  }

  setLogo(dataUrl: string | null): void {
    this.#logo.hidden = dataUrl === null;
    if (dataUrl === null) this.#logo.removeAttribute('src');
    else this.#logo.src = dataUrl;
  }

  /** Shows a plain message in the middle of the screen, or removes it. */
  setError(message: string | null): void {
    this.#error?.remove();
    this.#error = null;
    if (message === null) return;
    this.#error = document.createElement('div');
    this.#error.className = 'mu-error';
    this.#error.setAttribute('role', 'alert');
    line(this.#error, 'h1', 'Molecular Universe cannot start');
    line(this.#error, 'p', message);
    this.#parent.append(this.#error);
  }

  /** @param now Seconds on any steady clock. */
  update(now: number): void {
    if (this.#layer) {
      const layer = this.#layer;
      layer.start ??= now + layer.delay;
      const x = now - layer.start;
      setOpacity(layer, Math.min(smooth(x / FADE), 1 - smooth((x - FADE - HOLD) / FADE)));
      if (x >= FADE * 2 + HOLD) {
        layer.element.remove();
        this.#layer = null;
      }
    }
    for (const leaving of this.#leaving) {
      leaving.start ??= now;
      const x = (now - leaving.start) / FADE;
      setOpacity(leaving.layer, leaving.from * (1 - smooth(x)));
      if (x >= 1) {
        leaving.layer.element.remove();
        this.#leaving.delete(leaving);
      }
    }

    const angle = (now / DRIFT_PERIOD) * 2 * Math.PI;
    const x = Math.sin(2 * angle) * DRIFT_PIXELS;
    const y = Math.sin(3 * angle) * DRIFT_PIXELS;
    const drift = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    if (drift === this.#drift) return;
    this.#drift = drift;
    this.#info.style.transform = drift;
    this.#logo.style.transform = drift;
  }

  dispose(): void {
    this.setError(null);
    this.#info.remove();
    this.#logo.remove();
  }

  #present(card: Card, delay: number): void {
    this.#dismiss();
    const element = renderCard(card);
    this.#info.append(element);
    this.#layer = { element, delay, start: null, opacity: 0 };
  }

  #dismiss(): void {
    if (!this.#layer) return;
    if (this.#layer.opacity === 0) this.#layer.element.remove();
    else this.#leaving.add({ layer: this.#layer, from: this.#layer.opacity, start: null });
    this.#layer = null;
  }
}

function renderCard(card: Card): HTMLElement {
  const element = document.createElement('section');
  element.className = 'mu-card';
  line(element, 'h1', card.title);
  if (card.subtitle) line(element, 'p', card.subtitle);
  const mass = card.mass === undefined ? undefined : `${card.mass.toLocaleString('en-US')} g/mol`;
  const composition = join(card.formula, mass);
  if (composition) line(element, 'p', composition);
  if (card.function) line(element, 'p', card.function);
  line(element, 'p', join(card.discipline, card.scale));
  line(element, 'p', card.fact, 'mu-card-fact');
  line(element, 'p', card.fidelity, 'mu-card-fidelity');
  return element;
}

function line(parent: HTMLElement, tag: 'h1' | 'p', text: string, className = ''): void {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  parent.append(element);
}

function join(...parts: (string | undefined)[]): string {
  return parts.filter((part) => part !== undefined).join('  ·  ');
}

function setOpacity(layer: Layer, opacity: number): void {
  if (opacity === layer.opacity) return;
  layer.opacity = opacity;
  layer.element.style.opacity = opacity.toFixed(3);
}

function smooth(x: number): number {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
}
