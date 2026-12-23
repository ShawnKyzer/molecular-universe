import { PALETTES } from '../data/palettes';
import {
  LOGO_MAX_BYTES,
  LOGO_TYPES,
  PALETTE_CHOICES,
  QUALITY_CHOICES,
  REDUCED_MOTION_CHOICES,
  type Settings,
  type SettingsStore,
} from '../settings';
import type { PaletteRole, SceneId, SceneModule } from '../types';
import './styles.css';

const SHORTCUTS: readonly (readonly [string, string])[] = [
  ['F', 'Fullscreen'],
  ['Space', 'Pause or resume'],
  ['→', 'Next scene'],
  ['←', 'Previous scene'],
  ['R', 'Random scene'],
  ['I', 'Information'],
  ['M', 'Sound'],
  ['S', 'Settings'],
  ['Esc', 'Close settings, or leave fullscreen'],
];

const SWATCH_ROLES: readonly PaletteRole[] = ['protein', 'cell', 'genetic', 'reaction'];

type KeyOf<T> = { [K in keyof Settings]: Settings[K] extends T ? K : never }[keyof Settings];
type NumberKey = KeyOf<number>;
type SwitchKey = KeyOf<boolean>;
type ChoiceKey = 'quality' | 'palette' | 'reducedMotion';

interface SliderOptions {
  min: number;
  max: number;
  step: number;
  format(value: number): string;
  /** Saves when the thumb is released, for settings that rebuild the scene. */
  onRelease?: boolean;
}

const percent = (value: number): string => `${Math.round(value * 100)} %`;
const times = (value: number): string => `${value.toFixed(2)}×`;
const NATURAL_SECONDS = 45;

export interface SettingsPanelOptions {
  parent: HTMLElement;
  store: SettingsStore;
  scenes: readonly Pick<SceneModule, 'id' | 'title'>[];
}

/** Side panel with every preference. Changes apply at once and the show goes on behind it. */
export class SettingsPanel {
  #store: SettingsStore;
  #panel = document.createElement('aside');
  /** Bring one control up to date with the settings. */
  #syncs: ((settings: Settings) => void)[] = [];
  #unsubscribe: () => void;
  #returnFocus: Element | null = null;
  #ids = 0;

  constructor({ parent, store, scenes }: SettingsPanelOptions) {
    this.#store = store;
    const panel = this.#panel;
    panel.className = 'mu-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'mu-panel-title');
    panel.tabIndex = -1;
    panel.inert = true;

    const title = el('h1', '', 'Settings');
    title.id = 'mu-panel-title';
    const close = el('button', 'mu-close');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close settings');
    close.addEventListener('click', () => this.close());
    const header = el('header', 'mu-panel-header');
    header.append(title, close);

    const body = el('div', 'mu-panel-body');
    body.append(
      section(
        'Show',
        this.#scenes(scenes),
        this.#switch('autoRotate', 'Automatic rotation', 'Off keeps the current scene'),
        ...this.#duration(),
      ),
      section(
        'Motion',
        this.#slider('animationSpeed', 'Animation speed', { min: 0.25, max: 2, step: 0.05, format: times }),
        this.#slider('cameraSpeed', 'Camera speed', { min: 0.25, max: 2, step: 0.05, format: times }),
        this.#choice('reducedMotion', 'Reduced motion', REDUCED_MOTION_CHOICES),
      ),
      section(
        'Image',
        this.#choice('palette', 'Palette', PALETTE_CHOICES, (name) => {
          const swatch = el('span', 'mu-swatch');
          for (const role of SWATCH_ROLES) {
            const dot = el('i');
            dot.style.background = `#${PALETTES[name][role].getHexString()}`;
            swatch.append(dot);
          }
          return swatch;
        }),
        this.#choice('quality', 'Graphics quality', QUALITY_CHOICES),
        this.#slider('particleDensity', 'Particle density', {
          min: 0.25,
          max: 2,
          step: 0.05,
          format: percent,
          onRelease: true,
        }),
        this.#slider('bloom', 'Bloom', { min: 0, max: 2, step: 0.05, format: percent }),
        this.#slider('depthOfField', 'Depth of field', { min: 0, max: 2, step: 0.05, format: percent }),
      ),
      section(
        'Information and sound',
        this.#switch('showInfo', 'Scientific information'),
        this.#switch('sound', 'Ambient sound'),
        this.#slider('volume', 'Volume', { min: 0, max: 1, step: 0.05, format: percent }),
        this.#logo(),
      ),
      section('Shortcuts', shortcutList()),
    );
    panel.append(header, body);
    parent.append(panel);

    this.#sync(store.value);
    this.#unsubscribe = store.subscribe((settings) => this.#sync(settings));
  }

  get isOpen(): boolean {
    return !this.#panel.inert;
  }

  open(): void {
    if (this.isOpen) return;
    this.#returnFocus = document.activeElement;
    this.#panel.inert = false;
    // The panel itself, not its first control, so the shortcuts keep working until a control is chosen.
    this.#panel.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.isOpen) return;
    this.#panel.inert = true;
    if (this.#returnFocus instanceof HTMLElement) this.#returnFocus.focus({ preventScroll: true });
    this.#returnFocus = null;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  dispose(): void {
    this.#unsubscribe();
    this.#panel.remove();
  }

  #sync(settings: Settings): void {
    for (const sync of this.#syncs) sync(settings);
  }

  #id(): string {
    return `mu-control-${this.#ids++}`;
  }

  #scenes(scenes: readonly Pick<SceneModule, 'id' | 'title'>[]): HTMLElement {
    const group = el('fieldset', 'mu-scenes');
    group.append(el('legend', 'mu-label', 'Scenes'));
    const boxes = new Map<SceneId, HTMLInputElement>();
    const note = message();
    for (const { id, title } of scenes) {
      const box = el('input', 'mu-check');
      box.type = 'checkbox';
      const label = el('label', 'mu-scene');
      label.append(box, el('span', '', title));
      group.append(label);
      boxes.set(id, box);
      box.addEventListener('change', () => {
        const chosen = scenes.filter((scene) => boxes.get(scene.id)!.checked).map((scene) => scene.id);
        note.textContent = chosen.length === 0 ? 'At least one scene stays on.' : '';
        if (chosen.length === 0) box.checked = true;
        else this.#store.set({ scenes: chosen });
      });
    }
    group.append(note);
    this.#syncs.push((settings) => {
      for (const [id, box] of boxes) box.checked = settings.scenes.includes(id);
    });
    return group;
  }

  #duration(): HTMLElement[] {
    const natural = switchRow(this.#id(), 'Natural scene length', 'Each scene sets its own length');
    const slider = sliderRow(this.#id(), 'Scene duration', {
      min: 30,
      max: 60,
      step: 1,
      format: (value) => `${value} s`,
    });
    natural.input.addEventListener('change', () => {
      this.#store.set({ sceneSeconds: natural.input.checked ? null : slider.input.valueAsNumber });
    });
    slider.input.addEventListener('input', () => {
      this.#store.set({ sceneSeconds: slider.input.valueAsNumber });
    });
    slider.show(NATURAL_SECONDS);
    this.#syncs.push(({ sceneSeconds }) => {
      natural.input.checked = sceneSeconds === null;
      slider.input.disabled = sceneSeconds === null;
      if (sceneSeconds !== null) slider.show(sceneSeconds);
    });
    return [natural.row, slider.row];
  }

  #slider(key: NumberKey, label: string, options: SliderOptions): HTMLElement {
    const { row, input, show } = sliderRow(this.#id(), label, options);
    input.addEventListener('input', () => {
      if (options.onRelease) show(input.valueAsNumber);
      else this.#store.set({ [key]: input.valueAsNumber });
    });
    if (options.onRelease) {
      input.addEventListener('change', () => this.#store.set({ [key]: input.valueAsNumber }));
    }
    this.#syncs.push((settings) => show(settings[key]));
    return row;
  }

  #switch(key: SwitchKey, label: string, hint?: string): HTMLElement {
    const { row, input } = switchRow(this.#id(), label, hint);
    input.addEventListener('change', () => this.#store.set({ [key]: input.checked }));
    this.#syncs.push((settings) => {
      input.checked = settings[key];
    });
    return row;
  }

  #choice<K extends ChoiceKey>(
    key: K,
    label: string,
    choices: readonly Settings[K][],
    decorate?: (choice: Settings[K]) => HTMLElement,
  ): HTMLElement {
    const group = el('fieldset', 'mu-choice');
    group.append(el('legend', 'mu-label', label));
    const track = el('div', 'mu-segments');
    const inputs = new Map<Settings[K], HTMLInputElement>();
    for (const choice of choices) {
      const input = el('input');
      input.type = 'radio';
      input.name = `mu-${key}`;
      input.value = choice;
      input.addEventListener('change', () => this.#store.set({ [key]: choice }));
      const face = el('span');
      if (decorate) face.append(decorate(choice));
      face.append(choice.charAt(0).toUpperCase() + choice.slice(1));
      const segment = el('label');
      segment.append(input, face);
      track.append(segment);
      inputs.set(choice, input);
    }
    group.append(track);
    this.#syncs.push((settings) => {
      inputs.get(settings[key])!.checked = true;
    });
    return group;
  }

  #logo(): HTMLElement {
    const row = el('div', 'mu-logo-row');
    const id = this.#id();
    const label = el('label', 'mu-label', 'Company logo');
    label.htmlFor = id;
    const hint = el('span', 'mu-hint', 'PNG, SVG or WebP, up to 512 KB');
    hint.id = `${id}-hint`;
    const error = message();
    error.id = `${id}-error`;
    const input = el('input', 'mu-file');
    input.type = 'file';
    input.id = id;
    input.accept = LOGO_TYPES.join(',');
    input.setAttribute('aria-describedby', `${hint.id} ${error.id}`);
    const preview = el('img', 'mu-logo-preview');
    preview.alt = 'Current logo';
    const remove = el('button', 'mu-button', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove logo');
    remove.addEventListener('click', () => {
      error.textContent = '';
      this.#store.set({ logo: null });
      input.focus();
    });
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      const result = await readLogo(file);
      // Lets the same file be chosen again after it was fixed.
      input.value = '';
      error.textContent = 'error' in result ? result.error : '';
      if ('logo' in result) this.#store.set({ logo: result.logo });
    });

    const current = el('div', 'mu-logo-current');
    current.append(preview, remove);
    row.append(label, hint, input, current, error);
    this.#syncs.push(({ logo }) => {
      current.hidden = logo === null;
      if (logo !== null && preview.src !== logo) preview.src = logo;
    });
    return row;
  }
}

async function readLogo(file: File): Promise<{ logo: string } | { error: string }> {
  if (!(LOGO_TYPES as readonly string[]).includes(file.type)) {
    return { error: 'This file type is not supported. Choose a PNG, SVG or WebP image.' };
  }
  if (file.size > LOGO_MAX_BYTES) {
    return { error: `This file is ${Math.ceil(file.size / 1024)} KB. The limit is 512 KB.` };
  }
  try {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result as string));
    reader.addEventListener('error', () => reject(reader.error));
    reader.readAsDataURL(file);
    const logo = await promise;
    const image = new Image();
    image.src = logo;
    await image.decode();
    return { logo };
  } catch {
    return { error: 'This image could not be read. The file may be damaged.' };
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function section(title: string, ...rows: HTMLElement[]): HTMLElement {
  const element = el('section');
  element.append(el('h2', '', title), ...rows);
  return element;
}

/** Inline problem report, read out when it changes. */
function message(): HTMLElement {
  const element = el('p', 'mu-message');
  element.setAttribute('role', 'status');
  return element;
}

function switchRow(id: string, text: string, hint?: string): { row: HTMLElement; input: HTMLInputElement } {
  const row = el('div', 'mu-switch-row');
  const label = el('label', 'mu-label', text);
  label.htmlFor = id;
  const input = el('input', 'mu-switch');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  input.id = id;
  row.append(label, input);
  if (hint) {
    const note = el('span', 'mu-hint', hint);
    note.id = `${id}-hint`;
    input.setAttribute('aria-describedby', note.id);
    row.append(note);
  }
  return { row, input };
}

function sliderRow(
  id: string,
  text: string,
  { min, max, step, format }: SliderOptions,
): { row: HTMLElement; input: HTMLInputElement; show(value: number): void } {
  const row = el('div', 'mu-slider-row');
  const label = el('label', 'mu-label', text);
  label.htmlFor = id;
  const output = el('output');
  output.htmlFor.add(id);
  const input = el('input', 'mu-slider');
  input.type = 'range';
  input.id = id;
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  row.append(label, output, input);
  const show = (value: number): void => {
    input.valueAsNumber = value;
    output.textContent = format(value);
    input.setAttribute('aria-valuetext', format(value));
    input.style.setProperty('--fill', `${((value - min) / (max - min)) * 100}%`);
  };
  return { row, input, show };
}

function shortcutList(): HTMLElement {
  const list = el('dl', 'mu-shortcuts');
  for (const [key, action] of SHORTCUTS) {
    const term = el('dt');
    term.append(el('kbd', '', key));
    list.append(term, el('dd', '', action));
  }
  return list;
}
